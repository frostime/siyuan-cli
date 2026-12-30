import type { ToolSchema } from '@/shared/schema.js';
import type { BatchUpdateTransaction } from '@/api/endpoints/block/batchUpdateBlock.js';
import { CliError, ExitCode } from '@/shared/errors.js';
import { escapeSqliteLiteral } from '@/shared/sql.js';
import {
    EDITABLE_LEAF_TYPES,
    PRESERVED_BLOCK_NAMED_ATTRS,
    UPDATE_BLOCK_CONTAINER_TYPES,
    classifyBlockEditCapability,
    extractOwnBlockIal,
    findUnrestorableBlockAttrs,
    normalizeBlockType,
    splitTrailingBlockIal
} from '@/shared/block-safety.js';
import { fetchBlockContentsStrict, readEditTree, type LiveDocTree } from '../edit-tree.js';
import {
    collectPhysicalDescendants,
    inspectContainerDescendants,
    inspectListItemNesting,
    isPhysicalDescendantOf
} from '../container-safety.js';
import { validateUpdateBlockContent } from '../patch/guards.js';

interface BlockUpdate {
    id: string;
    data: string;
    lockType?: boolean;
}

interface ExistingBlockRow {
    id: string;
    root_id?: string;
    type?: string;
    ial?: string;
    markdown?: string;
}

const ROOT_DOM_TYPE_RE = /<div\b[^>]*\bdata-type="([^"]+)"/i;

export const tool: ToolSchema = {
    id: 'update-block',
    summary: 'Update block content in place (leaves and clean containers; preserves block attributes)',
    description:
        'Replaces the full body of ordinary Markdown leaf blocks (p, h, c, m) and clean ordinary containers (l, b, s, callout, and non-nested single-child i) with the supplied Markdown or TextMark content, preserving the target block\'s custom-* and built-in attributes (bookmark, name, alias, memo, style, fold, heading-fold). Inline styles, memos, and span attributes belong to body content and are not auto-restored when omitted from new data. Block type changes among ordinary Markdown blocks are allowed by default and reported from kernel receipts; pass per-item "lockType": true to lock block type (SiYuan >= 3.8.0; empty paragraphs remain exempt). Rejects document roots, tables, thematic breaks, native/opaque blocks, nested list items, containers with protected descendants (inbound refs, non-fold child block attributes, or unsupported child blocks), and multi-block inputs that SiYuan would silently truncate.',
    tags: ['write'],
    operation: 'edit',

    classification: { action: 'write', domain: 'content' },
    input: {
        type: 'object',
        required: ['blocks'],
        additionalProperties: false,
        properties: {
            blocks: {
                type: 'string',
                description:
                    'JSON array of {id, data, lockType?} objects (block ID, complete new single-block Markdown or TextMark body, and optional per-item lockType; defaults to unlocked). Use --dry-run to preview target IDs, preserved block attrs, descendant counts, and format/fold warnings.'
            }
        }
    },
    cli: {
        guideline: `Use tool update-block when intentionally replacing the complete body of known leaf blocks (p, h, c, m) or clean ordinary containers (l, b, s, callout, non-nested single-child i); the caller is responsible for any inline formatting or memos in the new body.
Block type changes (such as heading <-> paragraph or paragraph -> list) are allowed by default and reported in output; pass per-item "lockType": true to enforce the existing block type.
To split one block into multiple blocks, use \`siyuan-cli tool patch\` with \`@@ replace <id>..<id>\` (update-block rejects multi-block inputs that SiYuan would silently truncate).
For small local text edits that must preserve untouched links, styles, memos, or span attributes, prefer: siyuan-cli tool patch
Inspect exact editable source first with tool get-block-content <id> --range self --edit true (automatically returns TextMark when needed).
Document roots, tables, thematic breaks, native/opaque blocks (tabs, mindmaps, databases, custom/HTML/embed), nested list items, and containers with protected descendants (inbound refs or non-fold child block attributes) are rejected.
Full workflow: siyuan-cli skill read recipes/edit-content.md`,
        allowSource: { blocks: ['literal', 'file', 'stdin'] },
        examples: [
            {
                command:
                    "siyuan-cli tool update-block --blocks @stdin <<'EOF'\n[{\"id\":\"20241016135347-zlrn2cz\",\"data\":\"New content\"}]\nEOF",
                description: 'Update a single block via heredoc'
            },
            {
                command: 'siyuan-cli tool update-block --blocks @file:./updates.json',
                description: 'Batch update from file'
            }
        ]
    },
    run: async (ctx, input) => {
        const { blocks: blocksJson } = input as {
            blocks: string;
        };

        // 1. Parse and validate input
        let parsed: unknown;
        try {
            parsed = JSON.parse(blocksJson);
        } catch {
            throw new Error('Invalid JSON in --blocks input.');
        }
        if (!Array.isArray(parsed)) {
            throw new Error('--blocks must be a JSON array.');
        }
        const blocks: BlockUpdate[] = [];
        for (let i = 0; i < parsed.length; i++) {
            const item = parsed[i];
            if (!item || typeof item !== 'object' || typeof item.id !== 'string' || typeof item.data !== 'string') {
                throw new Error(`blocks[${i}]: must have string "id" and "data" fields.`);
            }
            if (item.lockType !== undefined && typeof item.lockType !== 'boolean') {
                throw new Error(`blocks[${i}]: optional "lockType" field must be a boolean.`);
            }
            blocks.push({
                id: item.id,
                data: item.data,
                ...(item.lockType !== undefined ? { lockType: item.lockType } : {})
            });
        }
        if (blocks.length === 0) {
            return { content: 'No blocks to update.', details: { updated: [] }, warnings: ['Empty input array.'] };
        }

        const ids = blocks.map((b) => b.id);

        // 1b. Early permission check — reject before any network calls
        for (const id of ids) {
            await ctx.permission.checkContentRef(
                { kind: 'id', value: id, access: 'read' },
                { tool: 'update-block' },
                'read',
                'read'
            );
            await ctx.permission.checkContentRef(
                { kind: 'id', value: id, access: 'write' },
                { tool: 'update-block' },
                'write',
                'edit'
            );
        }

        // 2. Check block existence, root_id, types, and IAL via SQL
        const idList = ids.map((id) => `'${escapeSqliteLiteral(id)}'`).join(',');
        const existingRows = await ctx.callEndpoint<ExistingBlockRow[]>(
            'query.sql',
            { stmt: `SELECT id, root_id, type, ial, markdown FROM blocks WHERE id IN (${idList}) LIMIT ${new Set(ids).size}` },
            { bypassPermission: true }
        );
        const existingById = new Map(existingRows.map((r) => [r.id, r]));
        const missingIds = ids.filter((id) => !existingById.has(id));
        if (missingIds.length > 0) {
            throw new Error(`Block(s) not found: ${missingIds.join(', ')}`);
        }

        // 2b. Reject document roots, tables, thematic breaks, and native/opaque block types
        const containerIds: string[] = [];
        for (const id of ids) {
            const row = existingById.get(id)!;
            const blockType = normalizeBlockType(row.type);
            if (blockType === 'd') {
                throw new CliError(
                    ExitCode.GENERAL,
                    'UNSAFE_UPDATE_TARGET',
                    `Refusing to update document root ${id} with update-block: replacing a document block regenerates its entire child tree.`,
                    'Target individual child block IDs instead, use `siyuan-cli tool patch`, or check `siyuan-cli tool brute-edit <doc-id> --check true` for clean plain-block drafts.',
                    { id, type: blockType }
                );
            }
            if (EDITABLE_LEAF_TYPES.has(blockType)) continue;
            if (UPDATE_BLOCK_CONTAINER_TYPES.has(blockType)) {
                containerIds.push(id);
                continue;
            }
            const hint =
                blockType === 'tb'
                    ? 'A thematic break has no editable body. Use it as a before/after anchor in `tool patch` to insert content nearby.'
                    : blockType === 'tabs' || blockType === 'tab'
                      ? `Inspect leaf blocks inside the tab with \`siyuan-cli tool get-block-content ${id} --range children --edit true\` and update leaf IDs, or edit tabs directly in SiYuan.`
                      : blockType === 't'
                        ? `Table replacement is currently restricted in update-block to avoid corrupting table layout or rich cells. Edit block ${id} directly in SiYuan.`
                        : `This block type cannot be safely replaced as Markdown. Edit block ${id} directly in SiYuan (or delete it explicitly via \`tool patch @@ delete\`).`;
            throw new CliError(
                ExitCode.GENERAL,
                'UNSAFE_UPDATE_TARGET',
                `Refusing to update block ${id} (type="${blockType}") as Markdown: update-block accepts ordinary leaf blocks (p, h, c, m) and clean ordinary containers (l, b, s, callout, single-child i).`,
                hint,
                { id, type: blockType }
            );
        }

        // 3. Read existing custom and built-in user attrs for all targets
        const attrsResponse = await ctx.callEndpoint<Record<string, Record<string, string>>>(
            'attr.batchGetBlockAttrs',
            { ids },
            { bypassPermission: true }
        );

        // 3b. Live-tree container safety gate (only invoked when batch includes container targets)
        const containerWarnings: string[] = [];
        const containerDescendantCounts = new Map<string, number>();
        const liveContainerIalById = new Map<string, string | null>();
        const liveContainerAttrsById = new Map<string, Record<string, string>>();
        const liveTypeById = new Map<string, string>();

        if (containerIds.length > 0) {
            const containersByDoc = new Map<string, string[]>();
            for (const cid of containerIds) {
                const rootId = existingById.get(cid)!.root_id;
                if (!rootId) {
                    throw new CliError(
                        ExitCode.GENERAL,
                        'BLOCK_READ_INCOMPLETE',
                        `Cannot inspect container ${cid}: document root_id was missing from block lookup.`,
                        'Re-read the document and retry.'
                    );
                }
                const list = containersByDoc.get(rootId) ?? [];
                list.push(cid);
                containersByDoc.set(rootId, list);
            }

            for (const [docId, docContainerIds] of containersByDoc) {
                const tree: LiveDocTree = await readEditTree(ctx, docId);

                // Verify containers still exist with allowed types in live tree and reject ancestor/descendant overlap
                const uniqueBatchIds = [...new Set(ids)];
                const descendantsByContainer = new Map<string, string[]>();
                const fetchIds = new Set<string>();

                for (const cid of docContainerIds) {
                    if (!tree.orderSet.has(cid)) {
                        throw new CliError(
                            ExitCode.GENERAL,
                            'BLOCK_NOT_FOUND',
                            `Container block ${cid} no longer exists in document ${docId}.`,
                            'Re-read the document with `tool get-block-content <doc-id> --edit true`.'
                        );
                    }
                    const liveType = normalizeBlockType(tree.treeInfos[cid]?.type);
                    liveTypeById.set(cid, liveType);
                    if (!UPDATE_BLOCK_CONTAINER_TYPES.has(liveType)) {
                        throw new CliError(
                            ExitCode.GENERAL,
                            'UNSAFE_UPDATE_TARGET',
                            `Refusing to update block ${cid} (live type="${liveType}") as an ordinary container.`,
                            'Re-read the document with `tool get-block-content <doc-id> --edit true` and retry.',
                            { id: cid, type: liveType }
                        );
                    }

                    for (const otherId of uniqueBatchIds) {
                        if (otherId === cid) continue;
                        if (tree.orderSet.has(otherId) && isPhysicalDescendantOf(tree, otherId, cid)) {
                            throw new CliError(
                                ExitCode.GENERAL,
                                'CONFLICTING_UPDATE_TARGETS',
                                `Conflicting batch targets: block ${otherId} is a physical descendant of container ${cid}.`,
                                'Update either the container or its individual descendant blocks, not both in one call.',
                                { containerId: cid, descendantId: otherId }
                            );
                        }
                    }

                    if (liveType === 'i') {
                        const nesting = inspectListItemNesting(tree, cid);
                        if (nesting.nested) {
                            const hintParts: string[] = [];
                            if (nesting.firstParagraphChildId) {
                                hintParts.push(
                                    `edit its paragraph ${nesting.firstParagraphChildId} directly for text changes`
                                );
                            }
                            if (nesting.parentListId) {
                                hintParts.push(
                                    `update parent list ${nesting.parentListId} to restructure the list`
                                );
                            }
                            hintParts.push('or use `siyuan-cli tool patch`');
                            throw new CliError(
                                ExitCode.GENERAL,
                                'UNSAFE_UPDATE_TARGET',
                                `Refusing to update nested list item ${cid} (${nesting.directChildCount} direct child block(s)): replacing a list item directly would silently drop nested sub-items or extra child blocks.`,
                                `Inspect with \`siyuan-cli tool get-block-content ${cid} --range children --edit true\`, then ${hintParts.join(', ')}.`,
                                {
                                    id: cid,
                                    type: liveType,
                                    directChildCount: nesting.directChildCount,
                                    ...(nesting.firstParagraphChildId
                                        ? { firstParagraphChildId: nesting.firstParagraphChildId }
                                        : {}),
                                    ...(nesting.parentListId ? { parentListId: nesting.parentListId } : {})
                                }
                            );
                        }
                    }

                    const descendants = collectPhysicalDescendants(tree, cid);
                    descendantsByContainer.set(cid, descendants);
                    containerDescendantCounts.set(cid, descendants.length);
                    fetchIds.add(cid);
                    for (const d of descendants) fetchIds.add(d);
                }

                const { textmark: tmMap, attrs: liveAttrsMap } = await fetchBlockContentsStrict(
                    ctx,
                    docId,
                    [...fetchIds],
                    false
                );

                for (const cid of docContainerIds) {
                    const liveType = liveTypeById.get(cid)!;
                    liveContainerIalById.set(cid, extractOwnBlockIal(tmMap[cid]!, cid));
                    liveContainerAttrsById.set(cid, liveAttrsMap[cid]!);

                    const descendants = descendantsByContainer.get(cid) ?? [];
                    const inspection = await inspectContainerDescendants(ctx, {
                        tree,
                        containerType: liveType,
                        descendants,
                        attrsMap: liveAttrsMap,
                        tmMap,
                        bypassPermission: true
                    });

                    if (inspection.protectedReasons.length > 0) {
                        throw new CliError(
                            ExitCode.GENERAL,
                            'CONTAINER_HAS_PROTECTED_DESCENDANTS',
                            `Refusing to update container ${cid} (type="${liveType}"): whole-container Markdown replacement re-pins child IDs and drops child attributes, which would damage protected descendants (${inspection.protectedReasons.slice(0, 4).join('; ')}).`,
                            `Inspect children with \`siyuan-cli tool get-block-content ${cid} --range children --edit true\` and edit leaf IDs individually, or use \`siyuan-cli tool patch\`.`,
                            { id: cid, type: liveType, reasons: inspection.protectedReasons }
                        );
                    }

                    if (inspection.foldDescendantIds.length > 0) {
                        containerWarnings.push(
                            `Container ${cid}: ${inspection.foldDescendantIds.length} descendant block(s) have fold attributes (${inspection.foldDescendantIds.slice(0, 4).join(', ')}) that will be reset by whole-container replacement.`
                        );
                    }
                    if (inspection.textmarkDescendantIds.length > 0) {
                        containerWarnings.push(
                            `Container ${cid}: ${inspection.textmarkDescendantIds.length} descendant block(s) contain rich inline markup (${inspection.textmarkDescendantIds.slice(0, 4).join(', ')}); pass TextMark data (read via \`tool get-block-content ${cid} --range self --edit true\`) or use \`tool patch @@ text\` to preserve untouched inline elements.`
                        );
                    }
                }
            }
        }

        // 3c. Do not silently erase metadata on target blocks that restoration cannot reconstruct.
        for (const id of ids) {
            const row = existingById.get(id)!;
            const blockType = liveTypeById.get(id) ?? normalizeBlockType(row.type);
            const attrs = liveContainerAttrsById.get(id) ?? attrsResponse[id];
            if (!attrs) {
                throw new CliError(
                    ExitCode.GENERAL,
                    'BLOCK_READ_INCOMPLETE',
                    `Cannot restore attributes of ${id}: the attribute read was incomplete.`
                );
            }
            const mergedAttrs = liveContainerAttrsById.get(id)
                ? { ...(attrsResponse[id] ?? {}), ...liveContainerAttrsById.get(id)! }
                : attrs;
            const liveIal = liveContainerIalById.get(id);
            const unrestorable = [
                ...new Set([
                    ...findUnrestorableBlockAttrs(mergedAttrs, row.ial),
                    ...(liveIal ? findUnrestorableBlockAttrs(undefined, liveIal) : [])
                ])
            ].sort();
            if (unrestorable.length > 0) {
                throw new CliError(
                    ExitCode.GENERAL,
                    'UNSAFE_UPDATE_TARGET',
                    `Refusing to update block ${id} as Markdown: contains non-restorable attribute(s) (${unrestorable.join(', ')}) that update-block would erase.`,
                    'Edit this block directly in SiYuan to preserve its built-in attributes.',
                    { id, type: blockType, attributes: unrestorable }
                );
            }
        }

        // 3d. Reject multi-block silent truncation (and enforce lockType when explicitly true)
        for (const item of blocks) {
            const row = existingById.get(item.id)!;
            const blockType = liveTypeById.get(item.id) ?? normalizeBlockType(row.type);
            const singleCheck = validateUpdateBlockContent({
                targetType: blockType,
                currentBody: row.markdown ?? '',
                newContent: item.data,
                lockType: item.lockType
            });
            if (!singleCheck.ok) {
                throw new CliError(
                    ExitCode.GENERAL,
                    singleCheck.code,
                    `Block ${item.id}: ${singleCheck.message}`,
                    singleCheck.hint,
                    { id: item.id, type: blockType }
                );
            }
        }

        const savedAttrs = new Map<string, Record<string, string>>();
        for (const id of ids) {
            const attrs = liveContainerAttrsById.get(id) ?? attrsResponse[id];
            if (!attrs) continue;
            const preserved = extractPreservedAttrs(attrs);
            if (preserved) savedAttrs.set(id, preserved);
        }

        // 4. Dry-run: report what would happen (plus non-blocking format/container warnings)
        if (ctx.args.dryRun) {
            const leafIds = ids.filter((id) => !containerDescendantCounts.has(id));
            let tmMap: Record<string, string> | undefined;
            if (leafIds.length > 0) {
                try {
                    tmMap = await ctx.callEndpoint<Record<string, string>>(
                        'block.getBlockKramdowns',
                        { ids: leafIds, mode: 'textmark' },
                        { bypassPermission: true }
                    );
                } catch {
                    // Advisory dry-run format hint is best-effort
                }
            }

            const dryRunWarnings: string[] = [...containerWarnings];
            const preview = ids.map((id) => {
                const keys = savedAttrs.get(id) ? Object.keys(savedAttrs.get(id)!) : [];
                const customAttrs = keys.filter((k) => k.startsWith('custom-'));
                const namedAttrs = keys.filter((k) => !k.startsWith('custom-'));
                const row = existingById.get(id)!;
                const blockType = liveTypeById.get(id) ?? normalizeBlockType(row.type);
                const descendantCount = containerDescendantCounts.get(id);
                const tmRaw = tmMap?.[id];
                const cap =
                    typeof tmRaw === 'string'
                        ? classifyBlockEditCapability({
                              type: blockType,
                              attrs: attrsResponse[id],
                              ial: row.ial,
                              textmarkKramdown: tmRaw
                          })
                        : undefined;
                if (cap?.mode === 'textmark') {
                    dryRunWarnings.push(
                        `Block ${id}: ${cap.reason ?? 'contains rich inline markup'}. Whole-block replacement with plain Markdown will overwrite existing inline markup/attributes; pass TextMark data (read via \`tool get-block-content ${id} --range self --edit true\`) or use \`tool patch @@ text\` to preserve untouched parts.`
                    );
                }
                return {
                    id,
                    exists: true,
                    ...(descendantCount !== undefined ? { type: blockType, descendantCount } : {}),
                    customAttrs,
                    ...(namedAttrs.length > 0 ? { namedAttrs } : {}),
                    ...(cap
                        ? {
                              contentFormat: cap.mode,
                              ...(cap.mode === 'textmark' && cap.reason ? { formatReason: cap.reason } : {})
                          }
                        : {})
                };
            });
            const withAttrs = preview.filter((p) => p.customAttrs.length > 0 || (p.namedAttrs?.length ?? 0) > 0).length;
            const containerCount = containerDescendantCounts.size;
            const containerNote = containerCount > 0 ? `; ${containerCount} container(s)` : '';
            const warnNote = dryRunWarnings.length > 0 ? `; ${dryRunWarnings.length} warning(s)` : '';
            return {
                content: `[dry-run] Would update ${blocks.length} block(s) (${withAttrs} with attrs to preserve${containerNote}${warnNote}).`,
                details: { dryRun: true, blocks: preview },
                ...(dryRunWarnings.length > 0 ? { warnings: dryRunWarnings } : {})
            };
        }

        // 5. Update blocks (lockType omitted unless explicitly requested per item)
        const updateResp = await ctx.callEndpoint<BatchUpdateTransaction[] | null>('block.batchUpdateBlock', {
            blocks: blocks.map((b) => ({
                id: b.id,
                data: b.data,
                dataType: 'markdown',
                ...(b.lockType !== undefined ? { lockType: b.lockType } : {})
            }))
        });

        // 6. Restore custom and built-in user attrs on target blocks
        if (savedAttrs.size > 0) {
            const blockAttrs = [...savedAttrs.entries()].map(([id, attrs]) => ({ id, attrs }));
            await ctx.callEndpoint('attr.batchSetBlockAttrs', { blockAttrs }, { bypassPermission: true });
        }

        // 7. Result (report actual type changes and possible black-box truncation observed in kernel doOperations receipt)
        const receiptById = extractUpdatedReceipts(updateResp);
        const typeChanges: Array<{ id: string; from: string; to: string }> = [];
        const allWarnings: string[] = [...containerWarnings];
        const updated = blocks.map((b) => {
            const id = b.id;
            const oldType = liveTypeById.get(id) ?? normalizeBlockType(existingById.get(id)?.type);
            const receipt = receiptById.get(id);
            const newType = receipt?.type;
            const typeChanged = oldType && newType && newType !== oldType ? { from: oldType, to: newType } : undefined;
            if (typeChanged) typeChanges.push({ id, ...typeChanged });
            if (receipt?.dom) {
                const missingTail = detectMissingTailInReceipt(b.data, receipt.dom);
                if (missingTail) {
                    allWarnings.push(
                        `Block ${id}: tail of submitted content ("${missingTail}") was not observed in kernel update receipt; SiYuan keeps only the first top-level block on update. Re-read with \`tool get-block-content ${id} --range self --edit true\` and use \`tool patch @@ replace ${id}..${id}\` if multi-block output was intended.`
                    );
                }
            }
            return {
                id,
                attrsPreserved: savedAttrs.get(id) ? Object.keys(savedAttrs.get(id)!).length : 0,
                ...(typeChanged ? { typeChanged } : {})
            };
        });
        const withAttrs = updated.filter((u) => u.attrsPreserved > 0).length;
        const typeChangeNote =
            typeChanges.length > 0
                ? `; type changed: ${typeChanges.map((t) => `${t.id} ${t.from} -> ${t.to}`).join(', ')}`
                : '';

        return {
            content: `Updated ${blocks.length} block(s) (${withAttrs} with attrs preserved${typeChangeNote}).`,
            details: { updated },
            ...(allWarnings.length > 0 ? { warnings: allWarnings } : {})
        };
    }
};

interface UpdatedBlockReceipt {
    type?: string;
    dom: string;
}

function extractUpdatedReceipts(
    txs: BatchUpdateTransaction[] | null | undefined
): Map<string, UpdatedBlockReceipt> {
    const out = new Map<string, UpdatedBlockReceipt>();
    if (!Array.isArray(txs)) return out;
    for (const tx of txs) {
        if (!tx || !Array.isArray(tx.doOperations)) continue;
        for (const op of tx.doOperations) {
            if (op?.action !== 'update' || typeof op.id !== 'string' || typeof op.data !== 'string') continue;
            const match = ROOT_DOM_TYPE_RE.exec(op.data);
            const abbr = match?.[1] ? normalizeBlockType(match[1]) : undefined;
            out.set(op.id, { ...(abbr ? { type: abbr } : {}), dom: op.data });
        }
    }
    return out;
}

const FENCE_OR_DELIM_LINE_RE =
    /^\s*(?:`{3,}|~{3,}|\$\$|\{\{\{(?:col|row)?|\}\}\}|:{3,}(?:\s+tabs)?|(?:-\s*){3,}|(?:_\s*){3,}|(?:\*\s*){3,}|={3,}|>+|\{:.*\}|<\/?div\b[^>]*>)\s*$/i;

function decodeBasicHtmlEntities(text: string): string {
    return text
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&nbsp;/g, ' ');
}

function stripLineToVisibleText(line: string): string {
    let s = line.trim();
    // Strip leading block syntax markers (blockquote, heading, list item, checkbox)
    s = s.replace(/^(?:>\s*)+/, '');
    s = s.replace(/^#{1,6}\s+/, '');
    s = s.replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, '');
    s = s.replace(/^\[[ xX]\]\s+/, '');
    // Strip inline HTML / TextMark / Markdown wrappers while preserving visible text
    s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
    s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
    s = s.replace(/\(\(\d{14}-[0-9a-z]{7}\s+["']([^"']+)["']\)\)/g, '$1');
    s = s.replace(/\{:[^}]*\}/g, '');
    s = s.replace(/<[^>]+>/g, ' ');
    s = decodeBasicHtmlEntities(s);
    s = s.replace(/[*_`~^$=]+/g, ' ');
    return s.replace(/\s+/g, ' ').trim();
}

function extractSearchTokens(plain: string): string[] {
    const matches = plain.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+|[A-Za-z0-9_]{2,}/gu);
    return matches ? [...new Set(matches)] : [];
}

function normalizeReceiptForTailCheck(dom: string): string {
    const attrValues: string[] = [];
    for (const m of dom.matchAll(/\b(?:data-content|data-href|src)="([^"]*)"/gi)) {
        if (m[1]) attrValues.push(m[1]);
    }
    const textOnly = dom.replace(/<[^>]+>/g, ' ');
    return decodeBasicHtmlEntities(`${textOnly} ${attrValues.join(' ')}`)
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Best-effort, zero-extra-request check on `batchUpdateBlock` `doOperations` BlockDOM receipt:
 * for multi-line inputs, if none of the tokens from the last meaningful content line appear in
 * the kernel's actual written DOM, return a short snippet so the caller gets an explicit warning
 * instead of silent `firstContentBlock` truncation.
 */
function detectMissingTailInReceipt(submittedData: string, receiptDom: string): string | null {
    const { body } = splitTrailingBlockIal(submittedData);
    const nonEmptyLines = body
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
    // Multi-block truncation requires at least 2 non-empty lines
    if (nonEmptyLines.length < 2) return null;

    let tailRaw: string | null = null;
    for (let i = nonEmptyLines.length - 1; i >= 0; i--) {
        const candidate = nonEmptyLines[i]!;
        if (FENCE_OR_DELIM_LINE_RE.test(candidate)) continue;
        tailRaw = candidate;
        break;
    }
    if (!tailRaw) return null;

    const tailPlain = stripLineToVisibleText(tailRaw);
    const tokens = extractSearchTokens(tailPlain);
    if (tokens.length === 0) return null;

    const receiptNorm = normalizeReceiptForTailCheck(receiptDom);
    if (!receiptNorm) return null;

    const matched = tokens.some((tok) => receiptNorm.includes(tok));
    if (matched) return null;
    return tailPlain.length > 60 ? `${tailPlain.slice(0, 60)}…` : tailPlain;
}

function extractPreservedAttrs(attrs: Record<string, string>): Record<string, string> | null {
    const preserved: Record<string, string> = {};
    let hasAny = false;
    for (const [k, v] of Object.entries(attrs)) {
        if (k.startsWith('custom-') || PRESERVED_BLOCK_NAMED_ATTRS.has(k)) {
            preserved[k] = v;
            hasAny = true;
        }
    }
    return hasAny ? preserved : null;
}
