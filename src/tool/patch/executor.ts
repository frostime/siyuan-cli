/**
 * Ordered synchronous executor for a validated & fresh `StoredEditPlan`.
 *
 * - Calls real `/api/block/*` and `/api/attr/*` endpoints through `ctx.callEndpoint`
 *   with ONLY the scoped one-time `approvalReceipt` (never `bypassPermission`, never mutating `--yes`).
 * - Stops immediately on the first error and reports completed / failed / skipped steps,
 *   distinguishing kernel rejection from unknown transport/timeout state.
 */
import type { BatchApprovalReceiptLike, PlannedEndpointCall, ToolContext } from '@/shared/schema.js';
import { CliError, ExitCode } from '@/shared/errors.js';
import { KernelError } from '@/shared/client.js';
import type { ExecutedStepRecord, StoredEditPlan } from './types.js';
import { extractTopLevelDomBlockIds } from './dom-receipt.js';

function extractTargetIds(call: PlannedEndpointCall): string[] {
    const p = call.payload as Record<string, unknown>;
    if (call.endpoint === 'block.batchUpdateBlock' && Array.isArray(p.blocks)) {
        return p.blocks
            .map((b) => (b && typeof b === 'object' ? (b as { id?: string }).id : undefined))
            .filter((id): id is string => Boolean(id));
    }
    if (call.endpoint === 'attr.batchSetBlockAttrs' && Array.isArray(p.blockAttrs)) {
        return p.blockAttrs
            .map((b) => (b && typeof b === 'object' ? (b as { id?: string }).id : undefined))
            .filter((id): id is string => Boolean(id));
    }
    const candidates = [p.id, p.previousID, p.nextID, p.parentID];
    return candidates.filter((v): v is string => typeof v === 'string' && v.length > 0);
}

function extractCreatedIdsFromTransactions(response: unknown): {
    ids: string[];
    receiptParsed: boolean;
} {
    if (!Array.isArray(response)) return { ids: [], receiptParsed: false };
    const created: string[] = [];
    let sawInsertOp = false;
    let allReceiptsParsed = true;
    for (const tx of response) {
        if (!tx || typeof tx !== 'object') continue;
        const ops = (tx as { doOperations?: unknown }).doOperations;
        if (!Array.isArray(ops)) continue;
        for (const op of ops) {
            if (!op || typeof op !== 'object') continue;
            const rec = op as { id?: unknown; data?: unknown };
            const opId = typeof rec.id === 'string' && /^\d{14}-[0-9a-z]{7}$/.test(rec.id) ? rec.id : undefined;
            const domIds = typeof rec.data === 'string' ? extractTopLevelDomBlockIds(rec.data) : [];
            if (opId || domIds.length > 0) sawInsertOp = true;
            if (domIds.length > 0 && (!opId || domIds[0] === opId)) {
                for (const id of domIds) {
                    if (!created.includes(id)) created.push(id);
                }
            } else {
                allReceiptsParsed = false;
                if (opId && !created.includes(opId)) {
                    created.push(opId);
                }
            }
        }
    }
    return {
        ids: created,
        receiptParsed: sawInsertOp && allReceiptsParsed && created.length > 0
    };
}

function classifyFailureOutcome(error: unknown): 'rejected_by_kernel' | 'permission_denied' | 'state_unknown' {
    if (error instanceof KernelError) return 'rejected_by_kernel';
    if (error instanceof CliError && error.code === ExitCode.PERMISSION) return 'permission_denied';
    if (error instanceof CliError && error.errorType === 'UNSUPPORTED_KERNEL_VERSION') {
        return 'rejected_by_kernel';
    }
    return 'state_unknown';
}

export interface SkippedStepRecord {
    stepIndex: number;
    endpoint: string;
    targetIds: string[];
    opIndex?: number;
}

export interface ExecutePlanOptions {
    /**
     * Optional verification gate invoked immediately before the first `block.deleteBlock`
     * when prior update/insert steps have already executed. Throwing halts before any delete runs.
     */
    beforeDeletes?: (state: {
        completed: ExecutedStepRecord[];
        createdBlockIds: string[];
        skippedDeletes: SkippedStepRecord[];
    }) => Promise<void>;
}

export async function executeEditPlan(
    ctx: ToolContext,
    plan: StoredEditPlan,
    approvalReceipt?: BatchApprovalReceiptLike,
    opts?: ExecutePlanOptions
): Promise<{
    completed: ExecutedStepRecord[];
    createdBlockIds: string[];
}> {
    const completed: ExecutedStepRecord[] = [];
    const createdBlockIds: string[] = [];
    const calls = plan.endpointCalls;
    let preDeleteGateRan = false;

    for (let i = 0; i < calls.length; i++) {
        const call = calls[i]!;
        const targetIds = extractTargetIds(call);
        const opIndex = plan.callOpIndices?.[i] ?? undefined;
        const label = `${call.endpoint}(${targetIds.join(',')})`;

        if (call.endpoint === 'block.deleteBlock' && !preDeleteGateRan && completed.length > 0 && opts?.beforeDeletes) {
            preDeleteGateRan = true;
            const skippedDeletes: SkippedStepRecord[] = calls.slice(i).map((c, idx) => {
                const cOp = plan.callOpIndices?.[i + idx] ?? undefined;
                return {
                    stepIndex: i + 1 + idx,
                    endpoint: c.endpoint,
                    targetIds: extractTargetIds(c),
                    ...(cOp !== undefined ? { opIndex: cOp } : {})
                };
            });
            await opts.beforeDeletes({ completed, createdBlockIds, skippedDeletes });
        }

        try {
            const response = await ctx.callEndpoint(
                call.endpoint,
                call.payload,
                approvalReceipt ? { approvalReceipt } : undefined
            );
            const isInsertCall =
                call.endpoint === 'block.insertBlock' ||
                call.endpoint === 'block.appendBlock' ||
                call.endpoint === 'block.prependBlock';
            const extracted = isInsertCall
                ? extractCreatedIdsFromTransactions(response)
                : { ids: [], receiptParsed: false };
            for (const id of extracted.ids) {
                if (!createdBlockIds.includes(id)) createdBlockIds.push(id);
            }
            completed.push({
                stepIndex: i + 1,
                label,
                endpoint: call.endpoint,
                targetIds,
                ...(opIndex !== undefined ? { opIndex } : {}),
                ...(extracted.ids.length > 0 ? { createdBlockIds: extracted.ids } : {}),
                ...(isInsertCall ? { receiptParsed: extracted.receiptParsed } : {})
            });
        } catch (error) {
            const outcome = classifyFailureOutcome(error);
            const skipped = calls.slice(i + 1).map((c, idx) => {
                const cOp = plan.callOpIndices?.[i + 1 + idx] ?? undefined;
                return {
                    stepIndex: i + 2 + idx,
                    endpoint: c.endpoint,
                    targetIds: extractTargetIds(c),
                    ...(cOp !== undefined ? { opIndex: cOp } : {})
                };
            });
            const partial = completed.length > 0 || outcome === 'state_unknown';
            const message = error instanceof Error ? error.message : String(error);
            throw new CliError(
                error instanceof CliError ? error.code : ExitCode.GENERAL,
                partial ? 'PATCH_PARTIAL_FAILURE' : 'PATCH_EXECUTION_FAILED',
                partial
                    ? `Patch execution stopped at step ${i + 1}/${calls.length} (${label}): ${message}`
                    : `Patch execution failed before any write succeeded at step ${i + 1}/${calls.length} (${label}): ${message}`,
                'Do NOT replay this plan. Re-read the live document (`tool get-block-content <doc-id> --edit true`) to inspect actual state before issuing a new patch.',
                {
                    planId: plan.planId,
                    docId: plan.docId,
                    partial,
                    completed,
                    failed: {
                        stepIndex: i + 1,
                        label,
                        endpoint: call.endpoint,
                        targetIds,
                        ...(opIndex !== undefined ? { opIndex } : {}),
                        outcome,
                        error: message
                    },
                    skipped
                }
            );
        }
    }

    return { completed, createdBlockIds };
}
