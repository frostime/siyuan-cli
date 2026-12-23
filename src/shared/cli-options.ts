import type { ArgDef } from 'citty';
import { CliError, ExitCode } from './errors.js';

declare module 'citty' {
    interface CommandMeta {
        removedOptions?: Record<string, () => CliError>;
    }
}

type CliArgsDef = Record<string, ArgDef & { allowEmpty?: boolean }>;

interface Option {
    name: string;
    type: 'string' | 'boolean';
    allowEmpty?: boolean;
    valueHint?: string;
}

function kebabCase(name: string): string {
    return name.replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
        .replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

function optionNames(definitions: CliArgsDef): Map<string, Option> {
    const options = new Map<string, Option>();
    for (const [name, definition] of Object.entries(definitions)) {
        if (definition.type !== 'boolean' && definition.type !== 'string') continue;
        const { type, allowEmpty, valueHint } = definition;
        const option = { name, type, allowEmpty, valueHint };
        const kebab = kebabCase(name);
        const camel = kebab.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
        options.set(name, option);
        const aliases = Array.isArray(definition.alias) ? definition.alias : definition.alias ? [definition.alias] : [];
        for (const spelling of [kebab, camel, ...aliases]) {
            if (!options.has(spelling)) options.set(spelling, option);
        }
    }
    return options;
}

function unknownOption(command: string, flag: string): CliError {
    return new CliError(
        ExitCode.GENERAL,
        'UNKNOWN_OPTION',
        `Option \`${flag}\` is not supported by \`${command}\`.`,
        flag === '--workspace' || flag === '-w'
            ? `Put \`--workspace <name>\` on the API endpoint or workflow tool call that needs it. Run \`${command} --help\` for supported options.`
            : `Check the spelling or run \`${command} --help\` for supported options.`
    );
}

function missingValue(flag: string, option: Option): CliError {
    const value = `<${option.valueHint ?? 'value'}>`;
    return new CliError(
        ExitCode.GENERAL,
        'OPTION_VALUE_REQUIRED',
        `Missing value for \`${flag}\`.`,
        `Use \`--${option.name} ${value}\` or \`--${option.name}=${value}\`. Use the equals form for values that start with a dash.`
    );
}

function invalidBoolean(flag: string, option: Option): CliError {
    return new CliError(
        ExitCode.GENERAL,
        'OPTION_VALUE_INVALID',
        `Invalid value for boolean option \`${flag}\`.`,
        `Use \`--${option.name}\` to enable or \`--${option.name}=false\` to disable.`
    );
}

/** Check tokens before citty can discard them. Pass canonical spellings to its value parser. */
export function validateCommandOptions(
    command: string,
    args: string[],
    definitions: CliArgsDef,
    removed: Record<string, () => CliError> = {}
): string[] {
    const options = optionNames(definitions);
    const validated: string[] = [];
    const booleans = new Map<string, number>();
    for (let index = 0; index < args.length; index++) {
        const arg = args[index]!;
        if (arg === '--') return validated.concat(args.slice(index));
        if (!arg.startsWith('-') || arg === '-') {
            validated.push(arg);
            continue;
        }
        // Already handled at invocation scope. Keep it visible to preceding options as a delimiter.
        if (arg.startsWith('--print=')) continue;

        const long = arg.startsWith('--');
        const prefix = long ? '--' : '-';
        const equals = arg.indexOf('=');
        const bare = arg.slice(prefix.length, equals < 0 ? undefined : equals);
        const negated = long && bare.startsWith('no-') && !options.has(bare);
        const names = long ? [negated ? bare.slice(3) : bare] : [...bare];
        if (names.length === 0) throw unknownOption(command, prefix);

        for (const [offset, name] of names.entries()) {
            const flag = negated ? `--no-${name}` : `${prefix}${name}`;
            if (Object.hasOwn(removed, name)) throw removed[name]!();
            const option = options.get(name);
            if (!option || (negated && option.type !== 'boolean')) throw unknownOption(command, flag);

            const last = offset === names.length - 1;
            const inline = last && equals >= 0 ? arg.slice(equals + 1) : undefined;
            const next = args[index + 1];
            if (option.type === 'boolean') {
                if (last && !negated && inline === undefined && next === '') {
                    throw invalidBoolean(flag, option);
                }
                if (inline !== undefined && (negated || !['true', 'false'].includes(inline))) {
                    throw invalidBoolean(flag, option);
                }
                const separate = last && !negated && inline === undefined && (next === 'true' || next === 'false');
                if (separate) index++;
                const value = negated ? 'false' : inline ?? (separate ? next : 'true');
                const token = `--${option.name}=${value}`;
                // citty would accumulate repeated booleans into a truthy array, even if the last is false.
                const earlier = booleans.get(option.name);
                if (earlier === undefined) {
                    booleans.set(option.name, validated.length);
                    validated.push(token);
                } else {
                    validated[earlier] = token;
                }
            } else {
                const separate = inline === undefined && next !== undefined && (!next.startsWith('-') || next === '-');
                const value = inline ?? (separate ? next : undefined);
                if (!last || value === undefined || (value === '' && !option.allowEmpty)) {
                    throw missingValue(flag, option);
                }
                if (separate) index++;
                // citty treats an empty equals value as absent and may consume the following token.
                if (value === '') validated.push(`--${option.name}`, value);
                else validated.push(`--${option.name}=${value}`);
            }
        }
    }
    return validated;
}
