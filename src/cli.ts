import { defineCommand, runCommand, showUsage } from 'citty';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'pathe';
import { workspaceCommand } from './workspace/command.js';
import { currentCommand } from './workspace/current-command.js';
import { configCommand } from './workspace/config-command.js';
import { apiCommand, getEndpointHelpEntry, renderGroupedApiHelp } from './api/command.js';
import { toolCommand, getToolHelpText, renderGroupedToolHelp } from './tool/command.js';
import { skillCommand } from './skill/command.js';
import { checkInstalledSkillVersion, formatSkillHint } from './skill/runtime.js';
import { approvalCommand } from './approval/command.js';
import {
    extensionCommand,
    getPendingExtensionCount,
    renderExtensionHelp
} from './extension/command.js';
import { buildEndpointHelp, formatHelpGuideline } from './shared/argv.js';
import { CliError, fatalError, toCliError } from './shared/errors.js';
import { assertPrintModeSupported, readPrintRequest, setPrintRequest } from './shared/output.js';

const CLI_NAME = 'siyuan-cli';

// Keep workflow advice out of the descriptions citty reuses in parent listings.
declare module 'citty' {
    interface CommandMeta {
        guideline?: string;
    }
}

function getVersion(): string {
    try {
        const pkgPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
        return pkg.version ?? '0.0.0';
    } catch {
        return '0.0.0';
    }
}

const main = defineCommand({
    meta: {
        name: CLI_NAME,
        version: getVersion(),
        description: 'Agent-first CLI for SiYuan Note'
    },
    subCommands: {
        current: currentCommand,
        workspace: workspaceCommand,
        config: configCommand,
        api: apiCommand,
        tool: toolCommand,
        skill: skillCommand,
        approval: approvalCommand,
        extension: extensionCommand
    }
});

async function customShowUsage<T extends Record<string, unknown>>(
    cmd: any,
    parent?: any
): Promise<void> {
    const meta =
        typeof cmd.meta === 'function' ? await cmd.meta() : await cmd.meta;
    const parentMeta = parent
        ? typeof parent.meta === 'function'
            ? await parent.meta()
            : await parent.meta
        : undefined;

    // Detect bare `siyuan-cli api -h`
    if (meta?.name === 'api' && parentMeta?.name === CLI_NAME) {
        process.stdout.write(renderGroupedApiHelp(parentMeta?.version) + '\n');
        return;
    }

    // Detect bare `siyuan-cli tool -h`
    if (meta?.name === 'tool' && parentMeta?.name === CLI_NAME) {
        process.stdout.write(renderGroupedToolHelp(parentMeta?.version) + '\n');
        return;
    }

    // Detect bare `siyuan-cli extension -h`
    if (meta?.name === 'extension') {
        process.stdout.write(renderExtensionHelp(parentMeta?.version) + '\n');
        return;
    }

    // Detect `siyuan-cli api <endpoint-id> --help`
    if (parentMeta?.name === 'api' && meta?.name) {
        const entry = getEndpointHelpEntry(meta.name);
        if (entry) {
            process.stdout.write(buildEndpointHelp(entry) + '\n');
            return;
        }
    }

    // Detect `siyuan-cli tool <tool-id> --help`
    if (parentMeta?.name === 'tool' && meta?.name) {
        const help = getToolHelpText(meta.name);
        if (help) {
            process.stdout.write(help + '\n');
            return;
        }
    }

    await showUsage(cmd, parent);

    if (meta?.guideline?.trim()) {
        process.stdout.write(formatHelpGuideline(meta.guideline) + '\n');
    }

    if (!parent || meta?.name === 'skill' || parentMeta?.name === 'skill') {
        process.stdout.write(formatSkillHint());
    }

    // Append SKILL version warning if the installed skill is missing or outdated.
    if (!parent || meta?.name === CLI_NAME) {
        const mainMeta = await resolveValue(main.meta);
        const cliVersion = mainMeta?.version;
        if (cliVersion) {
            const warning = checkInstalledSkillVersion(cliVersion);
            if (warning) {
                process.stdout.write(`\n[CLI Warning] ${warning}\n`);
            }
        }
    }
}

function resolveValue<T>(input: T | Promise<T> | (() => T) | (() => Promise<T>)):
    Promise<T> {
    return typeof input === 'function'
        ? Promise.resolve((input as () => T | Promise<T>)())
        : Promise.resolve(input as T | Promise<T>);
}

async function resolveCommandForArgs(
    cmd: any,
    rawArgs: string[],
    parent?: any
): Promise<[any, any?]> {
    const subCommands = await resolveValue(cmd.subCommands);
    if (subCommands && Object.keys(subCommands).length > 0) {
        const subCommandArgIndex = rawArgs.findIndex((arg) => !arg.startsWith('-'));
        const subCommandName = rawArgs[subCommandArgIndex];
        if (subCommandName && subCommands[subCommandName]) {
            const subCommand = await resolveValue(subCommands[subCommandName]);
            if (subCommand) {
                return resolveCommandForArgs(
                    subCommand,
                    rawArgs.slice(subCommandArgIndex + 1),
                    cmd
                );
            }
        }
    }
    return [cmd, parent];
}

/** Longest leading command path in rawArgs that resolves to a real subcommand. */
async function resolveCommandPath(rawArgs: string[]): Promise<string[]> {
    try {
        const path: string[] = [];
        let cmd: any = main;
        for (const arg of rawArgs) {
            if (arg.startsWith('-')) continue;
            const subCommands = await resolveValue(cmd.subCommands);
            const next = subCommands?.[arg];
            if (!next) break;
            cmd = await resolveValue(next);
            path.push(arg);
        }
        return path;
    } catch {
        // A broken command definition (e.g. an invalid cached extension) must not
        // break error reporting itself; fall back to the root usage hint.
        return [];
    }
}

function getUnknownCommandHint(rawArgs: string[], error: unknown): string | undefined {
    if (!error || typeof error !== 'object' || (error as { code?: string }).code !== 'E_UNKNOWN_COMMAND') {
        return undefined;
    }
    const command = rawArgs.find((arg) => !arg.startsWith('-'));
    if (command !== 'api' && command !== 'tool') {
        return undefined;
    }
    const pending = getPendingExtensionCount(command);
    if (pending === 0) {
        return undefined;
    }
    const label = command === 'api' ? 'API' : 'tool';
    return `Found ${pending} uncached or stale ${label} extension(s). Run \`siyuan-cli extension cache\` and retry.`;
}

async function runCli(): Promise<void> {
    const rawArgs = process.argv.slice(2);

    try {
        // `--print` is invocation-scoped: citty only forwards options that follow
        // the leaf command name, so parse it here once for every command.
        setPrintRequest(readPrintRequest(rawArgs));

        if (rawArgs.includes('--help') || rawArgs.includes('-h')) {
            // Help is text; a JSON request here can only be a caller mistake.
            assertPrintModeSupported(
                `siyuan-cli ${[...(await resolveCommandPath(rawArgs)), '--help'].join(' ')}`
            );
            await customShowUsage(...(await resolveCommandForArgs(main, rawArgs)));
            return;
        }

        if (rawArgs.length === 1 && rawArgs[0] === '--version') {
            const meta =
                typeof main.meta === 'function' ? await main.meta() : await main.meta;
            if (!meta?.version) {
                throw new Error('No version specified');
            }
            process.stdout.write(meta.version + '\n');
            return;
        }

        await runCommand(main, { rawArgs });
    } catch (error) {
        // Failure keeps stdout empty: usage hints belong on stderr, and callers
        // parse stdout as the command result.
        const cliError = toCliError(error);
        const hint =
            getUnknownCommandHint(rawArgs, error) ??
            `Run \`siyuan-cli ${[...(await resolveCommandPath(rawArgs)), '--help'].join(' ')}\` for usage.`;
        fatalError(
            new CliError(
                cliError.code,
                cliError.errorType,
                cliError.message,
                cliError.hint ?? hint,
                cliError.details
            )
        );
    }
}

void runCli();
