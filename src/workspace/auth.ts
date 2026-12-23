/**
 * Optional sibling credential store (`auth.json`) next to global `config.yaml`.
 * Format: { "<workspaceName>": "<token>" }
 *
 * Keeping literal tokens in auth.json lets config.yaml stay safe to share,
 * version-control (dotfiles), or let Agents edit without exposing secrets.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'pathe';
import { CliError, ExitCode } from '../shared/errors.js';
import { getConfigPath } from './paths.js';

export const AUTH_FILENAME = 'auth.json';

export function resolveAuthPath(configPath?: string): string {
    return join(dirname(configPath ?? getConfigPath()), AUTH_FILENAME);
}

export function loadAuthMap(configPath?: string): Record<string, string> {
    const authPath = resolveAuthPath(configPath);
    if (!existsSync(authPath)) return {};

    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(authPath, 'utf-8'));
    } catch {
        throw new CliError(
            ExitCode.CONFIG,
            'AUTH_FILE_PARSE_ERROR',
            `Failed to parse JSON in ${authPath}.`,
            'Fix the JSON syntax in auth.json (expected { "<workspace>": "<token>" }).'
        );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new CliError(
            ExitCode.CONFIG,
            'AUTH_FILE_PARSE_ERROR',
            `Invalid ${authPath}: expected a JSON object mapping workspace names to token strings.`
        );
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v !== 'string') {
            throw new CliError(
                ExitCode.CONFIG,
                'AUTH_FILE_PARSE_ERROR',
                `Invalid entry "${k}" in ${authPath}: token value must be a string.`
            );
        }
        out[k] = v;
    }
    return out;
}

export function getAuthToken(workspaceName: string, configPath?: string): string | undefined {
    const map = loadAuthMap(configPath);
    const val = map[workspaceName];
    return val ? val : undefined;
}

function writeAuthMap(map: Record<string, string>, authPath: string): void {
    mkdirSync(dirname(authPath), { recursive: true });
    writeFileSync(authPath, JSON.stringify(map, null, 2) + '\n', 'utf-8');
    try {
        chmodSync(authPath, 0o600);
    } catch {
        // Windows — silently ignore
    }
}

export function saveAuthToken(workspaceName: string, token: string, configPath?: string): string {
    const authPath = resolveAuthPath(configPath);
    const map = loadAuthMap(configPath);
    map[workspaceName] = token;
    writeAuthMap(map, authPath);
    return authPath;
}

export function removeAuthToken(workspaceName: string, configPath?: string): boolean {
    const authPath = resolveAuthPath(configPath);
    if (!existsSync(authPath)) return false;
    const map = loadAuthMap(configPath);
    if (!(workspaceName in map)) return false;
    delete map[workspaceName];
    writeAuthMap(map, authPath);
    return true;
}
