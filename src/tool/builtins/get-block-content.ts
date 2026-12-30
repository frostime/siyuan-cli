import type { ToolSchema } from '@/shared/schema.js';
import { escapeSqliteLiteral } from '@/shared/sql.js';
import { getOrderedSiblingIds } from '@/shared/block-order.js';
import {
    classifyBlockEditCapability,
    normalizeBlockType,
    resolveBlockSource,
    type EditViewRequestedFormat
} from '@/shared/block-safety.js';
import { readEditTree, fetchBlockContentsStrict } from '../edit-tree.js';
import {
    collectMissingAncestors,
    extractContainerMarker,
    fetchVisibleInboundRefTargets,
    formatAncestorsLine,
    hasOwnCustomAttr,
    renderEditBlockCompact,
    type EditViewBlockRecord
} from '../edit-view.js';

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
    summary: 'Read bounded Markdown content around a block, or inspect editable block IDs and source',
    description: 'Reads the anchor itself for leaves and its children for documents, headings and containers (use --range self to read a heading or container itself). Default output is compact reading Markdown. With --edit true, renders the physical block tree with real IDs, per-block auto editable source (matching tool patch @@ text), container markers, and advisory ref/custom-attr hints.',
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
                description: 'self (anchor; required for a heading or container itself), children, context (anchor and siblings), before or after (siblings only).'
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
                description: 'Inject @@{blockId}@@{type} markers in non-edit reading view for citations. Default: false. Never write annotated output back.'
            },
            edit: {
                type: 'boolean',
                description: 'Render the physical block-tree edit view with [type ID] indented headers, unindented verbatim leaf source (auto md/textmark per block), container markers, and advisory ref/custom-attr flags. Default: false.'
            },
            format: {
                type: 'string',
                enum: ['md', 'textmark'],
                description: 'Override --edit auto per-block source selection to force md or textmark for the whole view. Omit for default auto mode.'
            },
            bodyOnly: {
                type: 'boolean',
                description: 'Omit only the metadata header; does not remove --showId or --edit markers or prove output is unfiltered. Default: false.'
            }
        }
    },
    cli: {
        guideline: `Use --edit true for block IDs and editable source. Only block headers are indented; multiline leaf bodies start verbatim on the next line.
For a list, edit the paragraph (p) and insert a sibling after the item (i). Default --edit true auto-selects md or textmark per block to match tool patch @@ text.
For exact programmatic fields (blocks[].body, blocks[].format, ancestors, nextCursor), add --print json.
Full guide: siyuan-cli skill read recipes/read-content.md`,
        primary: 'id',
        examples: [
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --edit true' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --range self --edit true --print json' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --range context --limit 7' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --range before --limit 5' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --range children --limit 30 --showId true' },
            { command: 'siyuan-cli tool get-block-content 20241016135347-zlrn2cz --range children --limit=-1' }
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
        const requestedFormat: EditViewRequestedFormat = raw.format ?? 'auto';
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
            return await runEditView(ctx, {
                root,
                range,
                limit,
                cursor: raw.cursor,
                requestedFormat,
                explicitFormat: raw.format,
                bodyOnly,
                canHaveChildren
            });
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
        requestedFormat: EditViewRequestedFormat;
        explicitFormat?: 'md' | 'textmark';
        bodyOnly: boolean;
        canHaveChildren: boolean;
    }
) {
    const { root, range, limit, requestedFormat, explicitFormat, bodyOnly, canHaveChildren } = opts;
    if (range === 'children' && !canHaveChildren) {
        throw new Error(`Range "children" is not applicable to leaf block ${root.id} (${blockType(root.type, root.subtype)}).`);
    }

    const tree = await readEditTree(ctx, root.root_id);
    const { treeInfos, childrenByParent } = tree;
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

    const needMd = requestedFormat !== 'textmark';
    const selectedIds = selected.map((e) => e.id);
    const { textmark: textmarkMap, md: mdMap, attrs: attrsMap } = await fetchBlockContentsStrict(
        ctx,
        root.root_id,
        selectedIds,
        needMd
    );

    // I6: bounded, permission-filtered, graceful-degrading visible inbound-ref hints
    const { refTargetIds, degradedReason: refDegradedReason } = await fetchVisibleInboundRefTargets(
        ctx,
        selectedIds.filter((id) => id !== root.root_id)
    );

    // Missing physical ancestors when pagination starts mid-container
    const firstSelected = selected[0];
    const stopAtId = range === 'children' ? root.id : (anchor.parentID ?? root.root_id);
    const missingAncestors = firstSelected
        ? collectMissingAncestors(tree, stopAtId, firstSelected.id, firstSelected.depth)
        : [];
    if (missingAncestors.length > 0) {
        const nearest = missingAncestors[missingAncestors.length - 1]!;
        try {
            const needTm = nearest.type === 'tabs' || nearest.type === 'tab';
            const kram = await ctx.callEndpoint<Record<string, string>>('block.getBlockKramdowns', {
                ids: [nearest.id],
                mode: needTm ? 'textmark' : 'md'
            });
            const rawKram = kram?.[nearest.id];
            if (typeof rawKram === 'string') {
                const marker = extractContainerMarker({
                    type: nearest.type,
                    ...(needTm ? { textmarkKramdown: rawKram } : { mdKramdown: rawKram })
                });
                if (marker) nearest.marker = marker;
            }
        } catch {
            // Best-effort ancestor marker: never block the page on ancestor read restrictions
        }
    }

    const records: EditViewBlockRecord[] = [];
    for (const entry of selected) {
        const info = treeInfos[entry.id];
        const normType = normalizeBlockType(info?.type);
        const attrs = attrsMap[entry.id]!;
        const tmKramdown = entry.id === root.root_id ? '' : textmarkMap[entry.id]!;
        const mdKramdown = entry.id === root.root_id ? '' : mdMap[entry.id];
        const cap = classifyBlockEditCapability({
            type: normType,
            attrs,
            textmarkKramdown: tmKramdown
        });

        const isDoc = normType === 'd';
        const isContainerSummary = cap.isContainer && (range !== 'self' || isDoc);
        const isUnsupported = cap.mode === 'unsupported' && !isDoc;
        const isSummary = isDoc || isContainerSummary || isUnsupported;

        let body = '';
        let format: 'md' | 'textmark' | null = null;

        if (isDoc) {
            body = root.content;
        } else if (isUnsupported) {
            body = '';
        } else if (isContainerSummary) {
            const firstChildId = childrenByParent.get(entry.id)?.[0];
            const firstChildMd = firstChildId ? mdMap[firstChildId] : undefined;
            const firstChildTm = firstChildId ? textmarkMap[firstChildId] : undefined;
            const firstChildBody =
                typeof firstChildMd === 'string'
                    ? resolveBlockSource({ capMode: 'md', requestedFormat: 'md', mdKramdown: firstChildMd }).body
                    : typeof firstChildTm === 'string'
                      ? resolveBlockSource({ capMode: 'textmark', requestedFormat: 'textmark', textmarkKramdown: firstChildTm }).body
                      : undefined;
            body = extractContainerMarker({
                type: cap.type,
                mdKramdown,
                textmarkKramdown: tmKramdown,
                firstChildBody
            });
        } else {
            const resolved = resolveBlockSource({
                capMode: cap.mode,
                requestedFormat,
                mdKramdown,
                textmarkKramdown: tmKramdown
            });
            body = resolved.body;
            format = resolved.format;
        }

        const hasRef = refTargetIds.has(entry.id);
        const hasCustom = hasOwnCustomAttr(attrs);

        records.push({
            id: entry.id,
            type: cap.type,
            parentId: info?.parentID ?? '',
            depth: entry.depth,
            body,
            format,
            editMode: cap.mode,
            isContainer: cap.isContainer,
            isAnchor: entry.isAnchor ?? false,
            isSummary,
            ...(hasRef ? { ref: true } : {}),
            ...(hasCustom ? { customAttr: true } : {}),
            ...(cap.reason ? { reason: cap.reason } : {})
        });
    }

    const rendered = records.map(renderEditBlockCompact).join('\n');

    const warnings = [
        'EDIT_VIEW_NOT_LOSSLESS: reading Markdown/edit view is for inspection and targeting, not a lossless backup.'
    ];
    if (root.type === 'd' && range === 'self') {
        warnings.push('DOC_SELF_TITLE_ONLY: document self content is only the title; use --range children --limit N to read body blocks.');
    }
    if (refDegradedReason) {
        warnings.push(`REF_HINTS_DEGRADED: ${refDegradedReason}`);
    }

    const formatArg = explicitFormat ? ` --format ${explicitFormat}` : '';
    const rootLabel = root.type === 'd' ? 'doc' : blockType(root.type, root.subtype);
    const header: string[] = [
        `${rootLabel} ${root.id} | ${range} ${selected.length}/${totalAvailable}${truncated ? ' (truncated)' : ''}${explicitFormat ? ` | format=${explicitFormat}` : ''}`,
        ...(missingAncestors.length > 0 ? [formatAncestorsLine(missingAncestors)] : []),
        ...(nextCursor
            ? [`next: siyuan-cli tool get-block-content ${root.id} --range ${range} --limit ${limit} --edit true --cursor ${nextCursor}${formatArg}`]
            : []),
        ...(explicitFormat === 'md' && records.some((b) => b.editMode === 'textmark')
            ? ['hint: blocks tagged textmark are matched against textmark source by default; omit --format md to view editable source directly.']
            : []),
        ...(truncated && range === 'context' ? ['hint: context truncated; increase --limit if more neighboring blocks are needed.'] : []),
        ...(root.type === 'd' && range === 'self' ? ['warning: DOC_SELF_TITLE_ONLY — use --range children to read body blocks.'] : []),
        ...(refDegradedReason ? [`note: ${refDegradedReason}`] : [])
    ];

    const content = bodyOnly ? rendered : `${header.join('\n')}\n${rendered}`;

    const blockDetails = records.map(({ isSummary: _ignored, ...rest }) => rest);

    return {
        content,
        details: {
            id: root.id,
            blockType: root.type,
            range,
            limit,
            unlimited: isUnlimited(limit),
            returned: selected.length,
            available: totalAvailable,
            truncated,
            ...(nextCursor ? { nextCursor } : {}),
            ...(missingAncestors.length > 0 ? { ancestors: missingAncestors } : {}),
            showId: true,
            edit: true,
            format: requestedFormat,
            bodyOnly,
            warnings,
            blocks: blockDetails
        }
    };
}
