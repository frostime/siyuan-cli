/**
 * Cross-platform config directory resolution.
 * Priority: $SIYUAN_CLI_CONFIG > XDG_CONFIG_HOME/siyuan-cli > ~/.config/siyuan-cli
 *
 * Project decision: use ~/.config/siyuan-cli uniformly across platforms,
 * including Windows. `%APPDATA%` is treated as a legacy migration source only.
 */
import { basename, extname, join } from 'pathe';
import { homedir } from 'node:os';

export function getConfigDir(): string {
    // Explicit override. If it points to a file, return its parent directory.
    const explicit = process.env['SIYUAN_CLI_CONFIG'];
    if (explicit) {
        if (
            basename(explicit) === 'config.yaml' ||
            extname(explicit) === '.yaml'
        ) {
            return explicit
                .slice(0, explicit.length - basename(explicit).length)
                .replace(/[\\/]$/, '');
        }
        return explicit;
    }

    // XDG (all platforms if explicitly set)
    if (process.env['XDG_CONFIG_HOME']) {
        return join(process.env['XDG_CONFIG_HOME'], 'siyuan-cli');
    }

    // Default ~/.config/siyuan-cli (all platforms)
    return join(homedir(), '.config', 'siyuan-cli');
}

export function getConfigPath(configDir?: string): string {
    const explicit = process.env['SIYUAN_CLI_CONFIG'];
    if (
        !configDir &&
        explicit &&
        (basename(explicit) === 'config.yaml' || extname(explicit) === '.yaml')
    ) {
        return explicit;
    }
    return join(configDir ?? getConfigDir(), 'config.yaml');
}

export function getAuthPath(configDir?: string): string {
    return join(configDir ?? getConfigDir(), 'auth.json');
}

export function getExtensionDir(configDir?: string): string {
    return join(configDir ?? getConfigDir(), 'extensions');
}

/**
 * Home of process-binding runtime state (pending probes + confirmed
 * bindings). Kept outside config.yaml: the catalog file stays a
 * human-edited catalog, while binding state is ephemeral CLI-owned data.
 */
export function getProcessBindingDir(configDir?: string): string {
    return join(configDir ?? getConfigDir(), 'process-binding');
}

/**
 * Ephemeral local storage for prepared `tool patch` edit plans and per-plan claim locks.
 */
export function getEditPlanDir(configDir?: string): string {
    if (configDir) {
        if (basename(configDir) === 'config.yaml' || extname(configDir) === '.yaml') {
            return join(
                configDir
                    .slice(0, configDir.length - basename(configDir).length)
                    .replace(/[\\/]$/, ''),
                'edit-plans'
            );
        }
        return join(configDir, 'edit-plans');
    }
    return join(getConfigDir(), 'edit-plans');
}
