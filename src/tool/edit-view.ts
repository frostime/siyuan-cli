/**
 * Pure rendering, container-marker extraction, pagination-ancestor helpers,
 * and best-effort I6 visible inbound-ref lookup for `get-block-content --edit`.
 */
import type { ToolContext } from '@/shared/schema.js';
import { escapeSqliteLiteral } from '@/shared/sql.js';
import {
    normalizeBlockType,
    splitTrailingBlockIal,
    type BlockEditMode,
    type EditableSourceFormat
} from '@/shared/block-safety.js';
import type { LiveDocTree } from './edit-tree.js';

export const I6_REF_QUERY_CAP = 500;
const I6_REF_CHUNK_SIZE = 200;

export interface EditViewBlockRecord {
    id: string;
    type: string;
    parentId: string;
    depth: number;
    body: string;
    format: EditableSourceFormat | null;
    editMode: BlockEditMode;
    isContainer: boolean;
    isAnchor: boolean;
    isSummary: boolean;
    ref?: boolean;
    customAttr?: boolean;
    reason?: string;
}

export interface EditViewAncestor {
    id: string;
    type: string;
    marker?: string;
}

export interface VisibleInboundRefResult {
    refTargetIds: Set<string>;
    degradedReason?: string;
}

function firstNonEmptyLine(kramdown: string | undefined): string {
    if (!kramdown) return '';
    const { body } = splitTrailingBlockIal(kramdown);
    for (const line of body.split('\n')) {
        if (line.trim().length > 0) return line;
    }
    return '';
}

/**
 * Extract a container block's own Markdown/TextMark syntax marker without
 * repeating descendant bodies or block IALs.
 *
 * Calibrated against SiYuan v3.8.10 `block.getBlockKramdowns`:
 * - List item (`i`) places its inline IAL directly after the list marker and
 *   before task brackets/body: `- {: id="..." custom-...="..."}[X] done`
 * - Task checkboxes serialize as uppercase `[X]` or `[ ]`
 * - Tabs (`tabs`/`tab`) flatten in `mode=md`, so they must be read from `textmark`
 */
export function extractContainerMarker(input: {
    type: string;
    mdKramdown?: string;
    textmarkKramdown?: string;
    firstChildBody?: string;
}): string {
    const type = normalizeBlockType(input.type);
    if (type === 'b') return '>';

    if (type === 's') {
        const line = firstNonEmptyLine(input.mdKramdown ?? input.textmarkKramdown).trim();
        const match = /^\{\{\{(col|row)\b/i.exec(line);
        return match ? `{{{${match[1]!.toLowerCase()}` : '';
    }

    if (type === 'i') {
        const line = firstNonEmptyLine(input.mdKramdown ?? input.textmarkKramdown);
        const match = /^\s*(?:([-*+])|(\d+[.)]))\s+(?:\{:[^}\n]*\}\s*)?(.*)$/.exec(line);
        if (!match) return '';
        const bullet = match[1];
        const ordered = match[2];
        const rest = match[3] ?? '';
        if (ordered) return ordered;
        if (bullet) {
            const taskMatch = /^(\[[ xX]\])(?:\s|$)/.exec(rest);
            if (taskMatch) {
                const rawBox = taskMatch[1]!;
                // Avoid misclassifying a literal `[ ]` / `[x]` at the start of a normal paragraph
                if (!input.firstChildBody || !input.firstChildBody.startsWith(rawBox)) {
                    const normalizedBox = rawBox === '[X]' ? '[x]' : rawBox;
                    return `${bullet} ${normalizedBox}`;
                }
            }
            return bullet;
        }
        return '';
    }

    if (type === 'callout') {
        const line = firstNonEmptyLine(input.mdKramdown ?? input.textmarkKramdown).trim();
        return line ? line.slice(0, 80) : '';
    }

    if (type === 'tabs') {
        const line = firstNonEmptyLine(input.textmarkKramdown).trim();
        return /^:::\s*tabs\b/i.test(line) ? '::: tabs' : '';
    }

    if (type === 'tab') {
        const line = firstNonEmptyLine(input.textmarkKramdown).trim();
        return line ? line.slice(0, 80) : '';
    }

    return '';
}

export function hasOwnCustomAttr(attrs: Record<string, string> | undefined): boolean {
    if (!attrs) return false;
    return Object.keys(attrs).some((key) => key.startsWith('custom-'));
}

/**
 * Render one block record in compact edit-view format:
 * - Only block headers are indented (`  ` per depth).
 * - Editable multiline/code/math/leading-whitespace leaf bodies start on the next line
 *   at column 0 verbatim (no indentation, no prefix).
 * - Containers show only their own syntax marker; unsupported blocks show `anchor-only`.
 */
export function renderEditBlockCompact(block: EditViewBlockRecord): string {
    const indent = '  '.repeat(block.depth);
    const headerParts = [block.type, block.id];
    if (block.editMode === 'textmark') headerParts.push('textmark');
    else if (block.editMode === 'unsupported' && block.type !== 'd') headerParts.push('anchor-only');
    if (block.ref) headerParts.push('ref');
    if (block.customAttr) headerParts.push('custom-attr');
    const header = `${indent}[${headerParts.join(' ')}]`;

    if (block.type === 'd') {
        return block.body ? `${header} ${block.body}` : header;
    }

    if (block.editMode === 'unsupported') {
        return block.reason ? `${header} (${block.reason})` : header;
    }

    if (block.isSummary) {
        return block.body ? `${header} ${block.body}` : header;
    }

    if (!block.body) return header;

    const needsNextLine =
        block.body.includes('\n') ||
        /^[ \t]/.test(block.body) ||
        block.type === 'c' ||
        block.type === 'm';

    if (needsNextLine) {
        return `${header}\n${block.body}`;
    }

    return `${header} ${block.body}`;
}

/**
 * Collect visible physical ancestors missing from the start of a paginated edit view
 * (between the view boundary and the first selected block, ordered outer-to-inner).
 */
export function collectMissingAncestors(
    tree: LiveDocTree,
    stopAtId: string,
    firstBlockId: string,
    firstBlockDepth: number
): EditViewAncestor[] {
    if (firstBlockDepth <= 0) return [];
    const chain: EditViewAncestor[] = [];
    const seen = new Set<string>([firstBlockId]);
    let cur = tree.treeInfos[firstBlockId]?.parentID;
    let steps = 0;

    while (cur && cur !== stopAtId && cur !== tree.docId && !seen.has(cur) && steps < firstBlockDepth) {
        seen.add(cur);
        const info = tree.treeInfos[cur];
        if (!info) break;
        chain.push({
            id: cur,
            type: normalizeBlockType(info.type)
        });
        cur = info.parentID;
        steps++;
    }

    return chain.reverse();
}

export function formatAncestorsLine(ancestors: EditViewAncestor[]): string {
    return `ancestors: ${ancestors
        .map((a) => `[${a.type} ${a.id}]${a.marker ? ` ${a.marker}` : ''}`)
        .join(' > ')}`;
}

/**
 * Best-effort bounded lookup of visible inbound references for blocks in the current edit page.
 *
 * Uses `SELECT DISTINCT block_id AS id, box, path, def_block_id FROM refs` so `query.sql`'s
 * built-in `filterResponse` checks read permissions on each referencing source block without
 * leaking invisible references or modifying the permission engine.
 * Never throws: degrades gracefully on permission denial, SQL error, or truncation.
 */
export async function fetchVisibleInboundRefTargets(
    ctx: ToolContext,
    targetIds: string[]
): Promise<VisibleInboundRefResult> {
    const unique = [...new Set(targetIds)].filter(Boolean);
    const refTargetIds = new Set<string>();
    if (unique.length === 0) return { refTargetIds };

    let truncated = false;
    try {
        for (let i = 0; i < unique.length; i += I6_REF_CHUNK_SIZE) {
            const chunk = unique.slice(i, i + I6_REF_CHUNK_SIZE);
            const idList = chunk.map((id) => `'${escapeSqliteLiteral(id)}'`).join(',');
            const rows = await ctx.callEndpoint<
                Array<{ id?: string; box?: string; path?: string; def_block_id?: string }>
            >('query.sql', {
                stmt: `SELECT DISTINCT block_id AS id, box, path, def_block_id FROM refs WHERE def_block_id IN (${idList}) LIMIT ${I6_REF_QUERY_CAP + 1}`
            });
            if (!Array.isArray(rows)) continue;
            if (rows.length > I6_REF_QUERY_CAP) truncated = true;
            for (const row of rows.slice(0, I6_REF_QUERY_CAP)) {
                if (typeof row.def_block_id === 'string' && row.def_block_id) {
                    refTargetIds.add(row.def_block_id);
                }
            }
        }
    } catch {
        return {
            refTargetIds: new Set<string>(),
            degradedReason: 'inbound ref hints unavailable (SQL query failed or denied); absence of ref tag does not imply safe deletion.'
        };
    }

    if (truncated) {
        return {
            refTargetIds,
            degradedReason: 'inbound ref hints truncated at query cap; absence of ref tag does not imply safe deletion.'
        };
    }

    return { refTargetIds };
}
