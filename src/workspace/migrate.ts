/**
 * Config Schema v1 -> v2 migration & policy resolution helpers.
 *
 * - Runtime compatibility: loadConfig() / loadProjectConfig() convert v1 files
 *   in memory without modifying disk files.
 * - Explicit migration: `siyuan-cli config migrate` rewrites files using the
 *   exact same converters plus a structured report and .v1.bak backup.
 */
import type {
    ApprovalConfig,
    BaseActions,
    DenyScope,
    OperationKind,
    OverrideRule,
    OverrideWhen,
    PermissionConfig,
    PermissionRule,
    PolicyConfig,
    PolicyEffect,
    ReadonlyScope,
    ResolvedApprovalConfig,
    ResolvedPolicyConfig,
    BehaviorConfig
} from '../shared/schema.js';
import { resolvePermissionEffect } from '../shared/schema.js';

export type MigrationReportKind =
    | 'folded'
    | 'kept-as-override'
    | 'semantic-note'
    | 'manual-review';

export interface MigrationReportEntry {
    kind: MigrationReportKind;
    scope: string;
    message: string;
}

export interface TokenSourceCompat {
    type: 'env' | 'file' | 'command';
    value: string;
}

export const DEFAULT_BASE_ACTIONS: Record<OperationKind, PolicyEffect> = {
    read: 'allow',
    add: 'allow',
    edit: 'allow',
    delete: 'confirm'
};

export const DEFAULT_APPROVAL: ResolvedApprovalConfig = {
    mode: 'broker',
    allowBypass: true,
    timeout: 60,
    autoOpen: true,
    openDebounceMs: 1000
};

// ─── Unified token string helpers ────────────────────────────────────────────

export function formatTokenRef(
    tokenSource?: TokenSourceCompat,
    literalToken?: string
): string | undefined {
    if (tokenSource) {
        if (tokenSource.type === 'env') return `@env:${tokenSource.value}`;
        if (tokenSource.type === 'file') return `@file:${tokenSource.value}`;
        if (tokenSource.type === 'command') return `@cmd:${tokenSource.value}`;
    }
    if (literalToken === undefined) return undefined;
    if (/^@(env|file|cmd):/.test(literalToken) || literalToken.startsWith('@@')) {
        return `@${literalToken}`;
    }
    return literalToken;
}

export function isTokenRef(value: string): boolean {
    return /^@(env|file|cmd):/.test(value);
}

// ─── v1 -> v2 Policy migration ───────────────────────────────────────────────

function mapV1Effect(raw: string): PolicyEffect {
    const resolved = resolvePermissionEffect(raw);
    if (resolved === 'approval') return 'confirm';
    if (resolved === 'deny') return 'deny';
    return 'allow';
}

function isPureDefaultTemplate(rules: PermissionRule[]): boolean {
    if (rules.length !== 2) return false;
    const hasWrite = rules.some(
        (r) =>
            r.action === 'write' &&
            mapV1Effect(r.effect) === 'confirm' &&
            !r.endpoint &&
            !r.tool &&
            !r.notebook &&
            !r.path &&
            !r.root_id
    );
    const hasInvoke = rules.some(
        (r) =>
            r.action === 'invoke' &&
            mapV1Effect(r.effect) === 'confirm' &&
            !r.endpoint &&
            !r.tool &&
            !r.notebook &&
            !r.path &&
            !r.root_id
    );
    return hasWrite && hasInvoke;
}

function addUnique(list: string[], value: string): void {
    if (!list.includes(value)) list.push(value);
}

function hasAnyKey(obj: object): boolean {
    return Object.keys(obj).length > 0;
}

export function migrateV1PolicyToV2(
    permission: PermissionConfig | undefined,
    behavior: BehaviorConfig | undefined,
    scope: string,
    isProject: boolean,
    forcePreserveAsOverrides = false
): { policy: PolicyConfig; report: MigrationReportEntry[] } {
    const report: MigrationReportEntry[] = [];
    const baseActions: BaseActions = {};
    const readonly: Required<ReadonlyScope> = { notebooks: [], docs: [], paths: [] };
    const deny: Required<DenyScope> = { notebooks: [], docs: [], paths: [], endpoints: [] };
    const overrides: OverrideRule[] = [];
    const approval: ApprovalConfig = {};
    let allowRawApi: string[] | undefined;

    // 1. Migrate behavior
    if (behavior) {
        if (behavior.allowYes !== undefined) {
            approval.allowBypass = behavior.allowYes;
            report.push({
                kind: 'folded',
                scope,
                message: `behavior.allowYes (${behavior.allowYes}) -> approval.allowBypass`
            });
        }
        if (behavior.approval) {
            if (behavior.approval.timeout !== undefined) {
                approval.timeout = behavior.approval.timeout;
            }
            if (behavior.approval.autoOpen !== undefined) {
                approval.autoOpen = behavior.approval.autoOpen;
            }
            if (behavior.approval.openDebounceMs !== undefined) {
                approval.openDebounceMs = behavior.approval.openDebounceMs;
            }
            if (hasAnyKey(behavior.approval)) {
                report.push({
                    kind: 'folded',
                    scope,
                    message: 'behavior.approval.* -> approval.*'
                });
            }
        }
        if (behavior.rawApi) {
            if (behavior.rawApi.enabled === true) {
                allowRawApi = [...(behavior.rawApi.allow ?? [])];
                report.push({
                    kind: 'folded',
                    scope,
                    message: `behavior.rawApi (enabled: true) -> allowRawApi: [${allowRawApi.join(', ')}]`
                });
            } else {
                allowRawApi = [];
                const oldAllow = behavior.rawApi.allow ?? [];
                report.push({
                    kind: 'folded',
                    scope,
                    message: oldAllow.length
                        ? `behavior.rawApi (enabled: false) -> allowRawApi: [] (previous allow list: ${oldAllow.join(', ')})`
                        : 'behavior.rawApi (enabled: false) -> allowRawApi: []'
                });
            }
        }
    }

    // 2. Migrate permission
    if (permission) {
        const rules = permission.rules ?? [];
        const defaultEff = permission.default ? mapV1Effect(permission.default) : undefined;

        if (isProject && rules.length === 0 && (defaultEff === 'allow' || defaultEff === undefined)) {
            report.push({
                kind: 'semantic-note',
                scope,
                message:
                    'v1 project permission { default: allow, rules: [] } did NOT clear global rules (v1 concatenated rules). Migrated without relaxing global policy.'
            });
        } else if (defaultEff === 'deny' && !isProject) {
            baseActions.read = 'deny';
            baseActions.add = 'deny';
            baseActions.edit = 'deny';
            baseActions.delete = 'deny';
            report.push({
                kind: 'folded',
                scope,
                message: 'permission.default: deny -> baseActions set to deny'
            });
        } else if (defaultEff === 'confirm' && !isProject) {
            baseActions.read = 'confirm';
            baseActions.add = 'confirm';
            baseActions.edit = 'confirm';
            baseActions.delete = 'confirm';
            report.push({
                kind: 'folded',
                scope,
                message: 'permission.default: approval -> baseActions set to confirm'
            });
        } else if (isProject && defaultEff && defaultEff !== 'allow') {
            report.push({
                kind: 'semantic-note',
                scope,
                message: `v1 project permission.default (${permission.default}) applied to baseActions.`
            });
            baseActions.read = defaultEff;
            baseActions.add = defaultEff;
            baseActions.edit = defaultEff;
            baseActions.delete = defaultEff;
        }

        // Recognize the v1 `workspace add` default template without silently relaxing it.
        if (isPureDefaultTemplate(rules)) {
            if (forcePreserveAsOverrides || isProject) {
                // Keep above lower-layer overrides (e.g. defaults.overrides: allow)
                // without turning `action: invoke` into an overly broad wildcard on reads.
                for (const op of ['add', 'edit', 'delete'] as const) {
                    overrides.push({ when: { operation: op }, effect: 'confirm' });
                }
                report.push({
                    kind: 'semantic-note',
                    scope,
                    message:
                        'Recognized v1 default [action: write/invoke -> approval] template. Preserved as overrides for add/edit/delete -> confirm so it stays above lower-layer overrides; invoke items are covered by builtin-default.'
                });
            } else {
                baseActions.add = 'confirm';
                baseActions.edit = 'confirm';
                baseActions.delete = 'confirm';
                report.push({
                    kind: 'semantic-note',
                    scope,
                    message:
                        'Recognized v1 default [action: write/invoke -> approval] template. Preserved safely as baseActions { add/edit/delete: confirm }; you may relax to { add: allow, edit: allow, delete: confirm }.'
                });
            }
        } else {
            // Only fold rules into lower-precedence `deny`/`readonly`/`baseActions` when
            // no rule in this list can conflict via v1 first-match-wins ordering.
            // If any rule is `allow` or `confirm` (or mixes caller/resource conditions),
            // preserve ALL rules in reversed order inside `overrides` so v2's
            // last-match-wins reproduces v1's exact first-match-wins verdict.
            const hasAllowRule = rules.some((r) => mapV1Effect(r.effect) === 'allow');
            const hasConfirmRule = rules.some((r) => mapV1Effect(r.effect) === 'confirm');
            const canFoldSafely =
                !forcePreserveAsOverrides &&
                !isProject &&
                !hasAllowRule &&
                !hasConfirmRule;

            // Track root_id + "/<id>/**" (or "**/<id>/**") pairs to fold cleanly into docs lists.
            const consumed = new Set<number>();
            const subtreeByDoc = new Map<string, number[]>();
            if (canFoldSafely) {
                rules.forEach((r, i) => {
                    const m = /^(?:\*\*\/|\/)(\d{14}-[0-9a-z]{7})\/\*\*$/.exec(r.path ?? '');
                    if (m && !r.root_id && !r.endpoint && !r.tool && !r.notebook) {
                        const arr = subtreeByDoc.get(m[1]!) ?? [];
                        arr.push(i);
                        subtreeByDoc.set(m[1]!, arr);
                    }
                });
            }

            const preservedInV1Order: Array<{ rule: OverrideRule; note?: MigrationReportEntry }> = [];

            rules.forEach((r, i) => {
                if (consumed.has(i)) return;
                const eff = mapV1Effect(r.effect);
                const hasCaller = Boolean(r.endpoint || r.tool);
                const hasResource = Boolean(r.notebook || r.path || r.root_id);

                if (canFoldSafely) {
                    // Paired root_id + "/<id>/**" with same action/effect -> fold into docs
                    if (r.root_id && !hasCaller && !r.notebook) {
                        const pairs = subtreeByDoc.get(r.root_id) ?? [];
                        for (const pi of pairs) {
                            const pr = rules[pi]!;
                            if (pr.action === r.action && mapV1Effect(pr.effect) === eff) {
                                consumed.add(pi);
                            }
                        }
                        if (!r.action && eff === 'deny') {
                            addUnique(deny.docs, r.root_id);
                            report.push({
                                kind: 'folded',
                                scope,
                                message: `root_id "${r.root_id}" (deny) -> deny.docs`
                            });
                            return;
                        }
                        if (r.action === 'write' && eff === 'deny') {
                            addUnique(readonly.docs, r.root_id);
                            report.push({
                                kind: 'folded',
                                scope,
                                message: `root_id "${r.root_id}" (write deny) -> readonly.docs`
                            });
                            return;
                        }
                    }

                    // Pure notebook deny / write-deny
                    if (r.notebook && !hasCaller && !r.path && !r.root_id) {
                        if (!r.action && eff === 'deny') {
                            addUnique(deny.notebooks, r.notebook);
                            report.push({
                                kind: 'folded',
                                scope,
                                message: `notebook "${r.notebook}" (deny) -> deny.notebooks`
                            });
                            return;
                        }
                        if (r.action === 'write' && eff === 'deny') {
                            addUnique(readonly.notebooks, r.notebook);
                            report.push({
                                kind: 'folded',
                                scope,
                                message: `notebook "${r.notebook}" (write deny) -> readonly.notebooks`
                            });
                            return;
                        }
                    }

                    // Pure endpoint deny
                    if (r.endpoint && !r.tool && !r.action && !hasResource && eff === 'deny') {
                        addUnique(deny.endpoints, r.endpoint);
                        report.push({
                            kind: 'folded',
                            scope,
                            message: `endpoint "${r.endpoint}" (deny) -> deny.endpoints`
                        });
                        return;
                    }

                    // Pure action rule -> fold into baseActions
                    if (!hasCaller && !hasResource && r.action) {
                        if (r.action === 'read') {
                            baseActions.read = eff;
                            report.push({
                                kind: 'folded',
                                scope,
                                message: `action: read -> ${eff} folded into baseActions.read`
                            });
                            return;
                        }
                        if (r.action === 'write') {
                            baseActions.add = eff;
                            baseActions.edit = eff;
                            baseActions.delete = eff;
                            report.push({
                                kind: 'folded',
                                scope,
                                message: `action: write -> ${eff} folded into baseActions.{add,edit,delete}`
                            });
                            return;
                        }
                        if (r.action === 'invoke') {
                            report.push({
                                kind: 'semantic-note',
                                scope,
                                message: `v1 rule action: invoke -> ${r.effect} is covered by builtin-default rules in v2; review via \`siyuan-cli config explain\`.`
                            });
                            return;
                        }
                    }
                }

                // Fallback: preserve verbatim as an override rule (collected in v1 order,
                // reversed below so v2 last-match-wins equals v1 first-match-wins).
                const when: OverrideWhen = {};
                if (r.endpoint) when.endpoint = r.endpoint;
                if (r.tool) when.tool = r.tool;
                if (r.notebook) when.notebook = r.notebook;
                if (r.root_id) {
                    when.doc = r.root_id;
                } else if (r.path) {
                    when.path = r.path;
                }
                if (r.action === 'read') {
                    when.operation = 'read';
                } else if (r.action === 'write') {
                    for (const op of ['add', 'edit', 'delete'] as const) {
                        preservedInV1Order.push({
                            rule: {
                                when: { ...when, operation: op },
                                effect: eff,
                                ...(r.note ? { note: r.note } : {})
                            }
                        });
                    }
                    report.push({
                        kind: 'kept-as-override',
                        scope,
                        message: `rules[${i}] (action: write -> ${r.effect}) expanded into overrides for add/edit/delete`
                    });
                    return;
                }
                if (r.action === 'invoke') {
                    report.push({
                        kind: 'manual-review',
                        scope,
                        message: `rules[${i}] used legacy action: invoke with extra conditions; preserved without action filter as override.`
                    });
                } else {
                    report.push({
                        kind: 'kept-as-override',
                        scope,
                        message: `rules[${i}] preserved in overrides`
                    });
                }
                preservedInV1Order.push({
                    rule: {
                        when,
                        effect: eff,
                        ...(r.note ? { note: r.note } : {})
                    }
                });
            });

            // Reverse so v2 last-match-wins preserves v1 first-match-wins precedence.
            if (preservedInV1Order.length > 0) {
                if (preservedInV1Order.length > 1) {
                    report.push({
                        kind: 'semantic-note',
                        scope,
                        message: `Reversed ${preservedInV1Order.length} override(s) so v2 last-match-wins matches v1 first-match-wins.`
                    });
                }
                for (let i = preservedInV1Order.length - 1; i >= 0; i--) {
                    overrides.push(preservedInV1Order[i]!.rule);
                }
            }
        }
    }

    const policy: PolicyConfig = {};
    if (hasAnyKey(baseActions)) policy.baseActions = baseActions;
    const roOut: ReadonlyScope = {};
    if (readonly.notebooks.length) roOut.notebooks = readonly.notebooks;
    if (readonly.docs.length) roOut.docs = readonly.docs;
    if (readonly.paths.length) roOut.paths = readonly.paths;
    if (hasAnyKey(roOut)) policy.readonly = roOut;
    const denyOut: DenyScope = {};
    if (deny.notebooks.length) denyOut.notebooks = deny.notebooks;
    if (deny.docs.length) denyOut.docs = deny.docs;
    if (deny.paths.length) denyOut.paths = deny.paths;
    if (deny.endpoints.length) denyOut.endpoints = deny.endpoints;
    if (hasAnyKey(denyOut)) policy.deny = denyOut;
    if (allowRawApi !== undefined) policy.allowRawApi = allowRawApi;
    if (hasAnyKey(approval)) policy.approval = approval;
    if (overrides.length) policy.overrides = overrides;

    return { policy, report };
}

// ─── Policy merging (defaults < workspace < project.patch) ───────────────────

const EFFECT_STRICTNESS: Record<PolicyEffect, number> = {
    allow: 0,
    confirm: 1,
    deny: 2
};

function mergeUniqueStrings(...lists: Array<string[] | undefined>): string[] {
    const out: string[] = [];
    for (const list of lists) {
        if (!list) continue;
        for (const item of list) addUnique(out, item);
    }
    return out;
}

export function resolveEffectivePolicy(
    defaults: PolicyConfig | undefined,
    workspace: PolicyConfig | undefined,
    patch: PolicyConfig | undefined
): ResolvedPolicyConfig {
    const relaxed: string[] = [];

    const globalBaseActions: Record<OperationKind, PolicyEffect> = {
        read: workspace?.baseActions?.read ?? defaults?.baseActions?.read ?? DEFAULT_BASE_ACTIONS.read,
        add: workspace?.baseActions?.add ?? defaults?.baseActions?.add ?? DEFAULT_BASE_ACTIONS.add,
        edit: workspace?.baseActions?.edit ?? defaults?.baseActions?.edit ?? DEFAULT_BASE_ACTIONS.edit,
        delete: workspace?.baseActions?.delete ?? defaults?.baseActions?.delete ?? DEFAULT_BASE_ACTIONS.delete
    };
    const baseActions: Record<OperationKind, PolicyEffect> = { ...globalBaseActions };
    for (const op of ['read', 'add', 'edit', 'delete'] as const) {
        const pVal = patch?.baseActions?.[op];
        if (pVal !== undefined) {
            if (EFFECT_STRICTNESS[pVal] < EFFECT_STRICTNESS[globalBaseActions[op]]) {
                relaxed.push(`baseActions.${op}: ${globalBaseActions[op]} -> ${pVal}`);
            }
            baseActions[op] = pVal;
        }
    }

    const readonly: Required<ReadonlyScope> = {
        notebooks: mergeUniqueStrings(defaults?.readonly?.notebooks, workspace?.readonly?.notebooks, patch?.readonly?.notebooks),
        docs: mergeUniqueStrings(defaults?.readonly?.docs, workspace?.readonly?.docs, patch?.readonly?.docs),
        paths: mergeUniqueStrings(defaults?.readonly?.paths, workspace?.readonly?.paths, patch?.readonly?.paths)
    };
    const deny: Required<DenyScope> = {
        notebooks: mergeUniqueStrings(defaults?.deny?.notebooks, workspace?.deny?.notebooks, patch?.deny?.notebooks),
        docs: mergeUniqueStrings(defaults?.deny?.docs, workspace?.deny?.docs, patch?.deny?.docs),
        paths: mergeUniqueStrings(defaults?.deny?.paths, workspace?.deny?.paths, patch?.deny?.paths),
        endpoints: mergeUniqueStrings(defaults?.deny?.endpoints, workspace?.deny?.endpoints, patch?.deny?.endpoints)
    };

    const globalAllowRawApi = workspace?.allowRawApi ?? defaults?.allowRawApi ?? [];
    const allowRawApi = patch?.allowRawApi !== undefined ? [...patch.allowRawApi] : [...globalAllowRawApi];
    if (patch?.allowRawApi !== undefined) {
        const added = patch.allowRawApi.filter((item) => !globalAllowRawApi.includes(item));
        if (added.length > 0) {
            relaxed.push(`allowRawApi: added [${added.join(', ')}]`);
        }
    }

    const globalAllowBypass =
        workspace?.approval?.allowBypass ?? defaults?.approval?.allowBypass ?? DEFAULT_APPROVAL.allowBypass;
    const allowBypass = patch?.approval?.allowBypass ?? globalAllowBypass;
    if (patch?.approval?.allowBypass === true && !globalAllowBypass) {
        relaxed.push('approval.allowBypass: false -> true');
    }

    const globalMode = workspace?.approval?.mode ?? defaults?.approval?.mode ?? DEFAULT_APPROVAL.mode;
    const mode = patch?.approval?.mode ?? globalMode;
    if (patch?.approval?.mode === 'off' && globalMode !== 'off') {
        relaxed.push(`approval.mode: ${globalMode} -> off`);
    }

    const approval: ResolvedApprovalConfig = {
        mode,
        allowBypass,
        timeout: patch?.approval?.timeout ?? workspace?.approval?.timeout ?? defaults?.approval?.timeout ?? DEFAULT_APPROVAL.timeout,
        autoOpen: patch?.approval?.autoOpen ?? workspace?.approval?.autoOpen ?? defaults?.approval?.autoOpen ?? DEFAULT_APPROVAL.autoOpen,
        openDebounceMs:
            patch?.approval?.openDebounceMs ??
            workspace?.approval?.openDebounceMs ??
            defaults?.approval?.openDebounceMs ??
            DEFAULT_APPROVAL.openDebounceMs
    };

    // Order from lowest precedence (defaults) to highest precedence (project.patch).
    const overrides: Array<{ rule: OverrideRule; source: string }> = [
        ...(defaults?.overrides ?? []).map((rule) => ({ rule, source: 'defaults' })),
        ...(workspace?.overrides ?? []).map((rule) => ({ rule, source: 'workspace' })),
        ...(patch?.overrides ?? []).map((rule) => ({ rule, source: 'project.patch' }))
    ];
    for (const ov of patch?.overrides ?? []) {
        if (ov.effect === 'allow') {
            relaxed.push(`overrides: allow (${JSON.stringify(ov.when)})`);
        }
    }

    return { baseActions, readonly, deny, overrides, allowRawApi, approval, relaxed };
}
