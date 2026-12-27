/**
 * Runtime guard execution — permission checks, data filtering, approval handoff,
 * endpoint call, and response filtering.
 */
import { createHash } from 'node:crypto';
import {
    deriveEndpointId,
    evaluatePointerPath,
    runPointerFilterTerminal,
    type BatchApprovalReceiptLike,
    type BatchPreflightResult,
    type CallerContext,
    type DecisionSource,
    type EndpointSchema,
    type OperationKind,
    type PermissionAction,
    type PermissionEngineLike,
    type PlannedEndpointCall,
    type PolicyDecision,
    type PreflightEndpointItem,
    type RegisteredEndpoint
} from '../shared/schema.js';
import { buildPreparedApprovalRequest, requestAndWait } from '../approval/index.js';
import {
    ApprovalUnavailableError,
    ContentDeniedError,
    type PermissionEngine
} from '../shared/permission.js';
import { KernelError, type SiyuanClient } from '../shared/client.js';
import { type AppConfig, type ResolvedWorkspace } from '../workspace/config.js';
import { resolveWorkspacePolicy } from '../shared/permission.js';
import type { JsonPrintExtra } from '../shared/output.js';
import { CliError, ExitCode } from '../shared/errors.js';
import {
    compareKernelVersions,
    extractKernelVersion
} from '../shared/kernel-version.js';

function emitWarning(jsonExtra: JsonPrintExtra | undefined, warning: Record<string, unknown>): void {
    if (jsonExtra) {
        jsonExtra.warnings.push(warning);
        return;
    }
    process.stderr.write(JSON.stringify(warning) + '\n');
}

function emitNotice(jsonExtra: JsonPrintExtra | undefined, notice: Record<string, unknown>): void {
    if (jsonExtra) {
        jsonExtra.notices.push(notice);
        return;
    }
    process.stderr.write(JSON.stringify(notice) + '\n');
}

function emitDebug(jsonExtra: JsonPrintExtra | undefined, debug: Record<string, unknown>): void {
    if (jsonExtra) {
        jsonExtra.debug.push(debug);
        return;
    }
    process.stderr.write(JSON.stringify({ debug }) + '\n');
}

function maybeWarnImplicitWorkspace(
    entry: RegisteredEndpoint,
    workspace: ResolvedWorkspace | undefined,
    jsonExtra?: JsonPrintExtra,
    action = entry.meta.classification.action,
    operation = entry.meta.operation
): void {
    if (!workspace) return;
    if (workspace.source !== 'global-current') return;
    const isRead = operation === 'read' || (operation === undefined && action === 'read');
    if (isRead) {
        return;
    }
    emitWarning(jsonExtra, {
        warning: 'IMPLICIT_WORKSPACE',
        endpoint: entry.id,
        workspace: workspace.name,
        ...(operation ? { operation } : {}),
        hint: 'Resolved from global config.current. Pass --workspace, set $SIYUAN_CLI_WORKSPACE, or add .siyuan-cli.yaml to anchor the target.'
    });
}

export async function applyPayloadGuard(
    schema: EndpointSchema,
    payload: unknown,
    engine: PermissionEngineLike,
    endpointAction?: PermissionAction,
    caller?: CallerContext,
    endpointOperation?: OperationKind
): Promise<{
    needsApproval: boolean;
    decisionSource?: DecisionSource;
    decisionRuleId?: string;
    decisionReason?: string;
}> {
    const targets = schema.guard?.payloadTargets;
    let needsApproval = false;
    let decisionSource: DecisionSource | undefined;
    let decisionRuleId: string | undefined;
    let decisionReason: string | undefined;
    if (targets?.length) {
        for (const target of targets) {
            let values: unknown[];
            try {
                values = evaluatePointerPath(payload, target.path);
            } catch (error) {
                throw new ContentDeniedError((error as Error).message);
            }
            for (const value of values) {
                if (typeof value !== 'string') {
                    throw new ContentDeniedError(
                        `payload path "${target.path}" must resolve to string values`
                    );
                }
                if (value === '') {
                    if (target.skipEmpty) continue;
                    throw new ContentDeniedError(
                        `payload path "${target.path}" must not be empty`
                    );
                }
                const targetOp: OperationKind | undefined =
                    target.access === 'read'
                        ? 'read'
                        : endpointOperation ?? (endpointAction === 'write' ? 'edit' : undefined);
                const effect = await engine.checkContentRef(
                    { kind: target.kind, value, access: target.access },
                    caller,
                    endpointAction,
                    targetOp
                );
                if (effect === 'approval') {
                    needsApproval = true;
                    if (!decisionReason) {
                        decisionReason = `target ${target.kind} "${value}" requires confirmation`;
                    }
                }
            }
        }
    }
    return { needsApproval, decisionSource, decisionRuleId, decisionReason };
}

/**
 * Response guards operate on the unwrapped `data` returned by SiyuanClient.
 * They do not see the raw kernel envelope `{ code, msg, data }`.
 */
export async function applyResponseGuard(
    schema: EndpointSchema,
    response: unknown,
    engine: PermissionEngineLike,
    caller?: CallerContext,
    jsonExtra?: JsonPrintExtra
): Promise<unknown> {
    const guard = schema.guard;
    if (!guard) return response;
    if (guard.filterResponse) {
        return await guard.filterResponse(response, engine, {
            caller,
            emitWarning: (warning) => emitWarning(jsonExtra, warning)
        });
    }
    if (guard.response) {
        const { itemsAt, fieldMap } = guard.response;
        const items = evaluatePointerPath(response, itemsAt);
        const { kept, removed, reasons } = await engine.filterItems(
            items,
            (item) => {
                const i = item as Record<string, unknown>;
                return {
                    id: fieldMap.id && typeof i[fieldMap.id] === 'string'
                        ? i[fieldMap.id] as string : undefined,
                    path: fieldMap.path && typeof i[fieldMap.path] === 'string'
                        ? i[fieldMap.path] as string : undefined,
                    notebook: fieldMap.notebook && typeof i[fieldMap.notebook] === 'string'
                        ? i[fieldMap.notebook] as string : undefined
                };
            },
            caller,
            'read'
        );
        if (removed > 0) {
            const summary = Object.entries(reasons)
                .map(([r, n]) => `${n}x: ${r}`)
                .join('; ');
            emitWarning(jsonExtra, {
                warning: 'CONTENT_FILTERED',
                removed,
                reasons: summary
            });
            return runPointerFilterTerminal(response, itemsAt, () => kept);
        }
    }
    return response;
}

export interface ExecuteOptions {
    entry: RegisteredEndpoint;
    payload: unknown;
    client: SiyuanClient;
    engine: PermissionEngine;
    /** Config for behavior resolution. */
    config: AppConfig;
    /** Optional — when supplied, enables IMPLICIT_WORKSPACE warning policy checks. */
    workspace?: ResolvedWorkspace;
    /** When called from inside a tool, carries the tool id for permission context. */
    callerTool?: string;
    jsonExtra?: JsonPrintExtra;
    dryRun?: boolean;
    yes?: boolean;
    debug?: boolean;
    /**
     * Skip permission checks (Phase 1 + Phase 2 + response filter).
     * Use when the calling tool has already performed its own permission check
     * and internal API calls should not be double-checked or silently filtered.
     */
    bypassPermission?: boolean;
    /** Scoped one-time receipt from `approveEndpointBatch` for pre-approved exact endpoint calls. */
    approvalReceipt?: BatchApprovalReceiptLike;
}

function stablePayloadDigest(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex');
}

/**
 * One-time scoped receipt matching exact `(endpointId, payload)` pairs approved
 * in an aggregated preflight batch. Never bypasses `deny` rules or unexpected calls.
 */
export class BatchApprovalReceipt implements BatchApprovalReceiptLike {
    private readonly remaining = new Map<string, number>();

    constructor(calls: PlannedEndpointCall[]) {
        for (const call of calls) {
            const key = `${call.endpoint}:${stablePayloadDigest(call.payload)}`;
            this.remaining.set(key, (this.remaining.get(key) ?? 0) + 1);
        }
    }

    consume(endpointId: string, payload: unknown): boolean {
        const key = `${endpointId}:${stablePayloadDigest(payload)}`;
        const count = this.remaining.get(key) ?? 0;
        if (count <= 0) return false;
        if (count === 1) this.remaining.delete(key);
        else this.remaining.set(key, count - 1);
        return true;
    }
}

async function evaluateEndpointGuard(opts: {
    entry: RegisteredEndpoint;
    originalPayload: unknown;
    engine: PermissionEngine;
    callerTool?: string;
}): Promise<{
    id: string;
    payload: unknown;
    endpointAction: PermissionAction;
    endpointOperation?: OperationKind;
    wouldRequestApproval: boolean;
    triggerReason: string;
    decisionSource?: DecisionSource;
    decisionRuleId?: string;
}> {
    const { entry, originalPayload, engine, callerTool } = opts;
    const { schema } = entry;
    const prepared = schema.prepareRequest?.(originalPayload);
    const payload = prepared ? prepared.payload : originalPayload;
    const { id } = deriveEndpointId(schema.endpoint);
    const caller: CallerContext = {
        endpoint: id,
        ...(callerTool ? { tool: callerTool } : {})
    };
    const endpointAction = prepared?.action ?? entry.meta.classification.action;
    const endpointOperation = prepared?.operation ?? entry.meta.operation;
    const sqlWrite = prepared?.sqlWrite;

    // Phase 1: early caller check (respects resource-scoped overrides in v2)
    engine.checkEndpoint(id, endpointAction, endpointOperation);

    // Phase 2: resource-level gate (payload targets with full operation context)
    const p2 = await applyPayloadGuard(
        schema,
        payload,
        engine,
        endpointAction,
        caller,
        endpointOperation
    );

    // Caller/operation decision (including tool+operation rules when invoked from a tool)
    const fullDecision = engine.evaluateDecision
        ? engine.evaluateDecision({
              ...caller,
              action: endpointAction,
              operation: endpointOperation,
              ...(sqlWrite !== undefined ? { sqlWrite } : {})
          })
        : {
              effect: (engine.evaluate({ ...caller, action: endpointAction }) === 'approval'
                  ? 'confirm'
                  : engine.evaluate({ ...caller, action: endpointAction })) as PolicyDecision['effect'],
              source: 'default' as const,
              reason: 'legacy evaluate'
          };

    if (
        fullDecision.effect === 'deny' &&
        (!schema.guard?.payloadTargets?.length || fullDecision.source === 'builtin-default')
    ) {
        throw new ContentDeniedError(
            `Endpoint "${id}" denied: ${fullDecision.reason}`,
            {
                source: fullDecision.source,
                ...(fullDecision.ruleId ? { ruleId: fullDecision.ruleId } : {})
            }
        );
    }

    const hasWriteTarget = Boolean(
        schema.guard?.payloadTargets?.some((t) => t.access === 'write')
    );
    const wouldRequestApproval = hasWriteTarget
        ? p2.needsApproval ||
          (fullDecision.effect === 'confirm' &&
              (fullDecision.source === 'builtin-default' ||
                  fullDecision.source === 'overrides'))
        : fullDecision.effect === 'confirm' || p2.needsApproval;

    const decisionSource = p2.needsApproval ? undefined : fullDecision.source;
    const decisionRuleId = p2.needsApproval ? undefined : fullDecision.ruleId;
    const triggerReason = p2.decisionReason ?? fullDecision.reason ?? 'matched confirmation policy';

    return {
        id,
        payload,
        endpointAction,
        endpointOperation,
        wouldRequestApproval,
        triggerReason,
        decisionSource,
        decisionRuleId
    };
}

/**
 * Preflight a batch of planned real endpoint calls through the shared guard pipeline.
 * Throws immediately on any `deny`; collects all confirmation requirements without mutating anything.
 */
export async function preflightEndpointBatch(opts: {
    calls: PlannedEndpointCall[];
    resolveEndpoint: (id: string) => RegisteredEndpoint | undefined;
    engine: PermissionEngine;
    callerTool?: string;
}): Promise<BatchPreflightResult> {
    const items: PreflightEndpointItem[] = [];
    const reasons: string[] = [];
    const opSet = new Set<OperationKind>();

    for (const call of opts.calls) {
        const entry = opts.resolveEndpoint(call.endpoint);
        if (!entry) {
            throw new Error(`Endpoint "${call.endpoint}" not found during guard preflight.`);
        }
        const checked = await evaluateEndpointGuard({
            entry,
            originalPayload: call.payload,
            engine: opts.engine,
            callerTool: opts.callerTool
        });
        if (checked.endpointOperation) {
            opSet.add(checked.endpointOperation);
        }
        items.push({
            endpoint: checked.id,
            operation: checked.endpointOperation,
            wouldRequestApproval: checked.wouldRequestApproval,
            ...(checked.wouldRequestApproval ? { reason: checked.triggerReason } : {}),
            ...(checked.decisionSource ? { source: checked.decisionSource } : {}),
            ...(checked.decisionRuleId ? { ruleId: checked.decisionRuleId } : {})
        });
        if (checked.wouldRequestApproval) {
            const label = `${checked.id}: ${checked.triggerReason}`;
            if (!reasons.includes(label)) reasons.push(label);
        }
    }

    // Also evaluate tool-level caller rules for every distinct operation in the batch
    if (opts.callerTool) {
        for (const op of opSet) {
            opts.engine.checkTool(opts.callerTool, op);
            const toolDecision = opts.engine.evaluateDecision({
                tool: opts.callerTool,
                operation: op
            });
            if (toolDecision.effect === 'deny') {
                throw new ContentDeniedError(
                    `Tool "${opts.callerTool}" (${op}) denied: ${toolDecision.reason}`,
                    {
                        source: toolDecision.source,
                        ...(toolDecision.ruleId ? { ruleId: toolDecision.ruleId } : {})
                    }
                );
            }
            if (toolDecision.effect === 'confirm') {
                const label = `tool.${opts.callerTool} (${op}): ${toolDecision.reason}`;
                if (!reasons.includes(label)) reasons.push(label);
            }
        }
    }

    return {
        approvalRequired: reasons.length > 0,
        items,
        reasons,
        operations: [...opSet],
        calls: opts.calls
    };
}

/**
 * Resolve one aggregated approval for a preflighted endpoint batch and return
 * a scoped one-time receipt covering ONLY those exact preflighted calls.
 */
export async function approveEndpointBatch(opts: {
    preflight: BatchPreflightResult;
    summary: { title: string; payload: unknown };
    config: AppConfig;
    workspace?: ResolvedWorkspace;
    callerTool?: string;
    yes?: boolean;
    jsonExtra?: JsonPrintExtra;
}): Promise<BatchApprovalReceipt> {
    const { preflight, summary, config, workspace, callerTool, yes, jsonExtra } = opts;
    if (!preflight.approvalRequired) {
        return new BatchApprovalReceipt([]);
    }

    const effectivePolicy = workspace
        ? resolveWorkspacePolicy(config, workspace)
        : undefined;
    const approvalCfg = effectivePolicy?.approval ?? {
        mode: 'broker' as const,
        allowBypass: true,
        timeout: 60,
        autoOpen: true,
        openDebounceMs: 1000
    };
    const allowYes = approvalCfg.allowBypass;
    const effectiveYes = Boolean(yes && allowYes);

    if (approvalCfg.mode === 'off' || effectiveYes) {
        return new BatchApprovalReceipt(preflight.calls);
    }

    if (yes && !allowYes) {
        const source =
            workspace?.effectivePatch?.approval?.allowBypass !== undefined
                ? 'project.patch'
                : workspace?.approval?.allowBypass !== undefined
                  ? 'workspace'
                  : config.defaults?.approval?.allowBypass !== undefined
                    ? 'defaults'
                    : 'built-in';
        emitNotice(jsonExtra, {
            notice: 'YES_BYPASSED',
            reason: 'approval.allowBypass is false, --yes ignored',
            source
        });
    }

    const triggerReason = preflight.reasons.join('; ');
    const primaryOp: OperationKind = preflight.operations.includes('delete')
        ? 'delete'
        : preflight.operations.includes('edit')
          ? 'edit'
          : preflight.operations.includes('add')
            ? 'add'
            : 'edit';
    const label = callerTool ? `tool.${callerTool}` : 'batch';

    if (approvalCfg.mode === 'exit') {
        throw new CliError(
            ExitCode.PERMISSION,
            'CONFIRMATION_REQUIRED',
            `Confirmation required for "${label}": ${triggerReason}`,
            'Re-run with --yes after human confirmation (or set approval.mode: broker).',
            {
                ...(callerTool ? { tool: callerTool } : {}),
                operations: preflight.operations,
                endpoints: [...new Set(preflight.items.filter((i) => i.wouldRequestApproval).map((i) => i.endpoint))],
                reasons: preflight.reasons,
                reason: triggerReason
            }
        );
    }

    if (!workspace) {
        throw new ApprovalUnavailableError(label);
    }

    const syntheticEntry = {
        id: label,
        group: 'tool',
        name: callerTool ?? 'batch',
        schema: {
            endpoint: `/tool/${callerTool ?? 'batch'}`,
            summary: summary.title,
            payload: { type: 'object' as const, properties: {} },
            operation: primaryOp
        },
        meta: {
            classification: { action: 'write' as const, domain: 'content' as const },
            severity: primaryOp === 'delete' ? ('high' as const) : ('medium' as const),
            tags: [],
            operation: primaryOp
        }
    };

    await requestAndWait(
        buildPreparedApprovalRequest({
            workspaceName: workspace.name,
            entry: syntheticEntry as unknown as RegisteredEndpoint,
            payload: summary.payload,
            ...(callerTool ? { callerTool } : {}),
            timeoutSec: approvalCfg.timeout,
            triggerReason
        }),
        {
            autoOpen: approvalCfg.autoOpen,
            openDebounceMs: approvalCfg.openDebounceMs,
            jsonExtra
        }
    );

    return new BatchApprovalReceipt(preflight.calls);
}

function debugPreview(schema: EndpointSchema, payload: unknown, jsonExtra?: JsonPrintExtra): void {
    if (schema.multipart) {
        emitDebug(jsonExtra, { endpoint: schema.endpoint, payload, transport: 'multipart/form-data' });
        return;
    }
    const body = JSON.stringify(payload);
    const curl = `curl -X POST <baseUrl>${schema.endpoint} -H "Content-Type: application/json" --data ${JSON.stringify(body)}`;
    emitDebug(jsonExtra, {
        endpoint: schema.endpoint,
        payload,
        curl
    });
}

async function assertSupportedKernelVersion(
    schema: EndpointSchema,
    client: SiyuanClient,
    payload: unknown
): Promise<void> {
    const fieldVersion = schema.requiredKernelVersion?.(payload);
    const requiredVersion = fieldVersion && (!schema.minKernelVersion || compareKernelVersions(fieldVersion, schema.minKernelVersion) > 0)
        ? fieldVersion : schema.minKernelVersion;
    if (!requiredVersion) return;

    const responseData = await client.call<unknown>('/api/system/version', {});
    let currentVersion: string;
    let comparison: number;
    try {
        currentVersion = extractKernelVersion(responseData);
        comparison = compareKernelVersions(currentVersion, requiredVersion);
    } catch (error) {
        throw new CliError(
            ExitCode.GENERAL,
            'KERNEL_VERSION_UNRECOGNIZED',
            error instanceof Error ? error.message : String(error),
            'Verify the connected SiYuan kernel version.',
            { requiredKernelVersion: requiredVersion, responseData }
        );
    }

    if (comparison < 0) {
        throw new CliError(
            ExitCode.GENERAL,
            'UNSUPPORTED_KERNEL_VERSION',
            `Endpoint requires SiYuan kernel >=${requiredVersion}; connected kernel is ${currentVersion}.`,
            'Upgrade SiYuan or use a compatible command.',
            {
                endpoint: schema.endpoint,
                currentKernelVersion: currentVersion,
                requiredKernelVersion: requiredVersion
            }
        );
    }
}

export async function executeEndpoint(opts: ExecuteOptions): Promise<unknown> {
    const {
        entry,
        payload: originalPayload,
        client,
        engine,
        config,
        workspace,
        callerTool,
        jsonExtra,
        dryRun,
        yes,
        debug,
        bypassPermission,
        approvalReceipt
    } = opts;
    const { schema } = entry;
    const prepared = schema.prepareRequest?.(originalPayload);
    const payload = prepared ? prepared.payload : originalPayload;
    const { id } = deriveEndpointId(schema.endpoint);
    const caller: CallerContext = {
        endpoint: id,
        ...(callerTool ? { tool: callerTool } : {})
    };
    const endpointAction = prepared?.action ?? entry.meta.classification.action;
    const endpointOperation = prepared?.operation ?? entry.meta.operation;

    maybeWarnImplicitWorkspace(entry, workspace, jsonExtra, endpointAction, endpointOperation);

    let wouldRequestApproval = false;
    let triggerReason = 'matched confirmation policy';
    let decisionSource: DecisionSource | undefined;
    let decisionRuleId: string | undefined;

    if (!bypassPermission) {
        const checked = await evaluateEndpointGuard({
            entry,
            originalPayload,
            engine,
            callerTool
        });
        wouldRequestApproval = checked.wouldRequestApproval;
        triggerReason = checked.triggerReason;
        decisionSource = checked.decisionSource;
        decisionRuleId = checked.decisionRuleId;
    }

    if (debug) debugPreview(schema, payload, jsonExtra);

    if (dryRun && (endpointAction !== 'read' || schema.transport)) {
        return {
            dryRun: true,
            endpoint: schema.endpoint,
            payload,
            wouldRequestApproval,
            ...(decisionSource ? { decisionSource } : {}),
            ...(decisionRuleId ? { decisionRuleId } : {})
        };
    }

    await assertSupportedKernelVersion(schema, client, payload);

    // Resolve effective v2 approval settings
    const effectivePolicy = workspace
        ? resolveWorkspacePolicy(config, workspace)
        : undefined;
    const approvalCfg = effectivePolicy?.approval ?? {
        mode: 'broker' as const,
        allowBypass: true,
        timeout: 60,
        autoOpen: true,
        openDebounceMs: 1000
    };
    const allowYes = approvalCfg.allowBypass;
    const effectiveYes = Boolean(yes && allowYes);
    const preApproved = Boolean(wouldRequestApproval && approvalReceipt?.consume(id, payload));

    if (wouldRequestApproval && approvalCfg.mode !== 'off' && !effectiveYes && !preApproved) {
        if (yes && !allowYes) {
            const source =
                workspace?.effectivePatch?.approval?.allowBypass !== undefined
                    ? 'project.patch'
                    : workspace?.approval?.allowBypass !== undefined
                      ? 'workspace'
                      : config.defaults?.approval?.allowBypass !== undefined
                        ? 'defaults'
                        : 'built-in';
            emitNotice(jsonExtra, {
                notice: 'YES_BYPASSED',
                reason: 'approval.allowBypass is false, --yes ignored',
                source
            });
        }

        if (approvalCfg.mode === 'exit') {
            throw new CliError(
                ExitCode.PERMISSION,
                'CONFIRMATION_REQUIRED',
                `Confirmation required for "${id}": ${triggerReason}`,
                'Re-run with --yes after human confirmation (or set approval.mode: broker).',
                {
                    endpoint: id,
                    ...(callerTool ? { tool: callerTool } : {}),
                    ...(decisionSource ? { source: decisionSource } : {}),
                    ...(decisionRuleId ? { ruleId: decisionRuleId } : {}),
                    reason: triggerReason
                }
            );
        }

        if (!workspace) {
            throw new ApprovalUnavailableError(id);
        }

        await requestAndWait(
            buildPreparedApprovalRequest({
                workspaceName: workspace.name,
                entry,
                payload,
                ...(callerTool ? { callerTool } : {}),
                timeoutSec: approvalCfg.timeout,
                triggerReason
            }),
            {
                autoOpen: approvalCfg.autoOpen,
                openDebounceMs: approvalCfg.openDebounceMs,
                jsonExtra
            }
        );
    }

    let response: unknown;
    try {
        if (schema.transport) {
            // Custom transport declared by the endpoint (e.g. raw-byte download):
            // replaces the default JSON-envelope call step; everything else in the
            // pipeline (permission, approval, dry-run, filters) stays shared.
            response = await schema.transport({
                endpoint: entry,
                client,
                payload,
                effectiveYes,
                jsonExtra
            });
        } else if (schema.multipart) {
            const files = schema.multipart.fileFields.flatMap((field) => {
                const val = (payload as Record<string, string | string[] | undefined>)[field];
                if (val === undefined) return [];
                const paths = Array.isArray(val) ? val : [val];
                return paths.map((path) => ({ field, path }));
            });
            const fields: Record<string, string> = {};
            for (const [k, v] of Object.entries(
                payload as Record<string, unknown>
            )) {
                if (
                    !schema.multipart.fileFields.includes(k) &&
                    (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
                ) {
                    fields[k] = String(v);
                }
            }
            response = await client.upload(schema.endpoint, files, fields);
        } else {
            response = await client.call(schema.endpoint, payload, {
                onQueryLimit: (info) => {
                    if (jsonExtra) emitNotice(jsonExtra, { notice: 'SQL_LIMIT', endpoint: id, ...(callerTool ? { tool: callerTool } : {}), ...info });
                    if (info.truncated) emitWarning(jsonExtra, { warning: 'SQL_TRUNCATED', endpoint: id, limit: info.limit, hint: 'Use an explicit LIMIT or narrow the query before treating these rows as complete.' });
                }
            });
        }
    } catch (error) {
        if (error instanceof KernelError && schema.filterError) {
            const data = await schema.filterError(error.kernelData, engine, { caller, emitWarning: warning => emitWarning(jsonExtra, warning) });
            throw new CliError(error.code, error.errorType, error.message, error.hint, { kernelCode: error.kernelCode, kernelMessage: error.kernelMessage, ...(data !== undefined ? { data } : {}) });
        }
        throw error;
    }

    if (bypassPermission) return response;
    return await applyResponseGuard(schema, response, engine, caller, jsonExtra);
}
