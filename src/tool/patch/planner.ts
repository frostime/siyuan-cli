/**
 * Declarative snapshot planner & staleness verifier for `tool patch`.
 *
 * - Reads live structure via memory-tree APIs (`getBlockInfo`, `getDocBlocksOrders`,
 *   `getBlockTreeInfos`, `getBlockKramdowns`, `attr.batchGetBlockAttrs`) — never fabricates
 *   empty defaults when tree info, kramdown, or attrs are missing or permission-filtered.
 * - Evaluates all operations against the same initial snapshot (order-independent conflicts).
 * - Maps inserts to canonical physical slots to prevent mixed-anchor ambiguity (`after A` + `before B`).
 * - Records inbound-ref hashes for delete / set-container subtrees and re-checks them on confirm.
 * - Enforces kernel version gates: >= 3.8.0 for updates, >= 3.8.8 for structural inserts/deletes.
 */
import { createHash } from 'node:crypto';
import type { OperationKind, PlannedEndpointCall, ToolContext } from '@/shared/schema.js';
import { fetchBlockContentsStrict, readEditTree, type LiveDocTree } from '../edit-tree.js';
import { CliError, ExitCode } from '@/shared/errors.js';
import { compareKernelVersions, extractKernelVersion } from '@/shared/kernel-version.js';
import { escapeSqliteLiteral } from '@/shared/sql.js';
import {
    EDITABLE_LEAF_TYPES,
    OPAQUE_ANCHOR_ONLY_TYPES,
    PHYSICAL_CONTAINER_BLOCK_TYPES,
    PREPEND_APPEND_CONTAINER_TYPES,
    PRESERVED_BLOCK_NAMED_ATTRS,
    SET_CONTAINER_ALLOWED_TYPES,
    classifyBlockEditCapability,
    findUnrestorableBlockAttrs,
    getNonSystemIalKeys,
    normalizeBlockType,
    parseIalAttrKeys,
    resolveTextWriteMode,
    splitTrailingBlockIal
} from '@/shared/block-safety.js';
import {
    containsStandaloneBlockIalLine,
    isEmptyParagraphBody,
    matchSafeTextEdit,
    validateContainerSetContent,
    validateInsertForParent,
    validateLeafSetContent
} from './guards.js';
import {
    DEFAULT_PLAN_TTL_MS,
    computeWorkspaceFingerprint,
    generatePlanId
} from './plan-store.js';
import type {
    BlockFingerprint,
    ParsedInsertOp,
    ParsedPatchOp,
    ParsedReplaceOp,
    ParsedSetOp,
    ParsedTextOp,
    PatchIssue,
    PlanRiskFlag,
    ResolvedDeleteOp,
    ResolvedInsertOp,
    ResolvedPatchAction,
    ResolvedReplaceOp,
    ResolvedUpdateOp,
    StoredEditPlan
} from './types.js';

export const MIN_UPDATE_KERNEL_VERSION = '3.8.0';
export const MIN_STRUCTURAL_KERNEL_VERSION = '3.8.8';

const SQL_CHECK_CAP = 1000;
const INLINE_TEXTMARK_LIMIT_BYTES = 2048;

function sha256(input: string): string {
    return createHash('sha256').update(input).digest('hex');
}

function canonicalAttrsString(attrs: Record<string, string>): string {
    const keys = Object.keys(attrs)
        .filter((k) => k !== 'id' && k !== 'updated')
        .sort();
    return JSON.stringify(keys.map((k) => [k, attrs[k]]));
}

function extractPreservedAttrs(attrs: Record<string, string>): Record<string, string> {
    const preserved: Record<string, string> = {};
    for (const [k, v] of Object.entries(attrs)) {
        if (k.startsWith('custom-') || PRESERVED_BLOCK_NAMED_ATTRS.has(k)) {
            preserved[k] = v;
        }
    }
    return preserved;
}

function makeSnippet(text: string, max = 100): string {
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length <= max ? flat : `${flat.slice(0, max)}…`;
}

function makePreviewSnippet(text: string, max = 120): string {
    const normalized = text.replace(/\r\n/g, '\n').trim().replace(/\n/g, '↵');
    return normalized.length <= max ? normalized : `${normalized.slice(0, max)}…`;
}

function makeSnippetAround(text: string, needle: string, max = 90): string {
    const flatText = text.replace(/\s+/g, ' ').trim();
    if (flatText.length <= max) return flatText;
    const flatNeedle = needle.replace(/\s+/g, ' ').trim();
    const hitIdx = flatNeedle ? flatText.indexOf(flatNeedle) : -1;
    if (hitIdx < 0) return makeSnippet(flatText, max);

    const half = Math.max(12, Math.floor((max - Math.min(flatNeedle.length, max)) / 2));
    let start = Math.max(0, hitIdx - half);
    let end = Math.min(flatText.length, start + max);
    if (end - start < max) {
        start = Math.max(0, end - max);
    }
    const prefix = start > 0 ? '…' : '';
    const suffix = end < flatText.length ? '…' : '';
    return `${prefix}${flatText.slice(start, end)}${suffix}`;
}

function findNearestPrecedingHeadingId(tree: LiveDocTree, targetId: string): string | undefined {
    const idx = tree.order.indexOf(targetId);
    if (idx <= 0) return undefined;
    for (let i = idx - 1; i >= 0; i--) {
        const id = tree.order[i]!;
        if (normalizeBlockType(tree.treeInfos[id]?.type) === 'h') {
            return id;
        }
    }
    return undefined;
}

async function loadLiveDocTree(ctx: ToolContext, docId: string) {
    const info = await ctx.callEndpoint<{
        rootID?: string;
        rootTitle?: string;
        box?: string;
        path?: string;
    }>('block.getBlockInfo', { id: docId });

    if (!info || !info.rootID) {
        throw new CliError(ExitCode.GENERAL, 'DOCUMENT_NOT_FOUND', `Document not found: ${docId}`);
    }
    if (info.rootID !== docId) {
        throw new CliError(
            ExitCode.GENERAL,
            'TARGET_NOT_DOCUMENT',
            `Target ${docId} is a child block inside document ${info.rootID}. Pass the document ID as the primary target.`
        );
    }

    return {
        ...await readEditTree(ctx, docId),
        docTitle: info.rootTitle ?? docId,
        ...(typeof info.box === 'string' ? { docBox: info.box } : {}),
        ...(typeof info.path === 'string' ? { docPath: info.path } : {})
    };
}

function collectPhysicalDescendants(tree: LiveDocTree, rootId: string): string[] {
    const out: string[] = [];
    const stack = [...(tree.childrenByParent.get(rootId) ?? [])];
    const visited = new Set<string>();
    while (stack.length > 0) {
        const current = stack.shift()!;
        if (visited.has(current)) continue;
        visited.add(current);
        out.push(current);
        const kids = tree.childrenByParent.get(current);
        if (kids && kids.length > 0) stack.unshift(...kids);
    }
    return out;
}

function isPhysicalDescendantOf(tree: LiveDocTree, candidateId: string, ancestorId: string): boolean {
    let cur = tree.treeInfos[candidateId]?.parentID;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
        if (cur === ancestorId) return true;
        seen.add(cur);
        cur = tree.treeInfos[cur]?.parentID;
    }
    return false;
}

async function checkInboundRefs(
    ctx: ToolContext,
    blockIds: string[]
): Promise<{ refTargetIds: string[]; truncated: boolean }> {
    const unique = [...new Set(blockIds)];
    if (unique.length === 0) return { refTargetIds: [], truncated: false };
    const idList = unique.map((id) => `'${escapeSqliteLiteral(id)}'`).join(',');
    const rows = await ctx.callEndpoint<Array<{ def_block_id: string }>>('query.sql', {
        stmt: `SELECT DISTINCT def_block_id FROM refs WHERE def_block_id IN (${idList}) LIMIT ${SQL_CHECK_CAP + 1}`
    });
    const truncated = rows.length > SQL_CHECK_CAP;
    const sorted = rows
        .slice(0, SQL_CHECK_CAP)
        .map((r) => r.def_block_id)
        .sort();
    return { refTargetIds: sorted, truncated };
}

async function checkSpanIals(
    ctx: ToolContext,
    blockIds: string[]
): Promise<{ blockIdsWithSpanIal: string[]; truncated: boolean }> {
    const unique = [...new Set(blockIds)];
    if (unique.length === 0) return { blockIdsWithSpanIal: [], truncated: false };
    const idList = unique.map((id) => `'${escapeSqliteLiteral(id)}'`).join(',');
    const rows = await ctx.callEndpoint<Array<{ block_id: string; ial?: string }>>('query.sql', {
        stmt: `SELECT block_id, ial FROM spans WHERE block_id IN (${idList}) AND ial != '' LIMIT ${SQL_CHECK_CAP + 1}`
    });
    const truncated = rows.length > SQL_CHECK_CAP;
    const hitIds = new Set<string>();
    for (const row of rows.slice(0, SQL_CHECK_CAP)) {
        if (parseIalAttrKeys(row.ial).length > 0) hitIds.add(row.block_id);
    }
    return { blockIdsWithSpanIal: [...hitIds].sort(), truncated };
}

// The kernel can reorder id/updated on generated child IALs between reads.
// Do not normalize the user's literal attributes or code.
function fingerprintContent(raw: string, type: string): string {
    if (type === 'c' || type === 'm') return sha256(raw);
    return sha256(raw.replace(
        /\{: updated="(\d{14})" id="(\d{14}-[0-9a-z]{7})"\}/g,
        '{: id="$2" updated="$1"}'
    ));
}

function buildFingerprint(
    tree: LiveDocTree,
    id: string,
    textmarkKramdown: string | undefined,
    attrs: Record<string, string>,
    opts: { includeDescendants: boolean; inboundRefIds?: string[] }
): BlockFingerprint {
    const info = tree.treeInfos[id]!;
    const type = normalizeBlockType(info.type);
    const isDoc = id === tree.docId;
    if (!isDoc && typeof textmarkKramdown !== 'string') {
        throw new CliError(
            ExitCode.GENERAL,
            'BLOCK_READ_INCOMPLETE',
            `Cannot fingerprint block ${id} without live textmark content.`
        );
    }
    const fp: BlockFingerprint = {
        id,
        type,
        parentId: info.parentID ?? '',
        previousId: info.previousID ?? '',
        nextId: typeof info.nextID === 'string' ? info.nextID : '',
        ...(!isDoc ? { contentHash: fingerprintContent(textmarkKramdown!, type) } : {}),
        attrsHash: sha256(canonicalAttrsString(attrs))
    };
    if (opts.includeDescendants || isDoc) {
        const children = tree.childrenByParent.get(id) ?? [];
        const descendants = collectPhysicalDescendants(tree, id);
        fp.descendantIdsHash = sha256(JSON.stringify({ children, descendants }));
    }
    if (opts.inboundRefIds !== undefined) {
        fp.inboundRefHash = sha256(JSON.stringify([...opts.inboundRefIds].sort()));
    }
    return fp;
}

/**
 * Map an insert op to its canonical physical gap `(parentId, slotIndex)` in `tree.childrenByParent`.
 */
function resolveInsertSlot(
    tree: LiveDocTree,
    op: ParsedInsertOp
): { parentId: string; slotIndex: number } | null {
    if (op.verb === 'prepend') {
        return { parentId: op.targetId, slotIndex: 0 };
    }
    if (op.verb === 'append') {
        const count = (tree.childrenByParent.get(op.targetId) ?? []).length;
        return { parentId: op.targetId, slotIndex: count };
    }
    const parentId = tree.treeInfos[op.targetId]?.parentID;
    if (!parentId) return null;
    const siblings = tree.childrenByParent.get(parentId) ?? [];
    const idx = siblings.indexOf(op.targetId);
    if (idx === -1) return null;
    return { parentId, slotIndex: op.verb === 'before' ? idx : idx + 1 };
}

function buildOrderedEndpointCalls(actions: ResolvedPatchAction[]): {
    endpointCalls: PlannedEndpointCall[];
    callOpIndices: Array<number | null>;
} {
    const endpointCalls: PlannedEndpointCall[] = [];
    const callOpIndices: Array<number | null> = [];
    const pushCall = (call: PlannedEndpointCall, opIndex: number | null) => {
        endpointCalls.push(call);
        callOpIndices.push(opIndex);
    };

    const updates = actions.filter((a): a is ResolvedUpdateOp => a.kind === 'update');
    const inserts = actions.filter((a): a is ResolvedInsertOp => a.kind === 'insert');
    const replaces = actions.filter((a): a is ResolvedReplaceOp => a.kind === 'replace');
    const deletes = actions.filter((a): a is ResolvedDeleteOp => a.kind === 'delete');

    if (updates.length > 0) {
        pushCall({
            endpoint: 'block.batchUpdateBlock',
            payload: {
                blocks: updates.map((u) => ({
                    id: u.targetId,
                    data: u.newData,
                    dataType: 'markdown',
                    lockType: true
                }))
            }
        }, null);
        const attrRestores = updates
            .filter((u) => Object.keys(u.preservedAttrs).length > 0)
            .map((u) => ({ id: u.targetId, attrs: u.preservedAttrs }));
        if (attrRestores.length > 0) {
            pushCall({
                endpoint: 'attr.batchSetBlockAttrs',
                payload: { blockAttrs: attrRestores }
            }, null);
        }
    }

    // Group same-(verb, targetId) inserts (mixed anchors on same slot already rejected in planner)
    const insertGroups = new Map<string, ResolvedInsertOp[]>();
    const groupOrder: string[] = [];
    for (const ins of inserts) {
        const key = `${ins.verb}:${ins.targetId}`;
        if (!insertGroups.has(key)) {
            insertGroups.set(key, []);
            groupOrder.push(key);
        }
        insertGroups.get(key)!.push(ins);
    }
    for (const key of groupOrder) {
        const group = insertGroups.get(key)!;
        const verb = group[0]!.verb;
        const ordered = verb === 'after' || verb === 'prepend' ? [...group].reverse() : group;
        for (const ins of ordered) {
            if (ins.verb === 'after') {
                pushCall({
                    endpoint: 'block.insertBlock',
                    payload: { previousID: ins.targetId, data: ins.data, dataType: 'markdown' }
                }, ins.opIndex);
            } else if (ins.verb === 'before') {
                pushCall({
                    endpoint: 'block.insertBlock',
                    payload: { nextID: ins.targetId, data: ins.data, dataType: 'markdown' }
                }, ins.opIndex);
            } else if (ins.verb === 'prepend') {
                pushCall({
                    endpoint: 'block.prependBlock',
                    payload: { parentID: ins.targetId, data: ins.data, dataType: 'markdown' }
                }, ins.opIndex);
            } else {
                pushCall({
                    endpoint: 'block.appendBlock',
                    payload: { parentID: ins.targetId, data: ins.data, dataType: 'markdown' }
                }, ins.opIndex);
            }
        }
    }

    for (const rep of replaces) {
        pushCall({
            endpoint: 'block.insertBlock',
            payload: { nextID: rep.startId, data: rep.data, dataType: 'markdown' }
        }, rep.opIndex);
    }

    for (const del of deletes) {
        pushCall({
            endpoint: 'block.deleteBlock',
            payload: { id: del.targetId }
        }, del.opIndex);
    }

    for (const rep of replaces) {
        for (const oldId of rep.replacedIds) {
            pushCall({
                endpoint: 'block.deleteBlock',
                payload: { id: oldId }
            }, rep.opIndex);
        }
    }

    return { endpointCalls, callOpIndices };
}

export interface PlanPreparationResult {
    ok: true;
    plan: StoredEditPlan;
    kernelVersion: string;
}

export interface PlanPreparationFailure {
    ok: false;
    issues: PatchIssue[];
}

export async function prepareEditPlan(
    ctx: ToolContext,
    opts: {
        docId: string;
        ops: ParsedPatchOp[];
        nowMs?: number;
    }
): Promise<PlanPreparationResult | PlanPreparationFailure> {
    const { docId, ops } = opts;
    const issues: PatchIssue[] = [];

    // 1. Kernel version gate
    const hasStructural = ops.some(
        (o) =>
            o.verb === 'before' ||
            o.verb === 'after' ||
            o.verb === 'prepend' ||
            o.verb === 'append' ||
            o.verb === 'delete' ||
            o.verb === 'replace'
    );
    const requiredKernelVersion = hasStructural
        ? MIN_STRUCTURAL_KERNEL_VERSION
        : MIN_UPDATE_KERNEL_VERSION;

    const versionResp = await ctx.callEndpoint<unknown>('system.version', {});
    const kernelVersion = extractKernelVersion(versionResp);
    if (compareKernelVersions(kernelVersion, requiredKernelVersion) < 0) {
        return {
            ok: false,
            issues: [
                {
                    opIndex: 0,
                    verb: 'parse',
                    code: 'UNSUPPORTED_KERNEL_VERSION',
                    message: `This patch requires SiYuan kernel >= ${requiredKernelVersion} (connected: ${kernelVersion})${
                        hasStructural
                            ? ' for synchronous insert/prepend/append/delete semantics.'
                            : ' for lockType update protection.'
                    }`,
                    hint: 'Upgrade SiYuan or restrict the patch to supported operations.'
                }
            ]
        };
    }

    // 2. Load live physical document tree (fail closed if any treeInfo is missing/filtered)
    const tree = await loadLiveDocTree(ctx, docId);

    // 3. Validate existence & single-document scope; collect ALL IDs that will be read or fingerprinted
    const contentIds = new Set<string>();
    const hasUnaddressedText = ops.some((o) => o.verb === 'text' && !o.targetId);
    const setContainerDescendants = new Map<string, string[]>();
    const deleteDescendants = new Map<string, string[]>();
    interface ResolvedReplaceRange {
        op: ParsedReplaceOp;
        parentId: string;
        parentType: string;
        startIdx: number;
        endIdx: number;
        replacedIds: string[];
        allSubtreeIds: string[];
        subtreeSet: Set<string>;
    }
    const replaceRanges = new Map<number, ResolvedReplaceRange>();

    for (const op of ops) {
        if (op.verb === 'replace') {
            if (op.startId === docId || op.endId === docId) {
                issues.push({
                    opIndex: op.index,
                    verb: 'replace',
                    targetId: `${op.startId}..${op.endId}`,
                    code: 'DOCUMENT_ROOT_FORBIDDEN',
                    message: `Refusing @@ replace involving document root ${docId}.`,
                    hint: 'Target direct child block IDs inside the document instead.'
                });
                continue;
            }
            const missingEndpoints: string[] = [];
            if (!tree.orderSet.has(op.startId)) missingEndpoints.push(op.startId);
            if (op.endId !== op.startId && !tree.orderSet.has(op.endId)) missingEndpoints.push(op.endId);
            if (missingEndpoints.length > 0) {
                issues.push({
                    opIndex: op.index,
                    verb: 'replace',
                    targetId: `${op.startId}..${op.endId}`,
                    code: 'BLOCK_NOT_IN_DOCUMENT',
                    message: `Range endpoint(s) not found in document ${docId}: ${missingEndpoints.join(', ')}.`,
                    hint: 'Re-read the document with `tool get-block-content <doc-id> --edit true` to get live block IDs.'
                });
                continue;
            }

            const startInfo = tree.treeInfos[op.startId]!;
            const endInfo = tree.treeInfos[op.endId]!;
            const startParentId = startInfo.parentID ?? '';
            const endParentId = endInfo.parentID ?? '';
            if (!startParentId || startParentId !== endParentId) {
                issues.push({
                    opIndex: op.index,
                    verb: 'replace',
                    targetId: `${op.startId}..${op.endId}`,
                    code: 'REPLACE_DIFFERENT_PARENTS',
                    message: `Range endpoints ${op.startId} (parent ${startParentId || 'unknown'}) and ${op.endId} (parent ${endParentId || 'unknown'}) do not share the same physical parent container.`,
                    hint: '@@ replace only covers contiguous direct siblings under one physical parent container.'
                });
                continue;
            }

            const siblings = tree.childrenByParent.get(startParentId) ?? [];
            const startIdx = siblings.indexOf(op.startId);
            const endIdx = siblings.indexOf(op.endId);
            if (startIdx === -1 || endIdx === -1 || startIdx > endIdx) {
                issues.push({
                    opIndex: op.index,
                    verb: 'replace',
                    targetId: `${op.startId}..${op.endId}`,
                    code: 'REPLACE_INVALID_ORDER',
                    message: `Range endpoint ${op.startId} does not precede (or equal) ${op.endId} under parent ${startParentId}.`,
                    hint: `Specify endpoints in document order (e.g. @@ replace ${op.endId}..${op.startId}).`
                });
                continue;
            }

            const replacedIds = siblings.slice(startIdx, endIdx + 1);
            const allSubtreeIds: string[] = [];
            const subtreeSet = new Set<string>();
            for (const rid of replacedIds) {
                if (!subtreeSet.has(rid)) {
                    subtreeSet.add(rid);
                    allSubtreeIds.push(rid);
                }
                for (const desc of collectPhysicalDescendants(tree, rid)) {
                    if (!subtreeSet.has(desc)) {
                        subtreeSet.add(desc);
                        allSubtreeIds.push(desc);
                    }
                }
            }

            const parentType = normalizeBlockType(
                startInfo.parentType ?? tree.treeInfos[startParentId]?.type ?? (startParentId === docId ? 'd' : '')
            );
            replaceRanges.set(op.index, {
                op,
                parentId: startParentId,
                parentType,
                startIdx,
                endIdx,
                replacedIds,
                allSubtreeIds,
                subtreeSet
            });

            contentIds.add(startParentId);
            for (const id of allSubtreeIds) contentIds.add(id);
            continue;
        }

        if (!('targetId' in op) || !op.targetId) continue;
        const existsInDoc = op.targetId === docId || tree.orderSet.has(op.targetId);
        if (!existsInDoc) {
            issues.push({
                opIndex: op.index,
                verb: op.verb,
                targetId: op.targetId,
                code: 'BLOCK_NOT_IN_DOCUMENT',
                message: `Target block ${op.targetId} does not exist in document ${docId}.`,
                hint: 'Re-read the document with `tool get-block-content <doc-id> --edit true` to get live block IDs.'
            });
            continue;
        }
        contentIds.add(op.targetId);

        // Always read the physical parent of delete/before/after targets so parent fingerprints have real live content!
        const parentId = tree.treeInfos[op.targetId]?.parentID;
        if (parentId && (op.verb === 'delete' || op.verb === 'before' || op.verb === 'after')) {
            contentIds.add(parentId);
        }

        if (op.verb === 'set-container') {
            const desc = collectPhysicalDescendants(tree, op.targetId);
            setContainerDescendants.set(op.targetId, desc);
            for (const d of desc) contentIds.add(d);
        } else if (op.verb === 'delete') {
            const desc = collectPhysicalDescendants(tree, op.targetId);
            deleteDescendants.set(op.targetId, desc);
            for (const d of desc) contentIds.add(d);
        }
    }

    if (hasUnaddressedText) {
        for (const id of tree.order) {
            const type = normalizeBlockType(tree.treeInfos[id]!.type);
            if (!PHYSICAL_CONTAINER_BLOCK_TYPES.has(type)) contentIds.add(id);
        }
    }

    const { textmark: tmMap, md: mdMap, attrs: attrsMap } = await fetchBlockContentsStrict(
        ctx,
        docId,
        [...contentIds],
        true
    );

    // 4. Resolve unaddressed `@@ text` ops uniquely across the document
    const resolvedTargetByOp = new Map<number, string>();
    for (const op of ops) {
        if ('targetId' in op && op.targetId) {
            resolvedTargetByOp.set(op.index, op.targetId);
            continue;
        }
        if (op.verb !== 'text') continue;

        const candidates: Array<{
            id: string;
            type: string;
            snippet: string;
            context?: string;
            supported: boolean;
            reason?: string;
        }> = [];
        for (const id of tree.order) {
            const type = normalizeBlockType(tree.treeInfos[id]!.type);
            if (PHYSICAL_CONTAINER_BLOCK_TYPES.has(type)) continue;
            const tmRaw = tmMap[id]!;
            const mdRaw = mdMap[id]!;
            const attrs = attrsMap[id]!;
            const cap = classifyBlockEditCapability({ type, attrs, textmarkKramdown: tmRaw });
            const supported = cap.mode !== 'unsupported' && EDITABLE_LEAF_TYPES.has(type);
            const mdBody = splitTrailingBlockIal(mdRaw).body;

            const buildContext = (): string | undefined => {
                if (type === 'h') return undefined;
                const headingId = findNearestPrecedingHeadingId(tree, id);
                if (!headingId || typeof mdMap[headingId] !== 'string') return undefined;
                const hBody = makeSnippet(splitTrailingBlockIal(mdMap[headingId]!).body, 50);
                return hBody ? `near ${hBody}` : undefined;
            };

            if (!supported) {
                if (mdBody.includes(op.oldText)) {
                    const context = buildContext();
                    candidates.push({
                        id,
                        type,
                        snippet: makeSnippetAround(mdBody, op.oldText, 90),
                        ...(context ? { context } : {}),
                        supported: false,
                        reason: cap.reason
                    });
                }
                continue;
            }

            // Use the exact same source representation that addressed @@ text will edit (no cross-mode fallback).
            const writeMode = resolveTextWriteMode(cap.mode, op.format);
            const searchBody = writeMode === 'textmark' ? splitTrailingBlockIal(tmRaw).body : mdBody;

            if (searchBody.includes(op.oldText)) {
                const context = buildContext();
                candidates.push({
                    id,
                    type,
                    snippet: makeSnippetAround(searchBody, op.oldText, 90),
                    ...(context ? { context } : {}),
                    supported: true,
                    reason: cap.reason
                });
            }
        }

        if (candidates.length === 0) {
            const isMultiline = op.oldText.includes('\n');
            issues.push({
                opIndex: op.index,
                verb: 'text',
                code: 'TEXT_NOT_FOUND',
                message: isMultiline
                    ? `No single editable block in document ${docId} contains this multiline text.`
                    : `Search text not found in document ${docId}.`,
                hint: isMultiline
                    ? `Each @@ text matches inside one leaf block. Inspect block IDs with \`tool get-block-content ${docId} --edit true\` if the text spans multiple blocks.`
                    : `Re-read the document with \`tool get-block-content ${docId} --edit true\` and check exact wording.`
            });
            continue;
        }
        if (candidates.length > 1) {
            issues.push({
                opIndex: op.index,
                verb: 'text',
                code: 'AMBIGUOUS_MATCH',
                message: `Search text matched ${candidates.length} blocks in document ${docId}.`,
                hint: 'Specify a target block ID on the @@ text header.',
                candidates: candidates.map(({ id, type, snippet, context }) => ({
                    id,
                    type,
                    snippet,
                    ...(context ? { context } : {})
                }))
            });
            continue;
        }
        const only = candidates[0]!;
        if (!only.supported) {
            issues.push({
                opIndex: op.index,
                verb: 'text',
                targetId: only.id,
                code: 'UNSUPPORTED_BLOCK_EDIT',
                message: `Matched block ${only.id} (type="${only.type}") does not support Markdown text edits: ${only.reason ?? 'unsupported structure'}.`,
                hint: 'Edit this block directly in SiYuan.'
            });
            continue;
        }
        resolvedTargetByOp.set(op.index, only.id);
    }

    // 5. Order-independent inter-operation conflict & physical-slot checks
    const deleteOpsByTarget = new Map<string, ParsedPatchOp[]>();
    const setOpsByTarget = new Map<string, ParsedSetOp[]>();
    const textOpsByTarget = new Map<string, ParsedTextOp[]>();
    const setContainerTargets = new Map<string, ParsedSetOp>();

    for (const op of ops) {
        const targetId = resolvedTargetByOp.get(op.index);
        if (!targetId) continue;
        if (op.verb === 'delete') {
            (deleteOpsByTarget.get(targetId) ?? deleteOpsByTarget.set(targetId, []).get(targetId)!).push(op);
        } else if (op.verb === 'set' || op.verb === 'set-container') {
            (setOpsByTarget.get(targetId) ?? setOpsByTarget.set(targetId, []).get(targetId)!).push(op);
            if (op.verb === 'set-container') setContainerTargets.set(targetId, op);
        } else if (op.verb === 'text') {
            (textOpsByTarget.get(targetId) ?? textOpsByTarget.set(targetId, []).get(targetId)!).push(op);
        }
    }

    for (const [targetId, dels] of deleteOpsByTarget.entries()) {
        for (const dup of dels.slice(1)) {
            issues.push({
                opIndex: dup.index,
                verb: 'delete',
                targetId,
                code: 'DUPLICATE_DELETE',
                message: `Duplicate @@ delete on block ${targetId} (already deleted by operation #${dels[0]!.index}).`
            });
        }
    }

    for (const [targetId, sets] of setOpsByTarget.entries()) {
        for (const dup of sets.slice(1)) {
            issues.push({
                opIndex: dup.index,
                verb: dup.verb,
                targetId,
                code: 'CONFLICTING_OPS',
                message: `Multiple replacement operations on block ${targetId} (conflicts with operation #${sets[0]!.index}).`
            });
        }
        for (const t of textOpsByTarget.get(targetId) ?? []) {
            issues.push({
                opIndex: t.index,
                verb: 'text',
                targetId,
                code: 'CONFLICTING_OPS',
                message: `@@ text on block ${targetId} conflicts with whole-block replacement in operation #${sets[0]!.index}.`
            });
        }
    }

    for (const op of ops) {
        const targetId = resolvedTargetByOp.get(op.index);
        if (!targetId) continue;

        for (const [delId, delOps] of deleteOpsByTarget.entries()) {
            const firstDel = delOps[0]!;
            if (op.index === firstDel.index) continue;
            if (targetId === delId && op.verb !== 'delete') {
                issues.push({
                    opIndex: op.index,
                    verb: op.verb,
                    targetId,
                    code: 'DEPENDENCY_CONFLICT',
                    message: `Operation #${op.index} (${op.verb}) targets block ${targetId}, which is deleted by operation #${firstDel.index}.`,
                    hint: 'Remove the conflicting operation or choose a surviving anchor.'
                });
            } else if (isPhysicalDescendantOf(tree, targetId, delId)) {
                issues.push({
                    opIndex: op.index,
                    verb: op.verb,
                    targetId,
                    code: 'DEPENDENCY_CONFLICT',
                    message: `Operation #${op.index} (${op.verb}) targets descendant ${targetId} of block ${delId}, which is deleted by operation #${firstDel.index}.`
                });
            }
        }

        for (const [containerId, setCOp] of setContainerTargets.entries()) {
            if (op.index === setCOp.index) continue;
            if (
                (targetId === containerId && (op.verb === 'prepend' || op.verb === 'append')) ||
                isPhysicalDescendantOf(tree, targetId, containerId)
            ) {
                issues.push({
                    opIndex: op.index,
                    verb: op.verb,
                    targetId,
                    code: 'DEPENDENCY_CONFLICT',
                    message: `Operation #${op.index} (${op.verb}) conflicts with @@ set-container on ancestor/container ${containerId} (operation #${setCOp.index}).`
                });
            }
        }
    }

    // Check combined deletes emptying a tab item (e.g. deleting ALL children of a tab across multiple ops)
    const deletedSet = new Set(deleteOpsByTarget.keys());
    const tabParentsTouched = new Set<string>();
    for (const delId of deletedSet) {
        const pId = tree.treeInfos[delId]?.parentID;
        if (pId && normalizeBlockType(tree.treeInfos[pId]?.type) === 'tab') {
            tabParentsTouched.add(pId);
        }
    }
    for (const tabId of tabParentsTouched) {
        const tabChildren = tree.childrenByParent.get(tabId) ?? [];
        const remaining = tabChildren.filter((cid) => !deletedSet.has(cid));
        if (remaining.length === 0) {
            const firstDel = deleteOpsByTarget.get(tabChildren[0]!)?.[0];
            issues.push({
                opIndex: firstDel?.index ?? 0,
                verb: 'delete',
                targetId: tabId,
                code: 'CANNOT_EMPTY_TAB_ITEM',
                message: `Combined @@ delete operations would remove all ${tabChildren.length} child block(s) of tab item ${tabId}.`,
                hint: 'Keep at least one body block inside each tab item, or edit tabs in SiYuan.'
            });
        }
    }

    // Check mixed-anchor writes to the same physical insert slot (e.g., adjacent `after A` + `before B`,
    // `prepend C` + `before firstChild`, or `append C` + `after lastChild`)
    const insertOps = ops.filter(
        (o): o is ParsedInsertOp =>
            o.verb === 'before' || o.verb === 'after' || o.verb === 'prepend' || o.verb === 'append'
    );
    const opsByPhysicalSlot = new Map<string, ParsedInsertOp[]>();
    for (const op of insertOps) {
        if (op.targetId !== docId && !tree.orderSet.has(op.targetId)) continue;
        const slot = resolveInsertSlot(tree, op);
        if (!slot) continue;
        const slotKey = `${slot.parentId}#${slot.slotIndex}`;
        (opsByPhysicalSlot.get(slotKey) ?? opsByPhysicalSlot.set(slotKey, []).get(slotKey)!).push(op);
    }
    for (const slotOps of opsByPhysicalSlot.values()) {
        if (slotOps.length < 2) continue;
        const firstAnchor = `${slotOps[0]!.verb}:${slotOps[0]!.targetId}`;
        const mixed = slotOps.filter((o) => `${o.verb}:${o.targetId}` !== firstAnchor);
        if (mixed.length > 0) {
            for (const m of mixed) {
                issues.push({
                    opIndex: m.index,
                    verb: m.verb,
                    targetId: m.targetId,
                    code: 'AMBIGUOUS_INSERT_SLOT',
                    message: `Operation #${m.index} (${m.verb} ${m.targetId}) targets the same physical insertion slot as operation #${slotOps[0]!.index} (${slotOps[0]!.verb} ${slotOps[0]!.targetId}).`,
                    hint: `Use the same anchor (${slotOps[0]!.verb} ${slotOps[0]!.targetId}) for all inserts into this gap so their order is unambiguous.`
                });
            }
        }
    }

    // Order-independent conflict checks involving `@@ replace`
    const replaceList = [...replaceRanges.values()];
    const conflictedReplaceOps = new Set<number>();
    for (let i = 0; i < replaceList.length; i++) {
        for (let j = i + 1; j < replaceList.length; j++) {
            const a = replaceList[i]!;
            const b = replaceList[j]!;
            if (a.parentId === b.parentId) {
                const overlaps = a.startIdx <= b.endIdx && b.startIdx <= a.endIdx;
                if (overlaps) {
                    conflictedReplaceOps.add(b.op.index);
                    issues.push({
                        opIndex: b.op.index,
                        verb: 'replace',
                        targetId: `${b.op.startId}..${b.op.endId}`,
                        code: 'OVERLAPPING_REPLACE_OPS',
                        message: `@@ replace #${b.op.index} (${b.op.startId}..${b.op.endId}) overlaps with @@ replace #${a.op.index} (${a.op.startId}..${a.op.endId}).`,
                        hint: 'Combine overlapping ranges into a single @@ replace operation.'
                    });
                    continue;
                }
                const adjacent = a.endIdx + 1 === b.startIdx || b.endIdx + 1 === a.startIdx;
                if (adjacent) {
                    const first = a.startIdx < b.startIdx ? a : b;
                    const second = a.startIdx < b.startIdx ? b : a;
                    conflictedReplaceOps.add(b.op.index);
                    issues.push({
                        opIndex: b.op.index,
                        verb: 'replace',
                        targetId: `${b.op.startId}..${b.op.endId}`,
                        code: 'ADJACENT_REPLACE_OPS',
                        message: `@@ replace #${b.op.index} (${b.op.startId}..${b.op.endId}) is immediately adjacent to @@ replace #${a.op.index} (${a.op.startId}..${a.op.endId}) under parent ${a.parentId}.`,
                        hint: `Merge adjacent ranges into a single @@ replace ${first.op.startId}..${second.op.endId}.`
                    });
                    continue;
                }
            }
            if (a.subtreeSet.has(b.parentId) || b.subtreeSet.has(a.parentId)) {
                conflictedReplaceOps.add(b.op.index);
                issues.push({
                    opIndex: b.op.index,
                    verb: 'replace',
                    targetId: `${b.op.startId}..${b.op.endId}`,
                    code: 'DEPENDENCY_CONFLICT',
                    message: `@@ replace #${b.op.index} (${b.op.startId}..${b.op.endId}) has an ancestor/descendant conflict with @@ replace #${a.op.index} (${a.op.startId}..${a.op.endId}).`,
                    hint: 'Replace either the outer sibling range or the inner range, not both.'
                });
            }
        }
    }

    for (const rep of replaceList) {
        for (const op of ops) {
            if (op.verb === 'replace') continue;
            const targetId = resolvedTargetByOp.get(op.index);
            if (!targetId) continue;

            if (rep.subtreeSet.has(targetId)) {
                issues.push({
                    opIndex: op.index,
                    verb: op.verb,
                    targetId,
                    code: 'DEPENDENCY_CONFLICT',
                    message: `Operation #${op.index} (${op.verb}) targets block ${targetId}, which falls inside @@ replace #${rep.op.index} (${rep.op.startId}..${rep.op.endId}).`,
                    hint: 'Include the edit in the @@ replace body, or split @@ replace to keep that block outside the replaced range.'
                });
                continue;
            }

            if (
                (op.verb === 'delete' || op.verb === 'set-container') &&
                (targetId === rep.parentId || isPhysicalDescendantOf(tree, rep.parentId, targetId))
            ) {
                issues.push({
                    opIndex: op.index,
                    verb: op.verb,
                    targetId,
                    code: 'DEPENDENCY_CONFLICT',
                    message: `Operation #${op.index} (${op.verb} ${targetId}) conflicts with @@ replace #${rep.op.index} inside descendant/parent ${rep.parentId}.`,
                    hint: 'Do not delete or rewrite the container enclosing an active @@ replace range.'
                });
                continue;
            }

            if (op.verb === 'before' || op.verb === 'after' || op.verb === 'prepend' || op.verb === 'append') {
                if (targetId !== docId && !tree.orderSet.has(targetId)) continue;
                const slot = resolveInsertSlot(tree, op);
                if (
                    slot &&
                    slot.parentId === rep.parentId &&
                    (slot.slotIndex === rep.startIdx || slot.slotIndex === rep.endIdx + 1)
                ) {
                    issues.push({
                        opIndex: op.index,
                        verb: op.verb,
                        targetId,
                        code: 'AMBIGUOUS_REPLACE_BOUNDARY',
                        message: `Operation #${op.index} (${op.verb} ${targetId}) inserts directly on the boundary of @@ replace #${rep.op.index} (${rep.op.startId}..${rep.op.endId}).`,
                        hint: `Include the new content directly inside @@ replace ${rep.op.startId}..${rep.op.endId}.`
                    });
                }
            }
        }
    }

    // 6. Single-operation structural, capability, and protection checks
    const actions: ResolvedPatchAction[] = [];
    const riskFlags = new Set<PlanRiskFlag>();
    const planWarnings: string[] = [];
    const fingerprints: Record<string, BlockFingerprint> = {};

    const recordFingerprint = (
        id: string,
        opts: { includeDescendants?: boolean; inboundRefIds?: string[] } = {}
    ) => {
        const prev = fingerprints[id];
        const includeDescendants = Boolean(opts.includeDescendants || prev?.descendantIdsHash !== undefined);
        const inboundRefIds = opts.inboundRefIds;
        if (prev && (!opts.includeDescendants || prev.descendantIdsHash !== undefined) && inboundRefIds === undefined) {
            return;
        }
        fingerprints[id] = buildFingerprint(tree, id, tmMap[id], attrsMap[id]!, {
            includeDescendants,
            inboundRefIds: inboundRefIds !== undefined ? inboundRefIds : undefined
        });
        if (prev?.inboundRefHash && inboundRefIds === undefined) {
            fingerprints[id]!.inboundRefHash = prev.inboundRefHash;
        }
    };

    // 6a. Grouped `@@ text` per target block
    for (const [targetId, textOps] of textOpsByTarget.entries()) {
        if (targetId === docId) {
            for (const op of textOps) {
                issues.push({
                    opIndex: op.index,
                    verb: 'text',
                    targetId,
                    code: 'DOCUMENT_ROOT_FORBIDDEN',
                    message: `Cannot target document root ${docId} with @@ text.`,
                    hint: 'Omit the block ID (`@@ text`) to search across the whole document, or pass a specific leaf block ID.'
                });
            }
            continue;
        }
        if (!tree.orderSet.has(targetId)) continue;
        if (setOpsByTarget.has(targetId) || deleteOpsByTarget.has(targetId)) continue;

        const type = normalizeBlockType(tree.treeInfos[targetId]!.type);
        const attrs = attrsMap[targetId]!;
        const tmRaw = tmMap[targetId]!;
        const mdRaw = mdMap[targetId]!;
        const cap = classifyBlockEditCapability({ type, attrs, textmarkKramdown: tmRaw });

        const unrestorable = findUnrestorableBlockAttrs(attrs, splitTrailingBlockIal(tmRaw).ialLine);
        if (unrestorable.length > 0) {
            for (const op of textOps) {
                issues.push({
                    opIndex: op.index,
                    verb: 'text',
                    targetId,
                    code: 'UNRESTORABLE_BLOCK_ATTRS',
                    message: `Refusing @@ text on ${targetId}: block carries non-restorable IAL attribute(s) (${unrestorable.join(', ')}) that Markdown update would erase.`,
                    hint: 'Edit this block directly in SiYuan to preserve its built-in metadata.'
                });
            }
            continue;
        }

        if (!EDITABLE_LEAF_TYPES.has(type) || cap.mode === 'unsupported') {
            const directKids = tree.childrenByParent.get(targetId) ?? [];
            for (const op of textOps) {
                issues.push({
                    opIndex: op.index,
                    verb: 'text',
                    targetId,
                    code: cap.isContainer ? 'TARGET_IS_CONTAINER' : 'UNSUPPORTED_BLOCK_EDIT',
                    message: `Cannot run @@ text on block ${targetId} (type="${type}"): ${cap.reason ?? 'target is not a supported leaf block'}.`,
                    hint:
                        cap.isContainer && directKids.length > 0
                            ? `Target a child leaf block instead (direct children: ${directKids.slice(0, 5).join(', ')}).`
                            : 'Edit this block directly in SiYuan.'
                });
            }
            continue;
        }

        // Reject mixed md/textmark @@ text modes on the same block so search and write never drift across sources.
        const resolvedModes = new Set(textOps.map((o) => resolveTextWriteMode(cap.mode, o.format)));
        if (resolvedModes.size > 1) {
            for (const op of textOps.slice(1)) {
                issues.push({
                    opIndex: op.index,
                    verb: 'text',
                    targetId,
                    code: 'CONFLICTING_OPS',
                    message: `Mixed md and textmark @@ text operations target block ${targetId}.`,
                    hint: 'Use one consistent source format (either md or textmark) for all @@ text edits on the same block.'
                });
            }
            continue;
        }
        const writeMode: 'md' | 'textmark' = resolveTextWriteMode(cap.mode, textOps[0]!.format);
        const { body } = splitTrailingBlockIal(writeMode === 'textmark' ? tmRaw : mdRaw);

        const spans: Array<{ op: ParsedTextOp; start: number; end: number }> = [];
        let blockFailed = false;

        for (const op of textOps) {
            const match = matchSafeTextEdit({
                body,
                oldText: op.oldText,
                newText: op.newText,
                targetType: type,
                mode: writeMode
            });
            if (!match.ok) {
                blockFailed = true;
                const needsTmHint =
                    cap.mode === 'textmark' &&
                    op.format !== 'textmark' &&
                    match.code === 'TEXT_NOT_FOUND';
                const mdBlockMatchesTextmark =
                    cap.mode === 'md' &&
                    op.format !== 'textmark' &&
                    match.code === 'TEXT_NOT_FOUND' &&
                    splitTrailingBlockIal(tmRaw).body.includes(op.oldText);
                const includeTm =
                    needsTmHint && Buffer.byteLength(tmRaw, 'utf8') <= INLINE_TEXTMARK_LIMIT_BYTES;
                const multilineHint =
                    match.code === 'TEXT_NOT_FOUND' && op.oldText.includes('\n')
                        ? ` Each @@ text matches inside one leaf block; inspect IDs with \`tool get-block-content ${docId} --edit true\` if the text spans multiple blocks.`
                        : '';
                issues.push({
                    opIndex: op.index,
                    verb: 'text',
                    targetId,
                    code: needsTmHint ? 'REQUIRES_TEXTMARK' : match.code,
                    message: needsTmHint
                        ? `Search text not found in textmark source of block ${targetId} (this block uses textmark mode).`
                        : match.message,
                    hint: needsTmHint
                        ? `Inspect the editable textmark source (\`tool get-block-content ${targetId} --range self --edit true\`) and re-submit.`
                        : mdBlockMatchesTextmark
                          ? `Match exists in textmark source, but block ${targetId} defaults to md. Re-read with default \`tool get-block-content ${targetId} --range self --edit true\` or specify \`@@ text ${targetId} textmark\`.`
                          : `${match.hint ?? ''}${multilineHint}`.trim() || undefined,
                    ...(includeTm ? { textmarkSource: splitTrailingBlockIal(tmRaw).body } : {})
                });
                continue;
            }
            spans.push({ op, start: match.start, end: match.end });
        }

        if (blockFailed || spans.length === 0) continue;

        const sortedAsc = [...spans].sort((a, b) => a.start - b.start);
        let hasOverlap = false;
        for (let i = 1; i < sortedAsc.length; i++) {
            const prev = sortedAsc[i - 1]!;
            const curr = sortedAsc[i]!;
            if (curr.start < prev.end) {
                hasOverlap = true;
                issues.push({
                    opIndex: curr.op.index,
                    verb: 'text',
                    targetId,
                    code: 'OVERLAPPING_EDIT',
                    message: `Matched text in operation #${curr.op.index} overlaps with operation #${prev.op.index} on block ${targetId}.`,
                    hint: 'Combine overlapping replacements into one @@ text or @@ set operation.'
                });
            }
        }
        if (hasOverlap) continue;

        let updatedBody = body;
        for (const s of [...spans].sort((a, b) => b.start - a.start)) {
            updatedBody = updatedBody.slice(0, s.start) + s.op.newText + updatedBody.slice(s.end);
        }

        if (type !== 'c' && type !== 'm' && containsStandaloneBlockIalLine(updatedBody)) {
            issues.push({
                opIndex: textOps[0]!.index,
                verb: 'text',
                targetId,
                code: 'TEXT_INJECTS_BLOCK_SYNTAX',
                message: '@@ text cannot introduce a standalone block-level Kramdown IAL line (`{: ...}`).',
                hint: 'Use `api attr.setBlockAttrs` for block-level attributes. Inline span IALs on the same line as an inline element remain allowed.'
            });
            continue;
        }

        const postCheck = validateLeafSetContent({
            targetType: type,
            currentBody: body,
            newContent: updatedBody
        });
        if (!postCheck.ok) {
            issues.push({
                opIndex: textOps[0]!.index,
                verb: 'text',
                targetId,
                code: postCheck.code,
                message: postCheck.message,
                hint: postCheck.hint
            });
            continue;
        }

        recordFingerprint(targetId);
        actions.push({
            kind: 'update',
            opIndices: textOps.map((o) => o.index),
            targetId,
            targetType: type,
            isContainer: false,
            writeMode,
            oldBody: body,
            newData: updatedBody,
            preservedAttrs: extractPreservedAttrs(attrs),
            preview: {
                oldSnippet: makeSnippet(body),
                newSnippet: makeSnippet(updatedBody),
                replacements: textOps.map((o) => ({ oldText: o.oldText, newText: o.newText }))
            },
            wasEmptyParagraph: type === 'p' && isEmptyParagraphBody(body)
        });
    }

    // 6b. `set` and `set-container`
    for (const [targetId, sets] of setOpsByTarget.entries()) {
        if (sets.length !== 1) continue;
        const op = sets[0]!;
        if (textOpsByTarget.has(targetId) || deleteOpsByTarget.has(targetId)) continue;
        if (targetId !== docId && !tree.orderSet.has(targetId)) continue;

        const type = normalizeBlockType(tree.treeInfos[targetId]!.type);
        const attrs = attrsMap[targetId]!;
        const tmRaw = tmMap[targetId] ?? '';
        const mdRaw = mdMap[targetId] ?? tmRaw;
        const cap = classifyBlockEditCapability({ type, attrs, textmarkKramdown: tmRaw });

        if (op.verb === 'set') {
            if (type === 'd') {
                issues.push({
                    opIndex: op.index,
                    verb: 'set',
                    targetId,
                    code: 'DOCUMENT_ROOT_FORBIDDEN',
                    message: `Refusing @@ set on document root ${targetId}.`,
                    hint: 'Target individual child blocks, or check `tool brute-edit <doc-id> --check true` for clean drafts.'
                });
                continue;
            }
            if (cap.isContainer) {
                const directKids = tree.childrenByParent.get(targetId) ?? [];
                issues.push({
                    opIndex: op.index,
                    verb: 'set',
                    targetId,
                    code: 'TARGET_IS_CONTAINER',
                    message: `Block ${targetId} is a container (type="${type}"), not a leaf block.`,
                    hint:
                        directKids.length > 0
                            ? `Use @@ set on a leaf child ID (direct children: ${directKids.slice(0, 6).join(', ')}), or use @@ set-container ${targetId} to replace the entire container.`
                            : `Use @@ set-container ${targetId} if you intentionally want to replace the container.`
                });
                continue;
            }
            if (!EDITABLE_LEAF_TYPES.has(type) || cap.mode === 'unsupported') {
                issues.push({
                    opIndex: op.index,
                    verb: 'set',
                    targetId,
                    code: 'UNSUPPORTED_BLOCK_EDIT',
                    message: `Block ${targetId} (type="${type}") cannot be updated with @@ set: ${cap.reason ?? 'unsupported block type'}.`,
                    hint: 'Edit this block directly in SiYuan; you may still use it as a @@ before / @@ after anchor.'
                });
                continue;
            }
            if (cap.mode === 'textmark' && op.format !== 'textmark') {
                const includeTm = Buffer.byteLength(tmRaw, 'utf8') <= INLINE_TEXTMARK_LIMIT_BYTES;
                issues.push({
                    opIndex: op.index,
                    verb: 'set',
                    targetId,
                    code: 'REQUIRES_TEXTMARK',
                    message: `Block ${targetId} requires textmark mode (${cap.reason}).`,
                    hint: 'Re-submit as `@@ set <id> textmark` to avoid losing inline span attributes or rich inline elements.',
                    ...(includeTm ? { textmarkSource: splitTrailingBlockIal(tmRaw).body } : {})
                });
                continue;
            }

            const unrestorable = findUnrestorableBlockAttrs(attrs, splitTrailingBlockIal(tmRaw).ialLine);
            if (unrestorable.length > 0) {
                issues.push({
                    opIndex: op.index,
                    verb: 'set',
                    targetId,
                    code: 'UNRESTORABLE_BLOCK_ATTRS',
                    message: `Refusing @@ set on ${targetId}: block carries non-restorable IAL attribute(s) (${unrestorable.join(', ')}) that Markdown update would erase.`,
                    hint: 'Edit this block directly in SiYuan to preserve its built-in metadata.'
                });
                continue;
            }

            const writeMode: 'md' | 'textmark' = op.format === 'textmark' ? 'textmark' : 'md';
            const currentBody = splitTrailingBlockIal(writeMode === 'textmark' ? tmRaw : mdRaw).body;
            if (type !== 'c' && type !== 'm' && containsStandaloneBlockIalLine(op.content)) {
                issues.push({
                    opIndex: op.index,
                    verb: 'set',
                    targetId,
                    code: 'TEXT_INJECTS_BLOCK_SYNTAX',
                    message: '@@ set cannot include a standalone block-level Kramdown IAL line (`{: ...}`).',
                    hint: 'Use `api attr.setBlockAttrs` for block-level attributes. Inline span IALs on the same line as an inline element remain allowed.'
                });
                continue;
            }
            const singleCheck = validateLeafSetContent({
                targetType: type,
                currentBody,
                newContent: op.content
            });
            if (!singleCheck.ok) {
                issues.push({
                    opIndex: op.index,
                    verb: 'set',
                    targetId,
                    code: singleCheck.code,
                    message: singleCheck.message,
                    hint: singleCheck.hint
                });
                continue;
            }

            recordFingerprint(targetId);
            actions.push({
                kind: 'update',
                opIndices: [op.index],
                targetId,
                targetType: type,
                isContainer: false,
                writeMode,
                oldBody: currentBody,
                newData: op.content,
                preservedAttrs: extractPreservedAttrs(attrs),
                preview: {
                    oldSnippet: makePreviewSnippet(currentBody),
                    newSnippet: makePreviewSnippet(op.content)
                },
                wasEmptyParagraph: type === 'p' && isEmptyParagraphBody(currentBody)
            });
            continue;
        }

        // `set-container`
        if (type === 'd') {
            issues.push({
                opIndex: op.index,
                verb: 'set-container',
                targetId,
                code: 'DOCUMENT_ROOT_FORBIDDEN',
                message: `Refusing @@ set-container on document root ${targetId}.`,
                hint: 'Document root rewrites regenerate all child IDs; target sub-blocks or use `tool brute-edit` on clean plain-block drafts.'
            });
            continue;
        }
        if (!SET_CONTAINER_ALLOWED_TYPES.has(type)) {
            issues.push({
                opIndex: op.index,
                verb: 'set-container',
                targetId,
                code: 'UNSUPPORTED_CONTAINER_EDIT',
                message: `Block ${targetId} (type="${type}") cannot be replaced with @@ set-container.`,
                hint: EDITABLE_LEAF_TYPES.has(type)
                    ? `Use @@ set ${targetId} for leaf blocks.`
                    : 'Edit this structure directly in SiYuan.'
            });
            continue;
        }
        if (cap.mode === 'textmark' && op.format !== 'textmark') {
            const includeTm = Buffer.byteLength(tmRaw, 'utf8') <= INLINE_TEXTMARK_LIMIT_BYTES;
            issues.push({
                opIndex: op.index,
                verb: 'set-container',
                targetId,
                code: 'REQUIRES_TEXTMARK',
                message: `Container ${targetId} (type="${type}") requires textmark mode (${cap.reason}).`,
                hint: 'Re-submit as `@@ set-container <id> textmark`.',
                ...(includeTm ? { textmarkSource: splitTrailingBlockIal(tmRaw).body } : {})
            });
            continue;
        }

        const unrestorable = findUnrestorableBlockAttrs(attrs, splitTrailingBlockIal(tmRaw).ialLine);
        if (unrestorable.length > 0) {
            issues.push({
                opIndex: op.index,
                verb: 'set-container',
                targetId,
                code: 'UNRESTORABLE_BLOCK_ATTRS',
                message: `Refusing @@ set-container on ${targetId}: container carries non-restorable IAL attribute(s) (${unrestorable.join(', ')}) that Markdown update would erase.`,
                hint: 'Target individual leaf child blocks or edit this container directly in SiYuan.'
            });
            continue;
        }

        const closureCheck = validateContainerSetContent({ targetType: type, newContent: op.content });
        if (!closureCheck.ok) {
            issues.push({
                opIndex: op.index,
                verb: 'set-container',
                targetId,
                code: closureCheck.code,
                message: closureCheck.message,
                hint: closureCheck.hint
            });
            continue;
        }

        const descendants = setContainerDescendants.get(targetId) ?? [];
        const protectedReasons: string[] = [];
        let descendantRequiresTextmark = false;

        for (const descId of descendants) {
            const descType = normalizeBlockType(tree.treeInfos[descId]!.type);
            const descAttrs = attrsMap[descId]!;
            const descTm = tmMap[descId]!;
            const descCap = classifyBlockEditCapability({
                type: descType,
                attrs: descAttrs,
                textmarkKramdown: descTm
            });
            if (descCap.mode === 'textmark') descendantRequiresTextmark = true;
            if (descCap.mode === 'unsupported' && descType !== 'tb') {
                protectedReasons.push(`unsupported descendant ${descId} (type="${descType}")`);
            }
            const descNonSysAttrs = Object.keys(descAttrs).filter((k) => k !== 'id' && k !== 'updated');
            const descIalKeys = getNonSystemIalKeys(splitTrailingBlockIal(descTm).ialLine);
            if (descNonSysAttrs.length > 0 || descIalKeys.length > 0) {
                protectedReasons.push(
                    `descendant ${descId} has protected attrs (${[...new Set([...descNonSysAttrs, ...descIalKeys])].join(', ')})`
                );
            }
        }

        if (descendantRequiresTextmark && op.format !== 'textmark' && protectedReasons.length === 0) {
            const includeTm = Buffer.byteLength(tmRaw, 'utf8') <= INLINE_TEXTMARK_LIMIT_BYTES;
            issues.push({
                opIndex: op.index,
                verb: 'set-container',
                targetId,
                code: 'REQUIRES_TEXTMARK',
                message: `Container ${targetId} (type="${type}") contains descendant(s) requiring textmark mode.`,
                hint: 'Re-submit as `@@ set-container <id> textmark`, or edit individual child blocks instead.',
                ...(includeTm ? { textmarkSource: splitTrailingBlockIal(tmRaw).body } : {})
            });
            continue;
        }

        const { refTargetIds, truncated: refsTruncated } = await checkInboundRefs(ctx, descendants);
        if (refsTruncated) {
            protectedReasons.push('inbound refs query hit truncation cap (failing closed)');
        } else if (refTargetIds.length > 0) {
            protectedReasons.push(`descendants have inbound refs (${refTargetIds.slice(0, 5).join(', ')})`);
        }

        const { blockIdsWithSpanIal, truncated: spansTruncated } = await checkSpanIals(ctx, descendants);
        if (spansTruncated) {
            protectedReasons.push('span IAL query hit truncation cap (failing closed)');
        } else if (blockIdsWithSpanIal.length > 0) {
            protectedReasons.push(`descendants have inline span IALs (${blockIdsWithSpanIal.slice(0, 5).join(', ')})`);
        }

        if (protectedReasons.length > 0) {
            issues.push({
                opIndex: op.index,
                verb: 'set-container',
                targetId,
                code: 'CONTAINER_HAS_PROTECTED_DESCENDANTS',
                message: `Refusing @@ set-container on ${targetId}: SiYuan re-pins child IDs by position on Markdown update, which would mis-bind or drop protected descendants (${protectedReasons.slice(0, 4).join('; ')}).`,
                hint: 'Edit individual child blocks using @@ text, @@ set, @@ before, @@ after, or @@ delete to preserve child identities.'
            });
            continue;
        }

        const writeMode: 'md' | 'textmark' = op.format === 'textmark' ? 'textmark' : 'md';
        const oldContainerBody = splitTrailingBlockIal(writeMode === 'textmark' ? tmRaw : mdRaw).body;

        riskFlags.add('has-set-container');
        const rebindWarning = `set-container on ${targetId} (${descendants.length} descendant(s)): SiYuan re-pins child block IDs by position; reordering or prepending changes child identities.`;
        planWarnings.push(rebindWarning);
        recordFingerprint(targetId, { includeDescendants: true, inboundRefIds: refTargetIds });
        for (const d of descendants) recordFingerprint(d);

        actions.push({
            kind: 'update',
            opIndices: [op.index],
            targetId,
            targetType: type,
            isContainer: true,
            writeMode,
            oldBody: oldContainerBody,
            newData: op.content,
            preservedAttrs: extractPreservedAttrs(attrs),
            preview: {
                oldSnippet: makePreviewSnippet(oldContainerBody),
                newSnippet: makePreviewSnippet(op.content),
                warning: rebindWarning
            },
            wasEmptyParagraph: false
        });
    }

    // 6c. `before`, `after`, `prepend`, `append`
    for (const op of insertOps) {
        const targetId = op.targetId;
        if (targetId !== docId && !tree.orderSet.has(targetId)) continue;
        const targetType = normalizeBlockType(tree.treeInfos[targetId]!.type);

        if (op.verb === 'before' || op.verb === 'after') {
            if (targetId === docId || targetType === 'd') {
                issues.push({
                    opIndex: op.index,
                    verb: op.verb,
                    targetId,
                    code: 'INVALID_ANCHOR',
                    message: `Cannot insert ${op.verb} document root ${targetId} (document has no siblings).`,
                    hint: `Use @@ prepend ${targetId} or @@ append ${targetId} to insert inside the document.`
                });
                continue;
            }
            // SiYuan v3.8.10 kernel/treenode/heading.go IsSelfFolded: fold=="1" && heading-fold!="1".
            // `insertBlock(previousID=foldedHeading)` redirects to the end of the heading's section,
            // breaking preview position and reversing consecutive `@@ after` insertions.
            const targetAttrs = attrsMap[targetId];
            if (
                op.verb === 'after' &&
                targetType === 'h' &&
                targetAttrs?.['fold'] === '1' &&
                targetAttrs?.['heading-fold'] !== '1'
            ) {
                issues.push({
                    opIndex: op.index,
                    verb: op.verb,
                    targetId,
                    code: 'FOLDED_HEADING_AFTER_UNSUPPORTED',
                    message: `Cannot use @@ after on self-folded heading ${targetId}: SiYuan redirects inserts after a folded heading to the end of its section.`,
                    hint: 'Unfold the heading first, or anchor after a specific surviving physical block inside or after the section.'
                });
                continue;
            }
            const info = tree.treeInfos[targetId]!;
            const parentId = info.parentID ?? '';
            const parentType = normalizeBlockType(info.parentType);
            if (!parentId) {
                issues.push({
                    opIndex: op.index,
                    verb: op.verb,
                    targetId,
                    code: 'INVALID_ANCHOR',
                    message: `Cannot determine physical parent container for anchor ${targetId}.`
                });
                continue;
            }
            const parentCheck = validateInsertForParent({ parentType, content: op.content });
            if (!parentCheck.ok) {
                issues.push({
                    opIndex: op.index,
                    verb: op.verb,
                    targetId,
                    code: parentCheck.code,
                    message: parentCheck.message,
                    hint: parentCheck.hint
                });
                continue;
            }

            riskFlags.add('has-structural-writes');
            recordFingerprint(targetId);
            recordFingerprint(parentId, { includeDescendants: true });
            actions.push({
                kind: 'insert',
                opIndex: op.index,
                verb: op.verb,
                targetId,
                targetType,
                parentId,
                parentType,
                preInsertParentChildren: [...(tree.childrenByParent.get(parentId) ?? [])],
                data: op.content,
                preview: {
                    locationSummary:
                        parentType === 'l'
                            ? `Insert sibling list item ${op.verb} ${targetId} (inside list ${parentId})`
                            : parentType === 'i'
                              ? `Insert sibling block ${op.verb} ${targetId} inside list item ${parentId}`
                              : `Insert sibling block ${op.verb} ${targetId} (parent: ${parentType} ${parentId})`,
                    contentSnippet: makePreviewSnippet(op.content)
                }
            });
            continue;
        }

        // prepend | append
        if (!PREPEND_APPEND_CONTAINER_TYPES.has(targetType)) {
            issues.push({
                opIndex: op.index,
                verb: op.verb,
                targetId,
                code: 'INVALID_CONTAINER',
                message: `Target ${targetId} is type "${targetType}", which cannot accept @@ ${op.verb}.`,
                hint:
                    targetType === 'p' || targetType === 'h'
                        ? `Use @@ ${op.verb === 'prepend' ? 'before' : 'after'} ${targetId} to insert a sibling, or target a container ID.`
                        : 'Target a supported container (d, b, l, i, s, callout, tab) or edit this structure in SiYuan.'
            });
            continue;
        }
        const containerCheck = validateInsertForParent({ parentType: targetType, content: op.content });
        if (!containerCheck.ok) {
            issues.push({
                opIndex: op.index,
                verb: op.verb,
                targetId,
                code: containerCheck.code,
                message: containerCheck.message,
                hint: containerCheck.hint
            });
            continue;
        }

        riskFlags.add('has-structural-writes');
        recordFingerprint(targetId, { includeDescendants: true });
        actions.push({
            kind: 'insert',
            opIndex: op.index,
            verb: op.verb,
            targetId,
            targetType,
            parentId: targetId,
            parentType: targetType,
            preInsertParentChildren: [...(tree.childrenByParent.get(targetId) ?? [])],
            data: op.content,
            preview: {
                locationSummary: `${op.verb === 'prepend' ? 'Prepend at start of' : 'Append at end of'} ${targetType} ${targetId}`,
                contentSnippet: makePreviewSnippet(op.content)
            }
        });
    }

    // 6d. `delete`
    for (const [targetId, dels] of deleteOpsByTarget.entries()) {
        if (dels.length !== 1) continue;
        const op = dels[0]!;
        if (targetId === docId) {
            issues.push({
                opIndex: op.index,
                verb: 'delete',
                targetId,
                code: 'DOCUMENT_ROOT_FORBIDDEN',
                message: `Refusing @@ delete on document root ${targetId}.`,
                hint: 'Use `siyuan-cli api filetree.removeDocByID` to remove a document.'
            });
            continue;
        }
        if (!tree.orderSet.has(targetId)) continue;

        const targetType = normalizeBlockType(tree.treeInfos[targetId]!.type);
        const parentId = tree.treeInfos[targetId]!.parentID ?? '';
        const descendants = deleteDescendants.get(targetId) ?? [];
        const subtreeIds = [targetId, ...descendants];

        const { refTargetIds, truncated: refsTruncated } = await checkInboundRefs(ctx, subtreeIds);
        if (refsTruncated) {
            issues.push({
                opIndex: op.index,
                verb: 'delete',
                targetId,
                code: 'REFS_CHECK_TRUNCATED',
                message: `Inbound reference check for deleting ${targetId} hit the SQL limit; refusing to assume no references exist.`,
                hint: 'Check backlinks manually with `tool search-backlinks` before deleting.'
            });
            continue;
        }

        const bindingWarnings: string[] = [];
        if (refTargetIds.length > 0) {
            bindingWarnings.push(`${refTargetIds.length} block(s) have inbound refs (${refTargetIds.slice(0, 4).join(', ')})`);
        }
        const avBlocks = subtreeIds.filter((id) => Boolean(attrsMap[id]?.['custom-avs']));
        if (avBlocks.length > 0) {
            bindingWarnings.push(`${avBlocks.length} block(s) have database bindings (custom-avs)`);
        }
        const flashcardBlocks = subtreeIds.filter((id) => Boolean(attrsMap[id]?.['custom-riff-decks']));
        if (flashcardBlocks.length > 0) {
            bindingWarnings.push(`${flashcardBlocks.length} block(s) have flashcards (custom-riff-decks)`);
        }
        if (bindingWarnings.length > 0) {
            planWarnings.push(`Delete ${targetId}: ${bindingWarnings.join('; ')}.`);
        }

        riskFlags.add('has-delete');
        riskFlags.add('has-structural-writes');
        recordFingerprint(targetId, { includeDescendants: true, inboundRefIds: refTargetIds });
        if (parentId) {
            recordFingerprint(parentId, { includeDescendants: true });
        }

        actions.push({
            kind: 'delete',
            opIndex: op.index,
            targetId,
            targetType,
            parentId,
            descendantCount: descendants.length,
            preview: {
                summary:
                    descendants.length > 0
                        ? `Delete ${targetType} ${targetId} and ${descendants.length} descendant block(s)${bindingWarnings.length > 0 ? ` [WARN: ${bindingWarnings.join('; ')}]` : ''}`
                        : `Delete ${targetType} ${targetId}${bindingWarnings.length > 0 ? ` [WARN: ${bindingWarnings.join('; ')}]` : ''}`
            }
        });
    }

    // 6e. `replace` (contiguous same-parent physical sibling range)
    const FOLD_ONLY_ATTRS = new Set(['fold', 'heading-fold']);
    for (const rep of replaceList) {
        if (conflictedReplaceOps.has(rep.op.index)) continue;
        const rangeLabel = `${rep.op.startId}..${rep.op.endId}`;

        const parentCheck = validateInsertForParent({
            parentType: rep.parentType,
            content: rep.op.content
        });
        if (!parentCheck.ok) {
            issues.push({
                opIndex: rep.op.index,
                verb: 'replace',
                targetId: rangeLabel,
                code: parentCheck.code,
                message: parentCheck.message,
                hint: parentCheck.hint
            });
            continue;
        }

        const { refTargetIds, truncated: refsTruncated } = await checkInboundRefs(ctx, rep.allSubtreeIds);
        if (refsTruncated) {
            issues.push({
                opIndex: rep.op.index,
                verb: 'replace',
                targetId: rangeLabel,
                code: 'REFS_CHECK_TRUNCATED',
                message: `Inbound reference check for @@ replace ${rangeLabel} hit the SQL limit; refusing to assume no references exist.`,
                hint: 'Inspect backlinks with `tool search-backlinks` or edit smaller sub-ranges.'
            });
            continue;
        }
        if (refTargetIds.length > 0) {
            issues.push({
                opIndex: rep.op.index,
                verb: 'replace',
                targetId: rangeLabel,
                code: 'REPLACE_HAS_INBOUND_REFS',
                message: `Refusing @@ replace ${rangeLabel}: ${refTargetIds.length} block(s) in this range have inbound references (${refTargetIds.slice(0, 5).join(', ')}).`,
                hint: 'Split @@ replace around referenced block(s) and keep their IDs with @@ set / @@ text, or delete explicitly with @@ delete.'
            });
            continue;
        }

        const unsupportedBlocks: string[] = [];
        const protectedAttrBlocks: string[] = [];
        let foldedBlockCount = 0;

        for (const bid of rep.allSubtreeIds) {
            const bType = normalizeBlockType(tree.treeInfos[bid]!.type);
            const bAttrs = attrsMap[bid]!;
            const bTm = tmMap[bid]!;
            if (
                OPAQUE_ANCHOR_ONLY_TYPES.has(bType) ||
                bType === 't' ||
                bType === 'tabs' ||
                bType === 'tab'
            ) {
                unsupportedBlocks.push(`${bid} (${bType})`);
            }
            const nonSysKeys = new Set<string>([
                ...Object.keys(bAttrs).filter((k) => k !== 'id' && k !== 'updated'),
                ...getNonSystemIalKeys(splitTrailingBlockIal(bTm).ialLine)
            ]);
            const hasFold = nonSysKeys.has('fold') || nonSysKeys.has('heading-fold');
            if (hasFold) foldedBlockCount++;
            const protectedKeys = [...nonSysKeys].filter((k) => !FOLD_ONLY_ATTRS.has(k)).sort();
            if (protectedKeys.length > 0) {
                protectedAttrBlocks.push(`${bid} (${protectedKeys.join(', ')})`);
            }
        }

        if (unsupportedBlocks.length > 0) {
            issues.push({
                opIndex: rep.op.index,
                verb: 'replace',
                targetId: rangeLabel,
                code: 'REPLACE_HAS_UNSUPPORTED_BLOCKS',
                message: `Refusing @@ replace ${rangeLabel}: range contains block type(s) that cannot be safely replaced as Markdown (${unsupportedBlocks.slice(0, 5).join(', ')}).`,
                hint: 'Split @@ replace around opaque/table/tabs blocks, or edit them directly in SiYuan.'
            });
            continue;
        }
        if (protectedAttrBlocks.length > 0) {
            issues.push({
                opIndex: rep.op.index,
                verb: 'replace',
                targetId: rangeLabel,
                code: 'REPLACE_HAS_PROTECTED_ATTRS',
                message: `Refusing @@ replace ${rangeLabel}: range contains block(s) with protected block-level attributes (${protectedAttrBlocks.slice(0, 5).join('; ')}).`,
                hint: 'Split @@ replace around block(s) carrying custom-*, bookmark, name, alias, memo, style, or database/flashcard attributes so their IDs and attributes are preserved.'
            });
            continue;
        }

        const totalRemovedCount = rep.allSubtreeIds.length;
        const baseWarning =
            rep.replacedIds.length === 1
                ? `Replace 1 block (${rep.op.startId}, ${totalRemovedCount} total block(s)) — old block ID(s) will be destroyed (use @@ set ${rep.op.startId} only for single-block in-place edits that keep the ID).`
                : `Replace ${rep.replacedIds.length} sibling block(s) (${rangeLabel}, ${totalRemovedCount} total block(s)) — all old block IDs in this range will be destroyed and recreated.`;
        const warning =
            foldedBlockCount > 0
                ? `${baseWarning} Fold state on ${foldedBlockCount} block(s) will be reset.`
                : baseWarning;

        riskFlags.add('has-replace');
        riskFlags.add('has-structural-writes');
        planWarnings.push(warning);

        recordFingerprint(rep.parentId, { includeDescendants: true });
        for (const bid of rep.allSubtreeIds) {
            recordFingerprint(bid, { includeDescendants: true });
        }

        actions.push({
            kind: 'replace',
            opIndex: rep.op.index,
            startId: rep.op.startId,
            endId: rep.op.endId,
            parentId: rep.parentId,
            parentType: rep.parentType,
            replacedIds: [...rep.replacedIds],
            totalRemovedCount,
            preInsertParentChildren: [...(tree.childrenByParent.get(rep.parentId) ?? [])],
            data: rep.op.content,
            preview: {
                locationSummary: `parent: ${rep.parentType} ${rep.parentId}`,
                rangeSummary: `Replace ${rep.replacedIds.length} sibling block(s) (${totalRemovedCount} total block(s))`,
                contentSnippet: makePreviewSnippet(rep.op.content),
                warning
            }
        });
    }

    if (issues.length > 0) {
        return { ok: false, issues };
    }

    // Best-effort neutral proximity context (`near <heading>`) for leaf update previews.
    // Never added to `fetchBlockContentsStrict` so permission-filtered neighbors cannot fail a valid patch.
    const headingIdByAction = new Map<ResolvedUpdateOp, string>();
    const missingHeadingIds = new Set<string>();
    for (const action of actions) {
        if (action.kind !== 'update' || action.isContainer || action.targetType === 'h') continue;
        const hId = findNearestPrecedingHeadingId(tree, action.targetId);
        if (!hId) continue;
        headingIdByAction.set(action, hId);
        if (typeof mdMap[hId] !== 'string') missingHeadingIds.add(hId);
    }
    const extraHeadingMd: Record<string, string> = {};
    if (missingHeadingIds.size > 0) {
        try {
            const fetched = await ctx.callEndpoint<Record<string, string>>('block.getBlockKramdowns', {
                ids: [...missingHeadingIds],
                mode: 'md'
            });
            if (fetched && typeof fetched === 'object') Object.assign(extraHeadingMd, fetched);
        } catch {
            // Advisory preview context is strictly best-effort
        }
    }
    for (const [action, hId] of headingIdByAction.entries()) {
        const rawHeading = mdMap[hId] ?? extraHeadingMd[hId];
        if (typeof rawHeading !== 'string') continue;
        const headingText = makeSnippet(splitTrailingBlockIal(rawHeading).body, 60);
        if (headingText) {
            action.preview.context = `near ${headingText}`;
        }
    }

    const { endpointCalls, callOpIndices } = buildOrderedEndpointCalls(actions);
    if (actions.length === 0 || endpointCalls.length === 0) {
        return {
            ok: false,
            issues: [
                {
                    opIndex: 0,
                    verb: 'parse',
                    code: 'NO_EXECUTABLE_ACTIONS',
                    message: 'Patch produced no executable operations.'
                }
            ]
        };
    }
    const operations: OperationKind[] = [];
    if (actions.some((a) => a.kind === 'update')) operations.push('edit');
    if (actions.some((a) => a.kind === 'insert' || a.kind === 'replace')) operations.push('add');
    if (actions.some((a) => a.kind === 'delete' || a.kind === 'replace')) operations.push('delete');

    const nowMs = opts.nowMs ?? Date.now();
    const wsName = ctx.workspaceIdentity?.name ?? 'ad-hoc';
    const wsBaseUrl = ctx.workspaceIdentity?.baseUrl ?? '';
    const highRisk =
        riskFlags.has('has-delete') ||
        riskFlags.has('has-set-container') ||
        riskFlags.has('has-replace');

    const plan: StoredEditPlan = {
        schemaVersion: 1,
        planId: generatePlanId(),
        status: 'ready',
        createdAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + DEFAULT_PLAN_TTL_MS).toISOString(),
        workspaceName: wsName,
        workspaceFingerprint: computeWorkspaceFingerprint(wsName, wsBaseUrl),
        docId: tree.docId,
        docTitle: tree.docTitle,
        ...(tree.docBox !== undefined ? { docBox: tree.docBox } : {}),
        ...(tree.docPath !== undefined ? { docPath: tree.docPath } : {}),
        requiredKernelVersion,
        riskFlags: [...riskFlags],
        highRisk,
        warnings: planWarnings,
        actions,
        endpointCalls,
        callOpIndices,
        fingerprints,
        summary: {
            updates: actions.filter((a) => a.kind === 'update').length,
            inserts: actions.filter((a) => a.kind === 'insert').length,
            deletes: actions.filter((a) => a.kind === 'delete').length,
            replaces: actions.filter((a) => a.kind === 'replace').length,
            operations
        }
    };

    return { ok: true, plan, kernelVersion };
}

/**
 * Re-verify live tree fingerprints AND inbound-ref/dependency invariants immediately before execution
 * (and AFTER approval completes) so concurrent edits or newly added inbound refs are never overwritten.
 */
export async function verifyPlanFreshness(
    ctx: ToolContext,
    plan: StoredEditPlan
): Promise<{ fresh: true } | { fresh: false; staleBlocks: Array<{ id: string; reason: string }> }> {
    const tree = await loadLiveDocTree(ctx, plan.docId);
    const trackedIds = Object.keys(plan.fingerprints);
    const staleBlocks: Array<{ id: string; reason: string }> = [];

    if (
        (plan.docBox !== undefined && tree.docBox !== plan.docBox) ||
        (plan.docPath !== undefined && tree.docPath !== plan.docPath)
    ) {
        const locationDiffs: string[] = [];
        if (plan.docBox !== undefined && tree.docBox !== plan.docBox) {
            locationDiffs.push(`notebook changed (${plan.docBox} -> ${tree.docBox ?? 'unknown'})`);
        }
        if (plan.docPath !== undefined && tree.docPath !== plan.docPath) {
            locationDiffs.push(`path changed (${plan.docPath} -> ${tree.docPath ?? 'unknown'})`);
        }
        staleBlocks.push({ id: plan.docId, reason: locationDiffs.join(', ') });
        return { fresh: false, staleBlocks };
    }

    const existingIds: string[] = [];
    for (const id of trackedIds) {
        if (id !== plan.docId && !tree.orderSet.has(id)) {
            staleBlocks.push({ id, reason: 'block no longer exists in document' });
        } else {
            existingIds.push(id);
        }
    }

    if (existingIds.length > 0) {
        const { textmark: tmMap, attrs: attrsMap } = await fetchBlockContentsStrict(
            ctx,
            plan.docId,
            existingIds,
            false
        );

        for (const id of existingIds) {
            const expected = plan.fingerprints[id]!;
            let inboundRefIds: string[] | undefined;

            if (expected.inboundRefHash !== undefined) {
                const isSetContainer = plan.actions.some(
                    (a) => a.kind === 'update' && a.isContainer && a.targetId === id
                );
                const descendants = collectPhysicalDescendants(tree, id);
                const refScope = isSetContainer ? descendants : [id, ...descendants];
                const { refTargetIds, truncated } = await checkInboundRefs(ctx, refScope);
                if (truncated) {
                    staleBlocks.push({ id, reason: 'inbound refs re-check hit SQL truncation cap' });
                    continue;
                }
                inboundRefIds = refTargetIds;

                // For set-container, also re-check newly added span IALs on descendants
                if (isSetContainer && descendants.length > 0) {
                    const { blockIdsWithSpanIal, truncated: spanTrunc } = await checkSpanIals(ctx, descendants);
                    if (spanTrunc || blockIdsWithSpanIal.length > 0) {
                        staleBlocks.push({
                            id,
                            reason: spanTrunc
                                ? 'descendant span IAL re-check hit SQL truncation cap'
                                : `descendant span IAL added (${blockIdsWithSpanIal.slice(0, 4).join(', ')})`
                        });
                        continue;
                    }
                }
            }

            const current = buildFingerprint(tree, id, tmMap[id], attrsMap[id]!, {
                includeDescendants: expected.descendantIdsHash !== undefined,
                inboundRefIds
            });

            const diffs: string[] = [];
            if (current.type !== expected.type) diffs.push(`type changed (${expected.type} -> ${current.type})`);
            if (current.parentId !== expected.parentId) diffs.push('parent changed');
            if (current.previousId !== expected.previousId || current.nextId !== expected.nextId) {
                diffs.push('neighbor position changed');
            }
            if (expected.contentHash !== undefined && current.contentHash !== expected.contentHash) {
                diffs.push('content modified');
            }
            if (current.attrsHash !== expected.attrsHash) diffs.push('attributes modified');
            if (
                expected.descendantIdsHash !== undefined &&
                current.descendantIdsHash !== expected.descendantIdsHash
            ) {
                diffs.push('descendant structure changed');
            }
            if (
                expected.inboundRefHash !== undefined &&
                current.inboundRefHash !== expected.inboundRefHash
            ) {
                diffs.push('inbound references changed');
            }
            if (diffs.length > 0) {
                staleBlocks.push({ id, reason: diffs.join(', ') });
            }
        }
    }

    // Re-check inbound references across every `@@ replace` range before execution
    for (const action of plan.actions) {
        if (action.kind !== 'replace') continue;
        const liveRangeIds: string[] = [];
        const seen = new Set<string>();
        for (const rid of action.replacedIds) {
            if (!tree.orderSet.has(rid)) continue;
            if (!seen.has(rid)) {
                seen.add(rid);
                liveRangeIds.push(rid);
            }
            for (const desc of collectPhysicalDescendants(tree, rid)) {
                if (!seen.has(desc)) {
                    seen.add(desc);
                    liveRangeIds.push(desc);
                }
            }
        }
        if (liveRangeIds.length === 0) continue;
        const { refTargetIds, truncated } = await checkInboundRefs(ctx, liveRangeIds);
        if (truncated) {
            staleBlocks.push({
                id: `${action.startId}..${action.endId}`,
                reason: 'inbound refs re-check hit SQL truncation cap'
            });
        } else if (refTargetIds.length > 0) {
            staleBlocks.push({
                id: `${action.startId}..${action.endId}`,
                reason: `inbound references added (${refTargetIds.slice(0, 4).join(', ')})`
            });
        }
    }

    return staleBlocks.length === 0 ? { fresh: true } : { fresh: false, staleBlocks };
}
