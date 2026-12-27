/**
 * Declarative snapshot planner & staleness verifier for `tool patch`.
 *
 * - Reads live structure via memory-tree APIs (`getBlockInfo`, `getDocBlocksOrders`,
 *   `getBlockTreeInfos`, `getBlockKramdowns`, `attr.batchGetBlockAttrs`) — never relies on
 *   SQL `blocks.markdown` as ground truth.
 * - Evaluates all operations against the same initial document snapshot (order-independent
 *   conflict detection; swapping op order cannot hide conflicts).
 * - Preserves declaration order for multiple inserts at the same anchor/container.
 * - Enforces kernel version gates: >= 3.8.0 for updates (`lockType`), >= 3.8.8 for
 *   structural inserts/deletes (synchronous block operation transactions).
 */
import { createHash } from 'node:crypto';
import type { OperationKind, PlannedEndpointCall, ToolContext } from '@/shared/schema.js';
import type { BlockTreeInfo } from '@/api/endpoints/block/getBlockTreeInfos.js';
import { compareKernelVersions, extractKernelVersion } from '@/shared/kernel-version.js';
import { escapeSqliteLiteral } from '@/shared/sql.js';
import {
    PATCH_EDITABLE_LEAF_TYPES,
    PHYSICAL_CONTAINER_BLOCK_TYPES,
    PREPEND_APPEND_CONTAINER_TYPES,
    PRESERVED_BLOCK_NAMED_ATTRS,
    SET_CONTAINER_ALLOWED_TYPES,
    classifyBlockEditCapability,
    getNonSystemIalKeys,
    normalizeBlockType,
    parseIalAttrKeys,
    splitTrailingBlockIal
} from '@/shared/block-safety.js';
import {
    extractTailVerificationToken,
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
    ParsedSetOp,
    ParsedTextOp,
    PatchIssue,
    PlanRiskFlag,
    ResolvedDeleteOp,
    ResolvedInsertOp,
    ResolvedPatchAction,
    ResolvedUpdateOp,
    StoredEditPlan
} from './types.js';

export const MIN_UPDATE_KERNEL_VERSION = '3.8.0';
export const MIN_STRUCTURAL_KERNEL_VERSION = '3.8.8';

const BATCH_CHUNK_SIZE = 200;
const REFS_QUERY_CAP = 1000;
const INLINE_TEXTMARK_LIMIT_BYTES = 2048;

function sha256(input: string): string {
    return createHash('sha256').update(input).digest('hex');
}

function chunkIds(ids: string[], size = BATCH_CHUNK_SIZE): string[][] {
    const out: string[][] = [];
    for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
    return out;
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

export interface LiveDocTree {
    docId: string;
    docTitle: string;
    order: string[];
    orderSet: Set<string>;
    treeInfos: Record<string, BlockTreeInfo>;
    childrenByParent: Map<string, string[]>;
}

export async function loadLiveDocTree(ctx: ToolContext, docId: string): Promise<LiveDocTree> {
    const info = await ctx.callEndpoint<{
        rootID?: string;
        rootTitle?: string;
        box?: string;
        path?: string;
    }>('block.getBlockInfo', { id: docId });

    if (!info || !info.rootID) {
        throw new Error(`Document not found: ${docId}`);
    }
    if (info.rootID !== docId) {
        throw new Error(
            `Target ${docId} is a child block inside document ${info.rootID}. Pass the document ID as the primary target.`
        );
    }

    const order = await ctx.callEndpoint<string[]>('block.getDocBlocksOrders', { id: docId });
    const allIds = [docId, ...order];
    const treeInfos: Record<string, BlockTreeInfo> = {};
    for (const chunk of chunkIds(allIds)) {
        const part = await ctx.callEndpoint<Record<string, BlockTreeInfo>>('block.getBlockTreeInfos', {
            ids: chunk
        });
        Object.assign(treeInfos, part);
    }

    const childrenByParent = new Map<string, string[]>();
    for (const id of order) {
        const parentId = treeInfos[id]?.parentID;
        if (!parentId) continue;
        const list = childrenByParent.get(parentId) ?? [];
        list.push(id);
        childrenByParent.set(parentId, list);
    }

    return {
        docId,
        docTitle: info.rootTitle ?? docId,
        order,
        orderSet: new Set(order),
        treeInfos,
        childrenByParent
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
        if (kids && kids.length > 0) {
            stack.unshift(...kids);
        }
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

async function fetchBlockContents(
    ctx: ToolContext,
    ids: string[],
    needMd: boolean
): Promise<{
    textmark: Record<string, string>;
    md: Record<string, string>;
    attrs: Record<string, Record<string, string>>;
}> {
    const uniqueIds = [...new Set(ids)];
    const textmark: Record<string, string> = {};
    const md: Record<string, string> = {};
    const attrs: Record<string, Record<string, string>> = {};

    for (const chunk of chunkIds(uniqueIds)) {
        const tm = await ctx.callEndpoint<Record<string, string>>('block.getBlockKramdowns', {
            ids: chunk,
            mode: 'textmark'
        });
        Object.assign(textmark, tm);
        if (needMd) {
            const m = await ctx.callEndpoint<Record<string, string>>('block.getBlockKramdowns', {
                ids: chunk,
                mode: 'md'
            });
            Object.assign(md, m);
        }
        const a = await ctx.callEndpoint<Record<string, Record<string, string>>>(
            'attr.batchGetBlockAttrs',
            { ids: chunk }
        );
        Object.assign(attrs, a);
    }

    return { textmark, md, attrs };
}

async function checkInboundRefs(
    ctx: ToolContext,
    blockIds: string[]
): Promise<{ refTargetIds: string[]; truncated: boolean }> {
    const unique = [...new Set(blockIds)];
    if (unique.length === 0) return { refTargetIds: [], truncated: false };
    const idList = unique.map((id) => `'${escapeSqliteLiteral(id)}'`).join(',');
    const rows = await ctx.callEndpoint<Array<{ def_block_id: string }>>('query.sql', {
        stmt: `SELECT DISTINCT def_block_id FROM refs WHERE def_block_id IN (${idList}) LIMIT ${REFS_QUERY_CAP + 1}`
    });
    const truncated = rows.length > REFS_QUERY_CAP;
    return {
        refTargetIds: rows.slice(0, REFS_QUERY_CAP).map((r) => r.def_block_id),
        truncated
    };
}

async function checkSpanIals(
    ctx: ToolContext,
    blockIds: string[]
): Promise<{ blockIdsWithSpanIal: string[]; truncated: boolean }> {
    const unique = [...new Set(blockIds)];
    if (unique.length === 0) return { blockIdsWithSpanIal: [], truncated: false };
    const idList = unique.map((id) => `'${escapeSqliteLiteral(id)}'`).join(',');
    const rows = await ctx.callEndpoint<Array<{ block_id: string; ial?: string }>>('query.sql', {
        stmt: `SELECT block_id, ial FROM spans WHERE block_id IN (${idList}) AND ial != '' LIMIT ${REFS_QUERY_CAP + 1}`
    });
    const truncated = rows.length > REFS_QUERY_CAP;
    const hitIds = new Set<string>();
    for (const row of rows.slice(0, REFS_QUERY_CAP)) {
        if (parseIalAttrKeys(row.ial).length > 0) hitIds.add(row.block_id);
    }
    return { blockIdsWithSpanIal: [...hitIds], truncated };
}

function buildFingerprint(
    tree: LiveDocTree,
    id: string,
    textmarkKramdown: string,
    attrs: Record<string, string>,
    includeDescendants: boolean
): BlockFingerprint {
    const info = tree.treeInfos[id];
    const type = normalizeBlockType(info?.type ?? (id === tree.docId ? 'd' : ''));
    const fp: BlockFingerprint = {
        id,
        type,
        parentId: info?.parentID ?? '',
        previousId: info?.previousID ?? '',
        nextId: typeof info?.nextID === 'string' ? info.nextID : '',
        contentHash: sha256(textmarkKramdown),
        attrsHash: sha256(canonicalAttrsString(attrs))
    };
    if (includeDescendants) {
        const children = tree.childrenByParent.get(id) ?? [];
        const descendants = collectPhysicalDescendants(tree, id);
        fp.descendantIdsHash = sha256(JSON.stringify({ children, descendants }));
    }
    return fp;
}

function buildOrderedEndpointCalls(actions: ResolvedPatchAction[]): PlannedEndpointCall[] {
    const calls: PlannedEndpointCall[] = [];
    const updates = actions.filter((a): a is ResolvedUpdateOp => a.kind === 'update');
    const inserts = actions.filter((a): a is ResolvedInsertOp => a.kind === 'insert');
    const deletes = actions.filter((a): a is ResolvedDeleteOp => a.kind === 'delete');

    // 1. Updates: merge into one atomic synchronous batchUpdateBlock with lockType=true
    if (updates.length > 0) {
        calls.push({
            endpoint: 'block.batchUpdateBlock',
            payload: {
                blocks: updates.map((u) => ({
                    id: u.targetId,
                    data: u.newData,
                    dataType: 'markdown',
                    lockType: true
                }))
            }
        });
        const attrRestores = updates
            .filter((u) => Object.keys(u.preservedAttrs).length > 0)
            .map((u) => ({ id: u.targetId, attrs: u.preservedAttrs }));
        if (attrRestores.length > 0) {
            calls.push({
                endpoint: 'attr.batchSetBlockAttrs',
                payload: { blockAttrs: attrRestores }
            });
        }
    }

    // 2. Inserts: group by (verb, targetId) so multiple inserts at the same anchor
    //    produce final document order identical to DSL declaration order:
    //    - `after A` [X, Y] => insert(prev=A, Y), then insert(prev=A, X) => A, X, Y
    //    - `before A` [X, Y] => insert(next=A, X), then insert(next=A, Y) => X, Y, A
    //    - `prepend C` [X, Y] => prepend(C, Y), then prepend(C, X) => [X, Y, ...]
    //    - `append C` [X, Y] => append(C, X), then append(C, Y) => [..., X, Y]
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
                calls.push({
                    endpoint: 'block.insertBlock',
                    payload: { previousID: ins.targetId, data: ins.data, dataType: 'markdown' }
                });
            } else if (ins.verb === 'before') {
                calls.push({
                    endpoint: 'block.insertBlock',
                    payload: { nextID: ins.targetId, data: ins.data, dataType: 'markdown' }
                });
            } else if (ins.verb === 'prepend') {
                calls.push({
                    endpoint: 'block.prependBlock',
                    payload: { parentID: ins.targetId, data: ins.data, dataType: 'markdown' }
                });
            } else {
                calls.push({
                    endpoint: 'block.appendBlock',
                    payload: { parentID: ins.targetId, data: ins.data, dataType: 'markdown' }
                });
            }
        }
    }

    // 3. Deletes: last, synchronous per block
    for (const del of deletes) {
        calls.push({
            endpoint: 'block.deleteBlock',
            payload: { id: del.targetId }
        });
    }

    return calls;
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

    // 1. Kernel version check before planning writes
    const hasStructural = ops.some(
        (o) =>
            o.verb === 'before' ||
            o.verb === 'after' ||
            o.verb === 'prepend' ||
            o.verb === 'append' ||
            o.verb === 'delete'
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

    // 2. Load live physical document tree
    const tree = await loadLiveDocTree(ctx, docId);

    // 3. Validate existence & single-document scope for all addressed ops
    const addressedIds = new Set<string>();
    const hasUnaddressedText = ops.some((o) => o.verb === 'text' && !o.targetId);

    for (const op of ops) {
        if ('targetId' in op && op.targetId) {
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
            addressedIds.add(op.targetId);
        }
    }

    // 4. Collect blocks whose content/attrs must be read from the live tree
    const contentIds = new Set<string>(addressedIds);
    const setContainerDescendants = new Map<string, string[]>();
    const deleteDescendants = new Map<string, string[]>();

    for (const op of ops) {
        if (op.verb === 'set-container' && (op.targetId === docId || tree.orderSet.has(op.targetId))) {
            const desc = collectPhysicalDescendants(tree, op.targetId);
            setContainerDescendants.set(op.targetId, desc);
            for (const d of desc) contentIds.add(d);
        }
        if (op.verb === 'delete' && tree.orderSet.has(op.targetId)) {
            const desc = collectPhysicalDescendants(tree, op.targetId);
            deleteDescendants.set(op.targetId, desc);
            for (const d of desc) contentIds.add(d);
        }
    }

    if (hasUnaddressedText) {
        for (const id of tree.order) {
            const type = normalizeBlockType(tree.treeInfos[id]?.type);
            if (!PHYSICAL_CONTAINER_BLOCK_TYPES.has(type)) {
                contentIds.add(id);
            }
        }
    }

    const { textmark: tmMap, md: mdMap, attrs: attrsMap } = await fetchBlockContents(
        ctx,
        [...contentIds],
        true
    );

    // 5. Resolve unaddressed `@@ text` ops uniquely across the document
    const resolvedTargetByOp = new Map<number, string>();
    for (const op of ops) {
        if ('targetId' in op && op.targetId) {
            resolvedTargetByOp.set(op.index, op.targetId);
            continue;
        }
        if (op.verb !== 'text') continue;

        const candidates: Array<{ id: string; type: string; snippet: string; supported: boolean; reason?: string }> = [];
        for (const id of tree.order) {
            const type = normalizeBlockType(tree.treeInfos[id]?.type);
            if (PHYSICAL_CONTAINER_BLOCK_TYPES.has(type)) continue;
            const tmRaw = tmMap[id] ?? '';
            const mdRaw = mdMap[id] ?? tmRaw;
            const attrs = attrsMap[id] ?? {};
            const cap = classifyBlockEditCapability({ type, attrs, textmarkKramdown: tmRaw });
            const searchBody =
                op.format === 'textmark' || cap.mode === 'textmark'
                    ? splitTrailingBlockIal(tmRaw).body
                    : splitTrailingBlockIal(mdRaw).body;

            if (searchBody.includes(op.oldText) || splitTrailingBlockIal(mdRaw).body.includes(op.oldText)) {
                candidates.push({
                    id,
                    type,
                    snippet: makeSnippet(splitTrailingBlockIal(mdRaw).body, 90),
                    supported: cap.mode !== 'unsupported' && PATCH_EDITABLE_LEAF_TYPES.has(type),
                    reason: cap.reason
                });
            }
        }

        if (candidates.length === 0) {
            issues.push({
                opIndex: op.index,
                verb: 'text',
                code: 'TEXT_NOT_FOUND',
                message: `Search text not found in document ${docId}.`,
                hint: 'Re-read the document with `tool get-block-content <doc-id> --edit true` and check exact wording.'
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
                candidates: candidates.map(({ id, type, snippet }) => ({ id, type, snippet }))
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

    // 6. Order-independent inter-operation conflict & dependency checks
    const deleteOpsByTarget = new Map<string, ParsedPatchOp[]>();
    const setOpsByTarget = new Map<string, ParsedSetOp[]>();
    const textOpsByTarget = new Map<string, ParsedTextOp[]>();
    const setContainerTargets = new Map<string, ParsedSetOp>();

    for (const op of ops) {
        const targetId = resolvedTargetByOp.get(op.index);
        if (!targetId) continue;
        if (op.verb === 'delete') {
            const list = deleteOpsByTarget.get(targetId) ?? [];
            list.push(op);
            deleteOpsByTarget.set(targetId, list);
        } else if (op.verb === 'set' || op.verb === 'set-container') {
            const list = setOpsByTarget.get(targetId) ?? [];
            list.push(op);
            setOpsByTarget.set(targetId, list);
            if (op.verb === 'set-container') setContainerTargets.set(targetId, op);
        } else if (op.verb === 'text') {
            const list = textOpsByTarget.get(targetId) ?? [];
            list.push(op);
            textOpsByTarget.set(targetId, list);
        }
    }

    for (const [targetId, dels] of deleteOpsByTarget.entries()) {
        if (dels.length > 1) {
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
    }

    for (const [targetId, sets] of setOpsByTarget.entries()) {
        if (sets.length > 1) {
            for (const dup of sets.slice(1)) {
                issues.push({
                    opIndex: dup.index,
                    verb: dup.verb,
                    targetId,
                    code: 'CONFLICTING_OPS',
                    message: `Multiple replacement operations on block ${targetId} (conflicts with operation #${sets[0]!.index}).`
                });
            }
        }
        const texts = textOpsByTarget.get(targetId);
        if (texts && texts.length > 0) {
            for (const t of texts) {
                issues.push({
                    opIndex: t.index,
                    verb: 'text',
                    targetId,
                    code: 'CONFLICTING_OPS',
                    message: `@@ text on block ${targetId} conflicts with whole-block replacement in operation #${sets[0]!.index}.`
                });
            }
        }
    }

    // Check every op against deleted targets/ancestors AND set-container targets/ancestors
    for (const op of ops) {
        const targetId = resolvedTargetByOp.get(op.index);
        if (!targetId) continue;

        for (const [delId, delOps] of deleteOpsByTarget.entries()) {
            const firstDel = delOps[0]!;
            if (op.index === firstDel.index) continue;
            if (targetId === delId) {
                if (op.verb !== 'delete') {
                    issues.push({
                        opIndex: op.index,
                        verb: op.verb,
                        targetId,
                        code: 'DEPENDENCY_CONFLICT',
                        message: `Operation #${op.index} (${op.verb}) targets block ${targetId}, which is deleted by operation #${firstDel.index}.`,
                        hint: 'Remove the conflicting operation or choose a surviving anchor.'
                    });
                }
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

    // 7. Single-operation structural, capability, and protection checks
    const actions: ResolvedPatchAction[] = [];
    const riskFlags = new Set<PlanRiskFlag>();
    const planWarnings: string[] = [];
    const fingerprints: Record<string, BlockFingerprint> = {};

    const recordFingerprint = (id: string, includeDescendants = false) => {
        const prev = fingerprints[id];
        if (prev && (!includeDescendants || prev.descendantIdsHash !== undefined)) return;
        fingerprints[id] = buildFingerprint(
            tree,
            id,
            tmMap[id] ?? '',
            attrsMap[id] ?? {},
            includeDescendants
        );
    };

    // 7a. Process grouped `@@ text` ops per target block (supports multiple non-overlapping edits on same block!)
    for (const [targetId, textOps] of textOpsByTarget.entries()) {
        if (!tree.orderSet.has(targetId)) continue;
        if (setOpsByTarget.has(targetId) || deleteOpsByTarget.has(targetId)) continue;

        const type = normalizeBlockType(tree.treeInfos[targetId]?.type);
        const attrs = attrsMap[targetId] ?? {};
        const tmRaw = tmMap[targetId] ?? '';
        const mdRaw = mdMap[targetId] ?? tmRaw;
        const cap = classifyBlockEditCapability({ type, attrs, textmarkKramdown: tmRaw });

        if (!PATCH_EDITABLE_LEAF_TYPES.has(type) || cap.mode === 'unsupported') {
            for (const op of textOps) {
                const directKids = tree.childrenByParent.get(targetId) ?? [];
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

        const anyExplicitTextmark = textOps.some((o) => o.format === 'textmark');
        const writeMode: 'md' | 'textmark' =
            cap.mode === 'textmark' || anyExplicitTextmark ? 'textmark' : 'md';
        const sourceRaw = writeMode === 'textmark' ? tmRaw : mdRaw;
        const { body } = splitTrailingBlockIal(sourceRaw);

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
                    (match.code === 'TEXT_NOT_FOUND' || match.code === 'PROTECTED_SYNTAX_MATCH');
                const includeTm =
                    needsTmHint && Buffer.byteLength(tmRaw, 'utf8') <= INLINE_TEXTMARK_LIMIT_BYTES;
                issues.push({
                    opIndex: op.index,
                    verb: 'text',
                    targetId,
                    code: needsTmHint ? 'REQUIRES_TEXTMARK' : match.code,
                    message: needsTmHint
                        ? `Block ${targetId} contains rich inline markup; plain text match failed or crossed markup boundaries.`
                        : match.message,
                    hint: needsTmHint
                        ? 'Re-submit using `@@ text <id> textmark` or `@@ set <id> textmark` against the textmark source.'
                        : match.hint,
                    ...(includeTm ? { textmarkSource: splitTrailingBlockIal(tmRaw).body } : {})
                });
                continue;
            }
            spans.push({ op, start: match.start, end: match.end });
        }

        if (blockFailed || spans.length === 0) continue;

        // Check overlapping spans on the same block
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

        // Apply non-overlapping replacements end-to-start on original body
        let updatedBody = body;
        for (const s of [...spans].sort((a, b) => b.start - a.start)) {
            updatedBody =
                updatedBody.slice(0, s.start) + s.op.newText + updatedBody.slice(s.end);
        }

        // Re-verify resulting leaf body won't silently truncate/convert block type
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

        recordFingerprint(targetId, false);
        actions.push({
            kind: 'update',
            opIndices: textOps.map((o) => o.index),
            targetId,
            targetType: type,
            isContainer: false,
            writeMode,
            newData: updatedBody,
            preservedAttrs: extractPreservedAttrs(attrs),
            preview: {
                oldSnippet: makeSnippet(body),
                newSnippet: makeSnippet(updatedBody),
                replacements: textOps.map((o) => ({ oldText: o.oldText, newText: o.newText }))
            },
            expectedTailToken: extractTailVerificationToken(updatedBody),
            wasEmptyParagraph: type === 'p' && isEmptyParagraphBody(body)
        });
    }

    // 7b. Process `set` and `set-container`
    for (const [targetId, sets] of setOpsByTarget.entries()) {
        if (sets.length !== 1) continue;
        const op = sets[0]!;
        if (textOpsByTarget.has(targetId) || deleteOpsByTarget.has(targetId)) continue;
        if (targetId !== docId && !tree.orderSet.has(targetId)) continue;

        const type = normalizeBlockType(tree.treeInfos[targetId]?.type ?? (targetId === docId ? 'd' : ''));
        const attrs = attrsMap[targetId] ?? {};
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
            if (!PATCH_EDITABLE_LEAF_TYPES.has(type) || cap.mode === 'unsupported') {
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

            const currentBody = splitTrailingBlockIal(op.format === 'textmark' ? tmRaw : mdRaw).body;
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

            recordFingerprint(targetId, false);
            actions.push({
                kind: 'update',
                opIndices: [op.index],
                targetId,
                targetType: type,
                isContainer: false,
                writeMode: op.format === 'textmark' ? 'textmark' : 'md',
                newData: op.content,
                preservedAttrs: extractPreservedAttrs(attrs),
                preview: {
                    oldSnippet: makeSnippet(currentBody),
                    newSnippet: makeSnippet(op.content)
                },
                expectedTailToken: extractTailVerificationToken(op.content),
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
                hint: PATCH_EDITABLE_LEAF_TYPES.has(type)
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

        const closureCheck = validateContainerSetContent({
            targetType: type,
            newContent: op.content
        });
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

        // Protect descendants against positional ID re-pinning (`pinDescendantBlockIDs`)
        const descendants = setContainerDescendants.get(targetId) ?? [];
        const protectedReasons: string[] = [];

        for (const descId of descendants) {
            const descType = normalizeBlockType(tree.treeInfos[descId]?.type);
            const descAttrs = attrsMap[descId] ?? {};
            const descTm = tmMap[descId] ?? '';
            const descCap = classifyBlockEditCapability({
                type: descType,
                attrs: descAttrs,
                textmarkKramdown: descTm
            });
            if (descCap.mode === 'unsupported' && descType !== 'tb') {
                protectedReasons.push(`unsupported descendant ${descId} (type="${descType}")`);
            }
            const descNonSysAttrs = Object.keys(descAttrs).filter(
                (k) => k !== 'id' && k !== 'updated'
            );
            const { ialLine } = splitTrailingBlockIal(descTm);
            const descIalKeys = getNonSystemIalKeys(ialLine);
            if (descNonSysAttrs.length > 0 || descIalKeys.length > 0) {
                protectedReasons.push(
                    `descendant ${descId} has preserved/custom attrs (${[...new Set([...descNonSysAttrs, ...descIalKeys])].join(', ')})`
                );
            }
        }

        if (descendants.length > 0) {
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

        riskFlags.add('has-set-container');
        const rebindWarning = `set-container on ${targetId} (${descendants.length} descendant(s)): SiYuan re-pins child block IDs by position; reordering or prepending changes child identities.`;
        planWarnings.push(rebindWarning);
        recordFingerprint(targetId, true);
        for (const d of descendants) recordFingerprint(d, false);

        actions.push({
            kind: 'update',
            opIndices: [op.index],
            targetId,
            targetType: type,
            isContainer: true,
            writeMode: op.format === 'textmark' ? 'textmark' : 'md',
            newData: op.content,
            preservedAttrs: extractPreservedAttrs(attrs),
            preview: {
                oldSnippet: makeSnippet(splitTrailingBlockIal(mdRaw).body),
                newSnippet: makeSnippet(op.content),
                warning: rebindWarning
            },
            expectedTailToken: extractTailVerificationToken(op.content),
            wasEmptyParagraph: false
        });
    }

    // 7c. Process `before`, `after`, `prepend`, `append`
    const insertOps = ops.filter(
        (o): o is ParsedInsertOp =>
            o.verb === 'before' || o.verb === 'after' || o.verb === 'prepend' || o.verb === 'append'
    );
    for (const op of insertOps) {
        const targetId = op.targetId;
        if (targetId !== docId && !tree.orderSet.has(targetId)) continue;
        const targetType = normalizeBlockType(
            tree.treeInfos[targetId]?.type ?? (targetId === docId ? 'd' : '')
        );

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
            const info = tree.treeInfos[targetId];
            const parentId = info?.parentID ?? '';
            const parentType = normalizeBlockType(info?.parentType);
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
            recordFingerprint(targetId, false);
            actions.push({
                kind: 'insert',
                opIndex: op.index,
                verb: op.verb,
                targetId,
                targetType,
                parentId,
                parentType,
                data: op.content,
                preview: {
                    locationSummary:
                        parentType === 'l'
                            ? `Insert sibling list item ${op.verb} ${targetId} (inside list ${parentId})`
                            : parentType === 'i'
                              ? `Insert sibling block ${op.verb} ${targetId} inside list item ${parentId}`
                              : `Insert sibling block ${op.verb} ${targetId} (parent: ${parentType} ${parentId})`,
                    contentSnippet: makeSnippet(op.content)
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
        recordFingerprint(targetId, true);
        actions.push({
            kind: 'insert',
            opIndex: op.index,
            verb: op.verb,
            targetId,
            targetType,
            parentId: targetId,
            parentType: targetType,
            data: op.content,
            preview: {
                locationSummary: `${op.verb === 'prepend' ? 'Prepend at start of' : 'Append at end of'} ${targetType} ${targetId}`,
                contentSnippet: makeSnippet(op.content)
            }
        });
    }

    // 7d. Process `delete`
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

        const targetType = normalizeBlockType(tree.treeInfos[targetId]?.type);
        const parentId = tree.treeInfos[targetId]?.parentID ?? '';
        const parentType = normalizeBlockType(tree.treeInfos[targetId]?.parentType);
        const siblings = parentId ? tree.childrenByParent.get(parentId) ?? [] : [];

        // Reject deleting the sole body block of a tab item (NodeTabItem requires >=1 body block)
        if (parentType === 'tab' && siblings.length <= 1) {
            issues.push({
                opIndex: op.index,
                verb: 'delete',
                targetId,
                code: 'CANNOT_EMPTY_TAB_ITEM',
                message: `Refusing @@ delete on ${targetId}: it is the only child block of tab item ${parentId}.`,
                hint: 'Insert replacement content inside the tab first, or edit the tabs block in SiYuan.'
            });
            continue;
        }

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
        recordFingerprint(targetId, true);
        if (parentId && parentId !== docId) {
            recordFingerprint(parentId, false);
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

    if (issues.length > 0) {
        return { ok: false, issues };
    }

    const endpointCalls = buildOrderedEndpointCalls(actions);
    const operations: OperationKind[] = [];
    if (actions.some((a) => a.kind === 'update')) operations.push('edit');
    if (actions.some((a) => a.kind === 'insert')) operations.push('add');
    if (actions.some((a) => a.kind === 'delete')) operations.push('delete');

    const nowMs = opts.nowMs ?? Date.now();
    const wsName = ctx.workspaceIdentity?.name ?? 'ad-hoc';
    const wsBaseUrl = ctx.workspaceIdentity?.baseUrl ?? '';
    const highRisk = riskFlags.has('has-delete') || riskFlags.has('has-set-container');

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
        requiredKernelVersion,
        riskFlags: [...riskFlags],
        highRisk,
        warnings: planWarnings,
        actions,
        endpointCalls,
        fingerprints,
        summary: {
            updates: actions.filter((a) => a.kind === 'update').length,
            inserts: actions.filter((a) => a.kind === 'insert').length,
            deletes: actions.filter((a) => a.kind === 'delete').length,
            operations
        }
    };

    return { ok: true, plan, kernelVersion };
}

/**
 * Re-verify live tree fingerprints immediately before execution (and AFTER approval completes)
 * so concurrent edits during plan review or human approval are never silently overwritten.
 */
export async function verifyPlanFreshness(
    ctx: ToolContext,
    plan: StoredEditPlan
): Promise<{ fresh: true } | { fresh: false; staleBlocks: Array<{ id: string; reason: string }> }> {
    const tree = await loadLiveDocTree(ctx, plan.docId);
    const trackedIds = Object.keys(plan.fingerprints);
    const staleBlocks: Array<{ id: string; reason: string }> = [];

    const existingIds: string[] = [];
    for (const id of trackedIds) {
        if (id !== plan.docId && !tree.orderSet.has(id)) {
            staleBlocks.push({ id, reason: 'block no longer exists in document' });
        } else {
            existingIds.push(id);
        }
    }

    if (existingIds.length > 0) {
        const { textmark: tmMap, attrs: attrsMap } = await fetchBlockContents(ctx, existingIds, false);
        for (const id of existingIds) {
            const expected = plan.fingerprints[id]!;
            const current = buildFingerprint(
                tree,
                id,
                tmMap[id] ?? '',
                attrsMap[id] ?? {},
                expected.descendantIdsHash !== undefined
            );
            const diffs: string[] = [];
            if (current.type !== expected.type) diffs.push(`type changed (${expected.type} -> ${current.type})`);
            if (current.parentId !== expected.parentId) diffs.push('parent changed');
            if (current.previousId !== expected.previousId || current.nextId !== expected.nextId) {
                diffs.push('neighbor position changed');
            }
            if (current.contentHash !== expected.contentHash) diffs.push('content modified');
            if (current.attrsHash !== expected.attrsHash) diffs.push('attributes modified');
            if (
                expected.descendantIdsHash !== undefined &&
                current.descendantIdsHash !== expected.descendantIdsHash
            ) {
                diffs.push('descendant structure changed');
            }
            if (diffs.length > 0) {
                staleBlocks.push({ id, reason: diffs.join(', ') });
            }
        }
    }

    return staleBlocks.length === 0 ? { fresh: true } : { fresh: false, staleBlocks };
}
