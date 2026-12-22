/**
 * `siyuan-cli api` command — direct kernel API calls.
 */
import { defineCommand } from 'citty';
import { colors } from 'consola/utils';
import micromatch from 'micromatch';
import { join } from 'pathe';
import { registry } from './registry.js';
import { loadConfig, materializeWorkspace, resolveEffectiveWorkspace } from '../workspace/config.js';
import { SiyuanClient } from '../shared/client.js';
import { createPermissionEngine, resolveWorkspacePolicy } from '../shared/permission.js';
import { executeEndpoint } from './guard.js';
import { parseJsonPayload, parsePayload } from '../shared/argv.js';
import { getMsysRootWin, normalizeMsysPath, normalizePayloadPaths } from './msys-path.js';
import { applyFormatStrategy, createJsonPrintExtra, isRecord, jsonStringify, preparePrintedOutput, resolvePrintMode, type JsonPrintExtra } from '../shared/output.js';
import { assertOutFileWritable, writeDownloadedFile } from '../shared/download-output.js';
import type { DownloadResult } from '../shared/client.js';
import { CliError, ExitCode, fatalError, toCliError } from '../shared/errors.js';
import { getExtensionDir } from '../workspace/paths.js';
import {
    buildEndpointSchemaFromCache,
    writeSchemaCache,
    type EndpointSchemaCache
} from '../extension/cache.js';
import {
    discoverEndpointExtensions,
    loadEndpointExtension,
    type DiscoveredExtension
} from '../extension/loader.js';
import {
    deriveEndpointId,
    type GlobalArgs,
    type RegisteredEndpoint
} from '../shared/schema.js';

import './endpoints/index.js';

const API_EXTENSION_DIR = join(getExtensionDir(), 'apis');

const RESERVED_CLI_ARGS = new Set([
    'workspace',
    'dry-run',
    'yes',
    'debug',
    'print',
    'json',
    'file',
    'primary',
    'config',
    'baseUrl',
    'token'
]);

// ————— Extension discovery —————

let discoveredEndpointsLoaded = false;
let discoveredEndpointExtensions: DiscoveredExtension<EndpointSchemaCache>[] = [];
const discoveredEndpointSourcesById = new Map<string, string>();

function out(data: unknown): void {
    process.stdout.write(JSON.stringify(data, null, 2) + '\n');
}

function ensureEndpointDiscovery(): void {
    if (discoveredEndpointsLoaded) return;
    discoveredEndpointsLoaded = true;
    discoveredEndpointExtensions = discoverEndpointExtensions(API_EXTENSION_DIR);
    for (const item of discoveredEndpointExtensions) {
        if (!item.cached) continue;
        const cachedSchema = buildEndpointSchemaFromCache(item.cached);
        const registered = registry.registerExtension(cachedSchema);
        if (registered) {
            discoveredEndpointSourcesById.set(
                deriveEndpointId(item.cached.endpoint).id,
                item.source
            );
        }
    }
}

/**
 * Resolve an endpoint for execution. If it's a user extension,
 * jiti-import the source to get real format()/filterResponse() functions.
 */
async function resolveEndpointForExecution(
    id: string
): Promise<{ entry: RegisteredEndpoint; source?: string } | undefined> {
    ensureEndpointDiscovery();

    const cachedSource = discoveredEndpointSourcesById.get(id);
    if (cachedSource) {
        try {
            const loaded = await loadEndpointExtension(cachedSource);
            registry.registerExtension(loaded.schema);
            return { entry: registry.get(id)!, source: cachedSource };
        } catch {
            // fall through to builtin lookup
        }
    }

    const builtin = registry.get(id);
    if (builtin) {
        return { entry: builtin };
    }

    // Try uncached extensions
    for (const item of discoveredEndpointExtensions) {
        if (item.cached) continue;
        try {
            const loaded = await loadEndpointExtension(item.source);
            const loadedId = deriveEndpointId(loaded.schema.endpoint).id;
            const registered = registry.registerExtension(loaded.schema);
            if (registered) {
                discoveredEndpointSourcesById.set(loadedId, item.source);
                if (loadedId === id) {
                    return { entry: registry.get(id)!, source: item.source };
                }
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            console.warn(`[ext] Failed to load API extension "${item.source}": ${message}`);
        }
    }

    return undefined;
}

// ————— Core operations —————

export function listEndpoints(args: Record<string, unknown>): void {
    ensureEndpointDiscovery();
    const group = args['group'] as string | undefined;
    const tag = args['tag'] as string | undefined;
    const endpoints = registry.list({ group, tag });
    const listedIds = new Set(endpoints.map((e) => e.id));
    const pendingEndpoints = discoveredEndpointExtensions
        .filter((item) => item.cacheStatus !== 'cached')
        .map((item) => {
            const sourceId = item.source.replace(/^.*[\\/]/, '').replace(/\.(ts|mjs)$/i, '');
            return {
                id: sourceId,
                endpoint: sourceId,
                summary: `[${item.cacheStatus}]`,
                cacheStatus: item.cacheStatus,
                source: 'extension' as const
            };
        })
        .filter((item) => !listedIds.has(item.id));

    out([
        ...endpoints.map((e) => ({
            id: e.id,
            endpoint: e.schema.endpoint,
            summary: e.schema.summary,
            tags: e.meta.tags,
            classification: e.meta.classification,
            severity: e.meta.severity,
            minKernelVersion: e.schema.minKernelVersion,
            source: registry.isExtension(e.id) ? 'extension' : 'builtin'
        })),
        ...pendingEndpoints
    ]);

    if (pendingEndpoints.length > 0) {
        process.stderr.write(
            `[!] ${pendingEndpoints.length} extension(s) have stale/uncached/incompatible cache metadata. Run \`siyuan-cli extension cache\` to refresh.\n`
        );
    }
}

export function describeEndpoint(id: string): void {
    ensureEndpointDiscovery();
    const entry = registry.get(id);
    if (!entry) {
        throw new CliError(
            ExitCode.GENERAL,
            'ENDPOINT_NOT_FOUND',
            `Endpoint "${id}" not found.`,
            'Run `siyuan-cli api list` to see all endpoints.'
        );
    }
    const { schema } = entry;
    const serializable = {
        ...schema,
        guard: schema.guard
            ? {
                  ...schema.guard,
                  ...(schema.guard.filterResponse
                      ? { filterResponse: '[Function]' }
                      : {})
              }
            : undefined,
        ...(schema.format ? { format: '[Function]' } : {}),
        ...(schema.transport ? { transport: '[Function]' } : {}),
        ...(schema.prepareRequest ? { prepareRequest: '[Function]' } : {}),
        ...(schema.requiredKernelVersion ? { requiredKernelVersion: '[Function]' } : {}),
        ...(schema.filterError ? { filterError: '[Function]' } : {})
    };
    out({ ...entry, schema: serializable });
}

export function getEndpointHelpEntry(id: string): RegisteredEndpoint | undefined {
    ensureEndpointDiscovery();
    return registry.get(id);
}

export function normalizeRawEndpoint(input: string): { id: string; endpoint: string } {
    const msysRoot = getMsysRootWin();
    const normalizedInput = msysRoot ? normalizeMsysPath(input, msysRoot) : input;
    const pathMatch = /^\/api\/([a-zA-Z0-9_]+)\/([a-zA-Z0-9_]+)$/.exec(normalizedInput);
    if (pathMatch) {
        const group = pathMatch[1]!;
        const name = pathMatch[2]!;
        return { id: `${group}.${name}`, endpoint: `/api/${group}/${name}` };
    }

    const idMatch = /^([a-zA-Z0-9_]+)\.([a-zA-Z0-9_]+)$/.exec(normalizedInput);
    if (idMatch) {
        const group = idMatch[1]!;
        const name = idMatch[2]!;
        return { id: `${group}.${name}`, endpoint: `/api/${group}/${name}` };
    }

    throw new CliError(
        ExitCode.GENERAL,
        'RAW_API_INVALID_ENDPOINT',
        `Invalid raw endpoint "${input}".`,
        'Use an endpoint id like block.getDocInfo or a kernel path like /api/block/getDocInfo.'
    );
}

export function checkRawApiAllowed(id: string, allow: string[]): void {
    if (allow.length === 0) {
        throw new CliError(
            ExitCode.PERMISSION,
            'RAW_API_DISABLED',
            'Raw API is disabled for the effective workspace.',
            'Add endpoint patterns to allowRawApi (e.g. ["lute.copyStdMarkdown"]) in config.yaml or .siyuan-cli.yaml.'
        );
    }
    if (!micromatch.isMatch(id, allow)) {
        throw new CliError(
            ExitCode.PERMISSION,
            'RAW_API_ENDPOINT_DENIED',
            `Raw endpoint "${id}" is not allowed by allowRawApi.`,
            `Allowed patterns: ${allow.join(', ')}`
        );
    }
}

export async function callRawEndpoint(rawArgs: Record<string, unknown>): Promise<void> {
    const rawEndpoint = rawArgs['endpoint'];
    if (typeof rawEndpoint !== 'string') {
        throw new CliError(
            ExitCode.GENERAL,
            'RAW_API_INVALID_ENDPOINT',
            'Raw endpoint is required.',
            'Use `siyuan-cli api raw <endpoint> -j <json>`.'
        );
    }

    const target = normalizeRawEndpoint(rawEndpoint);
    const payload = parseJsonPayload({ args: rawArgs });
    const config = loadConfig(rawArgs['config'] as string | undefined);
    const workspace = resolveEffectiveWorkspace(config, {
        workspace: rawArgs['workspace'] as string | undefined,
        baseUrl: rawArgs['baseUrl'] as string | undefined,
        token: rawArgs['token'] as string | undefined
    });
    const policy = resolveWorkspacePolicy(config, workspace);

    // 1. Must be in allowRawApi allowlist.
    if (policy.allowRawApi.length === 0) {
        throw new CliError(
            ExitCode.PERMISSION,
            'RAW_API_DISABLED',
            'Raw API is disabled for the effective workspace.',
            'Set allowRawApi: ["lute.copyStdMarkdown"] in config.yaml or .siyuan-cli.yaml patch.'
        );
    }
    checkRawApiAllowed(target.id, policy.allowRawApi);

    // 2. deny.endpoints still blocks raw calls.
    if (policy.deny.endpoints.some((pat) => micromatch.isMatch(target.id, pat))) {
        throw new CliError(
            ExitCode.PERMISSION,
            'ENDPOINT_DENIED',
            `Raw endpoint "${target.id}" is denied by deny.endpoints.`
        );
    }

    process.stderr.write(
        JSON.stringify({
            warning: 'RAW_API_NO_SCHEMA_GUARD',
            endpoint: target.id,
            hint: 'No payload schema, resource guard, or response filter is applied.'
        }) + '\n'
    );

    const materialized = await materializeWorkspace(workspace);
    const client = new SiyuanClient(materialized);
    // 3. Honor explicit overrides matching this raw endpoint.
    const overrideMatches = policy.overrides.filter(
        (ov) =>
            ov.rule.when.endpoint &&
            micromatch.isMatch(target.id, ov.rule.when.endpoint) &&
            !ov.rule.when.notebook &&
            !ov.rule.when.doc &&
            !ov.rule.when.path &&
            !ov.rule.when.workspacePath
    );
    if (overrideMatches.length > 0) {
        const last = overrideMatches[overrideMatches.length - 1]!;
        if (last.rule.effect === 'deny') {
            throw new CliError(
                ExitCode.PERMISSION,
                'ENDPOINT_DENIED',
                `Raw endpoint "${target.id}" denied by ${last.source}.overrides.`
            );
        }
        if (last.rule.effect === 'confirm' && policy.approval.mode !== 'off') {
            throw new CliError(
                ExitCode.PERMISSION,
                'CONFIRMATION_REQUIRED',
                `Raw endpoint "${target.id}" requires confirmation by ${last.source}.overrides.`,
                'Use an API extension for broker approval or adjust overrides.'
            );
        }
    }

    const result = await client.call(target.endpoint, payload);
    process.stdout.write(jsonStringify(result) + '\n');
}

async function callEndpoint(
    entry: RegisteredEndpoint,
    rawArgs: Record<string, unknown>,
    positional?: string,
    source?: string
): Promise<void> {
    // The mode itself is validated at the CLI entry; see readPrintRequest.
    const print = resolvePrintMode();
    const payload = parsePayload({
        schema: entry.schema,
        args: rawArgs,
        positional
    });
    const args = {
        workspace: rawArgs['workspace'] as string | undefined,
        baseUrl: rawArgs['baseUrl'] as string | undefined,
        token: rawArgs['token'] as string | undefined,
        config: rawArgs['config'] as string | undefined,
        dryRun: rawArgs['dry-run'] as boolean | undefined,
        yes: rawArgs['yes'] as boolean | undefined,
        debug: rawArgs['debug'] as boolean | undefined,
        print
    } satisfies GlobalArgs;
    const jsonExtra = args.print === 'json' ? createJsonPrintExtra() : undefined;

    const config = loadConfig(args.config);

    const workspace = resolveEffectiveWorkspace(config, {
        workspace: rawArgs['workspace'] as string | undefined,
        baseUrl: rawArgs['baseUrl'] as string | undefined,
        token: rawArgs['token'] as string | undefined
    });
    const materialized = await materializeWorkspace(workspace);
    const client = new SiyuanClient(materialized);
    const engine = createPermissionEngine(config, workspace, client);

    normalizePayloadPaths(payload as Record<string, unknown>, entry.schema.guard?.payloadTargets);

    // Download-shaped endpoints (custom transport) materialize a local file;
    // --outFile is a CLI-only destination, never part of the kernel payload.
    const isDownload = Boolean(entry.schema.transport);
    const outFile = isDownload && typeof rawArgs['outFile'] === 'string' ? rawArgs['outFile'] : undefined;
    if (isDownload) {
        const effectivePolicy = resolveWorkspacePolicy(config, workspace);
        assertOutFileWritable(outFile, Boolean(args.yes && effectivePolicy.approval.allowBypass));
    }

    const result = await executeEndpoint({
        entry,
        payload,
        client,
        engine,
        config,
        workspace,
        jsonExtra,
        dryRun: args.dryRun,
        yes: args.yes,
        debug: args.debug
    });
    if (source) {
        writeSchemaCache(source, entry.schema);
    }
    // A dry-run preview short-circuits before any byte transfer — render it
    // as plain JSON instead of routing output.
    const isDryRunPreview = isRecord(result) && result['dryRun'] === true;
    const rendered = isDownload && !isDryRunPreview
        ? await renderDownloadOutput(payload, result, {
              outFile,
              jsonMode: args.print === 'json',
              jsonExtra
          })
        : preparePrintedOutput({
              print: args.print,
              details: result,
              compact: entry.schema.format
                  ? () => entry.schema.format!({ endpoint: entry, payload, responseData: result, args })
                  : entry.schema.formatStrategy
                      ? () => applyFormatStrategy(entry.schema.formatStrategy!, result)
                      : undefined,
              jsonExtra
          });
    process.stdout.write(rendered.stdout + '\n');
}

/** Route a download endpoint's byte response to its local destination. */
async function renderDownloadOutput(
    payload: unknown,
    result: unknown,
    opts: { outFile?: string; jsonMode: boolean; jsonExtra?: JsonPrintExtra }
) {
    const kernelPath = typeof (payload as Record<string, unknown>)['path'] === 'string'
        ? String((payload as Record<string, unknown>)['path'])
        : undefined;
    const output = await writeDownloadedFile({
        download: result as DownloadResult,
        fileName: kernelPath ?? 'download.bin',
        kernelPath,
        outFile: opts.outFile,
        jsonMode: opts.jsonMode
    });
    return preparePrintedOutput({
        print: opts.jsonMode ? 'json' : 'compact',
        details: output.data,
        compact: output.compact,
        jsonExtra: opts.jsonExtra
    });
}

// ————— SubCommand builders —————

function buildEndpointSubCommand(entry: RegisteredEndpoint) {
    const payloadFields = Object.keys(entry.schema.payload.properties);
    // Skip collision check for multipart endpoints: their file fields are intentionally
    // named after what they upload and --file (load JSON payload) doesn't apply to them anyway.
    if (!entry.schema.multipart) {
        const skipFields = new Set(entry.schema.cli?.skipFields ?? []);
        const collision = payloadFields.filter(
            (f) => RESERVED_CLI_ARGS.has(f) && !skipFields.has(f)
        );
        if (collision.length > 0) {
            throw new Error(
                `Endpoint "${entry.id}" payload fields conflict with reserved CLI args: ${collision.join(', ')}`
            );
        }
    }
    return defineCommand({
        meta: { name: entry.id, description: entry.schema.summary },
        args: {
            workspace: {
                type: 'string',
                description: 'Workspace to use',
                alias: 'w'
            },
            'dry-run': {
                type: 'boolean',
                description: 'Preview request without sending',
                default: false
            },
            yes: {
                type: 'boolean',
                description: 'Confirm write operations',
                default: false,
                alias: 'y'
            },
            debug: {
                type: 'boolean',
                description: 'Show request debug info',
                default: false
            },
            print: {
                type: 'string',
                description: 'Print mode: compact | json',
                default: 'compact'
            },
            json: {
                type: 'string',
                description: 'Pass JSON payload inline',
                alias: 'j'
            },
            file: {
                type: 'string',
                description: 'Load JSON payload from file (- = stdin)',
                alias: 'f'
            },
            primary: {
                type: 'positional',
                description: entry.schema.cli?.primary
                    ? `Primary value for ${entry.schema.cli.primary}`
                    : 'Primary value',
                required: false
            },
            ...Object.fromEntries(
                Object.entries(entry.schema.payload.properties)
                    .filter(
                        ([field]) =>
                            !(entry.schema.cli?.skipFields ?? []).includes(
                                field
                            )
                    )
                    .map(([field, prop]) => [
                        field,
                        {
                            type: 'string',
                            description: prop.description ?? field
                        }
                    ])
            ),
            // CLI-only destination for download-shaped endpoints; never sent
            // to the kernel.
            ...(entry.schema.transport
                ? {
                      outFile: {
                          type: 'string',
                          description:
                              'Save output to this file (overwrite requires --yes); without it, binary content goes to a temp file'
                      }
                  }
                : {})
        },
        run: async ({ args }) => {
            const resolved = await resolveEndpointForExecution(entry.id);
            const target = resolved ?? { entry };
            await callEndpoint(
                target.entry,
                args as Record<string, unknown>,
                args.primary as string | undefined,
                target.source
            ).catch((e) => fatalError(toCliError(e)));
        }
    });
}

const listCommand = defineCommand({
    meta: { name: 'list', description: 'List all registered API endpoints.' },
    args: {
        group: {
            type: 'string',
            description: 'Filter by group (e.g. query, block)'
        },
        tag: {
            type: 'string',
            description: 'Filter by tag (action:read, domain:content, severity:high, ...)'
        }
    },
    run: ({ args }) => listEndpoints(args as Record<string, unknown>)
});

const describeCommand = defineCommand({
    meta: {
        name: 'describe',
        description: 'Show full EndpointSchema for an endpoint.'
    },
    args: {
        id: {
            type: 'positional',
            description: 'Endpoint id (e.g. query.sql)',
            required: true
        }
    },
    run: ({ args }) => describeEndpoint(args.id)
});

const rawCommand = defineCommand({
    meta: {
        name: 'raw',
        description: 'Call a config-allowed raw kernel API endpoint.',
        guideline: `Prefer a registered endpoint. Raw calls bypass schema guards, approval and response filtering.
For the allowlist and permission boundary: siyuan-cli skill read cli-usage/permission.md`
    },
    args: {
        workspace: {
            type: 'string',
            description: 'Workspace to use',
            alias: 'w'
        },
        config: {
            type: 'string',
            description: 'Config file path'
        },
        baseUrl: {
            type: 'string',
            description: 'Ad-hoc kernel base URL'
        },
        token: {
            type: 'string',
            description: 'Ad-hoc API token'
        },
        json: {
            type: 'string',
            description: 'Pass JSON payload inline',
            alias: 'j'
        },
        file: {
            type: 'string',
            description: 'Load JSON payload from file (- = stdin)',
            alias: 'f'
        },
        endpoint: {
            type: 'positional',
            description: 'Endpoint id or path (e.g. block.getDocInfo or /api/block/getDocInfo)',
            required: true
        }
    },
    run: async ({ args }) => {
        await callRawEndpoint(args as Record<string, unknown>).catch((e) =>
            fatalError(toCliError(e))
        );
    }
});

// ————— Grouped help renderer —————

export function renderGroupedApiHelp(version?: string): string {
    ensureEndpointDiscovery();
    const lines: string[] = [];
    const title = `Call SiYuan kernel API endpoints directly. (siyuan-cli api${version ? ` v${version}` : ''})`;
    lines.push(colors.gray(title));
    lines.push('');
    lines.push(`${colors.underline(colors.bold('USAGE'))} ${colors.cyan('siyuan-cli api [OPTIONS] <command>')}`);
    lines.push('');

    const all = registry.list();
    const builtins = all.filter((e) => !registry.isExtension(e.id));
    const extensions = all.filter((e) => registry.isExtension(e.id));

    function printGroup(name: string, items: { id: string; description: string }[]) {
        if (items.length === 0) return;
        lines.push(colors.underline(colors.bold(name)));
        lines.push('');
        const maxLen = Math.max(...items.map((i) => i.id.length), 0);
        for (const item of items) {
            lines.push(`  ${item.id.padEnd(maxLen + 2)}${colors.cyan(item.description)}`);
        }
        lines.push('');
    }

    printGroup('META', [
        { id: 'list', description: 'List all registered API endpoints.' },
        { id: 'describe', description: 'Show full EndpointSchema for an endpoint.' },
        { id: 'raw', description: 'Call a config-allowed raw kernel API endpoint.' }
    ]);
    const endpointDescription = (entry: RegisteredEndpoint) =>
        `${entry.schema.summary}${
            entry.schema.minKernelVersion
                ? ` (requires kernel >=${entry.schema.minKernelVersion})`
                : ''
        }`;
    printGroup('BUILT-IN', builtins.map((e) => ({ id: e.id, description: endpointDescription(e) })));
    printGroup('USER EXTENSIONS', extensions.map((e) => ({ id: e.id, description: endpointDescription(e) })));

    lines.push(`Use ${colors.cyan('siyuan-cli api <command> --help')} for more information about a command.`);

    return lines.join('\n');
}

// ————— Command export —————

export const apiCommand = defineCommand({
    meta: {
        name: 'api',
        description: 'Call SiYuan kernel API endpoints directly.'
    },
    subCommands: () => {
        ensureEndpointDiscovery();
        return {
            list: listCommand,
            describe: describeCommand,
            raw: rawCommand,
            ...Object.fromEntries(
                registry.list().map((entry) => [entry.id, buildEndpointSubCommand(entry)])
            )
        };
    }
});

export { ensureEndpointDiscovery };
