/**
 * Runtime guard execution — permission checks, data filtering, approval handoff,
 * endpoint call, and response filtering.
 */
import {
    deriveEndpointId,
    evaluatePointerPath,
    runPointerFilterTerminal,
    type CallerContext,
    type EndpointSchema,
    type PermissionAction,
    type PermissionEngineLike,
    type RegisteredEndpoint
} from '../shared/schema.js';
import { buildPreparedApprovalRequest, requestAndWait } from '../approval/index.js';
import {
    ApprovalUnavailableError,
    ContentDeniedError,
    type PermissionEngine
} from '../shared/permission.js';
import type { SiyuanClient } from '../shared/client.js';
import { resolveEffectiveBehavior, type AppConfig, type ResolvedWorkspace } from '../workspace/config.js';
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
    jsonExtra?: JsonPrintExtra
): void {
    if (!workspace) return;
    if (workspace.source !== 'global-current') return;
    if (
        entry.meta.classification.action === 'read' &&
        entry.meta.severity !== 'high'
    ) {
        return;
    }
    emitWarning(jsonExtra, {
        warning: 'IMPLICIT_WORKSPACE',
        endpoint: entry.id,
        workspace: workspace.name,
        severity: entry.meta.severity,
        hint: 'Resolved from global config.current. Pass --workspace, set $SIYUAN_CLI_WORKSPACE, or add .siyuan-cli.yaml to anchor the target.'
    });
}

export async function applyPayloadGuard(
    schema: EndpointSchema,
    payload: unknown,
    engine: PermissionEngineLike,
    endpointAction?: PermissionAction,
    caller?: CallerContext
): Promise<{ needsApproval: boolean }> {
    const targets = schema.guard?.payloadTargets;
    let needsApproval = false;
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
                const effect = await engine.checkContentRef(
                    { kind: target.kind, value, access: target.access },
                    caller,
                    endpointAction
                );
                if (effect === 'approval') needsApproval = true;
            }
        }
    }
    return { needsApproval };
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
                    id: fieldMap.id
                        ? (i[fieldMap.id] as string | undefined)
                        : undefined,
                    path: fieldMap.path
                        ? (i[fieldMap.path] as string | undefined)
                        : undefined,
                    notebook: fieldMap.notebook
                        ? (i[fieldMap.notebook] as string | undefined)
                        : undefined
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

function isWriteLike(entry: RegisteredEndpoint): boolean {
    return entry.meta.classification.action !== 'read';
}

async function assertSupportedKernelVersion(
    schema: EndpointSchema,
    client: SiyuanClient
): Promise<void> {
    const requiredVersion = schema.minKernelVersion;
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
        payload,
        client,
        engine,
        config,
        workspace,
        callerTool,
        jsonExtra,
        dryRun,
        yes,
        debug,
        bypassPermission
    } = opts;
    const { schema } = entry;
    const { id } = deriveEndpointId(schema.endpoint);
    const caller: CallerContext = {
        endpoint: id,
        ...(callerTool ? { tool: callerTool } : {})
    };
    const endpointAction = entry.meta.classification.action;

    maybeWarnImplicitWorkspace(entry, workspace, jsonExtra);

    let phase2NeedsApproval = false;
    if (!bypassPermission) {
        // Phase 1: caller-level gate
        engine.checkEndpoint(id);

        // Phase 2: resource-level gate (payload targets)
        ({ needsApproval: phase2NeedsApproval } = await applyPayloadGuard(schema, payload, engine, endpointAction, caller));
    }

    if (debug) debugPreview(schema, payload, jsonExtra);

    // Approval gate: explicit permission sources only.
    const ruleEffect = bypassPermission ? 'allow' : engine.evaluate({ ...caller, action: endpointAction });
    const wouldRequestApproval =
        ruleEffect === 'approval' ||
        phase2NeedsApproval;

    if (dryRun && (isWriteLike(entry) || schema.transport)) {
        return {
            dryRun: true,
            endpoint: schema.endpoint,
            payload,
            wouldRequestApproval
        };
    }

    await assertSupportedKernelVersion(schema, client);

    // Resolve effective behavior: Project > Workspace > Defaults > Built-in
    const behavior = resolveEffectiveBehavior(
        config.defaults?.behavior,
        workspace?.behavior,
        workspace?.effectiveBehavior
    );
    const allowYes = behavior.allowYes;
    const effectiveYes = Boolean(yes && allowYes);

    if (wouldRequestApproval && !effectiveYes) {
        // Notify when --yes was passed but ignored
        if (yes && !allowYes) {
            const source =
                workspace?.effectiveBehavior?.allowYes !== undefined
                    ? 'project'
                    : workspace?.behavior?.allowYes !== undefined
                      ? 'workspace'
                      : config?.defaults?.behavior?.allowYes !== undefined
                        ? 'defaults'
                        : 'built-in';
            emitNotice(jsonExtra, {
                notice: 'YES_BYPASSED',
                reason: 'behavior.allowYes is false, --yes ignored',
                source
            });
        }
        if (!workspace) {
            throw new ApprovalUnavailableError(id);
        }
        const timeoutSec = behavior.approval.timeout;
        const autoOpen = behavior.approval.autoOpen;
        const openDebounceMs = behavior.approval.openDebounceMs;

        const triggerReasons: string[] = [];
        if (ruleEffect === 'approval') triggerReasons.push('matched approval rule');
        if (phase2NeedsApproval) triggerReasons.push('resource-level approval rule');

        await requestAndWait(
            buildPreparedApprovalRequest({
                workspaceName: workspace.name,
                entry,
                payload,
                ...(callerTool ? { callerTool } : {}),
                timeoutSec,
                triggerReason: triggerReasons.join('; ') || undefined
            }),
            { autoOpen, openDebounceMs, jsonExtra }
        );
    }

    let response: unknown;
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
        response = await client.call(schema.endpoint, payload);
    }

    if (bypassPermission) return response;
    return await applyResponseGuard(schema, response, engine, caller, jsonExtra);
}
