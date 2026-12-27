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

function extractCreatedIdsFromTransactions(response: unknown): string[] {
    if (!Array.isArray(response)) return [];
    const created: string[] = [];
    for (const tx of response) {
        if (!tx || typeof tx !== 'object') continue;
        const ops = (tx as { doOperations?: unknown }).doOperations;
        if (!Array.isArray(ops)) continue;
        for (const op of ops) {
            if (!op || typeof op !== 'object') continue;
            const id = (op as { id?: unknown }).id;
            if (typeof id === 'string' && /^\d{14}-[0-9a-z]{7}$/.test(id) && !created.includes(id)) {
                created.push(id);
            }
        }
    }
    return created;
}

function classifyFailureOutcome(error: unknown): 'rejected_by_kernel' | 'permission_denied' | 'state_unknown' {
    if (error instanceof KernelError) return 'rejected_by_kernel';
    if (error instanceof CliError && error.code === ExitCode.PERMISSION) return 'permission_denied';
    if (error instanceof CliError && error.errorType === 'UNSUPPORTED_KERNEL_VERSION') {
        return 'rejected_by_kernel';
    }
    return 'state_unknown';
}

export async function executeEditPlan(
    ctx: ToolContext,
    plan: StoredEditPlan,
    approvalReceipt?: BatchApprovalReceiptLike
): Promise<{
    completed: ExecutedStepRecord[];
    createdBlockIds: string[];
}> {
    const completed: ExecutedStepRecord[] = [];
    const createdBlockIds: string[] = [];
    const calls = plan.endpointCalls;

    for (let i = 0; i < calls.length; i++) {
        const call = calls[i]!;
        const targetIds = extractTargetIds(call);
        const label = `${call.endpoint}(${targetIds.join(',')})`;

        try {
            const response = await ctx.callEndpoint(
                call.endpoint,
                call.payload,
                approvalReceipt ? { approvalReceipt } : undefined
            );
            const created =
                call.endpoint === 'block.insertBlock' ||
                call.endpoint === 'block.appendBlock' ||
                call.endpoint === 'block.prependBlock'
                    ? extractCreatedIdsFromTransactions(response)
                    : [];
            for (const id of created) {
                if (!createdBlockIds.includes(id)) createdBlockIds.push(id);
            }
            completed.push({
                stepIndex: i + 1,
                label,
                endpoint: call.endpoint,
                targetIds,
                ...(created.length > 0 ? { createdBlockIds: created } : {})
            });
        } catch (error) {
            const outcome = classifyFailureOutcome(error);
            const skipped = calls.slice(i + 1).map((c, idx) => ({
                stepIndex: i + 2 + idx,
                endpoint: c.endpoint,
                targetIds: extractTargetIds(c)
            }));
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
