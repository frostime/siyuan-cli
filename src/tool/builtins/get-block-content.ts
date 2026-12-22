import type { ToolSchema } from '@/shared/schema.js';
import { escapeSqliteLiteral } from '@/shared/sql.js';
import { getOrderedSiblingIds } from '@/shared/block-order.js';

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

const CHILD_CONTAINER_TYPES = new Set(['d', 'h', 'b', 'l', 'i', 's']);
const DEFAULT_LIMIT = 30;
const DEFAULT_CONTEXT_LIMIT = 7;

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
    description: 'Reads the anchor itself for leaves and its children for documents, headings and containers. Before/after/context stay within the indexed parent group (including heading sections) and follow document order. The default header reports truncation, warnings and continuation hints.',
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
            showId: {
                type: 'boolean',
                description: 'Inject @@{blockId}@@{type} markers into the body for edit targeting. Default: false. Do not use annotated body as brute-edit search text.'
            },
            bodyOnly: {
                type: 'boolean',
                description: 'Print only the body Markdown, without the metadata header or BEGIN marker. Default: false.'
            }
        }
    },
    cli: {
        guideline: `For exact source markup, use siyuan-cli api block.getBlockKramdown --id <id>.
For a local edit, use the annotated block ID with tool update-block, not the document ID.`,
        primary: 'id',
        examples: [
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --range context --limit 7' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --range before --limit 5' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --range children --limit 30 --showId true' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --range children --limit=-1' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --range children --limit=-1 --bodyOnly true > /tmp/doc.md' }
        ]
    },
    async run(ctx, input) {
        const raw = input as { id: string; range?: string; limit?: number; showId?: boolean; bodyOnly?: boolean };
        const showId = raw.showId ?? false;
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
