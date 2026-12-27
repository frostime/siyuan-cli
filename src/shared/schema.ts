/**
 * Schema type definitions for endpoints (kernel API) and tools (business wrappers).
 *
 * Endpoint design:
 * - `classification` is the authored truth for endpoint schemas.
 * - runtime consumers read `RegisteredEndpoint.meta`.
 */

import type { PointerPath } from './pointer-path.js';
import type { JsonPrintExtra } from './output.js';

export type InputSource = 'literal' | 'file' | 'stdin' | 'env';

// ————— Config Schema v2 policy model —————

export type OperationKind = 'read' | 'add' | 'edit' | 'delete';
export type PolicyEffect = 'allow' | 'confirm' | 'deny';
export type ApprovalMode = 'broker' | 'exit' | 'off';

export const OPERATION_KINDS: readonly OperationKind[] = ['read', 'add', 'edit', 'delete'];
export const POLICY_EFFECTS: readonly PolicyEffect[] = ['allow', 'confirm', 'deny'];
export const APPROVAL_MODES: readonly ApprovalMode[] = ['broker', 'exit', 'off'];

export type BaseActions = Partial<Record<OperationKind, PolicyEffect>>;

export interface ReadonlyScope {
    notebooks?: string[];
    docs?: string[];
    paths?: string[];
}

export interface DenyScope {
    notebooks?: string[];
    docs?: string[];
    paths?: string[];
    endpoints?: string[];
}

export interface OverrideWhen {
    endpoint?: string;
    tool?: string;
    operation?: OperationKind;
    notebook?: string;
    doc?: string;
    path?: string;
    workspacePath?: string;
    /** Match query.sql non-readonly mode. */
    sqlWrite?: boolean;
}

export interface OverrideRule {
    when: OverrideWhen;
    effect: PolicyEffect;
    note?: string;
}

export interface ApprovalConfig {
    mode?: ApprovalMode;
    allowBypass?: boolean;
    timeout?: number;
    autoOpen?: boolean;
    openDebounceMs?: number;
}

export interface PolicyConfig {
    baseActions?: BaseActions;
    readonly?: ReadonlyScope;
    deny?: DenyScope;
    overrides?: OverrideRule[];
    allowRawApi?: string[];
    approval?: ApprovalConfig;
}

export interface ResolvedApprovalConfig {
    mode: ApprovalMode;
    allowBypass: boolean;
    timeout: number;
    autoOpen: boolean;
    openDebounceMs: number;
}

export interface ResolvedPolicyConfig {
    baseActions: Record<OperationKind, PolicyEffect>;
    readonly: Required<ReadonlyScope>;
    deny: Required<DenyScope>;
    overrides: Array<{ rule: OverrideRule; source: string }>;
    allowRawApi: string[];
    approval: ResolvedApprovalConfig;
    /** Fields explicitly relaxed relative to global policy by project patch. */
    relaxed: string[];
}

export type DecisionSource =
    | 'baseActions'
    | 'builtin-default'
    | 'readonly'
    | 'deny'
    | 'overrides'
    | 'raw-api'
    | 'default';

export interface PolicyDecision {
    effect: PolicyEffect;
    source: DecisionSource;
    ruleId?: string;
    reason: string;
}

export const POLICY_KEYS = new Set([
    'baseActions',
    'readonly',
    'deny',
    'overrides',
    'allowRawApi',
    'approval'
]);
const BASE_ACTION_KEYS = new Set<string>(OPERATION_KINDS);
const READONLY_KEYS = new Set(['notebooks', 'docs', 'paths']);
const DENY_KEYS = new Set(['notebooks', 'docs', 'paths', 'endpoints']);
const OVERRIDE_KEYS = new Set(['when', 'effect', 'note']);
const OVERRIDE_WHEN_KEYS = new Set([
    'endpoint',
    'tool',
    'operation',
    'notebook',
    'doc',
    'path',
    'workspacePath',
    'sqlWrite'
]);
const APPROVAL_V2_KEYS = new Set([
    'mode',
    'allowBypass',
    'timeout',
    'autoOpen',
    'openDebounceMs'
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function validateStringArrayField(
    obj: Record<string, unknown>,
    key: string,
    scope: string,
    errors: string[]
): void {
    const val = obj[key];
    if (val === undefined) return;
    if (!Array.isArray(val) || !val.every((item) => typeof item === 'string')) {
        errors.push(`${scope}.${key} must be an array of strings.`);
    }
}

function validateUnknownKeys(
    obj: Record<string, unknown>,
    allowed: Set<string>,
    scope: string,
    errors: string[]
): void {
    for (const key of Object.keys(obj)) {
        if (!allowed.has(key)) {
            errors.push(`${scope} has unknown field "${key}".`);
        }
    }
}

/**
 * Strict validation for Config Schema v2 PolicyConfig fields.
 * All errors are fatal (no silent fail-open on typos or invalid enums).
 */
export function validatePolicyConfigRaw(
    obj: unknown,
    scope: string,
    extraAllowedKeys?: Set<string>
): string[] {
    if (obj === undefined || obj === null) return [];
    if (!isPlainObject(obj)) {
        return [`${scope} must be an object.`];
    }
    const errors: string[] = [];
    const allowed = extraAllowedKeys
        ? new Set([...POLICY_KEYS, ...extraAllowedKeys])
        : POLICY_KEYS;
    validateUnknownKeys(obj, allowed, scope, errors);

    if (obj['baseActions'] !== undefined) {
        if (!isPlainObject(obj['baseActions'])) {
            errors.push(`${scope}.baseActions must be an object.`);
        } else {
            const ba = obj['baseActions'];
            validateUnknownKeys(ba, BASE_ACTION_KEYS, `${scope}.baseActions`, errors);
            for (const [k, v] of Object.entries(ba)) {
                if (!BASE_ACTION_KEYS.has(k)) continue;
                if (typeof v !== 'string' || !POLICY_EFFECTS.includes(v as PolicyEffect)) {
                    errors.push(
                        `${scope}.baseActions.${k} must be one of: ${POLICY_EFFECTS.join(', ')}.`
                    );
                }
            }
        }
    }

    if (obj['readonly'] !== undefined) {
        if (!isPlainObject(obj['readonly'])) {
            errors.push(`${scope}.readonly must be an object.`);
        } else {
            const ro = obj['readonly'];
            validateUnknownKeys(ro, READONLY_KEYS, `${scope}.readonly`, errors);
            validateStringArrayField(ro, 'notebooks', `${scope}.readonly`, errors);
            validateStringArrayField(ro, 'docs', `${scope}.readonly`, errors);
            validateStringArrayField(ro, 'paths', `${scope}.readonly`, errors);
        }
    }

    if (obj['deny'] !== undefined) {
        if (!isPlainObject(obj['deny'])) {
            errors.push(`${scope}.deny must be an object.`);
        } else {
            const d = obj['deny'];
            validateUnknownKeys(d, DENY_KEYS, `${scope}.deny`, errors);
            validateStringArrayField(d, 'notebooks', `${scope}.deny`, errors);
            validateStringArrayField(d, 'docs', `${scope}.deny`, errors);
            validateStringArrayField(d, 'paths', `${scope}.deny`, errors);
            validateStringArrayField(d, 'endpoints', `${scope}.deny`, errors);
        }
    }

    if (obj['allowRawApi'] !== undefined) {
        validateStringArrayField(obj, 'allowRawApi', scope, errors);
    }

    if (obj['approval'] !== undefined) {
        if (!isPlainObject(obj['approval'])) {
            errors.push(`${scope}.approval must be an object.`);
        } else {
            const a = obj['approval'];
            validateUnknownKeys(a, APPROVAL_V2_KEYS, `${scope}.approval`, errors);
            if (
                a['mode'] !== undefined &&
                (typeof a['mode'] !== 'string' || !APPROVAL_MODES.includes(a['mode'] as ApprovalMode))
            ) {
                errors.push(
                    `${scope}.approval.mode must be one of: ${APPROVAL_MODES.join(', ')}.`
                );
            }
            if (a['allowBypass'] !== undefined && typeof a['allowBypass'] !== 'boolean') {
                errors.push(`${scope}.approval.allowBypass must be a boolean.`);
            }
            if (
                a['timeout'] !== undefined &&
                (typeof a['timeout'] !== 'number' || a['timeout'] < 1 || !Number.isInteger(a['timeout']))
            ) {
                errors.push(`${scope}.approval.timeout must be a positive integer.`);
            }
            if (a['autoOpen'] !== undefined && typeof a['autoOpen'] !== 'boolean') {
                errors.push(`${scope}.approval.autoOpen must be a boolean.`);
            }
            if (
                a['openDebounceMs'] !== undefined &&
                (typeof a['openDebounceMs'] !== 'number' || a['openDebounceMs'] < 0 || !Number.isInteger(a['openDebounceMs']))
            ) {
                errors.push(`${scope}.approval.openDebounceMs must be a non-negative integer.`);
            }
        }
    }

    if (obj['overrides'] !== undefined) {
        if (!Array.isArray(obj['overrides'])) {
            errors.push(`${scope}.overrides must be an array.`);
        } else {
            for (const [i, item] of obj['overrides'].entries()) {
                const itemScope = `${scope}.overrides[${i}]`;
                if (!isPlainObject(item)) {
                    errors.push(`${itemScope} must be an object.`);
                    continue;
                }
                validateUnknownKeys(item, OVERRIDE_KEYS, itemScope, errors);
                const eff = item['effect'];
                if (typeof eff !== 'string' || !POLICY_EFFECTS.includes(eff as PolicyEffect)) {
                    errors.push(
                        `${itemScope}.effect must be one of: ${POLICY_EFFECTS.join(', ')}.`
                    );
                }
                if (item['note'] !== undefined && typeof item['note'] !== 'string') {
                    errors.push(`${itemScope}.note must be a string.`);
                }
                const when = item['when'];
                if (!isPlainObject(when)) {
                    errors.push(`${itemScope}.when must be an object.`);
                } else {
                    validateUnknownKeys(when, OVERRIDE_WHEN_KEYS, `${itemScope}.when`, errors);
                    for (const [wk, wv] of Object.entries(when)) {
                        if (!OVERRIDE_WHEN_KEYS.has(wk)) continue;
                        if (wk === 'sqlWrite') {
                            if (typeof wv !== 'boolean') {
                                errors.push(`${itemScope}.when.sqlWrite must be a boolean.`);
                            }
                        } else if (wk === 'operation') {
                            if (
                                typeof wv !== 'string' ||
                                !OPERATION_KINDS.includes(wv as OperationKind)
                            ) {
                                errors.push(
                                    `${itemScope}.when.operation must be one of: ${OPERATION_KINDS.join(', ')}.`
                                );
                            }
                        } else if (typeof wv !== 'string') {
                            errors.push(`${itemScope}.when.${wk} must be a string.`);
                        }
                    }
                }
            }
        }
    }

    return errors;
}

// ————— Permission rule model (v1 compat) —————
export type PermissionEffect = 'allow' | 'deny' | 'approval';

/**
 * Alias table for effect values accepted at config boundaries.
 * Maps accepted synonyms to their canonical PermissionEffect.
 * Extend here to support additional aliases without touching callers.
 */
const EFFECT_ALIASES: Record<string, PermissionEffect> = {
    confirm: 'approval',
};

/**
 * Resolve a raw effect string from config/YAML to its canonical PermissionEffect.
 * Unknown values are passed through as-is (TypeScript callers are already typed).
 */
export function resolvePermissionEffect(raw: PermissionEffect | string): PermissionEffect {
    return EFFECT_ALIASES[raw] ?? (raw as PermissionEffect);
}

export type PermissionAction = 'read' | 'write' | 'invoke';

export interface PermissionRule {
    endpoint?: string;    // glob on endpoint id
    tool?: string;        // glob on tool id
    action?: PermissionAction;
    notebook?: string;    // exact match notebook id
    path?: string;        // glob on SiYuan id-based path
    root_id?: string;     // exact match document block id; normalized to path: "**/<id>.sy"
    // workspacePath reserved for Phase 2
    effect: PermissionEffect;
    note?: string;        // human annotation, ignored by engine
}

export interface PermissionConfig {
    default?: PermissionEffect;    // fallback when no rule matches; defaults to 'allow'
    rules?: PermissionRule[];
}

const PERMISSION_RULE_KEYS = new Set([
    'endpoint',
    'tool',
    'action',
    'notebook',
    'path',
    'root_id',
    'effect',
    'note'
]);

export interface PermissionRuleValidationError {
    message: string;
}

export function validatePermissionRulesRaw(
    permission: unknown,
    scope: string
): PermissionRuleValidationError[] {
    if (permission === undefined || permission === null) return [];
    if (typeof permission !== 'object' || Array.isArray(permission)) {
        return [{ message: `${scope}.permission must be an object.` }];
    }
    const p = permission as Record<string, unknown>;
    if (p['rules'] === undefined) return [];
    if (!Array.isArray(p['rules'])) {
        return [{ message: `${scope}.permission.rules must be an array.` }];
    }
    const errors: PermissionRuleValidationError[] = [];
    for (const [i, rule] of p['rules'].entries()) {
        if (typeof rule !== 'object' || rule === null || Array.isArray(rule)) {
            errors.push({ message: `${scope}.permission.rules[${i}] must be an object.` });
            continue;
        }
        const rec = rule as Record<string, unknown>;
        if (typeof rec['effect'] !== 'string') {
            errors.push({ message: `${scope}.permission.rules[${i}] must have an "effect" field.` });
        }
        for (const key of Object.keys(rec)) {
            if (!PERMISSION_RULE_KEYS.has(key)) {
                errors.push({
                    message: `${scope}.permission.rules[${i}] has unknown field "${key}".`
                });
            }
        }
    }
    return errors;
}

// ————— Behavior config model —————

export interface RawApiBehaviorConfig {
    enabled?: boolean;
    allow?: string[];
}

export interface BehaviorConfig {
    allowYes?: boolean;              // default: true — when false, --yes is ignored
    approval?: {
        timeout?: number;            // seconds, default: 60
        autoOpen?: boolean;          // default: true — auto-open Approval Center in browser
        openDebounceMs?: number;     // ms, default: 1000 — suppress repeated browser opens
    };
    rawApi?: RawApiBehaviorConfig;
}

/** Fully resolved behavior with all fields populated. Used after merge. */
export interface ResolvedRawApiBehaviorConfig {
    enabled: boolean;
    allow: string[];
}

export interface ResolvedBehaviorConfig {
    allowYes: boolean;
    approval: {
        timeout: number;
        autoOpen: boolean;
        openDebounceMs: number;
    };
    rawApi: ResolvedRawApiBehaviorConfig;
}

// ————— Behavior validation —————

const BEHAVIOR_KEYS = new Set(['allowYes', 'approval', 'rawApi']);
const APPROVAL_KEYS = new Set(['timeout', 'autoOpen', 'openDebounceMs']);
const RAW_API_KEYS = new Set(['enabled', 'allow']);

export interface BehaviorValidationError {
    kind: 'error';
    message: string;
}
export interface BehaviorValidationWarning {
    kind: 'warning';
    key: string;
}
type BehaviorValidationResult = BehaviorValidationError | BehaviorValidationWarning;

/**
 * Validate a raw behavior value from parsed YAML.
 * Returns an array of errors and warnings. Errors are fatal; warnings are informational.
 */
export function validateBehaviorRaw(
    behavior: unknown,
    scope: string
): BehaviorValidationResult[] {
    if (behavior === undefined || behavior === null) return [];
    if (typeof behavior !== 'object' || Array.isArray(behavior)) {
        return [{ kind: 'error', message: `${scope}.behavior must be an object.` }];
    }
    const results: BehaviorValidationResult[] = [];
    const b = behavior as Record<string, unknown>;
    for (const key of Object.keys(b)) {
        if (!BEHAVIOR_KEYS.has(key)) {
            results.push({ kind: 'warning', key: `behavior.${key}` });
        }
    }
    if (b['allowYes'] !== undefined && typeof b['allowYes'] !== 'boolean') {
        results.push({ kind: 'error', message: `${scope}.behavior.allowYes must be a boolean.` });
    }
    const approval = b['approval'];
    if (approval !== undefined) {
        if (typeof approval !== 'object' || approval === null || Array.isArray(approval)) {
            results.push({ kind: 'error', message: `${scope}.behavior.approval must be an object.` });
        } else {
            const a = approval as Record<string, unknown>;
            for (const key of Object.keys(a)) {
                if (!APPROVAL_KEYS.has(key)) {
                    results.push({ kind: 'warning', key: `behavior.approval.${key}` });
                }
            }
            if (
                a['timeout'] !== undefined &&
                (typeof a['timeout'] !== 'number' || a['timeout'] < 1 || !Number.isInteger(a['timeout']))
            ) {
                results.push({ kind: 'error', message: `${scope}.behavior.approval.timeout must be a positive integer.` });
            }
            if (a['autoOpen'] !== undefined && typeof a['autoOpen'] !== 'boolean') {
                results.push({ kind: 'error', message: `${scope}.behavior.approval.autoOpen must be a boolean.` });
            }
            if (
                a['openDebounceMs'] !== undefined &&
                (typeof a['openDebounceMs'] !== 'number' || a['openDebounceMs'] < 0 || !Number.isInteger(a['openDebounceMs']))
            ) {
                results.push({ kind: 'error', message: `${scope}.behavior.approval.openDebounceMs must be a non-negative integer.` });
            }
        }
    }
    const rawApi = b['rawApi'];
    if (rawApi !== undefined) {
        if (typeof rawApi !== 'object' || rawApi === null || Array.isArray(rawApi)) {
            results.push({ kind: 'error', message: `${scope}.behavior.rawApi must be an object.` });
        } else {
            const r = rawApi as Record<string, unknown>;
            for (const key of Object.keys(r)) {
                if (!RAW_API_KEYS.has(key)) {
                    results.push({ kind: 'warning', key: `behavior.rawApi.${key}` });
                }
            }
            if (r['enabled'] !== undefined && typeof r['enabled'] !== 'boolean') {
                results.push({ kind: 'error', message: `${scope}.behavior.rawApi.enabled must be a boolean.` });
            }
            if (r['allow'] !== undefined) {
                if (!Array.isArray(r['allow']) || !r['allow'].every((item) => typeof item === 'string')) {
                    results.push({ kind: 'error', message: `${scope}.behavior.rawApi.allow must be an array of strings.` });
                }
            }
        }
    }
    return results;
}

/** Context assembled at evaluation time. All fields optional — unset = wildcard. */
export interface PermissionContext {
    endpoint?: string;
    tool?: string;
    action?: PermissionAction;
    operation?: OperationKind;
    notebook?: string;
    doc?: string;
    path?: string;
    workspacePath?: string;
    /** True when query.sql runs in non-readonly mode. */
    sqlWrite?: boolean;
}

export type ToolTag = 'read' | 'write' | 'aggregate' | 'util';
export type GuardFieldKind = 'id' | 'path' | 'notebook';

export type FormatStrategy = 'direct' | 'records' | 'transaction' | 'object' | 'json';

export type EndpointAction = PermissionAction;
export type EndpointDomain =
    | 'meta'
    | 'content'
    | 'config'
    | 'storage'
    | 'runtime'
    | 'network'
    | 'ui';
export type EndpointConcern =
    | 'notify'
    | 'process-exit'
    | 'high-load'
    | 'reindex'
    | 'id-regeneration'
    | 'filesystem'
    | 'network-request'
    | 'unbounded-read';
export type EndpointCardinality = 'single' | 'batch' | 'global';
export type SeverityLabel = 'low' | 'medium' | 'high';

/** @deprecated Use EndpointAction. */
export type EndpointMode = EndpointAction;
/** @deprecated Use EndpointClassification['domain']. */
export type EndpointSurface =
    | 'meta'
    | 'content'
    | 'asset'
    | 'workspace'
    | 'runtime'
    | 'network';
/** @deprecated Use EndpointCardinality. */
export type EndpointScope = EndpointCardinality;
/** @deprecated Removed in new classification model. */
export type EndpointOperation =
    | 'inspect'
    | 'search'
    | 'query'
    | 'create'
    | 'update'
    | 'delete'
    | 'move'
    | 'upload'
    | 'control';
/** @deprecated Use SeverityLabel. */
export type RiskLabel =
    | 'safe'
    | 'sensitive'
    | 'elevated'
    | 'destructive'
    | 'critical';
export type ResourceKind = 'id' | 'notebook' | 'id-or-notebook' | 'path' | 'workspace-path';

// ————— JSONSchema subset (we rely on ajv for validation) —————
export type JSONSchemaProperty = {
    type?:
        | 'string'
        | 'integer'
        | 'number'
        | 'boolean'
        | 'array'
        | 'object'
        | 'null';
    description?: string;
    enum?: readonly unknown[];
    default?: unknown;
    pattern?: string;
    items?: JSONSchemaProperty;
    properties?: Record<string, JSONSchemaProperty>;
    required?: readonly string[];
    additionalProperties?: boolean | JSONSchemaProperty;
    anyOf?: readonly JSONSchemaProperty[];
    format?: string;
};

export type JSONSchema = JSONSchemaProperty & {
    type: 'object';
    properties: Record<string, JSONSchemaProperty>;
    if?: JSONSchemaProperty;
    then?: JSONSchemaProperty;
};

// ————— CLI behavior —————
export interface CliBehavior {
    /** If the payload has exactly one required string field, allow positional. */
    primary?: string;
    examples?: Array<{ command: string; description?: string }>;
    /** Free-form workflow advice shown before USAGE in endpoint and tool help. */
    guideline?: string;
    /** Short-flag aliases, e.g. { stmt: "s" }. */
    aliases?: Record<string, string>;
    /** Fields to exclude from individual CLI flags; pass them via --json instead. */
    skipFields?: string[];
    /** Allowed input sources per field. Missing entries default to ["literal"]. */
    allowSource?: Record<string, InputSource[]>;
}

// ————— Permission guard —————
export interface PayloadTargetSpec {
    path: PointerPath;
    kind: ResourceKind;
    access: 'read' | 'write';
    /** Treat empty string as intentionally absent for optional kernel anchor fields. */
    skipEmpty?: boolean;
}

export interface ResponseFilterContext {
    caller?: CallerContext;
    emitWarning?: (warning: Record<string, unknown>) => void;
}

export interface FilterSpec {
    /** Payload resource filter contract. */
    payloadTargets?: PayloadTargetSpec[];
    /** @deprecated Legacy payload guard — no endpoint uses this; kept for type compat only. Will be removed. */
    payload?: Record<string, GuardFieldKind>;

    /**
     * Declarative response extractor.
     * `itemsAt` is evaluated against the unwrapped `data` value returned by SiyuanClient,
     * not the raw kernel envelope `{ code, msg, data }`.
     * Examples: `blocks[*]`, `notebooks[*]`, `[*]`.
     */
    response?: {
        /** Minimal pointer syntax: `blocks[*]`, `notebooks[*]`, `[*]`. */
        itemsAt: PointerPath;
        /** Which field within each item is the id / path / notebook. */
        fieldMap: Partial<Record<GuardFieldKind, string>>;
    };

    /** Imperative fallback — called if declarative response extractor can't express the logic. */
    filterResponse?: (
        response: unknown,
        engine: PermissionEngineLike,
        context?: ResponseFilterContext
    ) => unknown | Promise<unknown>;
}

export interface EndpointClassification {
    action: EndpointAction;
    domain: EndpointDomain;
    concerns?: EndpointConcern[];
    cardinality?: EndpointCardinality;
    severity?: SeverityLabel;
}

/** @deprecated Accepted at registry boundaries during migration. */
export interface LegacyEndpointClassification {
    mode: EndpointMode;
    surface: EndpointSurface;
    scope: EndpointScope;
    operation?: EndpointOperation;
    riskOverride?: RiskLabel;
}

export type AuthoredEndpointClassification =
    | EndpointClassification
    | LegacyEndpointClassification;

export interface DerivedMeta {
    classification: EndpointClassification;
    tags: string[];
    severity: SeverityLabel;
    /** Explicit or derived v2 operation kind (omitted for non-content builtin-default endpoints). */
    operation?: OperationKind;
}

/**
 * Minimal shape of the permission engine that schema guards need.
 * The real engine (src/shared/permission.ts) implements this + more.
 */
export interface CallerContext {
    endpoint?: string;
    tool?: string;
}

export interface PermissionEngineLike {
    checkEndpoint(id: string, action?: PermissionAction, operation?: OperationKind): void;
    checkTool(id: string, operation?: OperationKind): void;
    checkContentRef(
        ref: { kind: ResourceKind; value: string; access: 'read' | 'write' },
        caller?: CallerContext,
        endpointAction?: PermissionAction,
        operation?: OperationKind
    ): Promise<PermissionEffect>;
    resolveContentIds(
        ids: string[]
    ): Promise<Map<string, { notebook: string; path: string }>>;
    resolveContentId(id: string): Promise<{ notebook: string; path: string }>;
    filterItems<T>(
        items: T[],
        extract: (item: T) => { id?: string; path?: string; notebook?: string },
        caller?: CallerContext,
        access?: 'read' | 'write'
    ): Promise<{ kept: T[]; removed: number; reasons: Record<string, number> }>;
    evaluate(ctx: PermissionContext): PermissionEffect;
    evaluateDecision?(ctx: PermissionContext): PolicyDecision;
}

/** Context handed to a custom transport strategy. */
export interface TransportContext {
    endpoint: RegisteredEndpoint;
    client: unknown;
    payload: unknown;
    effectiveYes: boolean;
    jsonExtra?: JsonPrintExtra;
}

export type TransportStrategy = (ctx: TransportContext) => Promise<unknown>;

// ————— EndpointSchema —————
export interface EndpointSchema<TResponseData = unknown> {
    /** The only authoritative identity — e.g. "/api/query/sql". */
    endpoint: string;
    summary: string;
    description?: string;
    payload: JSONSchema;

    /** Authored operation kind for v2 policy evaluation (read | add | edit | delete). */
    operation?: OperationKind;
    /** Explicit marker replacing cardinality: 'global' for the global-read response-filter lint. */
    globalRead?: boolean;

    /** Authored endpoint classification (optional in v2; retained for compat/display). */
    classification?: AuthoredEndpointClassification;

    /** Prepare runtime payload/defaults, action, and optional operation before permission and dry-run checks. */
    prepareRequest?: (payload: unknown) => {
        payload: unknown;
        action: PermissionAction;
        operation?: OperationKind;
        sqlWrite?: boolean;
    };
    minKernelVersion?: string;
    /** Additional field-specific minimum, evaluated only when those fields are used. */
    requiredKernelVersion?: (payload: unknown) => string | undefined;
    /** Whitelist and permission-filter structured kernel error data before display. */
    filterError?: (data: unknown, engine: PermissionEngineLike, context: ResponseFilterContext) => Promise<unknown>;
    deprecated?: { replacement?: string; removeAt?: string; reason?: string };
    /** For endpoints that use multipart/form-data instead of JSON body. */
    multipart?: { fileFields: string[] };
    /**
     * Custom transport strategy replacing the default JSON-envelope call step
     * (`client.call`). Used when an endpoint answers differently — currently
     * `file/getFile`, which returns raw file bytes (HTTP 200) on success and
     * the JSON error envelope (HTTP 202) on failure. Permission checks,
     * approval, dry-run, payload validation and response filtering still run
     * through the normal pipeline; only the call step is replaced.
     */
    transport?: TransportStrategy;
    cli?: CliBehavior;
    guard?: FilterSpec;
    /** Pre-built compact format strategy. Ignored when `format` is present. */
    formatStrategy?: FormatStrategy;
    /** Optional compact renderer for `siyuan-cli api <id> --print compact`. Takes precedence over formatStrategy. */
    format?: (ctx: EndpointFormatContext<TResponseData>) => string;
}

/** Derived, normalized view of EndpointSchema (produced by the registry). */
export interface RegisteredEndpoint {
    schema: EndpointSchema;
    id: string;
    group: string;
    name: string;
    meta: DerivedMeta;
}

export interface EndpointFormatContext<T = unknown> {
    endpoint: RegisteredEndpoint;
    payload: unknown;
    responseData: T;
    args: GlobalArgs;
}

// ————— ToolSchema —————
export interface ToolResult {
    content: string;
    details?: unknown;
    warnings?: string[];
    meta?: { elapsedMs?: number; filteredCount?: number; truncated?: boolean };
}

export interface CallEndpointOptions {
    /** Skip permission checks. Use only after tool-level permission check. */
    bypassPermission?: boolean;
    /** Scoped one-time receipt issued by `approveEndpoints` after guard preflight + approval. */
    approvalReceipt?: BatchApprovalReceiptLike;
}

export interface PlannedEndpointCall {
    endpoint: string;
    payload: unknown;
}

export interface PreflightEndpointItem {
    endpoint: string;
    operation?: OperationKind;
    wouldRequestApproval: boolean;
    reason?: string;
    source?: DecisionSource;
    ruleId?: string;
}

export interface BatchPreflightResult {
    approvalRequired: boolean;
    items: PreflightEndpointItem[];
    reasons: string[];
    operations: OperationKind[];
    calls: PlannedEndpointCall[];
}

export interface BatchApprovalReceiptLike {
    consume(endpointId: string, payload: unknown): boolean;
}

export interface ToolWorkspaceIdentity {
    name: string;
    baseUrl: string;
    configPath?: string;
}

export interface ToolContext {
    /** Verified kernel-host workspace directory, when local materialization supplied it. */
    workspaceDir?: string;
    /** Non-secret workspace identity for binding ephemeral local state (e.g. edit plans). */
    workspaceIdentity?: ToolWorkspaceIdentity;
    client: unknown;
    registry: unknown;
    permission: PermissionEngineLike;
    callEndpoint: <T = unknown>(id: string, payload: unknown, opts?: CallEndpointOptions) => Promise<T>;
    callEndpointRaw: <T = unknown>(endpoint: string, payload: unknown) => Promise<T>;
    /** Preflight planned real endpoint calls through the shared guard pipeline without executing writes. */
    preflightEndpoints?: (calls: PlannedEndpointCall[]) => Promise<BatchPreflightResult>;
    /** Resolve one aggregated approval for preflighted calls and return a scoped one-time receipt. */
    approveEndpoints?: (
        preflight: BatchPreflightResult,
        summary: { title: string; payload: unknown }
    ) => Promise<BatchApprovalReceiptLike>;
    logger: unknown;
    args: GlobalArgs;
}

export interface GlobalArgs {
    workspace?: string;
    baseUrl?: string;
    token?: string;
    format?: 'json' | 'pretty' | 'yaml';
    print?: 'compact' | 'json';
    debug?: boolean;
    dryRun?: boolean;
    config?: string;
    yes?: boolean;
}

export interface ToolClassification {
    action: PermissionAction;
    domain: EndpointDomain;
    concerns?: EndpointConcern[];
    cardinality?: EndpointCardinality;
    severity?: SeverityLabel;
}

export interface ToolSchema {
    id: string; // kebab-case
    summary: string;
    description?: string;
    tags?: ToolTag[];
    /** Authored operation kind for v2 policy evaluation (read | add | edit | delete). */
    operation?: OperationKind;
    /** Optional dynamic operation resolver when a tool has distinct read-only vs write modes (e.g. prepare vs apply). */
    resolveOperation?: (input: unknown) => OperationKind;
    classification?: ToolClassification;
    guard?: Pick<FilterSpec, 'payloadTargets'> & {
        /**
         * When `'endpoint-batch'`, the tool has dynamic multi-operation targets and resolves
         * write/delete confirmation through `guard.ts`'s `preflightEndpoints` + `approveEndpoints`
         * (inner `executeEndpoint` still enforces all deny/confirm guards without `bypassPermission`).
         */
        preflight?: 'endpoint-batch';
    };
    input: JSONSchema;
    output?: JSONSchemaProperty;
    cli?: CliBehavior;
    run: (ctx: ToolContext, input: unknown) => Promise<ToolResult>;
}

// ————— Helpers —————
export function deriveEndpointId(endpoint: string): {
    id: string;
    group: string;
    name: string;
} {
    const m = /^\/api\/([a-zA-Z0-9_]+)\/([a-zA-Z0-9_]+)$/.exec(endpoint);
    if (!m) {
        throw new Error(
            `Invalid endpoint "${endpoint}": expected shape /api/<group>/<name>`
        );
    }
    const group = m[1]!;
    const name = m[2]!;
    return { id: `${group}.${name}`, group, name };
}

// Re-export pointer-path symbols for backward compatibility
export type { PointerPath, PathOp, ShapePolicy } from './pointer-path.js';
export {
    PointerPathShapeError,
    STRICT_POINTER_POLICY,
    compilePointerPath,
    pointerPathRoot,
    runPointerGet,
    evaluatePointerPath,
    isTerminalFilterCompatiblePointerPath,
    runPointerFilterTerminal
} from './pointer-path.js';
