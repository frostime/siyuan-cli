import type { ToolSchema } from '@/shared/schema.js';
import { escapeSqliteLiteral } from '@/shared/sql.js';
import {
    classifyBlockEditCapability,
    normalizeBlockType,
    parseIalAttrKeys
} from '@/shared/block-safety.js';
import {
    blockTypeLabel,
    buildOutgoingRefsSql,
    OUTGOING_REF_DISPLAY_LIMIT,
    previewText,
    REF_TEXT_PREVIEW_LIMIT,
    SOURCE_PREVIEW_LIMIT,
    type OutgoingRefRow
} from '@/shared/refs.js';

// ————— types —————

interface BreadcrumbItem {
    id: string;
    name: string;
    type: string;
    subType: string;
}

interface HeaderNode {
    blockId: string;
    content: string;
    level: number;
    children: HeaderNode[];
}

interface BlockRow {
    id: string;
    box: string;
    path: string;
    hpath: string;
    root_id: string;
    parent_id: string;
    type: string;
    subtype: string;
    content: string;
    markdown: string;
    ial?: string;
    created: string;
    updated: string;
}

interface FormatSummaryBucket {
    kind: string;
    count: number;
    truncated?: boolean;
    blockIds: string[];
}

interface ChildBlockRow {
    id: string;
    type: string;
    subType?: string;
    content?: string;
    markdown?: string;
}

interface OutlineNode {
    id: string;
    name?: string;
    content?: string;
    subType?: string;
    blocks?: OutlineNode[];
    children?: OutlineNode[];
}

// ————— helpers —————

/** Block types that can contain child blocks in SiYuan. */
const CONTAINER_TYPES = new Set(['d', 'b', 'l', 'i', 's', 'callout', 'tabs', 'tab']);
const DOC_SUMMARY_QUERY_CAP = 2000;
const DOC_SUMMARY_SAMPLE_IDS = 5;

const SPECIAL_STRUCTURE_LABELS: Readonly<Record<string, string>> = {
    t: 'table',
    s: 'superblock'
};

function labelSpecialStructureType(rawType: string): string {
    return SPECIAL_STRUCTURE_LABELS[rawType] ?? rawType;
}

function buildBuckets(
    map: Map<string, Set<string>>,
    orderMap: Map<string, number> | undefined,
    truncated: boolean
): FormatSummaryBucket[] {
    const out: FormatSummaryBucket[] = [];
    for (const [kind, idSet] of map.entries()) {
        if (idSet.size === 0) continue;
        const ids = [...idSet];
        if (orderMap && orderMap.size > 0) {
            ids.sort(
                (a, b) =>
                    (orderMap.get(a) ?? Number.MAX_SAFE_INTEGER) -
                    (orderMap.get(b) ?? Number.MAX_SAFE_INTEGER)
            );
        }
        out.push({
            kind,
            count: ids.length,
            ...(truncated ? { truncated: true } : {}),
            blockIds: ids.slice(0, DOC_SUMMARY_SAMPLE_IDS)
        });
    }
    return out;
}

function formatSummarySection(title: string, buckets: FormatSummaryBucket[]): string[] {
    if (buckets.length === 0) return [];
    const lines = [`  ${title}:`];
    for (const b of buckets) {
        const countStr = b.truncated ? `${b.count}+` : String(b.count);
        const remaining = b.count - b.blockIds.length;
        const more = remaining > 0 ? ` (+${remaining} more)` : b.truncated ? ' (+more)' : '';
        lines.push(`    ${b.kind} (${countStr}): ${b.blockIds.join(', ')}${more}`);
    }
    return lines;
}

function parseHeadingLevel(subtype: string | undefined): number | null {
    if (!subtype) return null;
    const m = /^h([1-6])$/i.exec(subtype.trim());
    if (!m) return null;
    return Number(m[1]);
}

function decodeHtmlEntities(input: string): string {
    return input
        .replace(/&nbsp;/g, ' ')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&');
}

/** Outline heading text is kernel-rendered HTML; convert it to plain text for the CLI TOC. */
function outlineText(input: string): string {
    return decodeHtmlEntities(input.replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, ''))
        .replace(/[\u200b\u2060]/g, '');
}

/**
 * Build a heading TOC from a flat header list (ordered by row position).
 * Uses a stack to maintain parent tracking.
 */
function buildTocFromFlatHeaders(headers: { id: string; content: string; subtype: string }[]): HeaderNode[] {
    const root: HeaderNode[] = [];
    const stack: { node: HeaderNode; level: number }[] = [];

    for (const h of headers) {
        const level = parseHeadingLevel(h.subtype);
        if (!level) continue;

        const node: HeaderNode = {
            blockId: h.id,
            content: decodeHtmlEntities(h.content ?? ''),
            level,
            children: []
        };

        while (stack.length > 0 && stack[stack.length - 1]!.level >= level) {
            stack.pop();
        }
        if (stack.length === 0) {
            root.push(node);
        } else {
            stack[stack.length - 1]!.node.children.push(node);
        }
        stack.push({ node, level });
    }

    return root;
}

function buildTocFromOutline(nodes: OutlineNode[]): HeaderNode[] {
    const visit = (node: OutlineNode): HeaderNode | null => {
        const level = parseHeadingLevel(node.subType);
        if (!level) return null;

        const content = outlineText(node.content ?? node.name ?? '');
        const children: HeaderNode[] = [];
        // Top-level paths use blocks; nested headings use children.
        for (const child of node.blocks ?? node.children ?? []) {
            const childNode = visit(child);
            if (childNode) children.push(childNode);
        }

        return {
            blockId: node.id,
            content,
            level,
            children
        };
    };

    const out: HeaderNode[] = [];
    for (const node of nodes) {
        const heading = visit(node);
        if (heading) out.push(heading);
    }
    return out;
}

function formatToc(nodes: HeaderNode[], indent = 0): string {
    const lines: string[] = [];
    for (const n of nodes) {
        lines.push(`${'  '.repeat(indent)}- [${n.blockId}] ${'#'.repeat(n.level)} ${n.content}`);
        if (n.children.length > 0) lines.push(formatToc(n.children, indent + 1));
    }
    return lines.join('\n');
}

function formatBreadcrumb(items: BreadcrumbItem[]): string {
    return items.map((b) => `[${b.id}][${b.type}${b.subType ? '/' + b.subType : ''}] ${b.name}`).join(' > ');
}

function formatSafetyLine(s: Record<string, unknown>): string {
    const parts: string[] = [];

    // backlinks
    const bl = s['backlinkCount'] as number | undefined;
    if (bl !== undefined && bl >= 0) parts.push(`backlinks=${bl}`);
    else if (bl === -1) parts.push('backlinks=?');

    // own custom attrs
    const ownAttrs = s['ownCustomAttrs'] as string[] | undefined;
    if (ownAttrs && ownAttrs.length > 0) {
        parts.push(`custom=self(${ownAttrs.join(',')})`);
    }

    // av binding
    const avBindings = s['avBindings'] as Array<{ avID: string; avName: string }> | undefined;
    if (avBindings && avBindings.length > 0) {
        const names = avBindings.map((a) => a.avName || a.avID).join(', ');
        parts.push(`av=${avBindings.length}(${names})`);
    }

    // in-doc custom attrs
    const inDocCustom = s['inDocCustomAttrCount'] as number | undefined;
    if (inDocCustom !== undefined && inDocCustom > 0) {
        parts.push(`children-custom=${inDocCustom}`);
    }

    // in-doc external refs
    const inDocRefs = s['inDocExtRefCount'] as number | undefined;
    if (inDocRefs !== undefined && inDocRefs > 0) {
        parts.push(`children-ext-refs=${inDocRefs}`);
    }

    if (parts.length === 0) return '';
    return `  safety: ${parts.join(' · ')}`;
}

function sumLengths(values: Array<string | undefined>): number {
    return values.reduce((acc, value) => acc + (value?.length ?? 0), 0);
}

function formatOutgoingRefs(rows: OutgoingRefRow[]): string[] {
    const targets = new Set(rows.map((row) => row.targetBlockId));
    const shown = Math.min(rows.length, OUTGOING_REF_DISPLAY_LIMIT);
    const lines = [`  outgoing refs: refs=${rows.length} targets=${targets.size} shown=${shown}`];
    for (const row of rows.slice(0, OUTGOING_REF_DISPLAY_LIMIT)) {
        const fromPreview = previewText(row.sourceContent || row.sourceMarkdown, SOURCE_PREVIEW_LIMIT);
        const toPreview = previewText(row.refText || row.markdown, REF_TEXT_PREVIEW_LIMIT);
        lines.push(
            `    - FROM ${row.sourceBlockId} [${blockTypeLabel(row.sourceType, row.sourceSubtype)}] "${fromPreview}" -> TO ${row.targetBlockId} "${toPreview}"`
        );
    }
    return lines;
}

// ————— tool —————

export const tool: ToolSchema = {
    id: 'get-block-info',
    summary: 'Get metadata for blocks; includes format hints, special structures, TOC, and refs',
    tags: ['read'],
    operation: 'read',

    classification: { action: 'read', domain: 'content' },
    input: {
        type: 'object',
        required: ['id'],
        additionalProperties: false,
        properties: {
            id: {
                type: 'string',
                description:
                    'One or more block/document IDs, comma-separated (e.g. "20241016135347-zlrn2cz" or "id1,id2")'
            }
        }
    },
    cli: {
        primary: 'id',
        examples: [
            { command: 'siyuan-cli tool get-block-info 20241016135347-zlrn2cz' },
            { command: 'siyuan-cli tool get-block-info --id "id1,id2"' }
        ]
    },
    async run(ctx, input) {
        const { id } = input as { id: string };

        const idList = id
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
        if (idList.length === 0) throw new Error('id is required.');

        const escaped = idList.map((id) => `'${escapeSqliteLiteral(id)}'`).join(', ');
        const rows = await ctx.callEndpoint<BlockRow[]>('query.sql', {
            stmt: `SELECT id, box, path, hpath, root_id, parent_id, type, subtype, content, markdown, ial, created, updated
  FROM blocks WHERE id IN (${escaped}) LIMIT ${idList.length}`
        });

        const rowMap = new Map(rows.map((r) => [r.id, r]));

        // Best-effort live TextMark batch fetch for non-document blocks to compute advisory format hints.
        const nonDocIds = idList.filter((bid) => {
            const r = rowMap.get(bid);
            return Boolean(r && r.type !== 'd');
        });
        let liveTextmarkMap: Record<string, string> | undefined;
        if (nonDocIds.length > 0) {
            try {
                liveTextmarkMap = await ctx.callEndpoint<Record<string, string>>(
                    'block.getBlockKramdowns',
                    { ids: nonDocIds, mode: 'textmark' }
                );
            } catch {
                // Advisory format hint is best-effort
            }
        }

        const results: Record<string, unknown>[] = [];

        for (const id of idList) {
            const row = rowMap.get(id);
            if (!row) {
                results.push({ id, found: false });
                continue;
            }

            const entry: Record<string, unknown> = {
                id: row.id,
                found: true,
                type: row.type,
                subtype: row.subtype || undefined,
                box: row.box,
                hpath: row.hpath,
                root_id: row.root_id,
                parent_id: row.parent_id || undefined,
                created: row.created,
                updated: row.updated,
                contentLength: row.content?.length ?? 0,
                markdownLength: row.markdown?.length ?? 0
            };

            // Breadcrumb (skip for document blocks — they are their own root)
            if (row.type !== 'd') {
                try {
                    const crumbs = await ctx.callEndpoint<BreadcrumbItem[]>(
                        'block.getBlockBreadcrumb',
                        { id: row.id }
                    );
                    if (crumbs?.length) entry.breadcrumb = crumbs;
                } catch {
                    // breadcrumb is best-effort
                }
            }

            let childBlocks: ChildBlockRow[] | undefined;

            // Child count for container blocks
            if (CONTAINER_TYPES.has(row.type)) {
                try {
                    childBlocks = await ctx.callEndpoint<ChildBlockRow[]>('block.getChildBlocks', {
                        id: row.id
                    });
                    entry.childBlockCount = childBlocks.length;
                } catch {
                    entry.childBlockCount = 0;
                    childBlocks = [];
                }
            }

            // ————— Safety signals (backlinks, custom attrs, av binding) —————
            const safety: Record<string, unknown> = {};

            // 1. Backlinks
            try {
                const blRows = await ctx.callEndpoint<Array<{ cnt: number }>>('query.sql', {
                    stmt: `SELECT COUNT(*) AS cnt FROM refs WHERE def_block_id = '${escapeSqliteLiteral(row.id)}'`
                });
                safety.backlinkCount = blRows[0]?.cnt ?? 0;
            } catch {
                safety.backlinkCount = -1;
            }

            // 2. Custom attrs (own, block-level only — excludes inline span attrs where type='s')
            try {
                const attrRows = await ctx.callEndpoint<Array<{ name: string; value: string }>>('query.sql', {
                    stmt: `SELECT name, value FROM attributes WHERE block_id = '${escapeSqliteLiteral(row.id)}' AND type = 'b' AND name LIKE 'custom-%'`
                });
                if (attrRows.length > 0) safety.ownCustomAttrs = attrRows.map((r) => r.name);
            } catch {
                // best-effort
            }

            // 2b. Single-block advisory content format hint (live read; NOT a write permission)
            if (row.type !== 'd') {
                const tmRaw = liveTextmarkMap?.[row.id];
                const normType = normalizeBlockType(row.type);
                const structuralOnly =
                    normType === 'tabs' ||
                    normType === 'tab' ||
                    normType === 't' ||
                    normType === 'tb' ||
                    normType === 'av' ||
                    normType === 'mindmap' ||
                    normType === 'mindmap_item' ||
                    normType === 'custom' ||
                    normType === 'html' ||
                    normType === 'query_embed' ||
                    normType === 'audio' ||
                    normType === 'video' ||
                    normType === 'iframe' ||
                    normType === 'widget';
                if (typeof tmRaw === 'string' || structuralOnly) {
                    const cap = classifyBlockEditCapability({
                        type: row.type,
                        ial: row.ial,
                        ...(typeof tmRaw === 'string' ? { textmarkKramdown: tmRaw } : {})
                    });
                    entry.contentFormat = cap.mode === 'unsupported' ? 'anchor-only' : cap.mode;
                    if (cap.reason) {
                        entry.formatReason = cap.reason;
                    } else if (cap.isContainer && cap.mode === 'md') {
                        entry.formatReason = 'container self only; descendants may require textmark';
                    }
                }
            }

            // 3. AV binding (raw kernel API)
            try {
                const avResult = await ctx.callEndpointRaw<Array<{ avID: string; avName: string; blockIDs: string[] }>>(
                    '/api/av/getAttributeViewKeys',
                    { id: row.id }
                );
                if (avResult && avResult.length > 0) {
                    safety.avBindings = avResult.map((item) => ({
                        avID: item.avID,
                        avName: decodeHtmlEntities(item.avName)
                    }));
                }
            } catch {
                // best-effort
            }

            entry.safety = safety;

            // TOC + document content length for document blocks
            if (row.type === 'd') {
                if (!childBlocks) {
                    try {
                        childBlocks = await ctx.callEndpoint<ChildBlockRow[]>('block.getChildBlocks', {
                            id: row.id
                        });
                    } catch {
                        childBlocks = [];
                    }
                }

                // For docs, compute lengths from actual child-block content instead of root-row fields.
                entry.contentLength = sumLengths(childBlocks.map((b) => b.content));
                entry.markdownLength = sumLengths(childBlocks.map((b) => b.markdown));

                // 4. In-doc custom attrs (children, block-level type='b' only)
                const escapedRowId = escapeSqliteLiteral(row.id);
                try {
                    const inDocCustom = await ctx.callEndpoint<Array<{ cnt: number }>>('query.sql', {
                        stmt: `SELECT COUNT(*) AS cnt FROM attributes WHERE type = 'b' AND block_id IN (SELECT id FROM blocks WHERE root_id='${escapedRowId}' AND id!='${escapedRowId}') AND name LIKE 'custom-%'`
                    });
                    safety.inDocCustomAttrCount = inDocCustom[0]?.cnt ?? 0;
                } catch {
                    // best-effort
                }

                // 4b. Indexed document-level special structures and textmark-recommended blocks (advisory only)
                try {
                    const specialRows = await ctx.callEndpoint<
                        Array<{ id: string; box?: string; path?: string; type: string }>
                    >('query.sql', {
                        stmt: `SELECT id, box, path, type FROM blocks
  WHERE root_id = '${escapedRowId}'
    AND type NOT IN ('d','p','h','l','i','b','c','m','tb','tab')
  LIMIT ${DOC_SUMMARY_QUERY_CAP + 1}`
                    });
                    const specialTruncated = specialRows.length > DOC_SUMMARY_QUERY_CAP;
                    const specialMap = new Map<string, Set<string>>();
                    const tabsIds = new Set<string>();
                    for (const sr of specialRows.slice(0, DOC_SUMMARY_QUERY_CAP)) {
                        if (!sr.id || !sr.type) continue;
                        const label = labelSpecialStructureType(sr.type);
                        if (!specialMap.has(label)) specialMap.set(label, new Set());
                        specialMap.get(label)!.add(sr.id);
                        if (sr.type === 'tabs') tabsIds.add(sr.id);
                    }

                    const spanRows = await ctx.callEndpoint<
                        Array<{ id: string; box?: string; path?: string; type?: string; ial?: string; markdown?: string }>
                    >('query.sql', {
                        stmt: `SELECT block_id AS id, box, path, type, ial, markdown FROM spans
  WHERE root_id = '${escapedRowId}'
    AND (
      ial != ''
      OR (' ' || type || ' ') LIKE '% inline-memo %'
      OR (' ' || type || ' ') LIKE '% text %'
      OR (' ' || type || ' ') LIKE '% file-annotation-ref %'
      OR ((' ' || type || ' ') LIKE '% inline-math %' AND markdown LIKE '%_esc_newline_%')
    )
  LIMIT ${DOC_SUMMARY_QUERY_CAP + 1}`
                    });
                    const spanTruncated = spanRows.length > DOC_SUMMARY_QUERY_CAP;
                    const textmarkMap = new Map<string, Set<string>>();
                    if (tabsIds.size > 0) textmarkMap.set('tabs', tabsIds);
                    for (const sp of spanRows.slice(0, DOC_SUMMARY_QUERY_CAP)) {
                        if (!sp.id) continue;
                        const padded = ` ${sp.type ?? ''} `;
                        if (padded.includes(' inline-memo ')) {
                            if (!textmarkMap.has('inline-memo')) textmarkMap.set('inline-memo', new Set());
                            textmarkMap.get('inline-memo')!.add(sp.id);
                        }
                        if (parseIalAttrKeys(sp.ial).length > 0) {
                            if (!textmarkMap.has('inline-attrs')) textmarkMap.set('inline-attrs', new Set());
                            textmarkMap.get('inline-attrs')!.add(sp.id);
                        }
                        if (padded.includes(' text ')) {
                            if (!textmarkMap.has('styled-text')) textmarkMap.set('styled-text', new Set());
                            textmarkMap.get('styled-text')!.add(sp.id);
                        }
                        if (padded.includes(' file-annotation-ref ')) {
                            if (!textmarkMap.has('file-annotation-ref')) textmarkMap.set('file-annotation-ref', new Set());
                            textmarkMap.get('file-annotation-ref')!.add(sp.id);
                        }
                        if (padded.includes(' inline-math ') && (sp.markdown ?? '').includes('_esc_newline_')) {
                            if (!textmarkMap.has('multiline-inline-math')) textmarkMap.set('multiline-inline-math', new Set());
                            textmarkMap.get('multiline-inline-math')!.add(sp.id);
                        }
                    }

                    let orderMap: Map<string, number> | undefined;
                    if (specialMap.size > 0 || textmarkMap.size > 0) {
                        try {
                            const order = await ctx.callEndpoint<string[]>('block.getDocBlocksOrders', { id: row.id });
                            if (Array.isArray(order)) {
                                orderMap = new Map(order.map((bid, idx) => [bid, idx]));
                            }
                        } catch {
                            // Document order is best-effort
                        }
                    }

                    const specialStructures = buildBuckets(specialMap, orderMap, specialTruncated);
                    const textmarkRecommended = buildBuckets(
                        textmarkMap,
                        orderMap,
                        spanTruncated || (tabsIds.size > 0 && specialTruncated)
                    );
                    if (specialStructures.length > 0) entry.specialStructures = specialStructures;
                    if (textmarkRecommended.length > 0) entry.textmarkRecommended = textmarkRecommended;
                } catch {
                    // Advisory indexed summary is best-effort; never infer absence on failure
                }

                // 5. In-doc external inbound refs (children)
                try {
                    const inDocRefs = await ctx.callEndpoint<Array<{ cnt: number }>>('query.sql', {
                        stmt: `SELECT COUNT(*) AS cnt FROM refs WHERE def_block_id IN (SELECT id FROM blocks WHERE root_id='${escapedRowId}' AND id!='${escapedRowId}') AND root_id != '${escapedRowId}'`
                    });
                    safety.inDocExtRefCount = inDocRefs[0]?.cnt ?? 0;
                } catch {
                    // best-effort
                }

                // 6. Outgoing refs from this document
                try {
                    const outgoingRefs = await ctx.callEndpoint<OutgoingRefRow[]>('query.sql', {
                        stmt: buildOutgoingRefsSql(row.id)
                    });
                    entry.outgoingRefs = outgoingRefs;
                    entry.outgoingRefCount = outgoingRefs.length;
                    entry.uniqueTargetCount = new Set(outgoingRefs.map((ref) => ref.targetBlockId)).size;
                } catch {
                    entry.outgoingRefs = [];
                    entry.outgoingRefCount = 0;
                    entry.uniqueTargetCount = 0;
                }

                try {
                    const outline = await ctx.callEndpoint<OutlineNode[]>('outline.getDocOutline', {
                        id: row.id,
                        preview: false
                    });
                    const toc = buildTocFromOutline(outline);
                    if (toc.length > 0) entry.toc = toc;
                } catch {
                    // Fallback for kernels without outline.getDocOutline.
                    try {
                        const headers = await ctx.callEndpoint<
                            { id: string; content: string; subtype: string }[]
                        >('query.sql', {
                            stmt: `SELECT id, content, subtype FROM blocks
  WHERE root_id = '${escapeSqliteLiteral(row.id)}' AND type = 'h'
  LIMIT -1`
                        });
                        if (headers.length > 0) {
                            let ordered = headers;
                            try {
                                const order = await ctx.callEndpoint<string[]>('block.getDocBlocksOrders', { id: row.id });
                                const position = new Map(order.map((id, index) => [id, index]));
                                ordered = [...headers].sort((a, b) =>
                                    (position.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
                                    (position.get(b.id) ?? Number.MAX_SAFE_INTEGER)
                                );
                            } catch {
                                // Document order is unavailable; keep the SQL result order.
                            }
                            entry.toc = buildTocFromFlatHeaders(ordered);
                        }
                    } catch {
                        // TOC is best-effort
                    }
                }
            }

            results.push(entry);
        }

        // ————— format content —————
        const lines: string[] = [];
        for (const entry of results) {
            if (!entry.found) {
                lines.push(`[${entry.id}] NOT FOUND — no block with this id exists`);
                lines.push('');
                continue;
            }
            lines.push(`=== Block [${entry.id}] ===`);
            lines.push(`  type: ${entry.type}${entry.subtype ? '/' + entry.subtype : ''}`);
            lines.push(`  hpath: ${entry.hpath}`);
            lines.push(`  box: ${entry.box}`);
            if (entry.type !== 'd') lines.push(`  root_id: ${entry.root_id}`);
            if (entry.parent_id) lines.push(`  parent_id: ${entry.parent_id}`);
            lines.push(`  created: ${entry.created}  updated: ${entry.updated}`);
            lines.push(`  content length: ${entry.contentLength}  markdown length: ${entry.markdownLength}`);

            if (entry.childBlockCount !== undefined) {
                lines.push(`  child blocks: ${entry.childBlockCount}`);
            }

            if (entry.breadcrumb) {
                lines.push(`  breadcrumb: ${formatBreadcrumb(entry.breadcrumb as BreadcrumbItem[])}`);
            }

            if (entry.toc) {
                lines.push('  TOC:');
                const tocStr = formatToc(entry.toc as HeaderNode[], 2);
                if (tocStr) lines.push(tocStr);
            }

            if (entry.outgoingRefs) {
                lines.push(...formatOutgoingRefs(entry.outgoingRefs as OutgoingRefRow[]));
            }

            if (entry.safety) {
                const safetyLine = formatSafetyLine(entry.safety as Record<string, unknown>);
                if (safetyLine) lines.push(safetyLine);
            }

            if (entry.contentFormat) {
                const reason = entry.formatReason ? ` (${entry.formatReason})` : '';
                lines.push(`  content format: ${entry.contentFormat}${reason}`);
            }

            if (Array.isArray(entry.specialStructures) && entry.specialStructures.length > 0) {
                lines.push(
                    ...formatSummarySection(
                        'special structures (indexed)',
                        entry.specialStructures as FormatSummaryBucket[]
                    )
                );
            }

            if (Array.isArray(entry.textmarkRecommended) && entry.textmarkRecommended.length > 0) {
                lines.push(
                    ...formatSummarySection(
                        'textmark recommended (indexed)',
                        entry.textmarkRecommended as FormatSummaryBucket[]
                    )
                );
            }

            lines.push('');
        }

        const missingIds = results
            .filter((r) => r.found === false)
            .map((r) => r.id as string);
        if (missingIds.length > 0) {
            lines.push(
                `SUMMARY: ${results.length - missingIds.length}/${results.length} found; not found: ${missingIds.join(', ')}`
            );
        }

        return {
            content: lines.join('\n').trimEnd(),
            details: results.length === 1 ? results[0] : { blocks: results }
        };
    }
};
