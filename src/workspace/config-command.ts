/**
 * `siyuan-cli config` — v2 config migration (`migrate`) and effective policy inspection (`explain`).
 */
import { defineCommand } from 'citty';
import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parse, stringify } from 'yaml';
import { getConfigPath } from './paths.js';
import {
    convertRawV1ConfigToV2,
    loadConfig,
    resolveEffectiveWorkspace,
    type AppConfig
} from './config.js';
import {
    convertRawV1ProjectConfigToV2,
    findProjectConfig,
    loadProjectConfig
} from './project-config.js';
import micromatch from 'micromatch';
import { BUILTIN_DEFAULT_RULES } from '../shared/default-rules.js';
import { resolveWorkspacePolicy } from '../shared/permission.js';
import { CliError, ExitCode, fatalError, toCliError } from '../shared/errors.js';
import { preparePrintedOutput, resolvePrintMode } from '../shared/output.js';
import { validatePolicyConfigRaw, type PolicyConfig } from '../shared/schema.js';
import type { MigrationReportEntry } from './migrate.js';

function tryRun(fn: () => Promise<void> | void): Promise<void> {
    return Promise.resolve()
        .then(fn)
        .catch((e) => fatalError(toCliError(e)));
}

function serializeGlobalV2(config: AppConfig): string {
    const header = [
        '# siyuan-cli config (schemaVersion 2)',
        '# Precedence (lowest -> highest): baseActions < builtin-default < readonly < deny < overrides',
        '# Inspect effective policy with: siyuan-cli config explain',
        ''
    ].join('\n');
    const cleanPolicy = (p?: PolicyConfig) => {
        if (!p) return undefined;
        const out: PolicyConfig = {};
        if (p.baseActions && Object.keys(p.baseActions).length) out.baseActions = p.baseActions;
        if (p.readonly && Object.keys(p.readonly).length) out.readonly = p.readonly;
        if (p.deny && Object.keys(p.deny).length) out.deny = p.deny;
        if (p.overrides && p.overrides.length) out.overrides = p.overrides;
        if (p.allowRawApi !== undefined) out.allowRawApi = p.allowRawApi;
        if (p.approval && Object.keys(p.approval).length) out.approval = p.approval;
        return Object.keys(out).length ? out : undefined;
    };
    const defaults = cleanPolicy(config.defaults);
    const workspaces = Object.fromEntries(
        Object.entries(config.workspaces).map(([name, ws]) => [
            name,
            {
                ...(ws.baseUrl ? { baseUrl: ws.baseUrl } : {}),
                ...(ws.workspaceDir ? { workspaceDir: ws.workspaceDir } : {}),
                ...(ws.token ? { token: ws.token } : {}),
                ...(cleanPolicy(ws) ?? {})
            }
        ])
    );
    return (
        header +
        stringify({
            schemaVersion: 2,
            current: config.current,
            ...(defaults ? { defaults } : {}),
            workspaces
        })
    );
}

function serializeProjectV2(workspace?: string, patch?: PolicyConfig): string {
    const header = [
        '# .siyuan-cli.yaml (schemaVersion 2)',
        '# patch shares the exact same policy keys as global defaults / workspaces.<name>.',
        ''
    ].join('\n');
    const obj: Record<string, unknown> = { schemaVersion: 2 };
    if (workspace) obj['workspace'] = workspace;
    if (patch && Object.keys(patch).length > 0) obj['patch'] = patch;
    return header + stringify(obj);
}

/**
 * Redact credential values on the JS config object BEFORE YAML serialization
 * so multiline scalars and @cmd: arguments can never leak into previews.
 */
function redactConfigForPreview(config: AppConfig): AppConfig {
    const workspaces = Object.fromEntries(
        Object.entries(config.workspaces).map(([name, ws]) => {
            if (!ws.token) return [name, ws];
            const redacted = ws.token.startsWith('@cmd:')
                ? '@cmd:<REDACTED>'
                : /^@(env|file):/.test(ws.token)
                  ? ws.token
                  : '<REDACTED>';
            return [name, { ...ws, token: redacted }];
        })
    );
    return { ...config, workspaces };
}

interface SingleMigrationResult {
    file: string;
    kind: 'global' | 'project';
    status: 'migrated' | 'dry-run' | 'already-v2' | 'missing';
    backup?: string;
    report: MigrationReportEntry[];
    /** Redacted preview YAML, populated only for --dry-run. */
    previewYaml?: string;
}

function migrateOneFile(
    filePath: string,
    kind: 'global' | 'project',
    dryRun: boolean
): SingleMigrationResult {
    if (!existsSync(filePath)) {
        return { file: filePath, kind, status: 'missing', report: [] };
    }
    const rawText = readFileSync(filePath, 'utf-8');
    const parsed = parse(rawText) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new CliError(
            ExitCode.CONFIG,
            'CONFIG_PARSE_ERROR',
            `Cannot migrate invalid YAML object at ${filePath}.`
        );
    }
    if (parsed['schemaVersion'] === 2) {
        return { file: filePath, kind, status: 'already-v2', report: [] };
    }
    if (parsed['schemaVersion'] !== 1) {
        throw new CliError(
            ExitCode.CONFIG,
            'CONFIG_VERSION_UNSUPPORTED',
            `Unsupported schemaVersion ${String(parsed['schemaVersion'])} at ${filePath}; expected 1.`
        );
    }

    let outputYaml: string;
    let previewYaml: string | undefined;
    let report: MigrationReportEntry[];
    if (kind === 'global') {
        const res = convertRawV1ConfigToV2(parsed);
        outputYaml = serializeGlobalV2(res.config);
        if (dryRun) {
            previewYaml = serializeGlobalV2(redactConfigForPreview(res.config));
        }
        report = res.report;
        // Self-validate serialized v2 output
        const reparsed = parse(outputYaml) as Record<string, unknown>;
        const errs = validatePolicyConfigRaw(reparsed['defaults'], 'defaults');
        if (errs.length > 0) {
            throw new CliError(ExitCode.CONFIG, 'CONFIG_PARSE_ERROR', `Migration self-check failed: ${errs[0]!}`);
        }
    } else {
        const res = convertRawV1ProjectConfigToV2(parsed, filePath);
        outputYaml = serializeProjectV2(res.config.workspace, res.config.patch);
        if (dryRun) {
            previewYaml = outputYaml;
        }
        report = res.report;
        const reparsed = parse(outputYaml) as Record<string, unknown>;
        const errs = validatePolicyConfigRaw(reparsed['patch'], 'patch');
        if (errs.length > 0) {
            throw new CliError(ExitCode.CONFIG, 'CONFIG_PARSE_ERROR', `Migration self-check failed: ${errs[0]!}`);
        }
    }

    if (dryRun) {
        return {
            file: filePath,
            kind,
            status: 'dry-run',
            report,
            previewYaml
        };
    }

    const backup = `${filePath}.v1.bak`;
    copyFileSync(filePath, backup);
    writeFileSync(filePath, outputYaml, 'utf-8');
    try {
        chmodSync(backup, 0o600);
        chmodSync(filePath, 0o600);
    } catch {
        // Windows
    }

    // Reload through production validator to guarantee validity.
    if (kind === 'global') {
        loadConfig(filePath);
    } else {
        const cfg = loadConfig();
        loadProjectConfig({ path: filePath, directory: filePath.replace(/[\\/][^\\/]+$/, '') }, cfg);
    }

    // Never return raw migrated YAML (may carry literal tokens) in JSON or stdout.
    return { file: filePath, kind, status: 'migrated', backup, report };
}

const migrateCommand = defineCommand({
    meta: {
        name: 'migrate',
        description: 'Migrate v1 config.yaml and/or .siyuan-cli.yaml to schemaVersion 2.'
    },
    args: {
        global: { type: 'boolean', description: 'Migrate global config only', default: false },
        project: { type: 'boolean', description: 'Migrate current project .siyuan-cli.yaml only', default: false },
        file: { type: 'string', description: 'Migrate a specific config file path' },
        'dry-run': { type: 'boolean', description: 'Preview migration without writing files', default: false }
    },
    run: ({ args }) =>
        tryRun(() => {
            const dryRun = Boolean(args['dry-run']);
            const targets: Array<{ path: string; kind: 'global' | 'project' }> = [];

            if (args.file) {
                const isProject = /(^|[\\/])\.siyuan-cli\.yaml$/i.test(args.file);
                targets.push({ path: args.file, kind: isProject ? 'project' : 'global' });
            } else {
                const both = !args.global && !args.project;
                if (both || args.global) {
                    targets.push({ path: getConfigPath(), kind: 'global' });
                }
                if (both || args.project) {
                    const loc = findProjectConfig(process.cwd());
                    if (loc) targets.push({ path: loc.path, kind: 'project' });
                }
            }

            const results = targets.map((t) => migrateOneFile(t.path, t.kind, dryRun));
            const print = resolvePrintMode();
            const rendered = preparePrintedOutput({
                print,
                details: { results },
                compact: () => {
                    const lines: string[] = [];
                    for (const r of results) {
                        lines.push(`[${r.status}] ${r.kind}: ${r.file}`);
                        if (r.backup) lines.push(`  backup: ${r.backup}`);
                        for (const entry of r.report) {
                            lines.push(`  - [${entry.kind}] (${entry.scope}) ${entry.message}`);
                        }
                        if (r.status === 'dry-run' && r.previewYaml) {
                            lines.push('--- preview (tokens redacted) ---');
                            lines.push(r.previewYaml.trimEnd());
                            lines.push('---------------------------------');
                        }
                    }
                    return lines.join('\n');
                }
            });
            process.stdout.write(rendered.stdout + '\n');
        })
});

const explainCommand = defineCommand({
    meta: {
        name: 'explain',
        description: 'Show effective v2 policy, sources, builtin-default rules, and project relaxations.'
    },
    args: {
        workspace: { type: 'string', description: 'Workspace override', alias: 'w', valueHint: 'name' },
        config: { type: 'string', description: 'Config file path override' }
    },
    run: ({ args }) =>
        tryRun(() => {
            const config = loadConfig(args.config);
            const workspace = resolveEffectiveWorkspace(config, {
                workspace: args.workspace
            });
            const policy = resolveWorkspacePolicy(config, workspace);
            const builtinRules = BUILTIN_DEFAULT_RULES.map((rule) => {
                // Match from highest precedence (last override) down to lowest.
                let status = 'active';
                for (let i = policy.overrides.length - 1; i >= 0; i--) {
                    const ov = policy.overrides[i]!;
                    const w = ov.rule.when;
                    const epMatches =
                        w.endpoint === undefined ||
                        (rule.when.endpoint !== undefined && micromatch.isMatch(rule.when.endpoint, w.endpoint));
                    const sqlMatches =
                        w.sqlWrite === undefined ||
                        Boolean(w.sqlWrite) === Boolean(rule.when.sqlWrite);
                    const hasNarrowCondition =
                        w.tool !== undefined ||
                        w.operation !== undefined ||
                        w.notebook !== undefined ||
                        w.doc !== undefined ||
                        w.path !== undefined ||
                        w.workspacePath !== undefined;
                    if (!epMatches || !sqlMatches) continue;
                    if (hasNarrowCondition) {
                        status = `partially overridden by ${ov.source} (${ov.rule.effect})`;
                        continue;
                    }
                    status = `overridden by ${ov.source} (${ov.rule.effect})`;
                    break;
                }
                return {
                    id: rule.id,
                    when: rule.when,
                    effect: rule.effect,
                    reason: rule.reason,
                    status
                };
            });

            const details = {
                workspace: workspace.name,
                workspaceSource: workspace.source,
                projectConfigPath: workspace.projectConfigPath ?? null,
                sourceSchemaVersion: config.sourceSchemaVersion ?? 2,
                precedence: 'baseActions < builtin-default < readonly < deny < overrides',
                effective: {
                    baseActions: policy.baseActions,
                    readonly: policy.readonly,
                    deny: policy.deny,
                    allowRawApi: policy.allowRawApi,
                    approval: policy.approval,
                    overrides: policy.overrides
                },
                builtinDefaultRules: builtinRules,
                relaxed: policy.relaxed
            };

            const print = resolvePrintMode();
            const rendered = preparePrintedOutput({
                print,
                details,
                compact: () => {
                    const lines: string[] = [
                        `Workspace: ${workspace.name} (source: ${workspace.source})`,
                        ...(workspace.projectConfigPath ? [`Project config: ${workspace.projectConfigPath}`] : []),
                        'Precedence: baseActions < builtin-default < readonly < deny < overrides',
                        '',
                        'baseActions:',
                        `  read=${policy.baseActions.read} add=${policy.baseActions.add} edit=${policy.baseActions.edit} delete=${policy.baseActions.delete}`,
                        '',
                        'builtin-default:',
                        ...builtinRules.map((r) => `  - ${r.id}: ${r.effect} [${r.status}] — ${r.reason}`),
                        '',
                        `readonly: notebooks=[${policy.readonly.notebooks.join(', ')}] docs=[${policy.readonly.docs.join(', ')}] paths=[${policy.readonly.paths.join(', ')}]`,
                        `deny: notebooks=[${policy.deny.notebooks.join(', ')}] docs=[${policy.deny.docs.join(', ')}] paths=[${policy.deny.paths.join(', ')}] endpoints=[${policy.deny.endpoints.join(', ')}]`,
                        `allowRawApi: [${policy.allowRawApi.join(', ')}]`,
                        `approval: mode=${policy.approval.mode} allowBypass=${policy.approval.allowBypass} timeout=${policy.approval.timeout}s autoOpen=${policy.approval.autoOpen}`,
                        `overrides: ${policy.overrides.length}`,
                        ...policy.overrides.map((ov, i) => `  ${i}: [${ov.source}] when=${JSON.stringify(ov.rule.when)} -> ${ov.rule.effect}`),
                        ...(policy.relaxed.length
                            ? ['', 'relaxed by project.patch:', ...policy.relaxed.map((item) => `  [relaxed] ${item}`)]
                            : [])
                    ];
                    return lines.join('\n');
                }
            });
            process.stdout.write(rendered.stdout + '\n');
        })
});

export const configCommand = defineCommand({
    meta: {
        name: 'config',
        description: 'Migrate and inspect siyuan-cli configuration (schemaVersion 2).'
    },
    subCommands: {
        migrate: migrateCommand,
        explain: explainCommand
    }
});
