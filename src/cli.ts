import { defineCommand, runCommand, showUsage, type CommandDef } from 'citty';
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
import { validateCommandOptions } from './shared/cli-options.js';
import { CliError, ExitCode, fatalError, toCliError } from './shared/errors.js';
import { assertPrintModeSupported, readPrintRequest, setPrintRequest } from './shared/output.js';

const CLI_NAME = 'siyuan-cli';
type CliCommand = CommandDef<any>;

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

async function customShowUsage(
    cmd: CliCommand,
    parent?: CliCommand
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

function isHelp(arg?: string): boolean {
    return arg === '--help' || arg === '-h';
}

/** Follow the command path without skipping options the command has not accepted. */
async function selectCommand(args: string[], path: string[]) {
    let cmd: CliCommand = main;
    let parent: CliCommand | undefined;
    let index = 0;
    while (true) {
        const subCommands = await resolveValue(cmd.subCommands);
        if (!subCommands || Object.keys(subCommands).length === 0) {
            return { cmd, parent, args: args.slice(index), group: false };
        }
        while (isHelp(args[index]) || args[index]?.startsWith('--print=')) index++;
        const name = args[index];
        if (!name || !Object.hasOwn(subCommands, name)) {
            return { cmd, parent, args: args.slice(index), group: true };
        }
        parent = cmd;
        cmd = await resolveValue(subCommands[name]!);
        path.push(name);
        index++;
    }
}

function unresolvedCommand(path: string[], next?: string): CliError {
    const command = [CLI_NAME, ...path].join(' ');
    if (next === '--') {
        return new CliError(
            ExitCode.GENERAL,
            'OPTION_MISPLACED',
            `The \`--\` separator cannot appear before a subcommand of \`${command}\`.`,
            'Omit `--` before the command name. Use it after the complete command path and its options to pass literal positional values.'
        );
    }
    if (next?.startsWith('-')) {
        const name = next.split('=', 1)[0];
        return new CliError(
            ExitCode.GENERAL,
            'OPTION_MISPLACED',
            `Option \`${name}\` cannot appear before a subcommand of \`${command}\`.`,
            `Place options after the specific command that accepts them. Run \`${command} --help\` to see its subcommands.`
        );
    }
    const group = path[0];
    let hint: string | undefined;
    if (next && (group === 'api' || group === 'tool')) {
        const pending = getPendingExtensionCount(group);
        if (pending > 0) {
            const label = group === 'api' ? 'API' : 'tool';
            hint = `Found ${pending} uncached or stale ${label} extension(s). Run \`siyuan-cli extension cache\` and retry.`;
        }
    }
    return new CliError(ExitCode.GENERAL, 'ERROR', next ? `Unknown command \`${next}\`` : 'No command specified.', hint);
}

async function runCli(): Promise<void> {
    const rawArgs = process.argv.slice(2);
    const path: string[] = [];

    try {
        const { request, args } = readPrintRequest(rawArgs);
        setPrintRequest(request);

        if (rawArgs.length === 1 && rawArgs[0] === '--version') {
            const meta =
                typeof main.meta === 'function' ? await main.meta() : await main.meta;
            if (!meta?.version) {
                throw new Error('No version specified');
            }
            process.stdout.write(meta.version + '\n');
            return;
        }

        const selected = await selectCommand(args, path);
        const command = [CLI_NAME, ...path].join(' ');
        const separator = args.indexOf('--');
        if ((separator < 0 ? args : args.slice(0, separator)).some(isHelp)) {
            assertPrintModeSupported(`${command} --help`);
            await customShowUsage(selected.cmd, selected.parent);
            return;
        }
        if (selected.group) throw unresolvedCommand(path, selected.args[0]);

        const definitions = await resolveValue(selected.cmd.args ?? {});
        const meta = await resolveValue(selected.cmd.meta);
        const validatedArgs = validateCommandOptions(command, selected.args, definitions, meta?.removedOptions);
        await runCommand(selected.cmd, { rawArgs: validatedArgs });
    } catch (error) {
        // Failure keeps stdout empty: usage hints belong on stderr, and callers
        // parse stdout as the command result.
        const cliError = toCliError(error);
        const hint = `Run \`${[CLI_NAME, ...path, '--help'].join(' ')}\` for usage.`;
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
