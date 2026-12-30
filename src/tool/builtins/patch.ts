import { dirname } from 'pathe';
import type { BatchPreflightResult, ToolContext, ToolSchema } from '@/shared/schema.js';
import { CliError, ExitCode } from '@/shared/errors.js';
import { compareKernelVersions, extractKernelVersion } from '@/shared/kernel-version.js';
import { parsePatchDsl } from '../patch/parser.js';
import { prepareEditPlan, verifyPlanFreshness } from '../patch/planner.js';
import {
    checkPlanExpiry,
    claimEditPlan,
    computeWorkspaceFingerprint,
    saveEditPlan
} from '../patch/plan-store.js';
import { executeEditPlan } from '../patch/executor.js';
import { verifyExecutedPlan } from '../patch/verify.js';
import type { PatchIssue, ResolvedPatchAction, StoredEditPlan } from '../patch/types.js';

function toActionPreview(action: ResolvedPatchAction) {
    if (action.kind === 'update') {
        const verb = action.isContainer ? 'set-container' : action.preview.replacements ? 'text' : 'set';
        const preservedAttrs = Object.keys(action.preservedAttrs);
        return {
            kind: action.kind,
            verb,
            opIndices: action.opIndices,
            targetId: action.targetId,
            targetType: action.targetType,
            isContainer: action.isContainer,
            writeMode: action.writeMode,
            ...(preservedAttrs.length > 0 ? { preservedAttrs } : {}),
            preview: action.preview
        };
    }
    if (action.kind === 'insert') {
        return {
            kind: action.kind,
            verb: action.verb,
            opIndex: action.opIndex,
            targetId: action.targetId,
            targetType: action.targetType,
            parentId: action.parentId,
            parentType: action.parentType,
            preview: action.preview
        };
    }
    if (action.kind === 'replace') {
        return {
            kind: action.kind,
            verb: 'replace',
            opIndex: action.opIndex,
            startId: action.startId,
            endId: action.endId,
            parentId: action.parentId,
            parentType: action.parentType,
            replacedIds: action.replacedIds,
            totalRemovedCount: action.totalRemovedCount,
            preview: action.preview
        };
    }
    return {
        kind: action.kind,
        verb: 'delete',
        opIndex: action.opIndex,
        targetId: action.targetId,
        targetType: action.targetType,
        parentId: action.parentId,
        descendantCount: action.descendantCount,
        preview: action.preview
    };
}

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
                const ctxTag = c.context ? ` [${c.context}]` : '';
                lines.push(`  ${c.id} (${c.type})${ctxTag}  ${c.snippet}`);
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
            const ctxSuffix = action.preview.context ? `  ${action.preview.context}` : '';
            lines.push(`${step}. ${verbLabel} ${action.targetId} (${action.targetType}, mode=${action.writeMode})${ctxSuffix}`);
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
        } else if (action.kind === 'replace') {
            lines.push(`${step}. REPLACE ${action.startId}..${action.endId} (${action.preview.locationSummary})`);
            lines.push(`   ${action.preview.rangeSummary}`);
            lines.push(`   + ${action.preview.contentSnippet}`);
            lines.push(`   Warning: ${action.preview.warning}`);
        } else {
            lines.push(`${step}. DELETE ${action.targetId}`);
            lines.push(`   ${action.preview.summary}`);
        }
        lines.push('');
        step++;
    }

    const replaceCount = plan.summary.replaces ?? 0;
    const summaryBase = `Summary: ${plan.summary.updates} update(s), ${plan.summary.inserts} insertion(s), ${plan.summary.deletes} deletion(s)`;
    lines.push(replaceCount > 0 ? `${summaryBase}, ${replaceCount} range replacement(s).` : `${summaryBase}.`);
    if (plan.riskFlags.length > 0) {
        lines.push(`Risk flags: ${plan.riskFlags.join(', ')}${plan.highRisk ? ' (high-risk)' : ''}`);
    }
    if (plan.highRisk) {
        lines.push(`High-risk plan: run \`siyuan-cli tool checkpoint-doc ${plan.docId}\` before confirming if you want a recovery snapshot.`);
    }
    if (preflight.approvalRequired) {
        lines.push(`Approval required on apply: ${preflight.reasons.join('; ')}`);
    }
    if (opts.highRiskBlockedApply) {
        lines.push(
            'Note: --apply only executes low-risk plans directly. This plan contains high-risk operations (delete, replace, or nested-item/tabs set-container) and was saved for explicit confirmation.'
        );
    }
    lines.push('No changes were applied.');
    if (opts.saved) {
        lines.push('');
        lines.push('Apply:');
        lines.push(`  siyuan-cli tool patch --confirm ${plan.planId}`);
    } else {
        lines.push('Omit --dry-run to save a confirmable plan ID.');
    }
    return lines.join('\n');
}

async function runPreflight(
    ctx: ToolContext,
    plan: StoredEditPlan
): Promise<BatchPreflightResult> {
    if (!ctx.preflightEndpoints || !ctx.approveEndpoints) {
        throw new Error('Patch requires guarded batch execution.');
    }
    if (!plan.actions.length || !plan.endpointCalls.length) throw new Error('Patch has no executable actions.');
    return ctx.preflightEndpoints(plan.endpointCalls);
}

async function executeValidatedPlan(
    ctx: ToolContext,
    plan: StoredEditPlan,
    preflight: BatchPreflightResult,
    beforeWrite?: () => void
) {
    const version = extractKernelVersion(await ctx.callEndpoint('system.version', {}));
    if (compareKernelVersions(version, plan.requiredKernelVersion) < 0) {
        throw new CliError(ExitCode.GENERAL, 'UNSUPPORTED_KERNEL_VERSION',
            `Plan ${plan.planId} requires SiYuan >= ${plan.requiredKernelVersion}; connected to ${version}.`);
    }

    const replaceCount = plan.summary.replaces ?? 0;
    const approvalReceipt = await ctx.approveEndpoints!(preflight, {
        title: `Patch ${plan.docTitle} (${plan.docId}): ${plan.summary.updates} update(s), ${plan.summary.inserts} insert(s), ${plan.summary.deletes} delete(s)${replaceCount > 0 ? `, ${replaceCount} replace(s)` : ''}`,
        payload: {
            planId: plan.planId,
            docId: plan.docId,
            actions: plan.actions.map((a) =>
                a.kind === 'replace'
                    ? { kind: a.kind, id: `${a.startId}..${a.endId}`, replacedIds: a.replacedIds, preview: a.preview }
                    : { kind: a.kind, id: a.targetId, preview: a.preview }
            ),
            warnings: plan.warnings,
            endpoints: preflight.calls.map(c => c.endpoint)
        }
    });

    // 3. Post-approval freshness check immediately before the first write
    const freshness = await verifyPlanFreshness(ctx, plan);
    if (!freshness.fresh) {
        const detailsLines = freshness.staleBlocks.map((b) => `  ${b.id}: ${b.reason}`).join('\n');
        throw new CliError(
            ExitCode.GENERAL,
            'PLAN_STALE',
            `PLAN STALE: ${plan.planId}\nTarget state changed before execution:\n${detailsLines}\nNo changes were applied.`,
            'Re-read the document (`tool get-block-content <doc-id> --edit true`) and prepare a new patch.',
            { planId: plan.planId, docId: plan.docId, staleBlocks: freshness.staleBlocks }
        );
    }

    checkPlanExpiry(plan);
    beforeWrite?.();
    const hasPriorWritesBeforeDelete =
        replaceCount > 0 ||
        (plan.summary.deletes > 0 && (plan.summary.updates > 0 || plan.summary.inserts > 0));
    let preDeleteVerification: Awaited<ReturnType<typeof verifyExecutedPlan>> | undefined;
    const { completed, createdBlockIds } = await executeEditPlan(
        ctx,
        plan,
        approvalReceipt,
        hasPriorWritesBeforeDelete
            ? {
                  beforeDeletes: async ({ completed: done, createdBlockIds: created, skippedDeletes }) => {
                      preDeleteVerification = await verifyExecutedPlan(ctx, plan, created, {
                          phase: 'pre-delete',
                          completed: done,
                          skippedDeletes
                      });
                  }
              }
            : undefined
    );
    const finalVerification = await verifyExecutedPlan(ctx, plan, createdBlockIds, {
        phase: hasPriorWritesBeforeDelete ? 'post-delete' : 'full',
        completed
    });
    const verification = preDeleteVerification
        ? {
              passed: preDeleteVerification.passed && finalVerification.passed,
              checkedBlocks: Math.max(preDeleteVerification.checkedBlocks, finalVerification.checkedBlocks),
              issues: [...preDeleteVerification.issues, ...finalVerification.issues],
              ...((preDeleteVerification.warnings?.length || finalVerification.warnings?.length)
                  ? { warnings: [...(preDeleteVerification.warnings ?? []), ...(finalVerification.warnings ?? [])] }
                  : {})
          }
        : finalVerification;
    const allWarnings = [...plan.warnings, ...(verification.warnings ?? [])];
    return {
        content: [
            `APPLIED: ${plan.planId}`,
            `Document: ${plan.docTitle} (${plan.docId})`,
            `Updated: ${plan.summary.updates}, Insertions: ${plan.summary.inserts}, Deleted: ${plan.summary.deletes}${replaceCount > 0 ? `, Range replacements: ${replaceCount}` : ''}`,
            ...(createdBlockIds.length ? [`New block(s): ${createdBlockIds.join(', ')}`] : []),
            `Verified ${verification.checkedBlocks} block(s).`
        ].join('\n'),
        details: {
            applied: true, directApply: !beforeWrite, planId: plan.planId, docId: plan.docId,
            completed, createdBlockIds, summary: plan.summary, verification
        },
        warnings: allWarnings
    };
}

export const tool: ToolSchema = {
    id: 'patch',
    summary: 'Plan, validate, confirm, and apply batched edits to a single SiYuan document',
    description:
        'Default prepares and saves a 15-minute local plan without changing SiYuan; review the preview and apply with --confirm <plan-id>. Omit --dry-run when you plan to confirm later—use --dry-run only for a throwaway preview without saving a plan. Requires SiYuan 3.8.0 for updates and 3.8.8 for inserts or deletes. Mixed writes are not atomic.',
    tags: ['write'],
    operation: 'edit',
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
                description: 'Execute the exact saved plan by ID within 15 minutes without re-submitting the patch.'
            },
            apply: {
                type: 'boolean',
                description:
                    'Directly execute low-risk plans (including clean ordinary set-container) after full validation and guard approval; high-risk plans (delete, replace, or nested-item/tabs set-container) still stop at PLAN READY. Default: false.',
                default: false
            }
        }
    },
    cli: {
        primary: 'id',
        allowSource: { patch: ['literal', 'file', 'stdin'] },
        guideline: `For a unique phrase in a known document, use @@ text without an ID.
Each match stays in one leaf. Use a block ID when the location matters (inspect with: siyuan-cli tool get-block-content <doc-id> --edit true).
To rewrite a contiguous same-parent sibling range into new blocks (including splitting one block with <id>..<id>), use @@ replace <start-id>..<end-id>. It recreates block IDs in that range, rejects ranges containing inbound refs, protected block attrs, or opaque/table/tabs blocks, and accepts mixed Markdown and TextMark directly; split around any block whose ID must survive (e.g. @@ replace A..B + @@ set C + @@ replace D..E).
To preview and confirm later, omit --dry-run. The default saves a local plan for 15 minutes without changing SiYuan.
Use --dry-run for a preview without a saved plan.
Use --patch @stdin or --patch @file:path (in PowerShell quote '@stdin' / '@file:path'; an inline flag needs @@@ on its first header because the CLI escapes a leading @).
Delete, replace, and nested-item/tabs set-container always require plan confirmation (clean ordinary set-container can use --apply); run tool checkpoint-doc <doc-id> explicitly before high-risk edits (tool patch never creates a checkpoint implicitly). Never replay a consumed or partially failed plan—re-read live state first.
Supported verbs: text [id] [textmark], set <leaf-id> [textmark], set-container <container-id> [textmark], replace <start-id>..<end-id>, before/after/prepend/append <id>, delete <id>.
Only @@ text uses <<< / === / >>> delimiters; set, set-container, replace, and before/after/prepend/append take raw content directly on the following lines.
Full guide: siyuan-cli skill read recipes/edit-content.md`,
        examples: [
            {
                command:
                    "siyuan-cli tool patch 20241016135347-zlrn2cz --patch @stdin <<'EOF'\n@@ text\n<<<\nold phrase\n===\nnew phrase\n>>>\n\n@@ after 20241016135350-a1b2c3d\nNew follow-up paragraph.\nEOF",
                description: 'Preview and save a confirmable edit plan (no SiYuan writes yet)'
            },
            {
                command: 'siyuan-cli tool patch --confirm <plan-id>',
                description: 'Confirm and apply the exact saved plan'
            },
            {
                command: 'siyuan-cli tool patch 20241016135347-zlrn2cz --patch @file:./changes.patch --dry-run',
                description: 'Validate and preview without saving a local plan'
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

        if (!ctx.workspaceIdentity) throw new Error('Patch requires a resolved workspace.');
        const { name, baseUrl, configPath } = ctx.workspaceIdentity;
        const planConfigDir = configPath ? dirname(configPath) : undefined;
        if (confirm !== undefined) {
            if (patch !== undefined || apply || dryRun) {
                throw new Error('--confirm cannot be combined with --patch, --apply or --dry-run.');
            }
            const claim = claimEditPlan({
                planId: confirm, workspaceName: name,
                workspaceFingerprint: computeWorkspaceFingerprint(name, baseUrl), configDir: planConfigDir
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

                // Consume before the first write. An exit-mode CONFIRMATION_REQUIRED prompt
                // or broker timeout leaves the identical plan retryable until it expires.
                const result = await executeValidatedPlan(ctx, claim.plan, preflight, () => claim.markStatus('failed'));
                claim.markStatus('applied');
                return result;
            } catch (error) {
                if (claim.plan.status === 'executing' && error instanceof CliError) {
                    if (error.errorType === 'PLAN_STALE' || error.errorType === 'PLAN_EXPIRED') {
                        claim.markStatus('stale');
                    } else if (
                        error.errorType === 'APPROVAL_REJECTED' ||
                        error.errorType === 'APPROVAL_CANCELLED'
                    ) {
                        claim.markStatus('rejected');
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

        const draft = prepared.plan;

        // Preflight every real planned endpoint call through the shared guard pipeline.
        // Any `deny` rejects immediately before saving a plan or writing anything.
        const preflight = await runPreflight(ctx, draft);

        // --dry-run: validate & preview only, NEVER save local plan file
        if (dryRun) {
            const plan = draft;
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
                    actions: plan.actions.map(toActionPreview)
                },
                ...(plan.warnings.length > 0 ? { warnings: plan.warnings } : {})
            };
        }

        if (apply && !draft.highRisk) return executeValidatedPlan(ctx, draft, preflight);
        const highRiskBlockedApply = Boolean(apply && draft.highRisk);
        const { plan, planPath } = saveEditPlan(draft, planConfigDir);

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
                actions: plan.actions.map(toActionPreview)
            },
            ...(plan.warnings.length > 0 ? { warnings: plan.warnings } : {})
        };
    }
};
