import type { ToolSchema } from '@/shared/schema.js';
import { escapeSqliteLiteral } from '@/shared/sql.js';
import { getOrderedSiblingIds } from '@/shared/block-order.js';
import {
    classifyBlockEditCapability,
    normalizeBlockType,
    splitTrailingBlockIal
} from '@/shared/block-safety.js';
import { readEditTree, fetchBlockContentsStrict } from '../edit-tree.js';

// ————— read model —————

type RangeMode = 'self' | 'children' | 'context' | 'before' | 'after';

interface ContentBlock {
    id: string;
    type: string;
    markdown: string;
    isAnchor?: boolean;
}

interface RootRow {
    id: string;
    parent_id: string;
    root_id: string;
    box: string;
    type: string;
    subtype: string;
    markdown: string;
    content: string;
}

const CHILD_CONTAINER_TYPES = new Set(['d', 'h', 'b', 'l', 'i', 's', 'callout', 'tabs', 'tab']);
const DEFAULT_LIMIT = 30;
const DEFAULT_CONTEXT_LIMIT = 7;

function indentLines(text: string, prefix: string): string {
    if (!prefix) return text;
    return text.split('\n').map((line) => (line.length > 0 ? prefix + line : '')).join('\n');
}

function containerHeaderSummary(type: string, mdSource: string): string {
    if (type !== 'callout' && type !== 'tab') return '';
    const firstLine = splitTrailingBlockIal(mdSource).body.split('\n')[0]?.trim() ?? '';
    return firstLine ? ' — ' + firstLine.slice(0, 80) : '';
}

function blockType(type: string, subtype?: string): string {
    return type + (subtype ? `/${subtype}` : '');
}

function isRangeMode(value: unknown): value is RangeMode {
    return value === 'self' || value === 'children' || value === 'context' || value === 'before' || value === 'after';
}

function normalizeLimit(raw: unknown, fallback: number): number {
    const value = raw === undefined ? fallback : Number(raw);
    if (!Number.isInteger(value) || Object.is(value, -0) || value === 0) {
        throw new Error('--limit must be a nonzero integer. Use a negative value for unlimited reads.');
    }
    return value;
}

function isUnlimited(limit: number): boolean {
    return limit < 0;
}

function displayLimit(limit: number): string {
    return isUnlimited(limit) ? 'unlimited' : String(limit);
}

function renderBlock(block: ContentBlock, showId: boolean): string {
    if (!showId) return block.markdown ?? '';
    return `@@${block.id}@@${block.type}\n${block.markdown ?? ''}`;
}

function trimChildren(children: ContentBlock[], limit: number): { blocks: ContentBlock[]; truncated: boolean } {
    if (isUnlimited(limit)) return { blocks: children, truncated: false };
    return {
        blocks: children.slice(0, limit),
        truncated: children.length > limit
    };
}

// ————— tool —————

export const tool: ToolSchema = {
    id: 'get-block-content',
    summary: 'Read bounded Markdown content around a block, with optional ID annotations',
    description: 'Reads the anchor itself for leaves and its children for documents, headings and containers. Before/after/context use indexed siblings by default. The edit view follows physical siblings and expands nested blocks in document order. The default header reports truncation, warnings and continuation hints.',
    tags: ['read'],    operation: 'read',

    classification: { action: 'read', domain: 'content' },
    guard: { payloadTargets: [{ path: 'id', kind: 'id', access: 'read' }] },
    input: {
        type: 'object',
        required: ['id'],
        additionalProperties: false,
        properties: {
            id: {
                type: 'string',
                description: 'Anchor block or document ID'
            },
            range: {
                type: 'string',
                description: 'self (anchor), children, context (anchor and siblings), before or after (siblings only).'
            },
            limit: {
                type: 'integer',
                description: `Block cap: ${DEFAULT_LIMIT} for children/before/after, ${DEFAULT_CONTEXT_LIMIT} for context. Negative means unlimited; use --limit=-1.`
            },
            cursor: {
                type: 'string',
                pattern: '^\\d{14}-[0-9a-z]{7}$',
                description: 'Resume an edit view within the same anchor and range. Use the cursor from next: or JSON nextCursor. Children/after continue forward; before continues backward.'
            },
            showId: {
                type: 'boolean',
                description: 'Inject @@{blockId}@@{type} markers into the body for edit targeting. Default: false. Do not use annotated body as brute-edit search text.'
            },
            edit: {
                type: 'boolean',
                description: 'Render a physical block-tree edit view with real block IDs, indentation (distinguishing list items from child paragraphs), and edit-capability markers. Implies --showId true. Default: false.'
            },
            format: {
                type: 'string',
                enum: ['md', 'textmark'],
                description: 'Source format for --edit view: md (default readable Markdown) or textmark (for rich inline / tabs inspection).'
            },
            bodyOnly: {
                type: 'boolean',
                description: 'Print only the body Markdown, without the metadata header or BEGIN marker. Default: false.'
            }
        }
    },
    cli: {
        guideline: `For exact source markup, use siyuan-cli api block.getBlockKramdown --id <id> (add --mode textmark for tabs/inline IAL).
Use --edit true to inspect physical block IDs and edit capabilities before editing blocks.`,
        primary: 'id',
        examples: [
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --edit true' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --edit true --format textmark' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --range context --limit 7' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --range before --limit 5' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --range children --limit 30 --showId true' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --range children --limit=-1' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --range children --limit=-1 --bodyOnly true > /tmp/doc.md' }
        ]
    },
    async run(ctx, input) {
        const raw = input as {
            id: string;
            range?: string;
            limit?: number;
            showId?: boolean;
            edit?: boolean;
            cursor?: string;
            format?: 'md' | 'textmark';
            bodyOnly?: boolean;
        };
        const editMode = raw.edit ?? false;
        const editFormat = raw.format ?? 'md';
        if (raw.cursor !== undefined && !editMode) throw new Error('--cursor requires --edit true.');
        if (raw.format && !editMode) throw new Error('--format requires --edit true.');
        if (raw.format !== undefined && raw.format !== 'md' && raw.format !== 'textmark') {
            throw new Error('--format must be "md" or "textmark".');
        }
        const showId = editMode || (raw.showId ?? false);
        const bodyOnly = raw.bodyOnly ?? false;

        const rootRows = await ctx.callEndpoint<RootRow[]>('query.sql', {
            stmt: `SELECT id, parent_id, root_id, box, type, subtype, markdown, content
                FROM blocks
                WHERE id = '${escapeSqliteLiteral(raw.id)}'
                LIMIT 1`
        });

        if (rootRows.length === 0) throw new Error(`Block not found: ${raw.id}`);
        const root = rootRows[0]!;
        const canHaveChildren = CHILD_CONTAINER_TYPES.has(root.type);

        if (raw.range !== undefined && !isRangeMode(raw.range)) {
            throw new Error('--range must be one of: self, children, context, before, after.');
        }

        const range: RangeMode = raw.range ?? (canHaveChildren ? 'children' : 'self');
        const limitFallback = range === 'context' ? DEFAULT_CONTEXT_LIMIT : DEFAULT_LIMIT;
        const limit = range === 'self' ? 1 : normalizeLimit(raw.limit, limitFallback);

        if (editMode) {
            if (raw.cursor !== undefined && (range === 'self' || range === 'context')) {
                throw new Error('--cursor requires --range children, after or before.');
            }
            return await runEditView(ctx, { root, range, limit, cursor: raw.cursor, editFormat, bodyOnly, canHaveChildren });
        }

        const header: string[] = [];
        const warnings: string[] = [];
        let blocks: ContentBlock[] = [];
        let totalAvailable: number | undefined;
        let truncated = false;

        if (range === 'self') {
            blocks = [
                {
                    id: root.id,
                    type: blockType(root.type, root.subtype),
                    markdown: root.markdown ?? '',
                    isAnchor: true
                }
            ];
            if (root.type === 'd') {
                warnings.push('DOC_SELF_TITLE_ONLY: document self content is only the title; use --range children --limit N to read body blocks.');
            }
        } else if (range === 'children') {
            if (!canHaveChildren) {
                throw new Error(`Range "children" is not applicable to leaf block ${root.id} (${blockType(root.type, root.subtype)}).`);
            }

            const children = await ctx.callEndpoint<
                { id: string; type: string; subType?: string; markdown: string }[]
            >('block.getChildBlocks', { id: root.id });
            totalAvailable = children.length;

            const childBlocks: ContentBlock[] = children.map((c) => ({
                id: c.id,
                type: blockType(c.type, c.subType),
                markdown: c.markdown ?? ''
            }));
            const trimmed = trimChildren(childBlocks, limit);
            blocks = trimmed.blocks;
            truncated = trimmed.truncated;

            if (root.type === 'd') {
                warnings.push('DOC_CHILDREN_DEFAULT: document self content is only the title; body blocks start after the BEGIN line.');
            }
        } else {
            const siblings = await getOrderedSiblingIds(ctx, root);
            const anchorIndex = siblings.indexOf(root.id);
            let selectedIds: string[];
            if (range === 'context') {
                const beforeCount = Math.floor((limit - 1) / 2);
                const start = isUnlimited(limit) ? 0 : Math.max(0, anchorIndex - beforeCount);
                const end = isUnlimited(limit) ? siblings.length : Math.min(siblings.length, anchorIndex + limit - beforeCount);
                selectedIds = siblings.slice(start, end);
                truncated = start > 0 || end < siblings.length;
            } else if (range === 'before') {
                const start = isUnlimited(limit) ? 0 : Math.max(0, anchorIndex - limit);
                selectedIds = siblings.slice(start, anchorIndex);
                truncated = start > 0;
            } else {
                const end = isUnlimited(limit) ? siblings.length : Math.min(siblings.length, anchorIndex + 1 + limit);
                selectedIds = siblings.slice(anchorIndex + 1, end);
                truncated = end < siblings.length;
            }

            // Fetch only the selected body, then restore tree order after SQL.
            const neighborIds = selectedIds.filter(id => id !== root.id);
            const rows = neighborIds.length ? await ctx.callEndpoint<Pick<RootRow, 'id' | 'type' | 'subtype' | 'markdown'>[]>('query.sql', {
                stmt: `SELECT id, type, subtype, markdown FROM blocks
                    WHERE id IN (${neighborIds.map(id => `'${escapeSqliteLiteral(id)}'`).join(',')})
                    LIMIT ${neighborIds.length}`
            }) : [];
            const byId = new Map(rows.map(row => [row.id, row]));
            byId.set(root.id, root);
            blocks = selectedIds.map(id => {
                const row = byId.get(id);
                if (!row) throw new Error(`Block ${id} is no longer available in the index or visible to this request. Re-read the anchor before continuing.`);
                return {
                    id: row.id,
                    type: blockType(row.type, row.subtype),
                    markdown: row.markdown ?? '',
                    isAnchor: id === root.id
                };
            });
        }

        const bodyLabel = showId ? 'ANNOTATED BLOCK CONTENT' : 'BLOCK CONTENT';
        if (showId) {
            warnings.push('SHOW_ID_ANNOTATED_BODY: @@id@@ markers are injected by siyuan-cli and are not source text; do not use annotated body as brute-edit search text.');
        }

        header.push('[siyuan-cli:get-block-content]');
        header.push(`anchor: ${root.id}`);
        header.push(`type: ${blockType(root.type, root.subtype)}`);
        header.push(`parent: ${root.parent_id || ''}`);
        header.push(`root: ${root.root_id}`);
        header.push(`range: ${range}`);
        header.push(`limit: ${displayLimit(limit)}`);
        header.push(`returned: ${blocks.length}`);
        if (totalAvailable !== undefined) header.push(`available: ${totalAvailable}`);
        header.push(`truncated: ${truncated}`);
        header.push(`showId: ${showId}`);
        header.push(`body: ${showId ? 'annotated markdown with injected id markers' : 'raw markdown without injected id markers'}`);
        if (warnings.length > 0) {
            for (const warning of warnings) header.push(`warning: ${warning}`);
        }
        if (truncated && blocks.length > 0) {
            if (range === 'before') {
                const firstId = blocks[0]!.id;
                header.push(`next: siyuan-cli tool get-block-content ${firstId} --range before --limit ${displayLimit(limit)}${showId ? ' --showId true' : ''}`);
            } else if (range === 'children' || range === 'after') {
                const lastId = blocks[blocks.length - 1]!.id;
                header.push(`next: siyuan-cli tool get-block-content ${lastId} --range after --limit ${displayLimit(limit)}${showId ? ' --showId true' : ''}`);
            } else if (range === 'context') {
                header.push(`hint: context truncated; increase --limit if more neighboring blocks are needed.`);
            }
        }
        header.push(`--- BEGIN ${bodyLabel} ---`);

        const rendered = blocks.map((b) => renderBlock(b, showId)).join('\n\n');
        const content = bodyOnly ? rendered : `${header.join('\n')}\n${rendered}`;

        return {
            content,
            details: {
                id: root.id,
                blockType: root.type,
                range,
                limit,
                unlimited: isUnlimited(limit),
                returned: blocks.length,
                truncated,
                showId,
                bodyOnly,
                warnings,
                blocks: blocks.map((b) => ({ id: b.id, type: b.type, isAnchor: b.isAnchor ?? false }))
            }
        };
    }
};

async function runEditView(
    ctx: Parameters<ToolSchema['run']>[0],
    opts: {
        root: RootRow;
        range: RangeMode;
        limit: number;
        cursor?: string;
        editFormat: 'md' | 'textmark';
        bodyOnly: boolean;
        canHaveChildren: boolean;
    }
) {
    const { root, range, limit, editFormat, bodyOnly, canHaveChildren } = opts;
    if (range === 'children' && !canHaveChildren) {
        throw new Error(`Range "children" is not applicable to leaf block ${root.id} (${blockType(root.type, root.subtype)}).`);
    }

    const { treeInfos, childrenByParent } = await readEditTree(ctx, root.root_id);
    const anchor = treeInfos[root.id];
    if (!anchor) throw new Error(`Block ${root.id} no longer belongs to document ${root.root_id}.`);

    const entries: Array<{ id: string; depth: number; isAnchor?: boolean }> = [];
    const visited = new Set<string>();
    const appendPhysicalSubtree = (blockId: string, depth: number, isAnchor = false) => {
        if (visited.has(blockId)) return;
        visited.add(blockId);
        entries.push({ id: blockId, depth, isAnchor });
        const children = childrenByParent.get(blockId) ?? [];
        for (const childId of children) {
            appendPhysicalSubtree(childId, depth + 1, false);
        }
    };

    if (range === 'self') {
        entries.push({ id: root.id, depth: 0, isAnchor: true });
    } else if (range === 'children') {
        if (root.type === 'h') {
            // Headings are flat siblings in the AST; getChildBlocks returns the heading's
            // logical section, and we expand each top-level section member physically once.
            const sectionChildren = await ctx.callEndpoint<
                Array<{ id: string; type: string; subType?: string; markdown: string }>
            >('block.getChildBlocks', { id: root.id });
            for (const child of sectionChildren) {
                appendPhysicalSubtree(child.id, 0, false);
            }
        } else {
            const directChildren = childrenByParent.get(root.id) ?? [];
            for (const childId of directChildren) {
                appendPhysicalSubtree(childId, 0, false);
            }
        }
    } else {
        const siblings = anchor.parentID ? childrenByParent.get(anchor.parentID)! : [root.id];
        // Expand first so a large neighboring subtree cannot push the anchor out of the view.
        for (const id of siblings) {
            if (range === 'after' && id === root.id) {
                entries.push({ id, depth: 0, isAnchor: true });
            } else {
                appendPhysicalSubtree(id, 0, id === root.id);
            }
        }
    }

    const at = entries.findIndex(e => e.isAnchor);
    // The cursor is a boundary in this flattened range, not a new sibling anchor.
    // In particular, a page can end between a list item and its own paragraph.
    let available = range === 'before' ? entries.slice(0, at)
        : range === 'after' ? entries.slice(at + 1) : entries;
    if (opts.cursor !== undefined) {
        const boundary = available.findIndex(entry => entry.id === opts.cursor);
        if (boundary < 0) {
            throw new Error(`Cursor ${opts.cursor} is not in the current ${range} range. Restart the edit view without --cursor.`);
        }
        available = range === 'before' ? available.slice(0, boundary) : available.slice(boundary + 1);
    }

    const totalAvailable = available.length;
    const truncated = !isUnlimited(limit) && totalAvailable > limit;
    let start = 0;
    if (truncated && range === 'before') start = totalAvailable - limit;
    if (truncated && range === 'context') {
        start = Math.max(0, Math.min(totalAvailable - limit, at - Math.floor((limit - 1) / 2)));
    }
    const selected = truncated ? available.slice(start, start + limit) : available;
    const nextCursor = truncated && range !== 'context'
        ? selected[range === 'before' ? 0 : selected.length - 1]!.id
        : undefined;
    const { textmark: textmarkMap, md: mdMap, attrs: attrsMap } = await fetchBlockContentsStrict(
        ctx, root.root_id, selected.map(e => e.id), editFormat === 'md'
    );

    const renderedParts: string[] = [];
    const blockDetails: Array<{
        id: string;
        type: string;
        parentId: string;
        depth: number;
        body: string;
        editMode: 'md' | 'textmark' | 'unsupported';
        isContainer: boolean;
        isAnchor: boolean;
        reason?: string;
    }> = [];

    for (const entry of selected) {
        const info = treeInfos[entry.id];
        const normType = normalizeBlockType(info?.type);
        const attrs = attrsMap[entry.id]!;
        const tmKramdown = entry.id === root.root_id ? '' : textmarkMap[entry.id]!;
        const cap = classifyBlockEditCapability({
            type: normType,
            attrs,
            textmarkKramdown: tmKramdown
        });
        const indent = '  '.repeat(entry.depth);
        const tag =
            cap.mode === 'textmark'
                ? ' [textmark-required]'
                : cap.mode === 'unsupported'
                  ? ` [anchor-only: ${cap.reason}]`
                  : '';

        const sourceKramdown = editFormat === 'textmark' ? tmKramdown : mdMap[entry.id]!;
        const summarize = cap.isContainer && (range !== 'self' || normType === 'd');
        const body = normType === 'd' ? root.content
            : summarize ? containerHeaderSummary(cap.type, sourceKramdown)
            : splitTrailingBlockIal(sourceKramdown).body;
        if (summarize) {
            renderedParts.push(`${indent}@@${entry.id}@@${cap.type}${tag}${normType === 'd' ? ' — ' : ''}${body}`);
        } else {
            const headerLine = `${indent}@@${entry.id}@@${cap.type}${tag}`;
            renderedParts.push(body ? `${headerLine}\n${indentLines(body, indent)}` : headerLine);
        }

        blockDetails.push({
            id: entry.id,
            type: cap.type,
            parentId: info?.parentID ?? '',
            depth: entry.depth,
            body,
            editMode: cap.mode,
            isContainer: cap.isContainer,
            isAnchor: entry.isAnchor ?? false,
            ...(cap.reason ? { reason: cap.reason } : {})
        });
    }

    const warnings = [
        'SHOW_ID_ANNOTATED_BODY: @@id@@ markers are injected by siyuan-cli and are not source text; do not use annotated body as brute-edit search text.',
        'EDIT_VIEW_NOT_LOSSLESS: reading Markdown/edit view is for inspection and targeting, not a lossless backup.'
    ];
    if (root.type === 'd' && range === 'self') {
        warnings.push('DOC_SELF_TITLE_ONLY: document self content is only the title; use --range children --limit N to read body blocks.');
    }

    const header: string[] = [
        '[siyuan-cli:get-block-content]',
        `anchor: ${root.id}`,
        `type: ${blockType(root.type, root.subtype)}`,
        `parent: ${anchor.parentID ?? ''}`,
        `root: ${root.root_id}`,
        `range: ${range}`,
        `limit: ${displayLimit(limit)}`,
        `returned: ${selected.length}`,
        `available: ${totalAvailable}`,
        `truncated: ${truncated}`,
        `showId: true`,
        `edit: true`,
        `format: ${editFormat}`,
        `body: physical block-tree edit view with real IDs and capability markers`,
        ...warnings.map((w) => `warning: ${w}`),
        ...(nextCursor
            ? [`next: siyuan-cli tool get-block-content ${root.id} --range ${range} --limit ${limit} --edit true --cursor ${nextCursor}${editFormat === 'textmark' ? ' --format textmark' : ''}`]
            : []),
        ...(editFormat === 'md' && blockDetails.some((b) => b.editMode === 'textmark')
            ? ['hint: blocks tagged [textmark-required] are matched and edited against textmark source; inspect a target with --edit true --format textmark.']
            : []),
        ...(truncated && range === 'context' ? ['hint: context truncated; increase --limit if more neighboring blocks are needed.'] : []),
        '--- BEGIN ANNOTATED BLOCK CONTENT ---'
    ];

    const rendered = renderedParts.join('\n\n');
    const content = bodyOnly ? rendered : `${header.join('\n')}\n${rendered}`;

    return {
        content,
        details: {
            id: root.id,
            blockType: root.type,
            range,
            limit,
            unlimited: isUnlimited(limit),
            returned: selected.length,
            truncated,
            ...(nextCursor ? { nextCursor } : {}),
            showId: true,
            edit: true,
            format: editFormat,
            bodyOnly,
            warnings,
            blocks: blockDetails
        }
    };
}
