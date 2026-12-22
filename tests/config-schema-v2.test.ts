import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { execFileSync } from 'node:child_process';
import {
    validatePolicyConfigRaw,
    type PolicyConfig
} from '../src/shared/schema.js';
import { BUILTIN_DEFAULT_RULES } from '../src/shared/default-rules.js';
import {
    PermissionEngine,
    extractNotebookFromWorkspacePath,
    normalizeWorkspacePath
} from '../src/shared/permission.js';
import {
    convertRawV1ConfigToV2,
    loadConfig
} from '../src/workspace/config.js';
import {
    convertRawV1ProjectConfigToV2,
    loadProjectConfig
} from '../src/workspace/project-config.js';
import { resolveEffectivePolicy } from '../src/workspace/migrate.js';
import { tool as updateBlockTool } from '../src/tool/builtins/update-block.js';
import { tool as insertAssetTool } from '../src/tool/builtins/insert-asset.js';
import { tool as bruteEditTool } from '../src/tool/builtins/brute-edit.js';
import { tool as checkpointDocTool } from '../src/tool/builtins/checkpoint-doc.js';

const mockClient = {
    calls: [] as Array<{ endpoint: string; payload: unknown }>,
    async call<T>(endpoint: string, payload: unknown): Promise<T> {
        this.calls.push({ endpoint, payload });
        return [] as unknown as T;
    }
};

describe('Config Schema v2 validation', () => {
    it('rejects unknown fields, invalid enums, and wrong types', () => {
        assert.ok(validatePolicyConfigRaw({ url: 'http://x' }, 'ws').some((e) => e.includes('unknown field "url"')));
        assert.ok(validatePolicyConfigRaw({ baseActions: { delete: 'block' } }, 'defaults').some((e) => e.includes('allow, confirm, deny')));
        assert.ok(validatePolicyConfigRaw({ approval: { mode: 'popup' } }, 'defaults').some((e) => e.includes('broker, exit, off')));
        assert.ok(validatePolicyConfigRaw({ allowRawApi: 'foo.bar' }, 'ws').some((e) => e.includes('array of strings')));
        assert.ok(validatePolicyConfigRaw({ overrides: [{ when: { operation: 'wipe' }, effect: 'deny' }] }, 'ws').some((e) => e.includes('read, add, edit, delete')));
        assert.ok(validatePolicyConfigRaw({ overrides: [{ when: { badKey: 'x' }, effect: 'deny' }] }, 'ws').some((e) => e.includes('unknown field "badKey"')));
    });

    it('accepts a valid v2 policy object', () => {
        const policy: PolicyConfig = {
            baseActions: { read: 'allow', add: 'allow', edit: 'allow', delete: 'confirm' },
            readonly: { notebooks: ['20240101000000-abcdefg'], docs: [], paths: ['data/assets/**'] },
            deny: { notebooks: [], docs: ['20240102000000-abcdefg'], paths: ['conf/**'], endpoints: ['system.exit'] },
            allowRawApi: ['lute.copyStdMarkdown'],
            approval: { mode: 'broker', allowBypass: true, timeout: 60 },
            overrides: [{ when: { endpoint: 'system.getConf' }, effect: 'allow', note: 'trusted' }]
        };
        assert.deepEqual(validatePolicyConfigRaw(policy, 'defaults'), []);
    });

    it('rejects unknown workspace keys in v2 config.yaml (e.g. url typo)', () => {
        const dir = mkdtempSync(join(tmpdir(), 'sy-v2-cfg-'));
        try {
            const cfgPath = join(dir, 'config.yaml');
            writeFileSync(
                cfgPath,
                'schemaVersion: 2\ncurrent: dev\nworkspaces:\n  dev:\n    url: http://127.0.0.1:6806\n',
                'utf-8'
            );
            assert.throws(() => loadConfig(cfgPath), /unknown field "url"/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('v2 permission ladder & builtin-default', () => {
    it('follows baseActions < builtin-default < readonly < deny < overrides', () => {
        const policy = resolveEffectivePolicy(
            { baseActions: { read: 'allow', add: 'allow', edit: 'allow', delete: 'allow' } },
            {
                readonly: { notebooks: ['20240101000000-aaaaaaa'] },
                deny: {
                    docs: ['20240102000000-bbbbbbb'],
                    notebooks: ['20240103000000-ccccccc']
                },
                overrides: [
                    { when: { endpoint: 'system.getConf' }, effect: 'allow' }
                ]
            },
            undefined
        );
        const engine = PermissionEngine.fromPolicy(policy, mockClient as any);

        // builtin-default beats baseActions (even when baseActions.delete=allow)
        assert.equal(engine.evaluateDecision({ endpoint: 'system.exit' }).effect, 'deny');
        assert.equal(engine.evaluateDecision({ endpoint: 'system.exit' }).source, 'builtin-default');
        assert.equal(engine.evaluateDecision({ endpoint: 'block.transferBlockRef', operation: 'edit' }).effect, 'confirm');
        assert.equal(engine.evaluateDecision({ endpoint: 'query.sql', operation: 'edit', sqlWrite: true }).effect, 'deny');
        assert.equal(engine.evaluateDecision({ endpoint: 'query.sql', operation: 'read', sqlWrite: false }).effect, 'allow');

        // Harmless system reads & history.createDocHistory stay allowed
        assert.equal(engine.evaluateDecision({ endpoint: 'system.currentTime', operation: 'read' }).effect, 'allow');
        assert.equal(engine.evaluateDecision({ endpoint: 'history.createDocHistory', operation: 'add' }).effect, 'allow');
        assert.equal(engine.evaluateDecision({ endpoint: 'notification.pushMsg', operation: 'add' }).effect, 'allow');

        // readonly beats baseActions
        assert.equal(engine.evaluateDecision({ endpoint: 'block.appendBlock', operation: 'add', notebook: '20240101000000-aaaaaaa' }).effect, 'deny');
        assert.equal(engine.evaluateDecision({ endpoint: 'block.getBlockKramdown', operation: 'read', notebook: '20240101000000-aaaaaaa' }).effect, 'allow');

        // deny beats readonly & builtin-default
        assert.equal(engine.evaluateDecision({ endpoint: 'block.transferBlockRef', operation: 'edit', notebook: '20240103000000-ccccccc' }).effect, 'deny');
        assert.equal(engine.evaluateDecision({ endpoint: 'block.getBlockKramdown', operation: 'read', path: '/20240102000000-bbbbbbb.sy' }).effect, 'deny');
        assert.equal(engine.evaluateDecision({ endpoint: 'block.getBlockKramdown', operation: 'read', path: '/20240102000000-bbbbbbb/20240109000000-child11.sy' }).effect, 'deny');

        // overrides beat builtin-default
        assert.equal(engine.evaluateDecision({ endpoint: 'system.getConf', operation: 'read' }).effect, 'allow');
        assert.equal(engine.evaluateDecision({ endpoint: 'system.getConf', operation: 'read' }).source, 'overrides');
    });

    it('contains exactly the 8 agreed builtin-default rules', () => {
        const ids = BUILTIN_DEFAULT_RULES.map((r) => r.id);
        assert.deepEqual(ids, [
            'default:system-exit',
            'default:system-logout',
            'default:system-get-conf',
            'default:network-proxy',
            'default:close-notebook',
            'default:flush-tx',
            'default:transfer-block-ref',
            'default:sql-non-readonly'
        ]);
    });

    it('tracks relaxations when project.patch widens global policy', () => {
        const policy = resolveEffectivePolicy(
            { baseActions: { delete: 'deny' }, approval: { allowBypass: false } },
            undefined,
            {
                baseActions: { delete: 'allow' },
                approval: { allowBypass: true },
                overrides: [{ when: { endpoint: 'system.exit' }, effect: 'allow' }]
            }
        );
        assert.equal(policy.baseActions.delete, 'allow');
        assert.equal(policy.approval.allowBypass, true);
        assert.ok(policy.relaxed.some((r) => r.includes('baseActions.delete')));
        assert.ok(policy.relaxed.some((r) => r.includes('approval.allowBypass')));
        assert.ok(policy.relaxed.some((r) => r.includes('overrides: allow')));
    });

    it('short-circuits SQL id resolution when no resource rules exist', async () => {
        const counterClient = {
            calls: 0,
            async call<T>(): Promise<T> {
                this.calls++;
                return [] as unknown as T;
            }
        };
        const policy = resolveEffectivePolicy(undefined, undefined, undefined);
        const engine = PermissionEngine.fromPolicy(policy, counterClient as any);
        assert.equal(engine.needsResourceResolution(), false);
        const effect = await engine.checkContentRef(
            { kind: 'id', value: '20240101000000-abcdefg', access: 'write' },
            { endpoint: 'block.deleteBlock' },
            'write',
            'delete'
        );
        assert.equal(effect, 'approval');
        assert.equal(counterClient.calls, 0);
    });
});

describe('workspace-path support', () => {
    it('normalizes paths and extracts notebook IDs under data/<notebookId>/', () => {
        assert.equal(normalizeWorkspacePath('./data\\assets\\foo.png'), 'data/assets/foo.png');
        assert.equal(extractNotebookFromWorkspacePath('/data/20240101000000-abcdefg/doc.sy'), '20240101000000-abcdefg');
        assert.equal(extractNotebookFromWorkspacePath('conf/conf.json'), undefined);
    });

    it('enforces deny.paths, readonly.paths, and notebook isolation for file endpoints', async () => {
        const policy = resolveEffectivePolicy(
            undefined,
            {
                deny: {
                    notebooks: ['20240101000000-secret1'],
                    paths: ['conf/**']
                },
                readonly: {
                    paths: ['data/assets/**']
                }
            },
            undefined
        );
        const engine = PermissionEngine.fromPolicy(policy, mockClient as any);

        await assert.rejects(
            () => engine.checkContentRef({ kind: 'workspace-path', value: 'conf/conf.json', access: 'read' }, { endpoint: 'file.getFile' }, 'read', 'read'),
            /CONTENT_DENIED|deny\.paths/
        );
        await assert.rejects(
            () => engine.checkContentRef({ kind: 'workspace-path', value: 'data/20240101000000-secret1/foo.sy', access: 'read' }, { endpoint: 'file.getFile' }, 'read', 'read'),
            /notebook/
        );
        await assert.rejects(
            () => engine.checkContentRef({ kind: 'workspace-path', value: 'data/assets/pic.png', access: 'write' }, { endpoint: 'file.putFile' }, 'write', 'edit'),
            /matches readonly/
        );
        assert.equal(
            await engine.checkContentRef({ kind: 'workspace-path', value: 'data/assets/pic.png', access: 'read' }, { endpoint: 'file.getFile' }, 'read', 'read'),
            'allow'
        );
    });
});

describe('v1 -> v2 migration', () => {
    it('folds tokenSource, rawApi, allowYes, root_id+subtree pair when safe, and reverses mixed overrides without injecting builtin-default', () => {
        const v1PureDeny = {
            schemaVersion: 1,
            current: 'dev',
            workspaces: {
                dev: {
                    baseUrl: 'http://127.0.0.1:6806',
                    tokenSource: { type: 'env', value: 'SIYUAN_TOKEN' },
                    behavior: {
                        allowYes: false,
                        rawApi: { enabled: false, allow: ['block.getDocInfo'] }
                    },
                    permission: {
                        default: 'allow',
                        rules: [
                            { root_id: '20240101000000-abcdefg', effect: 'deny' },
                            { path: '**/20240101000000-abcdefg/**', effect: 'deny' }
                        ]
                    }
                }
            }
        };
        const { config, report } = convertRawV1ConfigToV2(v1PureDeny);
        assert.equal(config.schemaVersion, 2);
        const ws = config.workspaces['dev']!;
        assert.equal(ws.token, '@env:SIYUAN_TOKEN');
        assert.equal(ws.approval?.allowBypass, false);
        assert.deepEqual(ws.allowRawApi, []);
        assert.deepEqual(ws.deny?.docs, ['20240101000000-abcdefg']);
        assert.ok(report.some((r) => r.kind === 'folded'));

        const v1Mixed = {
            schemaVersion: 1,
            current: 'dev',
            workspaces: {
                dev: {
                    baseUrl: 'http://127.0.0.1:6806',
                    permission: {
                        default: 'allow',
                        rules: [
                            { root_id: '20240101000000-abcdefg', effect: 'deny' },
                            { tool: 'daily-helper', notebook: '20240102000000-nb12345', effect: 'approval' }
                        ]
                    }
                }
            }
        };
        const mixedRes = convertRawV1ConfigToV2(v1Mixed);
        const mws = mixedRes.config.workspaces['dev']!;
        assert.equal(mws.overrides?.length, 2);
        // Reversed so v2 last-match-wins equals v1 first-match-wins (doc deny beats later approval).
        assert.equal(mws.overrides?.[0]?.effect, 'confirm');
        assert.equal(mws.overrides?.[1]?.effect, 'deny');
        assert.equal(mws.overrides?.[1]?.when.doc, '20240101000000-abcdefg');
        assert.ok(!mws.overrides?.some((ov) => ov.when.endpoint === 'system.exit'));
        assert.ok(mixedRes.report.some((r) => r.kind === 'kept-as-override'));
    });

    it('emits semantic-note for v1 empty project permission', () => {
        const { report } = convertRawV1ProjectConfigToV2(
            { schemaVersion: 1, workspace: 'dev', permission: { default: 'allow', rules: [] } },
            '/tmp/.siyuan-cli.yaml'
        );
        assert.ok(report.some((r) => r.kind === 'semantic-note' && r.message.includes('did NOT clear global rules')));
    });

    it('config migrate creates .v1.bak and writes valid v2 YAML', () => {
        const dir = mkdtempSync(join(tmpdir(), 'sy-v2-mig-'));
        try {
            const cfgPath = join(dir, 'config.yaml');
            writeFileSync(
                cfgPath,
                [
                    'schemaVersion: 1',
                    'current: dev',
                    'workspaces:',
                    '  dev:',
                    '    baseUrl: http://127.0.0.1:6806',
                    '    permission:',
                    '      default: allow',
                    '      rules:',
                    '        - action: write',
                    '          effect: approval',
                    '        - action: invoke',
                    '          effect: approval'
                ].join('\n'),
                'utf-8'
            );
            execFileSync('node', ['bin/siyuan.mjs', 'config', 'migrate', '--file', cfgPath], {
                encoding: 'utf-8'
            });
            assert.equal(existsSync(`${cfgPath}.v1.bak`), true);
            const migrated = readFileSync(cfgPath, 'utf-8');
            assert.match(migrated, /schemaVersion: 2/);
            assert.doesNotMatch(migrated, /default:system-exit/);
            const reloaded = loadConfig(cfgPath);
            assert.equal(reloaded.schemaVersion, 2);
            assert.equal(reloaded.workspaces['dev']?.baseActions?.delete, 'confirm');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('tool v2 operation metadata & update-block guard hygiene', () => {
    it('sets explicit operation on write builtin tools', () => {
        assert.equal(updateBlockTool.operation, 'edit');
        assert.equal(bruteEditTool.operation, 'edit');
        assert.equal(insertAssetTool.operation, 'add');
        assert.equal(checkpointDocTool.operation, 'add');
    });

    it('update-block uses controlled attr endpoints instead of callEndpointRaw', async () => {
        const source = readFileSync('src/tool/builtins/update-block.ts', 'utf-8');
        assert.doesNotMatch(source, /callEndpointRaw/);
        assert.match(source, /attr\.batchGetBlockAttrs/);
        assert.match(source, /attr\.batchSetBlockAttrs/);
    });
});
