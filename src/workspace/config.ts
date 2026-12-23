/**
 * Config file management for siyuan-cli.
 * Format: ~/.config/siyuan-cli/config.yaml (schemaVersion 2; v1 migrated in memory).
 */
import {
    readFileSync,
    writeFileSync,
    mkdirSync,
    existsSync,
    chmodSync,
    copyFileSync,
    unlinkSync
} from 'node:fs';
import { dirname, join } from 'pathe';
import { parse, stringify } from 'yaml';
import { getConfigPath } from './paths.js';
import { CliError, ExitCode } from '../shared/errors.js';
import {
    POLICY_KEYS,
    resolvePermissionEffect,
    validateBehaviorRaw,
    validatePermissionRulesRaw,
    validatePolicyConfigRaw,
    type ApprovalConfig,
    type BehaviorConfig,
    type PermissionConfig,
    type PolicyConfig,
    type RawApiBehaviorConfig,
    type ResolvedBehaviorConfig,
    type ResolvedPolicyConfig,
    type ResolvedRawApiBehaviorConfig
} from '../shared/schema.js';
import {
    DEFAULT_APPROVAL,
    formatTokenRef,
    migrateV1PolicyToV2,
    resolveEffectivePolicy,
    type MigrationReportEntry
} from './migrate.js';
import { warnPolicySmoke, warnRulesSmoke } from './policy-smoke.js';

export type { BehaviorConfig, PermissionConfig, PolicyConfig, ResolvedBehaviorConfig, ResolvedPolicyConfig };
export { resolveEffectivePolicy };

// ─── Types ───────────────────────────────────────────────────────────────────

export type NotebookID = string;
export type BlockID = string;
export type BlockPath = string; // SiYuan path (ID-based path of containing document)
export type WorkspacePath = string;

export interface TokenSource {
    type: 'env' | 'file' | 'command';
    value: string;
}

export interface WorkspaceEntry extends PolicyConfig {
    baseUrl?: string;
    workspaceDir?: string;
    token?: string;
    // Legacy v1 compatibility fields (not written by v2 saveConfig)
    tokenSource?: TokenSource;
    permission?: PermissionConfig;
    behavior?: BehaviorConfig;
}

export interface AppConfig {
    schemaVersion: number;
    current: string;
    workspaces: Record<string, WorkspaceEntry>;
    defaults?: PolicyConfig & {
        permission?: PermissionConfig;
        behavior?: BehaviorConfig;
    };
    /** Original schemaVersion read from disk (1 or 2). */
    sourceSchemaVersion?: number;
    /** Path this config was loaded from (used to locate sibling auth.json). */
    loadedFromPath?: string;
}

const SCHEMA_VERSION = 2;
const LEGACY_SCHEMA_VERSION = 1;
const TOP_LEVEL_V2_KEYS = new Set(['$schema', 'schemaVersion', 'current', 'defaults', 'workspaces']);
const WORKSPACE_V2_EXTRA_KEYS = new Set(['baseUrl', 'workspaceDir', 'token']);

const emittedLegacyNotices = new Set<string>();

export function emitLegacySchemaNotice(filePath: string): void {
    if (emittedLegacyNotices.has(filePath)) return;
    emittedLegacyNotices.add(filePath);
    process.stderr.write(
        JSON.stringify({
            notice: 'CONFIG_SCHEMA_LEGACY',
            file: filePath,
            fromVersion: 1,
            toVersion: 2,
            hint: 'Run `siyuan-cli config migrate` to upgrade this config file to schemaVersion 2.'
        }) + '\n'
    );
}

const BUILT_IN_BEHAVIOR: ResolvedBehaviorConfig = {
    allowYes: DEFAULT_APPROVAL.allowBypass,
    approval: {
        timeout: DEFAULT_APPROVAL.timeout,
        autoOpen: DEFAULT_APPROVAL.autoOpen,
        openDebounceMs: DEFAULT_APPROVAL.openDebounceMs
    },
    rawApi: { enabled: false, allow: [] }
};

function resolveEffectiveRawApiBehavior(
    defaults: RawApiBehaviorConfig | undefined,
    workspace: RawApiBehaviorConfig | undefined,
    project: RawApiBehaviorConfig | undefined
): ResolvedRawApiBehaviorConfig {
    const rawApi = project ?? workspace ?? defaults;
    return {
        enabled: rawApi?.enabled ?? BUILT_IN_BEHAVIOR.rawApi.enabled,
        allow: rawApi?.allow ?? BUILT_IN_BEHAVIOR.rawApi.allow
    };
}

export function resolveEffectiveBehavior(
    defaults: BehaviorConfig | undefined,
    workspace: BehaviorConfig | undefined,
    project: BehaviorConfig | undefined
): ResolvedBehaviorConfig {
    return {
        allowYes:
            project?.allowYes ??
            workspace?.allowYes ??
            defaults?.allowYes ??
            BUILT_IN_BEHAVIOR.allowYes,
        approval: {
            timeout:
                project?.approval?.timeout ??
                workspace?.approval?.timeout ??
                defaults?.approval?.timeout ??
                BUILT_IN_BEHAVIOR.approval.timeout,
            autoOpen:
                project?.approval?.autoOpen ??
                workspace?.approval?.autoOpen ??
                defaults?.approval?.autoOpen ??
                BUILT_IN_BEHAVIOR.approval.autoOpen,
            openDebounceMs:
                project?.approval?.openDebounceMs ??
                workspace?.approval?.openDebounceMs ??
                defaults?.approval?.openDebounceMs ??
                BUILT_IN_BEHAVIOR.approval.openDebounceMs
        },
        rawApi: resolveEffectiveRawApiBehavior(
            defaults?.rawApi,
            workspace?.rawApi,
            project?.rawApi
        )
    };
}

function defaultConfig(): AppConfig {
    return {
        schemaVersion: SCHEMA_VERSION,
        current: '',
        workspaces: {},
        defaults: {}
    };
}

function pickPolicyFields(src?: PolicyConfig): PolicyConfig {
    if (!src) return {};
    const out: PolicyConfig = {};
    if (src.baseActions && Object.keys(src.baseActions).length) out.baseActions = { ...src.baseActions };
    if (src.readonly && Object.keys(src.readonly).length) out.readonly = { ...src.readonly };
    if (src.deny && Object.keys(src.deny).length) out.deny = { ...src.deny };
    if (src.overrides && src.overrides.length) out.overrides = [...src.overrides];
    if (src.allowRawApi !== undefined) out.allowRawApi = [...src.allowRawApi];
    if (src.approval && Object.keys(src.approval).length) out.approval = { ...src.approval };
    return out;
}

function normalizeConfigV2(config: AppConfig): Record<string, unknown> {
    const workspaces = Object.fromEntries(
        Object.entries(config.workspaces ?? {}).map(([name, ws]) => [
            name,
            {
                ...(ws.baseUrl ? { baseUrl: ws.baseUrl } : {}),
                ...(ws.workspaceDir ? { workspaceDir: ws.workspaceDir } : {}),
                ...(ws.token ? { token: ws.token } : ws.tokenSource ? { token: formatTokenRef(ws.tokenSource) } : {}),
                ...pickPolicyFields(ws)
            }
        ])
    );
    const defaults = pickPolicyFields(config.defaults);
    return {
        schemaVersion: SCHEMA_VERSION,
        current: config.current ?? '',
        ...(Object.keys(defaults).length ? { defaults } : {}),
        workspaces
    };
}

function renderConfigYaml(config: AppConfig): string {
    const header = [
        '# siyuan-cli config (schemaVersion 2)',
        '#',
        '# Precedence (top -> bottom, lowest -> highest):',
        '#   baseActions < builtin-default < readonly < deny < overrides',
        '# Built-in defaults: read/add/edit=allow, delete=confirm; approval.mode=broker.',
        '# Inspect effective policy with: siyuan-cli config explain',
        ''
    ].join('\n');
    return header + stringify(normalizeConfigV2(config));
}

function migrateLegacyWindowsConfig(targetPath: string): void {
    const appdata = process.env['APPDATA'];
    if (!appdata) return;
    const legacyPath = join(appdata, 'siyuan-cli', 'config.yaml');
    if (legacyPath === targetPath) return;
    if (!existsSync(legacyPath) || existsSync(targetPath)) return;

    mkdirSync(dirname(targetPath), { recursive: true });
    copyFileSync(legacyPath, targetPath);
    process.stderr.write(
        JSON.stringify({
            notice: 'CONFIG_MIGRATED',
            from: legacyPath,
            to: targetPath
        }) + '\n'
    );
    try {
        unlinkSync(legacyPath);
    } catch {
        // keep legacy copy if deletion fails
    }
}

function validatePermissionRules(
    permission: unknown,
    scope: string,
    configPath: string
): void {
    const results = validatePermissionRulesRaw(permission, scope);
    if (results.length > 0) {
        throw new CliError(
            ExitCode.CONFIG,
            'CONFIG_PARSE_ERROR',
            `${results[0]!.message} (at ${configPath})`
        );
    }
}

function validateBehavior(
    behavior: unknown,
    scope: string,
    configPath: string
): void {
    const results = validateBehaviorRaw(behavior, scope);
    for (const r of results) {
        if (r.kind === 'error') {
            throw new CliError(ExitCode.CONFIG, 'CONFIG_PARSE_ERROR', `${r.message} (at ${configPath})`);
        }
        process.stderr.write(
            JSON.stringify({ warning: 'UNKNOWN_BEHAVIOR_KEY', scope, ...(r.kind === 'warning' ? { key: r.key } : {}) }) + '\n'
        );
    }
}

function validatePolicyOrThrow(
    obj: unknown,
    scope: string,
    configPath: string,
    extraAllowed?: Set<string>
): void {
    const errors = validatePolicyConfigRaw(obj, scope, extraAllowed);
    if (errors.length > 0) {
        throw new CliError(
            ExitCode.CONFIG,
            'CONFIG_PARSE_ERROR',
            `${errors[0]!} (at ${configPath})`
        );
    }
}

function normalizeV1Permission(permission?: PermissionConfig): PermissionConfig {
    return {
        default: resolvePermissionEffect(permission?.default ?? 'allow'),
        rules: (permission?.rules ?? []).map((rule) => ({
            ...rule,
            effect: resolvePermissionEffect(rule.effect)
        }))
    };
}

/**
 * Convert a parsed raw v1 global config into a v2 AppConfig plus migration report.
 */
export function convertRawV1ConfigToV2(
    parsed: Record<string, unknown>
): { config: AppConfig; report: MigrationReportEntry[] } {
    const report: MigrationReportEntry[] = [];
    const rawDefaults = parsed['defaults'] as { permission?: PermissionConfig; behavior?: BehaviorConfig } | undefined;
    const defaultsMig = migrateV1PolicyToV2(rawDefaults?.permission, rawDefaults?.behavior, 'defaults', false);
    const defaultsHasOverrides = Boolean(defaultsMig.policy.overrides?.length);
    report.push(...defaultsMig.report);

    const workspaces: Record<string, WorkspaceEntry> = {};
    const rawWorkspaces = (parsed['workspaces'] as Record<string, Record<string, unknown>> | undefined) ?? {};
    for (const [name, ws] of Object.entries(rawWorkspaces)) {
        if (!ws || typeof ws !== 'object') continue;
        const perm = ws['permission'] as PermissionConfig | undefined;
        const beh = ws['behavior'] as BehaviorConfig | undefined;
        // If defaults produced overrides, do not fold workspace rules into lower-precedence layers.
        const wsMig = migrateV1PolicyToV2(perm, beh, `workspaces.${name}`, false, defaultsHasOverrides);
        report.push(...wsMig.report);
        const tokenSource = ws['tokenSource'] as TokenSource | undefined;
        const literalToken = typeof ws['token'] === 'string' ? ws['token'] : undefined;
        const token = formatTokenRef(tokenSource, literalToken);
        if (tokenSource) {
            report.push({
                kind: 'folded',
                scope: `workspaces.${name}`,
                message: `tokenSource (${tokenSource.type}) -> token (${tokenSource.type === 'command' ? '@cmd:<REDACTED>' : tokenSource.type})`
            });
        }
        workspaces[name] = {
            ...(typeof ws['baseUrl'] === 'string' ? { baseUrl: ws['baseUrl'] } : {}),
            ...(typeof ws['workspaceDir'] === 'string' ? { workspaceDir: ws['workspaceDir'] } : {}),
            ...(token ? { token } : {}),
            ...wsMig.policy,
            // Preserve legacy views for any callers inspecting old fields
            ...(perm ? { permission: normalizeV1Permission(perm) } : {}),
            ...(beh ? { behavior: beh } : {})
        };
    }

    return {
        config: {
            schemaVersion: SCHEMA_VERSION,
            current: typeof parsed['current'] === 'string' ? parsed['current'] : '',
            workspaces,
            defaults: {
                ...defaultsMig.policy,
                ...(rawDefaults?.permission ? { permission: normalizeV1Permission(rawDefaults.permission) } : {}),
                ...(rawDefaults?.behavior ? { behavior: rawDefaults.behavior } : {})
            },
            sourceSchemaVersion: LEGACY_SCHEMA_VERSION
        },
        report
    };
}

export function loadConfig(configPath?: string): AppConfig {
    const path = configPath ?? getConfigPath();
    migrateLegacyWindowsConfig(path);

    if (!existsSync(path)) return defaultConfig();

    try {
        const raw = readFileSync(path, 'utf-8');
        const parsed = parse(raw) as Record<string, unknown> | null;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new CliError(
                ExitCode.CONFIG,
                'CONFIG_PARSE_ERROR',
                `Config at ${path} must be a YAML object.`,
                'Check the YAML syntax or regenerate the config file.'
            );
        }
        const schemaVersion = parsed['schemaVersion'];

        if (schemaVersion === SCHEMA_VERSION) {
            for (const key of Object.keys(parsed)) {
                if (!TOP_LEVEL_V2_KEYS.has(key)) {
                    throw new CliError(
                        ExitCode.CONFIG,
                        'CONFIG_PARSE_ERROR',
                        `Config has unknown top-level field "${key}" (at ${path}).`
                    );
                }
            }
            if (parsed['current'] !== undefined && typeof parsed['current'] !== 'string') {
                throw new CliError(
                    ExitCode.CONFIG,
                    'CONFIG_PARSE_ERROR',
                    `Config field "current" must be a string (at ${path}).`
                );
            }
            validatePolicyOrThrow(parsed['defaults'], 'defaults', path);
            const rawWorkspaces = parsed['workspaces'];
            if (rawWorkspaces !== undefined) {
                if (typeof rawWorkspaces !== 'object' || rawWorkspaces === null || Array.isArray(rawWorkspaces)) {
                    throw new CliError(
                        ExitCode.CONFIG,
                        'CONFIG_PARSE_ERROR',
                        `Config field "workspaces" must be an object (at ${path}).`
                    );
                }
                for (const [name, ws] of Object.entries(rawWorkspaces as Record<string, unknown>)) {
                    validatePolicyOrThrow(ws, `workspaces.${name}`, path, WORKSPACE_V2_EXTRA_KEYS);
                    const rec = ws as Record<string, unknown>;
                    for (const field of ['baseUrl', 'workspaceDir', 'token'] as const) {
                        if (rec[field] !== undefined && typeof rec[field] !== 'string') {
                            throw new CliError(
                                ExitCode.CONFIG,
                                'CONFIG_PARSE_ERROR',
                                `workspaces.${name}.${field} must be a string (at ${path}).`
                            );
                        }
                    }
                }
            }
            const defaults = (parsed['defaults'] as PolicyConfig | undefined) ?? {};
            const workspaces = (parsed['workspaces'] as Record<string, WorkspaceEntry> | undefined) ?? {};
            warnPolicySmoke('defaults', defaults);
            for (const [name, ws] of Object.entries(workspaces)) {
                warnPolicySmoke(`workspaces.${name}`, ws);
            }
            return {
                schemaVersion: SCHEMA_VERSION,
                current: (parsed['current'] as string | undefined) ?? '',
                workspaces,
                defaults,
                sourceSchemaVersion: SCHEMA_VERSION,
                loadedFromPath: path
            };
        }

        if (schemaVersion === LEGACY_SCHEMA_VERSION) {
            const rawDefaults = parsed['defaults'] as Record<string, unknown> | undefined;
            validatePermissionRules(rawDefaults?.['permission'], 'defaults', path);
            validateBehavior(rawDefaults?.['behavior'], 'defaults', path);
            const rawWorkspaces = parsed['workspaces'] as Record<string, unknown> | undefined;
            if (rawWorkspaces && typeof rawWorkspaces === 'object') {
                for (const [name, ws] of Object.entries(rawWorkspaces)) {
                    if (ws && typeof ws === 'object') {
                        const wsRecord = ws as Record<string, unknown>;
                        validatePermissionRules(wsRecord['permission'], `workspaces.${name}`, path);
                        validateBehavior(wsRecord['behavior'], `workspaces.${name}`, path);
                        warnRulesSmoke(`workspaces.${name}`, wsRecord['permission'] as PermissionConfig | undefined);
                    }
                }
            }
            warnRulesSmoke('defaults', rawDefaults?.['permission'] as PermissionConfig | undefined);
            emitLegacySchemaNotice(path);
            return { ...convertRawV1ConfigToV2(parsed).config, loadedFromPath: path };
        }

        throw new CliError(
            ExitCode.CONFIG,
            'CONFIG_VERSION_UNSUPPORTED',
            `Config schemaVersion ${String(schemaVersion)} is unsupported. Expected ${SCHEMA_VERSION} (or ${LEGACY_SCHEMA_VERSION} for auto-migration).`,
            'Run `siyuan-cli config migrate` or update schemaVersion to 2.'
        );
    } catch (e) {
        if (e instanceof CliError) throw e;
        throw new CliError(
            ExitCode.CONFIG,
            'CONFIG_PARSE_ERROR',
            `Failed to parse config at ${path}: ${e instanceof Error ? e.message : String(e)}`,
            'Fix the YAML syntax in your config file.'
        );
    }
}

export function saveConfig(config: AppConfig, configPath?: string): void {
    const path = configPath ?? getConfigPath();
    migrateLegacyWindowsConfig(path);
    // Refuse to silently rewrite a v1 config file as v2 without a .v1.bak backup.
    if (existsSync(path)) {
        let diskSchemaVersion: unknown;
        try {
            const existing = parse(readFileSync(path, 'utf-8')) as Record<string, unknown> | null;
            diskSchemaVersion = existing?.['schemaVersion'];
        } catch {
            diskSchemaVersion = undefined;
        }
        if (diskSchemaVersion === LEGACY_SCHEMA_VERSION) {
            throw new CliError(
                ExitCode.CONFIG,
                'CONFIG_MIGRATION_REQUIRED',
                `Refusing to overwrite schemaVersion 1 config at ${path} with schemaVersion 2 without a backup.`,
                'Run `siyuan-cli config migrate --global` first (creates a .v1.bak backup), then retry.'
            );
        }
    }
    const dir = dirname(path);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, renderConfigYaml(config), 'utf-8');
    try {
        chmodSync(path, 0o600);
    } catch {
        // Windows — silently ignore
    }
}

export function extractPolicyFromWorkspace(ws?: WorkspaceEntry): PolicyConfig | undefined {
    if (!ws) return undefined;
    const out = pickPolicyFields(ws);
    return Object.keys(out).length ? out : undefined;
}

export function hasPolicyKey(obj: Record<string, unknown>): boolean {
    return Object.keys(obj).some((k) => POLICY_KEYS.has(k));
}

// Re-export workspace resolution symbols for backward compatibility
export {
    resolveWorkspace,
    resolveEffectiveWorkspace,
    materializeWorkspace,
    type WorkspaceResolutionSource,
    type ResolvedWorkspace,
    type MaterializedWorkspace,
    type WorkspaceOverrides
} from './resolve.js';

export type { ApprovalConfig };
