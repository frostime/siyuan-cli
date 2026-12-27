import type { BatchPreflightResult, OperationKind, ToolContext, ToolSchema } from '@/shared/schema.js';
import { CliError, ExitCode } from '@/shared/errors.js';
import { compareKernelVersions, extractKernelVersion } from '@/shared/kernel-version.js';
import { parsePatchDsl } from '../patch/parser.js';
import { prepareEditPlan, verifyPlanFreshness } from '../patch/planner.js';
import {
    claimEditPlan,
    computeWorkspaceFingerprint,
    saveEditPlan
} from '../patch/plan-store.js';
import { executeEditPlan } from '../patch/executor.js';
import { verifyExecutedPlan } from '../patch/verify.js';
import type { PatchIssue, StoredEditPlan } from '../patch/types.js';

interface PatchToolInput {
    id?: string;
    patch?: string;
    confirm?: string;
    apply?: boolean;
}

function formatRejectedIssues(issues: PatchIssue[]): string {
    const lines: string[] = [`PLAN REJECTED — ${issues.length} error(s)`, ''];
    for (const issue of issues) {
        lines.push(`#${issue.opIndex} ${issue.verb.toUpperCase()}`);
        lines.push(issue.code);
        lines.push(issue.message);
        if (issue.targetId) lines.push(`Target: ${issue.targetId}`);
        if (issue.hint) lines.push(`Hint: ${issue.hint}`);
        if (issue.candidates && issue.candidates.length > 0) {
            lines.push('Candidates:');
            for (const c of issue.candidates) {
                lines.push(`  ${c.id} (${c.type})  ${c.snippet}`);
            }
        }
        if (issue.textmarkSource !== undefined) {
            lines.push('Current textmark:');
            lines.push(issue.textmarkSource);
        }
        lines.push('');
    }
    lines.push('No changes were applied.');
    return lines.join('\n');
}

function formatPlanPreview(
    plan: StoredEditPlan,
    preflight: BatchPreflightResult,
    opts: { saved: boolean; highRiskBlockedApply?: boolean }
): string {
    const lines: string[] = [
        opts.saved ? `PLAN READY: ${plan.planId}` : 'DRY RUN — PLAN VALID (not saved)',
        `Document: ${plan.docTitle} (${plan.docId})`,
        `Workspace: ${plan.workspaceName}`,
        ''
    ];

    let step = 1;
    for (const action of plan.actions) {
        if (action.kind === 'update') {
            const verbLabel = action.isContainer ? 'SET-CONTAINER' : action.preview.replacements ? 'TEXT' : 'SET';
            lines.push(`${step}. ${verbLabel} ${action.targetId} (${action.targetType}, mode=${action.writeMode})`);
            if (action.preview.replacements) {
                for (const r of action.preview.replacements) {
                    lines.push(`   - ${r.oldText.replace(/\n/g, '↵')}`);
                    lines.push(`   + ${r.newText.replace(/\n/g, '↵')}`);
                }
            } else {
                lines.push(`   - ${action.preview.oldSnippet}`);
                lines.push(`   + ${action.preview.newSnippet}`);
            }
            if (Object.keys(action.preservedAttrs).length > 0) {
                lines.push(`   Preserve attrs: ${Object.keys(action.preservedAttrs).join(', ')}`);
            }
            if (action.preview.warning) {
                lines.push(`   Warning: ${action.preview.warning}`);
            }
        } else if (action.kind === 'insert') {
            lines.push(`${step}. ${action.verb.toUpperCase()} ${action.targetId}`);
            lines.push(`   ${action.preview.locationSummary}`);
            lines.push(`   + ${action.preview.contentSnippet}`);
        } else {
            lines.push(`${step}. DELETE ${action.targetId}`);
            lines.push(`   ${action.preview.summary}`);
        }
        lines.push('');
        step++;
    }

    lines.push(
        `Summary: ${plan.summary.updates} update(s), ${plan.summary.inserts} insertion(s), ${plan.summary.deletes} deletion(s).`
    );
    if (plan.riskFlags.length > 0) {
        lines.push(`Risk flags: ${plan.riskFlags.join(', ')}${plan.highRisk ? ' (high-risk)' : ''}`);
    }
    if (preflight.approvalRequired) {
        lines.push(`Approval required on apply: ${preflight.reasons.join('; ')}`);
    }
    if (opts.highRiskBlockedApply) {
        lines.push(
            'Note: --apply only executes low-risk plans directly. This plan contains high-risk operations (delete or set-container) and was saved for explicit confirmation.'
        );
    }
    lines.push('No changes were applied.');
    if (opts.saved) {
        lines.push('');
        lines.push('Apply:');
        lines.push(`  siyuan-cli tool patch --confirm ${plan.planId}`);
    }
    return lines.join('\n');
}

async function runPreflight(
    ctx: ToolContext,
    plan: StoredEditPlan
): Promise<BatchPreflightResult> {
    if (ctx.preflightEndpoints) {
        return await ctx.preflightEndpoints(plan.endpointCalls);
    }
    // Fallback for lightweight unit-test mock contexts without registry/guard wiring
    return {
        approvalRequired: false,
        items: plan.endpointCalls.map((c) => ({ endpoint: c.endpoint, wouldRequestApproval: false })),
        reasons: [],
        operations: plan.summary.operations,
        calls: plan.endpointCalls
    };
}

async function executeValidatedPlan(
    ctx: ToolContext,
    plan: StoredEditPlan,
    preflight: BatchPreflightResult,
    onStale?: () => void
) {
    // 1. Re-check kernel version on confirm
    const versionResp = await ctx.callEndpoint<unknown>('system.version', {});
    const kernelVersion = extractKernelVersion(versionResp);
    if (compareKernelVersions(kernelVersion, plan.requiredKernelVersion) < 0) {
        throw new CliError(
            ExitCode.GENERAL,
            'UNSUPPORTED_KERNEL_VERSION',
            `Plan ${plan.planId} requires SiYuan kernel >= ${plan.requiredKernelVersion}; connected kernel is ${kernelVersion}.`
        );
    }

    // 2. Resolve aggregated approval BEFORE any write (never mutates global --yes)
    const approvalReceipt = ctx.approveEndpoints
        ? await ctx.approveEndpoints(preflight, {
              title: `Patch document ${plan.docTitle} (${plan.docId}): ${plan.summary.updates} update(s), ${plan.summary.inserts} insert(s), ${plan.summary.deletes} delete(s)`,
              payload: {
                  planId: plan.planId,
                  docId: plan.docId,
                  summary: plan.summary,
                  riskFlags: plan.riskFlags,
                  endpoints: plan.endpointCalls.map((c) => c.endpoint)
              }
          })
        : undefined;

    // 3. Post-approval freshness check immediately before the first write
    const freshness = await verifyPlanFreshness(ctx, plan);
    if (!freshness.fresh) {
        onStale?.();
        const detailsLines = freshness.staleBlocks.map((b) => `  ${b.id}: ${b.reason}`).join('\n');
        throw new CliError(
            ExitCode.GENERAL,
            'PLAN_STALE',
            `PLAN STALE: ${plan.planId}\nTarget state changed before execution:\n${detailsLines}\nNo changes were applied.`,
            'Re-read the document (`tool get-block-content <doc-id> --edit true`) and prepare a new patch.',
            { planId: plan.planId, docId: plan.docId, staleBlocks: freshness.staleBlocks }
        );
    }

    // 4. Execute ordered synchronous writes
    const { completed, createdBlockIds } = await executeEditPlan(ctx, plan, approvalReceipt);

    // 5. Post-write live-tree verification (never SQL)
    const verification = await verifyExecutedPlan(ctx, plan, createdBlockIds);

    return { completed, createdBlockIds, verification };
}

export const tool: ToolSchema = {
    id: 'patch',
    summary: 'Plan, validate, confirm, and apply batched edits to a single SiYuan document',
    description:
        'Parses a declarative Patch DSL against the live document tree, validates every operation and cross-operation conflict before any write, and by default saves a short-lived local edit plan (PLAN READY: ep_...). Pass --dry-run to validate without saving a plan, --confirm <plan-id> to execute a saved plan (re-authorizing and checking staleness after approval), or --apply to directly execute low-risk plans only (delete and set-container always require plan confirmation). Requires SiYuan >= 3.8.0 for updates and >= 3.8.8 for structural inserts/deletes. Does not promise multi-step atomicity or lossless Markdown round-trips.',
    tags: ['write'],
    operation: 'edit',
    resolveOperation(input): OperationKind {
        const raw = (input ?? {}) as PatchToolInput;
        return raw.confirm || raw.apply ? 'edit' : 'read';
    },
    classification: { action: 'write', domain: 'content' },
    guard: { preflight: 'endpoint-batch' },
    input: {
        type: 'object',
        additionalProperties: false,
        properties: {
            id: {
                type: 'string',
                description: 'Document ID to patch (required when submitting --patch; omit with --confirm).',
                pattern: '^\\d{14}-[0-9a-z]{7}$'
            },
            patch: {
                type: 'string',
                description: 'Patch DSL text (supports @stdin and @file:<path>).'
            },
            confirm: {
                type: 'string',
                description: 'Execute a previously saved edit plan by ID (e.g. ep_7k3mf9x2).'
            },
            apply: {
                type: 'boolean',
                description:
                    'Directly execute low-risk plans after full validation and guard approval (high-risk delete / set-container plans still stop at PLAN READY). Default: false.',
                default: false
            }
        }
    },
    cli: {
        primary: 'id',
        allowSource: { patch: ['literal', 'file', 'stdin'] },
        guideline: `Inspect the document first with: siyuan-cli tool get-block-content <doc-id> --edit true
Default call prepares and saves a plan without modifying SiYuan; pass --dry-run to validate without saving, --confirm <plan-id> to execute a saved plan, or --apply for low-risk direct execution.
Supported verbs: text [id] [textmark], set <leaf-id> [textmark], set-container <container-id> [textmark], before/after/prepend/append <id>, delete <id>.
Full guide: siyuan-cli skill read recipes/edit-content.md`,
        examples: [
            {
                command:
                    "siyuan-cli tool patch 20241016135347-zlrn2cz --patch @stdin <<'EOF'\n@@ text\n<<<\nold phrase\n===\nnew phrase\n>>>\nEOF",
                description: 'Prepare and save a validated edit plan (no writes yet)'
            },
            {
                command: 'siyuan-cli tool patch --confirm ep_7k3mf9x2',
                description: 'Confirm and apply a saved plan'
            },
            {
                command: 'siyuan-cli tool patch 20241016135347-zlrn2cz --patch @file:./changes.patch --dry-run',
                description: 'Validate and preview without saving a local plan file'
            },
            {
                command: 'siyuan-cli tool patch 20241016135347-zlrn2cz --patch @file:./changes.patch --apply',
                description: 'Directly apply a low-risk patch after full validation and guard approval'
            }
        ]
    },
    async run(ctx, input) {
        const { id, patch, confirm, apply } = input as PatchToolInput;
        const dryRun = Boolean(ctx.args.dryRun);

        // Mode 1: Confirm an existing saved plan
        if (confirm) {
            if (patch !== undefined || apply) {
                throw new Error('--confirm cannot be combined with --patch or --apply.');
            }
            if (dryRun) {
                throw new Error('--confirm cannot be combined with --dry-run.');
            }
            const wsName = ctx.workspaceIdentity?.name ?? 'ad-hoc';
            const wsFingerprint = computeWorkspaceFingerprint(
                wsName,
                ctx.workspaceIdentity?.baseUrl ?? ''
            );
            const claim = claimEditPlan({
                planId: confirm,
                workspaceName: wsName,
                workspaceFingerprint: wsFingerprint,
                configDir: ctx.workspaceIdentity?.configPath
            });

            try {
                if (id && id !== claim.plan.docId) {
                    claim.markStatus('ready');
                    throw new CliError(
                        ExitCode.GENERAL,
                        'PLAN_DOC_MISMATCH',
                        `Plan ${confirm} targets document ${claim.plan.docId}, not ${id}.`
                    );
                }

                // Re-authorize every planned real endpoint & target against current policy
                const preflight = await runPreflight(ctx, claim.plan);

                const { completed, createdBlockIds, verification } = await executeValidatedPlan(
                    ctx,
                    claim.plan,
                    preflight,
                    () => claim.markStatus('stale')
                );

                claim.markStatus('applied');

                const warnings = [
                    ...claim.plan.warnings,
                    ...(!verification.passed
                        ? verification.issues.map((i) => `${i.code} (${i.id}): ${i.message}`)
                        : [])
                ];

                const lines = [
                    `APPLIED: ${claim.plan.planId}`,
                    `Document: ${claim.plan.docTitle} (${claim.plan.docId})`,
                    `${completed.length}/${claim.plan.endpointCalls.length} write step(s) completed.`,
                    `Updated: ${claim.plan.summary.updates}, Inserted: ${claim.plan.summary.inserts}, Deleted: ${claim.plan.summary.deletes}`,
                    ...(createdBlockIds.length > 0 ? [`New block(s): ${createdBlockIds.join(', ')}`] : []),
                    `Verification: ${verification.passed ? 'passed' : `warning (${verification.issues.length} issue(s))`}`
                ];

                return {
                    content: lines.join('\n'),
                    details: {
                        applied: true,
                        planId: claim.plan.planId,
                        docId: claim.plan.docId,
                        completed,
                        createdBlockIds,
                        summary: claim.plan.summary,
                        verification
                    },
                    ...(warnings.length > 0 ? { warnings } : {})
                };
            } catch (error) {
                if (claim.plan.status === 'executing') {
                    // Distinguish pre-write permission/approval rejection from partial/failed execution
                    if (
                        error instanceof CliError &&
                        (error.code === ExitCode.PERMISSION ||
                            error.errorType === 'APPROVAL_REJECTED' ||
                            error.errorType === 'APPROVAL_CANCELLED' ||
                            error.errorType === 'APPROVAL_TIMEOUT')
                    ) {
                        claim.markStatus('rejected');
                    } else if (error instanceof CliError && error.errorType === 'PLAN_STALE') {
                        claim.markStatus('stale');
                    } else {
                        claim.markStatus('failed');
                    }
                }
                throw error;
            } finally {
                claim.releaseLock();
            }
        }

        // Mode 2: Prepare (default), --dry-run (no save), or --apply (low-risk direct apply)
        if (!id) {
            throw new Error('Document ID is required unless --confirm <plan-id> is specified.');
        }
        if (patch === undefined) {
            throw new Error('--patch is required unless --confirm <plan-id> is specified.');
        }

        const parsed = parsePatchDsl(patch);
        if (parsed.issues.length > 0) {
            throw new CliError(
                ExitCode.GENERAL,
                'PATCH_REJECTED',
                formatRejectedIssues(parsed.issues),
                'Fix the reported syntax errors and re-submit the patch.',
                { rejected: true, issues: parsed.issues }
            );
        }

        const prepared = await prepareEditPlan(ctx, { docId: id, ops: parsed.ops });
        if (!prepared.ok) {
            throw new CliError(
                ExitCode.GENERAL,
                'PATCH_REJECTED',
                formatRejectedIssues(prepared.issues),
                'Fix the reported errors and re-submit the patch.',
                { rejected: true, docId: id, issues: prepared.issues }
            );
        }

        const { plan } = prepared;

        // Preflight every real planned endpoint call through the shared guard pipeline.
        // Any `deny` rejects immediately before saving a plan or writing anything.
        const preflight = await runPreflight(ctx, plan);

        // --dry-run: validate & preview only, NEVER save local plan file
        if (dryRun) {
            return {
                content: formatPlanPreview(plan, preflight, { saved: false }),
                details: {
                    dryRun: true,
                    saved: false,
                    docId: plan.docId,
                    docTitle: plan.docTitle,
                    highRisk: plan.highRisk,
                    riskFlags: plan.riskFlags,
                    approvalRequired: preflight.approvalRequired,
                    approvalReasons: preflight.reasons,
                    summary: plan.summary,
                    actions: plan.actions
                },
                ...(plan.warnings.length > 0 ? { warnings: plan.warnings } : {})
            };
        }

        // --apply on low-risk plans executes directly after full validation + guard approval + freshness check
        if (apply && !plan.highRisk) {
            const { completed, createdBlockIds, verification } = await executeValidatedPlan(
                ctx,
                plan,
                preflight
            );
            const warnings = [
                ...plan.warnings,
                ...(!verification.passed
                    ? verification.issues.map((i) => `${i.code} (${i.id}): ${i.message}`)
                    : [])
            ];
            const lines = [
                `APPLIED (direct low-risk): ${plan.docId}`,
                `Document: ${plan.docTitle} (${plan.docId})`,
                `${completed.length}/${plan.endpointCalls.length} write step(s) completed.`,
                `Updated: ${plan.summary.updates}, Inserted: ${plan.summary.inserts}, Deleted: ${plan.summary.deletes}`,
                ...(createdBlockIds.length > 0 ? [`New block(s): ${createdBlockIds.join(', ')}`] : []),
                `Verification: ${verification.passed ? 'passed' : `warning (${verification.issues.length} issue(s))`}`
            ];
            return {
                content: lines.join('\n'),
                details: {
                    applied: true,
                    directApply: true,
                    docId: plan.docId,
                    completed,
                    createdBlockIds,
                    summary: plan.summary,
                    verification
                },
                ...(warnings.length > 0 ? { warnings } : {})
            };
        }

        // Default Prepare (or high-risk --apply fallback): save local plan file and return PLAN READY
        const highRiskBlockedApply = Boolean(apply && plan.highRisk);
        const planPath = saveEditPlan(plan, {
            configDir: ctx.workspaceIdentity?.configPath
        });

        return {
            content: formatPlanPreview(plan, preflight, {
                saved: true,
                highRiskBlockedApply
            }),
            details: {
                planReady: true,
                saved: true,
                planId: plan.planId,
                planPath,
                expiresAt: plan.expiresAt,
                docId: plan.docId,
                docTitle: plan.docTitle,
                highRisk: plan.highRisk,
                highRiskBlockedApply,
                riskFlags: plan.riskFlags,
                approvalRequired: preflight.approvalRequired,
                approvalReasons: preflight.reasons,
                summary: plan.summary,
                actions: plan.actions
            },
            ...(plan.warnings.length > 0 ? { warnings: plan.warnings } : {})
        };
    }
};
