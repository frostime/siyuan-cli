/**
 * Project-level config (.siyuan-cli.yaml) discovery, loading, and validation.
 * Supports schemaVersion 2 (with `patch:`) and in-memory v1 -> v2 migration.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'pathe';
import { parse } from 'yaml';
import { CliError, ExitCode } from '../shared/errors.js';
import { emitLegacySchemaNotice, type AppConfig } from './config.js';
import {
    validateBehaviorRaw,
    validatePermissionRulesRaw,
    validatePolicyConfigRaw,
    type BehaviorConfig,
    type PermissionConfig,
    type PolicyConfig
} from '../shared/schema.js';
import { migrateV1PolicyToV2, type MigrationReportEntry } from './migrate.js';
import { warnPolicySmoke, warnRulesSmoke } from './policy-smoke.js';

export const PROJECT_CONFIG_FILENAME = '.siyuan-cli.yaml';
export const PROJECT_SCHEMA_VERSION = 2;
const LEGACY_PROJECT_SCHEMA_VERSION = 1;
const MAX_WALK_DEPTH = 32;

const REJECTED_FIELDS = ['token', 'baseUrl', 'workspaceDir', 'tokenSource', 'defaults', 'current'] as const;
const ALLOWED_TOP_LEVEL_V2 = new Set(['$schema', 'schemaVersion', 'workspace', 'patch']);
const ALLOWED_TOP_LEVEL_V1 = new Set(['schemaVersion', 'workspace', 'permission', 'behavior']);

export interface ProjectConfig {
    schemaVersion: number;
    workspace?: string;
    patch?: PolicyConfig;
    // Legacy views kept for backward compat
    permission?: PermissionConfig;
    behavior?: BehaviorConfig;
    sourceSchemaVersion?: number;
}

export interface ProjectConfigLocation {
    /** Absolute path to the .siyuan-cli.yaml */
    path: string;
    /** Directory that contains the file */
    directory: string;
}

export function findProjectConfig(startDir: string): ProjectConfigLocation | null {
    const home = resolve(homedir());
    let current = resolve(startDir);
    for (let depth = 0; depth < MAX_WALK_DEPTH; depth++) {
        if (current === home) return null;
        const candidate = join(current, PROJECT_CONFIG_FILENAME);
        if (existsSync(candidate)) {
            return { path: candidate, directory: current };
        }
        const parent = dirname(current);
        if (parent === current) return null;
        current = parent;
    }
    return null;
}

export function convertRawV1ProjectConfigToV2(
    parsed: Record<string, unknown>,
    locationPath: string
): { config: ProjectConfig; report: MigrationReportEntry[] } {
    const permission = parsed['permission'] as PermissionConfig | undefined;
    const behavior = parsed['behavior'] as BehaviorConfig | undefined;
    const mig = migrateV1PolicyToV2(permission, behavior, `project(${locationPath})`, true);
    const workspace = typeof parsed['workspace'] === 'string' ? parsed['workspace'] : undefined;
    return {
        config: {
            schemaVersion: PROJECT_SCHEMA_VERSION,
            ...(workspace ? { workspace } : {}),
            ...(Object.keys(mig.policy).length ? { patch: mig.policy } : {}),
            ...(permission ? { permission } : {}),
            ...(behavior ? { behavior } : {}),
            sourceSchemaVersion: LEGACY_PROJECT_SCHEMA_VERSION
        },
        report: mig.report
    };
}

export function loadProjectConfig(
    location: ProjectConfigLocation,
    appConfig: AppConfig
): ProjectConfig {
    let raw: string;
    try {
        raw = readFileSync(location.path, 'utf-8');
    } catch (e) {
        throw new CliError(
            ExitCode.CONFIG,
            'PROJECT_CONFIG_PARSE_ERROR',
            `Cannot read project config at ${location.path}: ${e instanceof Error ? e.message : String(e)}`
        );
    }

    let parsed: Record<string, unknown>;
    try {
        parsed = (parse(raw) as Record<string, unknown>) ?? {};
    } catch (e) {
        throw new CliError(
            ExitCode.CONFIG,
            'PROJECT_CONFIG_PARSE_ERROR',
            `Invalid YAML in project config at ${location.path}: ${e instanceof Error ? e.message : String(e)}`,
            'Fix the YAML syntax or remove the file to fall back to global config.'
        );
    }

    for (const field of REJECTED_FIELDS) {
        if (field in parsed) {
            throw new CliError(
                ExitCode.CONFIG,
                'PROJECT_CONFIG_REJECTED_FIELD',
                `Field "${field}" is not allowed in ${PROJECT_CONFIG_FILENAME} (${location.path}).`,
                'Connection details belong in the global config only. Remove this field.'
            );
        }
    }

    const rawSchemaVersion = parsed['schemaVersion'];
    if (rawSchemaVersion === undefined) {
        throw new CliError(
            ExitCode.CONFIG,
            'PROJECT_CONFIG_VERSION_UNSUPPORTED',
            `Project config at ${location.path} is missing required field "schemaVersion". Add \`schemaVersion: ${PROJECT_SCHEMA_VERSION}\` at the top of the file.`
        );
    }

    const workspace = parsed['workspace'];
    if (workspace !== undefined && typeof workspace !== 'string') {
        throw new CliError(
            ExitCode.CONFIG,
            'PROJECT_CONFIG_PARSE_ERROR',
            `Field "workspace" in ${location.path} must be a string.`
        );
    }
    if (workspace && !appConfig.workspaces[workspace]) {
        throw new CliError(
            ExitCode.CONFIG,
            'PROJECT_CONFIG_WORKSPACE_NOT_FOUND',
            `Project config at ${location.path} references workspace "${workspace}" which is not defined in the global config.`,
            `Run \`siyuan-cli workspace add ${workspace} --url <url>\` to register it.`
        );
    }

    if (rawSchemaVersion === PROJECT_SCHEMA_VERSION) {
        for (const key of Object.keys(parsed)) {
            if (!ALLOWED_TOP_LEVEL_V2.has(key)) {
                throw new CliError(
                    ExitCode.CONFIG,
                    'PROJECT_CONFIG_PARSE_ERROR',
                    `Unknown field "${key}" in ${location.path}.`
                );
            }
        }
        const patchErrors = validatePolicyConfigRaw(parsed['patch'], 'patch');
        if (patchErrors.length > 0) {
            throw new CliError(
                ExitCode.CONFIG,
                'PROJECT_CONFIG_PARSE_ERROR',
                `${patchErrors[0]!} (at ${location.path})`
            );
        }
        const patch = parsed['patch'] as PolicyConfig | undefined;
        warnPolicySmoke(`project(${location.path})`, patch);
        return {
            schemaVersion: PROJECT_SCHEMA_VERSION,
            ...(workspace ? { workspace } : {}),
            ...(patch ? { patch } : {}),
            sourceSchemaVersion: PROJECT_SCHEMA_VERSION
        };
    }

    if (rawSchemaVersion === LEGACY_PROJECT_SCHEMA_VERSION) {
        for (const key of Object.keys(parsed)) {
            if (!ALLOWED_TOP_LEVEL_V1.has(key)) {
                process.stderr.write(
                    JSON.stringify({
                        warning: 'UNKNOWN_PROJECT_CONFIG_KEY',
                        at: location.path,
                        key
                    }) + '\n'
                );
            }
        }
        const permission = parsed['permission'] as PermissionConfig | undefined;
        const permissionErrors = validatePermissionRulesRaw(permission, 'project');
        if (permissionErrors.length > 0) {
            throw new CliError(
                ExitCode.CONFIG,
                'PROJECT_CONFIG_PARSE_ERROR',
                `${permissionErrors[0]!.message} (at ${location.path})`
            );
        }
        const rawBehavior = parsed['behavior'] as Record<string, unknown> | undefined;
        if (rawBehavior !== undefined) {
            const results = validateBehaviorRaw(rawBehavior, 'project');
            for (const r of results) {
                if (r.kind === 'error') {
                    throw new CliError(
                        ExitCode.CONFIG,
                        'PROJECT_CONFIG_PARSE_ERROR',
                        `${r.message} (at ${location.path})`
                    );
                }
                process.stderr.write(
                    JSON.stringify({
                        warning: 'UNKNOWN_PROJECT_BEHAVIOR_KEY',
                        scope: 'project',
                        at: location.path,
                        ...(r.kind === 'warning' ? { key: r.key } : {})
                    }) + '\n'
                );
            }
        }
        warnRulesSmoke(`project(${location.path})`, permission);
        emitLegacySchemaNotice(location.path);
        return convertRawV1ProjectConfigToV2(parsed, location.path).config;
    }

    throw new CliError(
        ExitCode.CONFIG,
        'PROJECT_CONFIG_VERSION_UNSUPPORTED',
        `Project config schemaVersion ${String(rawSchemaVersion)} at ${location.path} is unsupported. Expected ${PROJECT_SCHEMA_VERSION} (or ${LEGACY_PROJECT_SCHEMA_VERSION} for auto-migration).`
    );
}
