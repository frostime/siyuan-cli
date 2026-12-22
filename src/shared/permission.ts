/**
 * Permission Engine — Config Schema v2 ladder evaluation + legacy v1 compat.
 *
 * v2 evaluation ladder (lowest -> highest precedence):
 *   1. baseActions[operation]     (read | add | edit | delete -> allow | confirm | deny)
 *   2. builtin-default            (8 explicit rules in src/shared/default-rules.ts)
 *   3. readonly                   (notebooks / docs / paths; non-read -> deny)
 *   4. deny                       (notebooks / docs / paths / endpoints -> deny)
 *   5. overrides                  (defaults -> workspace -> project.patch; latter wins)
 */
import micromatch from 'micromatch';
import type { AppConfig, ResolvedWorkspace } from '../workspace/config.js';
import {
    resolveEffectivePolicy,
    migrateV1PolicyToV2
} from '../workspace/migrate.js';
import { BUILTIN_DEFAULT_RULES } from './default-rules.js';
import {
    resolvePermissionEffect,
    type CallerContext,
    type OperationKind,
    type OverrideWhen,
    type PermissionAction,
    type PermissionConfig,
    type PermissionContext,
    type PermissionEffect,
    type PermissionEngineLike,
    type PermissionRule,
    type PolicyConfig,
    type PolicyDecision,
    type PolicyEffect,
    type RegisteredEndpoint,
    type ResolvedPolicyConfig,
    type ResourceKind
} from './schema.js';
import { CliError, ExitCode } from './errors.js';
import type { SiyuanClient } from './client.js';

// ─── Rule cascade (legacy v1 helper kept for existing tests) ─────────────────

export function cascadePermission(
    config: AppConfig,
    workspaceName: string,
    projectPermission?: PermissionConfig
): { defaultEffect: PermissionEffect; rules: PermissionRule[] } {
    const ws = config.workspaces[workspaceName];
    const rules: PermissionRule[] = [
        ...(projectPermission?.rules ?? []),
        ...(ws?.permission?.rules ?? []),
        ...(config.defaults?.permission?.rules ?? [])
    ]
        .map((rule) => {
            if (!rule.root_id) return rule;
            return { ...rule, path: `**/${rule.root_id}.sy` };
        })
        .map((rule) => ({
            ...rule,
            effect: resolvePermissionEffect(rule.effect)
        }));
    const defaultEffect = resolvePermissionEffect(
        projectPermission?.default ??
            ws?.permission?.default ??
            config.defaults?.permission?.default ??
            'allow'
    );
    return { defaultEffect, rules };
}

// ─── Errors ──────────────────────────────────────────────────────────────────

export class EndpointDeniedError extends CliError {
    constructor(label: string, reason: string, details?: Record<string, unknown>) {
        super(
            ExitCode.PERMISSION,
            'ENDPOINT_DENIED',
            `${label} denied: ${reason}`,
            undefined,
            details
        );
    }
}

export class ContentDeniedError extends CliError {
    constructor(reason: string, details?: Record<string, unknown>) {
        super(ExitCode.PERMISSION, 'CONTENT_DENIED', reason, undefined, details);
    }
}

export class BlockNotFoundError extends CliError {
    public readonly ids: readonly string[];

    constructor(ids: string[]) {
        super(
            ExitCode.GENERAL,
            'BLOCK_NOT_FOUND',
            `Block id not found: ${ids.join(', ')}`
        );
        this.ids = [...ids];
    }
}

export class ApprovalUnavailableError extends CliError {
    constructor(endpoint: string) {
        super(
            ExitCode.GENERAL,
            'APPROVAL_UNAVAILABLE',
            `Endpoint "${endpoint}" requires approval, but no approval broker can be used without a resolved workspace.`,
            'Pass --workspace, set $SIYUAN_CLI_WORKSPACE, add .siyuan-cli.yaml, or re-run with --yes when approval.allowBypass is true.'
        );
    }
}

// ─── Matching helpers ────────────────────────────────────────────────────────

const NOTEBOOK_ID_IN_WS_RE = /^data\/(\d{14}-[0-9a-z]{7})(?:\/|$)/;

function matchGlob(pattern: string, value: string): boolean {
    return micromatch.isMatch(value, pattern);
}

export function normalizeWorkspacePath(raw: string): string {
    return raw.trim().replace(/\\/g, '/').replace(/^(\.\/|\/)+/, '');
}

export function extractNotebookFromWorkspacePath(wsPath: string): string | undefined {
    const normalized = normalizeWorkspacePath(wsPath);
    const m = NOTEBOOK_ID_IN_WS_RE.exec(normalized);
    return m ? m[1] : undefined;
}

function matchesDocId(docId: string, ctx: PermissionContext): boolean {
    if (ctx.doc && ctx.doc === docId) return true;
    if (!ctx.path) return false;
    const p = ctx.path.replace(/\\/g, '/');
    return (
        p.endsWith(`/${docId}.sy`) ||
        p === `${docId}.sy` ||
        p.includes(`/${docId}/`)
    );
}

function matchesWhen(when: OverrideWhen, ctx: PermissionContext): boolean {
    if (when.endpoint !== undefined) {
        if (!ctx.endpoint || !matchGlob(when.endpoint, ctx.endpoint)) return false;
    }
    if (when.tool !== undefined) {
        if (!ctx.tool || !matchGlob(when.tool, ctx.tool)) return false;
    }
    if (when.operation !== undefined) {
        if (!ctx.operation || ctx.operation !== when.operation) return false;
    }
    if (when.notebook !== undefined) {
        if (!ctx.notebook || ctx.notebook !== when.notebook) return false;
    }
    if (when.doc !== undefined) {
        if (!matchesDocId(when.doc, ctx)) return false;
    }
    if (when.path !== undefined) {
        if (!ctx.path || !matchGlob(when.path, ctx.path)) return false;
    }
    if (when.workspacePath !== undefined) {
        if (!ctx.workspacePath || !matchGlob(when.workspacePath, ctx.workspacePath)) {
            return false;
        }
    }
    if (when.sqlWrite !== undefined) {
        if (Boolean(ctx.sqlWrite) !== when.sqlWrite) return false;
    }
    return true;
}

function hasWhenResourceCondition(when: OverrideWhen): boolean {
    return (
        when.notebook !== undefined ||
        when.doc !== undefined ||
        when.path !== undefined ||
        when.workspacePath !== undefined
    );
}

function toLegacyEffect(effect: PolicyEffect): PermissionEffect {
    return effect === 'confirm' ? 'approval' : effect;
}

function actionToOperation(action?: PermissionAction): OperationKind | undefined {
    if (action === 'read') return 'read';
    if (action === 'write') return 'edit';
    return undefined;
}

// ─── Legacy v1 matching (kept for direct PermissionEngine(rules, ...) callers) ───

function hasResourceCondition(rule: PermissionRule): boolean {
    return rule.notebook !== undefined || rule.path !== undefined;
}

function matchesCallerV1(rule: PermissionRule, ctx: PermissionContext): boolean {
    if (rule.endpoint !== undefined) {
        if (!ctx.endpoint || !matchGlob(rule.endpoint, ctx.endpoint)) return false;
    }
    if (rule.tool !== undefined) {
        if (!ctx.tool || !matchGlob(rule.tool, ctx.tool)) return false;
    }
    if (rule.action !== undefined) {
        if (ctx.action !== undefined && rule.action !== ctx.action) return false;
    }
    return true;
}

function matchesResourceV1(rule: PermissionRule, ctx: PermissionContext): boolean {
    if (rule.notebook !== undefined) {
        if (ctx.notebook === undefined || rule.notebook !== ctx.notebook) return false;
    }
    if (rule.path !== undefined) {
        if (ctx.path === undefined || !matchGlob(rule.path, ctx.path)) return false;
    }
    return true;
}

function matchesFullV1(rule: PermissionRule, ctx: PermissionContext): boolean {
    return matchesCallerV1(rule, ctx) && matchesResourceV1(rule, ctx);
}

// ─── Engine ──────────────────────────────────────────────────────────────────

export interface FilterResult<T> {
    kept: T[];
    removed: number;
    reasons: Record<string, number>;
}

export class PermissionEngine implements PermissionEngineLike {
    private readonly rules: PermissionRule[];
    private readonly defaultEffect: PermissionEffect;
    private readonly policy: ResolvedPolicyConfig | undefined;
    private readonly client: SiyuanClient;
    private readonly idCache = new Map<string, { notebook: string; path: string }>();

    constructor(
        rules: PermissionRule[],
        defaultEffect: PermissionEffect,
        client: SiyuanClient,
        policy?: ResolvedPolicyConfig
    ) {
        this.rules = rules;
        this.defaultEffect = defaultEffect;
        this.client = client;
        this.policy = policy;
    }

    static fromPolicy(policy: ResolvedPolicyConfig, client: SiyuanClient): PermissionEngine {
        return new PermissionEngine([], 'allow', client, policy);
    }

    getPolicy(): ResolvedPolicyConfig | undefined {
        return this.policy;
    }

    /** True when no resource-scoped rules exist, allowing SQL id-resolution short-circuit. */
    needsResourceResolution(): boolean {
        if (!this.policy) {
            return (
                this.defaultEffect === 'deny' ||
                this.rules.some((r) => hasResourceCondition(r))
            );
        }
        const p = this.policy;
        if (
            p.readonly.notebooks.length > 0 ||
            p.readonly.docs.length > 0 ||
            p.readonly.paths.length > 0 ||
            p.deny.notebooks.length > 0 ||
            p.deny.docs.length > 0 ||
            p.deny.paths.length > 0
        ) {
            return true;
        }
        return p.overrides.some((ov) => hasWhenResourceCondition(ov.rule.when));
    }

    // ── Core v2 ladder evaluation ──────────────────────────────────────────

    evaluateDecision(ctx: PermissionContext): PolicyDecision {
        if (!this.policy) {
            const v = this.evaluateVerboseV1(ctx);
            const eff: PolicyEffect = v.effect === 'approval' ? 'confirm' : v.effect;
            return {
                effect: eff,
                source: v.source === 'default' ? 'default' : 'overrides',
                ...(v.ruleIndex !== null ? { ruleId: `rule #${v.ruleIndex}` } : {}),
                reason: v.ruleIndex !== null ? `rule #${v.ruleIndex}` : `default ${eff}`
            };
        }

        const p = this.policy;
        const op = ctx.operation ?? actionToOperation(ctx.action);
        const isRead = op === 'read' || (op === undefined && ctx.action === 'read');

        // 1. baseActions (broadest fallback)
        let decision: PolicyDecision = op
            ? {
                  effect: p.baseActions[op],
                  source: 'baseActions',
                  ruleId: `baseActions.${op}`,
                  reason: `baseActions.${op}`
              }
            : {
                  effect: 'allow',
                  source: 'default',
                  reason: 'default allow'
              };

        // 2. builtin-default (centralized special rules)
        for (const rule of BUILTIN_DEFAULT_RULES) {
            if (matchesWhen(rule.when, ctx)) {
                decision = {
                    effect: rule.effect,
                    source: 'builtin-default',
                    ruleId: rule.id,
                    reason: `${rule.id}: ${rule.reason}`
                };
            }
        }

        // 3. readonly (specific targets; blocks non-read)
        if (!isRead) {
            if (ctx.notebook && p.readonly.notebooks.includes(ctx.notebook)) {
                decision = {
                    effect: 'deny',
                    source: 'readonly',
                    ruleId: `readonly.notebooks:${ctx.notebook}`,
                    reason: `notebook "${ctx.notebook}" is readonly`
                };
            } else if (p.readonly.docs.some((docId) => matchesDocId(docId, ctx))) {
                const matched = p.readonly.docs.find((docId) => matchesDocId(docId, ctx))!;
                decision = {
                    effect: 'deny',
                    source: 'readonly',
                    ruleId: `readonly.docs:${matched}`,
                    reason: `doc "${matched}" is readonly`
                };
            } else if (
                ctx.workspacePath &&
                p.readonly.paths.some((pat) => matchGlob(pat, ctx.workspacePath!))
            ) {
                const matched = p.readonly.paths.find((pat) => matchGlob(pat, ctx.workspacePath!))!;
                decision = {
                    effect: 'deny',
                    source: 'readonly',
                    ruleId: `readonly.paths:${matched}`,
                    reason: `path "${ctx.workspacePath}" matches readonly "${matched}"`
                };
            }
        }

        // 4. deny (specific targets / endpoints; always beats readonly & builtin-default)
        if (ctx.endpoint && p.deny.endpoints.some((pat) => matchGlob(pat, ctx.endpoint!))) {
            const matched = p.deny.endpoints.find((pat) => matchGlob(pat, ctx.endpoint!))!;
            decision = {
                effect: 'deny',
                source: 'deny',
                ruleId: `deny.endpoints:${matched}`,
                reason: `endpoint "${ctx.endpoint}" matches deny.endpoints "${matched}"`
            };
        } else if (ctx.notebook && p.deny.notebooks.includes(ctx.notebook)) {
            decision = {
                effect: 'deny',
                source: 'deny',
                ruleId: `deny.notebooks:${ctx.notebook}`,
                reason: `notebook "${ctx.notebook}" is denied`
            };
        } else if (p.deny.docs.some((docId) => matchesDocId(docId, ctx))) {
            const matched = p.deny.docs.find((docId) => matchesDocId(docId, ctx))!;
            decision = {
                effect: 'deny',
                source: 'deny',
                ruleId: `deny.docs:${matched}`,
                reason: `doc "${matched}" is denied`
            };
        } else if (
            ctx.workspacePath &&
            p.deny.paths.some((pat) => matchGlob(pat, ctx.workspacePath!))
        ) {
            const matched = p.deny.paths.find((pat) => matchGlob(pat, ctx.workspacePath!))!;
            decision = {
                effect: 'deny',
                source: 'deny',
                ruleId: `deny.paths:${matched}`,
                reason: `path "${ctx.workspacePath}" matches deny.paths "${matched}"`
            };
        }

        // 5. overrides (defaults -> workspace -> project.patch; latter wins)
        for (let i = 0; i < p.overrides.length; i++) {
            const entry = p.overrides[i]!;
            if (matchesWhen(entry.rule.when, ctx)) {
                decision = {
                    effect: entry.rule.effect,
                    source: 'overrides',
                    ruleId: `${entry.source}.overrides[${i}]`,
                    reason: entry.rule.note
                        ? `${entry.source}.overrides[${i}] (${entry.rule.note})`
                        : `${entry.source}.overrides[${i}]`
                };
            }
        }

        return decision;
    }

    evaluate(ctx: PermissionContext): PermissionEffect {
        return toLegacyEffect(this.evaluateDecision(ctx).effect);
    }

    evaluateVerbose(
        ctx: PermissionContext
    ): {
        effect: PermissionEffect;
        ruleIndex: number | null;
        source: string;
    } {
        if (!this.policy) return this.evaluateVerboseV1(ctx);
        const d = this.evaluateDecision(ctx);
        return {
            effect: toLegacyEffect(d.effect),
            ruleIndex: null,
            source: d.source
        };
    }

    private evaluateVerboseV1(
        ctx: PermissionContext
    ): {
        effect: PermissionEffect;
        ruleIndex: number | null;
        source: string;
    } {
        for (let i = 0; i < this.rules.length; i++) {
            if (matchesFullV1(this.rules[i]!, ctx)) {
                return {
                    effect: this.rules[i]!.effect,
                    ruleIndex: i,
                    source: 'rule'
                };
            }
        }
        return {
            effect: this.defaultEffect,
            ruleIndex: null,
            source: 'default'
        };
    }

    // ── Caller-level check ─────────────────────────────────────────────────

    checkEndpoint(id: string, action?: PermissionAction, operation?: OperationKind): void {
        if (this.policy) {
            // In v2, only reject early when a non-overridden caller-only deny matches
            // AND no resource-qualified override could reverse it.
            const ctx: PermissionContext = { endpoint: id, action, operation };
            const hasResourceOverride = this.policy.overrides.some(
                (ov) =>
                    hasWhenResourceCondition(ov.rule.when) &&
                    (!ov.rule.when.endpoint || matchGlob(ov.rule.when.endpoint, id)) &&
                    ov.rule.effect !== 'deny'
            );
            if (hasResourceOverride) return;
            const d = this.evaluateDecision(ctx);
            if (d.effect === 'deny') {
                throw new EndpointDeniedError(`endpoint "${id}"`, d.reason, {
                    source: d.source,
                    ...(d.ruleId ? { ruleId: d.ruleId } : {})
                });
            }
            return;
        }
        this._checkCallerV1({ endpoint: id, ...(action ? { action } : {}) }, `endpoint "${id}"`);
    }

    checkTool(id: string, operation?: OperationKind): void {
        if (this.policy) {
            const ctx: PermissionContext = {
                tool: id,
                ...(operation ? { operation } : {})
            };
            const hasResourceOverride = this.policy.overrides.some(
                (ov) =>
                    hasWhenResourceCondition(ov.rule.when) &&
                    (!ov.rule.when.tool || matchGlob(ov.rule.when.tool, id)) &&
                    ov.rule.effect !== 'deny'
            );
            if (hasResourceOverride) return;
            const d = this.evaluateDecision(ctx);
            if (d.effect === 'deny') {
                throw new EndpointDeniedError(`tool "${id}"`, d.reason, {
                    source: d.source,
                    ...(d.ruleId ? { ruleId: d.ruleId } : {})
                });
            }
            return;
        }
        this._checkCallerV1({ tool: id }, `tool "${id}"`);
    }

    private _checkCallerV1(ctx: PermissionContext, label: string): void {
        const candidates = this.rules.filter((r) => matchesCallerV1(r, ctx));
        if (candidates.length === 0) {
            if (this.defaultEffect === 'deny') {
                throw new EndpointDeniedError(label, 'no matching rule; default deny');
            }
            return;
        }
        const pureCaller = candidates.filter((r) => !hasResourceCondition(r));
        if (pureCaller.length > 0) {
            const firstPureIndex = this.rules.findIndex(
                (r) => matchesCallerV1(r, ctx) && !hasResourceCondition(r)
            );
            const firstPure = this.rules[firstPureIndex]!;
            if (firstPure.effect === 'deny') {
                throw new EndpointDeniedError(label, `denied by rule #${firstPureIndex}`);
            }
            return;
        }
    }

    // ── Content ref check (with workspace-path + SQL short-circuit) ────────

    async checkContentRef(
        ref: {
            kind: ResourceKind;
            value: string;
            access: 'read' | 'write';
        },
        caller?: CallerContext,
        endpointAction?: PermissionAction,
        operation?: OperationKind
    ): Promise<PermissionEffect> {
        const ctx: PermissionContext = {
            ...caller,
            action: endpointAction ?? ref.access,
            operation: operation ?? (ref.access === 'read' ? 'read' : 'edit')
        };

        if (ref.kind === 'notebook') {
            ctx.notebook = ref.value;
        } else if (ref.kind === 'path') {
            ctx.path = ref.value;
        } else if (ref.kind === 'workspace-path') {
            const wsPath = normalizeWorkspacePath(ref.value);
            ctx.workspacePath = wsPath;
            const nb = extractNotebookFromWorkspacePath(wsPath);
            if (nb) ctx.notebook = nb;
        } else if (ref.kind === 'id-or-notebook') {
            if (this.needsResourceResolution()) {
                try {
                    const resolved = await this.resolveContentId(ref.value);
                    ctx.notebook = resolved.notebook;
                    ctx.path = resolved.path;
                } catch (error) {
                    if (error instanceof BlockNotFoundError) {
                        ctx.notebook = ref.value;
                    } else {
                        throw error;
                    }
                }
            }
        } else {
            // kind === 'id': short-circuit SQL when no resource rules exist.
            if (this.needsResourceResolution()) {
                const resolved = await this.resolveContentId(ref.value);
                ctx.notebook = resolved.notebook;
                ctx.path = resolved.path;
            }
        }

        const decision = this.evaluateDecision(ctx);
        if (decision.effect === 'deny') {
            throw new ContentDeniedError(
                `${ref.kind} "${ref.value}" (access: ${ref.access}) denied: ${decision.reason}`,
                {
                    source: decision.source,
                    ...(decision.ruleId ? { ruleId: decision.ruleId } : {})
                }
            );
        }
        return toLegacyEffect(decision.effect);
    }

    // ── ID resolution ──────────────────────────────────────────────────────

    async resolveContentIds(
        ids: string[]
    ): Promise<Map<string, { notebook: string; path: string }>> {
        const wanted = [...new Set(ids.filter(Boolean))];
        const out = new Map<string, { notebook: string; path: string }>();
        const missing: string[] = [];

        for (const id of wanted) {
            const cached = this.idCache.get(id);
            if (cached) out.set(id, cached);
            else missing.push(id);
        }

        if (missing.length > 0) {
            const quoted = missing.map((id) => `'${id.replace(/'/g, "''")}'`).join(', ');
            const rows = await this.client.call<Array<{ id: string; box: string; path: string }>>(
                '/api/query/sql',
                {
                    stmt: `SELECT id, box, path FROM blocks WHERE id IN (${quoted}) LIMIT ${missing.length}`,
                    mode: 'readonly'
                }
            );
            for (const row of rows) {
                const value = { notebook: row.box, path: row.path };
                this.idCache.set(row.id, value);
                out.set(row.id, value);
            }
            const trulyMissing = wanted.filter((id) => !out.has(id));
            if (trulyMissing.length > 0) {
                throw new BlockNotFoundError(trulyMissing);
            }
        }

        return out;
    }

    async resolveContentId(id: string): Promise<{ notebook: string; path: string }> {
        const map = await this.resolveContentIds([id]);
        return map.get(id)!;
    }

    // ── Response filtering ─────────────────────────────────────────────────

    async filterItems<T>(
        items: T[],
        extract: (item: T) => { id?: string; path?: string; notebook?: string },
        caller?: CallerContext,
        access: 'read' | 'write' = 'read'
    ): Promise<FilterResult<T>> {
        if (this.policy && !this.needsResourceResolution()) {
            const decision = this.evaluateDecision({
                ...caller,
                action: access,
                operation: access === 'read' ? 'read' : 'edit'
            });
            if (decision.effect !== 'deny') {
                return { kept: [...items], removed: 0, reasons: {} };
            }
        }

        const extracted = items.map(extract);
        const unresolvedIds = [
            ...new Set(
                extracted
                    .filter((f) => f.id && !f.notebook && !f.path)
                    .map((f) => f.id!)
            )
        ];

        let resolved = new Map<string, { notebook: string; path: string }>();
        if (unresolvedIds.length > 0) {
            resolved = await this.resolveContentIds(unresolvedIds);
        }

        const kept: T[] = [];
        let removed = 0;
        const reasons: Record<string, number> = {};

        for (let i = 0; i < items.length; i++) {
            const fields = extracted[i]!;
            let notebook = fields.notebook;
            let path = fields.path;
            if (!notebook && !path && fields.id) {
                const r = resolved.get(fields.id);
                notebook = r?.notebook;
                path = r?.path;
            }

            const ctx: PermissionContext = {
                ...caller,
                action: access,
                operation: access === 'read' ? 'read' : 'edit',
                notebook,
                path
            };
            const decision = this.evaluateDecision(ctx);
            if (decision.effect === 'deny') {
                removed++;
                // Strip specific doc/notebook IDs or path globs from filter summaries.
                const rawReason = decision.ruleId ?? decision.reason;
                const reason = /^(deny|readonly)\.(docs|notebooks|paths):/.test(rawReason)
                    ? rawReason.slice(0, rawReason.indexOf(':'))
                    : rawReason;
                reasons[reason] = (reasons[reason] ?? 0) + 1;
            } else {
                kept.push(items[i]!);
            }
        }
        return { kept, removed, reasons };
    }
}

// ─── Factory ─────────────────────────────────────────────────────────────────

export function resolveWorkspacePolicy(
    config: AppConfig,
    resolved: ResolvedWorkspace
): ResolvedPolicyConfig {
    const ws = config.workspaces[resolved.name];
    // Support in-memory tests that construct legacy v1 config objects without loadConfig().
    const defaultsPolicy: PolicyConfig =
        config.defaults && (config.defaults.baseActions || config.defaults.readonly || config.defaults.deny || config.defaults.overrides || config.defaults.allowRawApi !== undefined || config.defaults.approval)
            ? config.defaults
            : migrateV1PolicyToV2(config.defaults?.permission, config.defaults?.behavior, 'defaults', false).policy;
    const wsPolicy: PolicyConfig | undefined =
        ws && (ws.baseActions || ws.readonly || ws.deny || ws.overrides || ws.allowRawApi !== undefined || ws.approval)
            ? ws
            : ws && (ws.permission || ws.behavior)
              ? migrateV1PolicyToV2(ws.permission, ws.behavior, `workspaces.${resolved.name}`, false).policy
              : undefined;
    const patchPolicy: PolicyConfig | undefined =
        resolved.effectivePatch ??
        (resolved.effectivePermission || resolved.effectiveBehavior
            ? migrateV1PolicyToV2(resolved.effectivePermission, resolved.effectiveBehavior, 'project.patch', true).policy
            : undefined);

    return resolveEffectivePolicy(defaultsPolicy, wsPolicy, patchPolicy);
}

export function createPermissionEngine(
    config: AppConfig,
    resolved: ResolvedWorkspace,
    client: SiyuanClient
): PermissionEngine {
    const policy = resolveWorkspacePolicy(config, resolved);
    return PermissionEngine.fromPolicy(policy, client);
}
