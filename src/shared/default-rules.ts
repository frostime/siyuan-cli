/**
 * Built-in default special rules (Config Schema v2).
 *
 * A small, transparent, centralized set of high-impact / sensitive endpoints
 * that do not fit neatly into content `read | add | edit | delete` baseActions.
 * Users can inspect every active entry via `siyuan-cli config explain` and
 * override any single rule via `overrides` in config.yaml or .siyuan-cli.yaml.
 *
 * Any addition to this list must be called out in CHANGELOG.
 */
import type { OverrideWhen, PolicyEffect } from './schema.js';

export interface BuiltinDefaultRule {
    id: string;
    when: OverrideWhen;
    effect: PolicyEffect;
    reason: string;
}

export const BUILTIN_DEFAULT_RULES: readonly BuiltinDefaultRule[] = [
    {
        id: 'default:system-exit',
        when: { endpoint: 'system.exit' },
        effect: 'deny',
        reason: 'Shuts down the SiYuan kernel process.'
    },
    {
        id: 'default:system-logout',
        when: { endpoint: 'system.logoutAuth' },
        effect: 'confirm',
        reason: 'Logs out the current SiYuan authentication session.'
    },
    {
        id: 'default:system-get-conf',
        when: { endpoint: 'system.getConf' },
        effect: 'confirm',
        reason: 'Returns system configuration which may contain tokens and sync secrets.'
    },
    {
        id: 'default:network-proxy',
        when: { endpoint: 'network.forwardProxy' },
        effect: 'confirm',
        reason: 'Performs outbound HTTP requests through the SiYuan kernel proxy.'
    },
    {
        id: 'default:close-notebook',
        when: { endpoint: 'notebook.closeNotebook' },
        effect: 'confirm',
        reason: 'Closes an active notebook.'
    },
    {
        id: 'default:flush-tx',
        when: { endpoint: 'sqlite.flushTransaction' },
        effect: 'confirm',
        reason: 'Forces a high-load SQLite transaction flush.'
    },
    {
        id: 'default:transfer-block-ref',
        when: { endpoint: 'block.transferBlockRef' },
        effect: 'confirm',
        reason: 'Transfers block refs and calls util.ReloadUI() by default (SiYuan v3.9.0 kernel/api/block.go).'
    },
    {
        id: 'default:sql-non-readonly',
        when: { endpoint: 'query.sql', sqlWrite: true },
        effect: 'deny',
        reason: 'Non-readonly SQL can mutate or corrupt the index database; readonly SQL is allowed.'
    }
] as const;
