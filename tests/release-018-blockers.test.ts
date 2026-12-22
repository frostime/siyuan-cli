import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { execFileSync, spawn } from 'node:child_process';
import { migrateV1PolicyToV2, resolveEffectivePolicy } from '../src/workspace/migrate.js';
import { PermissionEngine } from '../src/shared/permission.js';
import { loadConfig, convertRawV1ConfigToV2, resolveWorkspace, saveConfig } from '../src/workspace/config.js';
import { convertRawV1ProjectConfigToV2 } from '../src/workspace/project-config.js';
import { getAuthToken, saveAuthToken } from '../src/workspace/auth.js';
import { tool as listDocTreeTool } from '../src/tool/builtins/list-doc-tree.js';
import { tool as getAssetTool } from '../src/tool/builtins/get-asset.js';
import { schema as templateRenderSchema } from '../src/api/endpoints/template/render.js';
import { schema as querySqlSchema } from '../src/api/endpoints/query/sql.js';
import { EndpointRegistry } from '../src/api/registry.js';
import { executeEndpoint } from '../src/api/guard.js';

const dummyClient = { call: async () => [] } as any;

describe('Release 0.18.0 review blocker regressions', () => {
    it('Blocker 1: v1 [deny doc, allow all] keeps doc denied after migration (no reversal)', () => {
        const docId = '20240101000000-secret1';
        const { policy } = migrateV1PolicyToV2(
            {
                default: 'allow',
                rules: [
                    { root_id: docId, effect: 'deny' },
                    { effect: 'allow' }
                ]
            },
            undefined,
            'test',
            false
        );
        const engine = PermissionEngine.fromPolicy(
            resolveEffectivePolicy(policy, undefined, undefined),
            dummyClient
        );
        assert.equal(
            engine.evaluateDecision({ endpoint: 'block.getBlockKramdown', operation: 'read', path: `/${docId}.sy` }).effect,
            'deny'
        );
        assert.equal(
            engine.evaluateDecision({ endpoint: 'block.getBlockKramdown', operation: 'read', path: '/20240102000000-public1.sy' }).effect,
            'allow'
        );
    });

    it('Blocker 2: config migrate redacts literal tokens in dry-run and omits YAML from JSON output on real run', () => {
        const dir = mkdtempSync(join(tmpdir(), 'sy-mig-redact-'));
        try {
            const cfgPath = join(dir, 'config.yaml');
            const secret = 'super-secret-token-value-12345';
            writeFileSync(
                cfgPath,
                `schemaVersion: 1\ncurrent: home\nworkspaces:\n  home:\n    baseUrl: http://127.0.0.1:6806\n    token: ${secret}\n  envws:\n    baseUrl: http://127.0.0.1:6806\n    tokenSource:\n      type: env\n      value: MY_SIYUAN_TOKEN\n`,
                'utf-8'
            );
            const dryText = execFileSync('node', ['bin/siyuan.mjs', 'config', 'migrate', '--file', cfgPath, '--dry-run'], { encoding: 'utf-8' });
            assert.doesNotMatch(dryText, new RegExp(secret));
            assert.match(dryText, /<REDACTED>/);
            assert.match(dryText, /@env:MY_SIYUAN_TOKEN/);

            const dryJson = execFileSync('node', ['bin/siyuan.mjs', 'config', 'migrate', '--file', cfgPath, '--dry-run', '--print', 'json'], { encoding: 'utf-8' });
            assert.doesNotMatch(dryJson, new RegExp(secret));

            const realJson = execFileSync('node', ['bin/siyuan.mjs', 'config', 'migrate', '--file', cfgPath, '--print', 'json'], { encoding: 'utf-8' });
            assert.doesNotMatch(realJson, new RegExp(secret));
            assert.equal(existsSync(`${cfgPath}.v1.bak`), true);
            assert.match(readFileSync(cfgPath, 'utf-8'), new RegExp(secret));
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('Blocker 3: workspace add --force neither sends nor retains stale auth.json token', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'sy-force-auth-'));
        const seenAuthHeaders: Array<string | undefined> = [];
        const server = createServer((req, res) => {
            seenAuthHeaders.push(req.headers.authorization);
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ code: 0, msg: '', data: '3.9.0' }));
        });
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
        try {
            const port = (server.address() as { port: number }).port;
            const cfgPath = join(dir, 'config.yaml');
            writeFileSync(
                cfgPath,
                `schemaVersion: 2\ncurrent: ws\nworkspaces:\n  ws:\n    baseUrl: http://127.0.0.1:${port}\n`,
                'utf-8'
            );
            saveAuthToken('ws', 'old-secret-token', cfgPath);

            // Run async so the in-process mock HTTP server event loop stays responsive.
            await new Promise<void>((resolve, reject) => {
                const child = spawn(
                    'node',
                    ['bin/siyuan.mjs', 'workspace', 'add', 'ws', '--url', `http://127.0.0.1:${port}`, '--force'],
                    { env: { ...process.env, SIYUAN_CLI_CONFIG: dir } }
                );
                let stderr = '';
                child.stderr.on('data', (c) => (stderr += String(c)));
                child.on('error', reject);
                child.on('close', (code) => {
                    if (code === 0) resolve();
                    else reject(new Error(`exit ${code}: ${stderr}`));
                });
            });
            assert.ok(!seenAuthHeaders.some((h) => h?.includes('old-secret-token')));
            assert.equal(getAuthToken('ws', cfgPath), undefined);

            // Also verify explicit unset @env: does not fall back to auth.json
            saveAuthToken('ws', 'stale-token', cfgPath);
            writeFileSync(
                cfgPath,
                `schemaVersion: 2\ncurrent: ws\nworkspaces:\n  ws:\n    baseUrl: http://127.0.0.1:${port}\n    token: "@env:UNSET_TEST_VAR_XYZ"\n`,
                'utf-8'
            );
            delete process.env['UNSET_TEST_VAR_XYZ'];
            const cfg = loadConfig(cfgPath);
            assert.equal(resolveWorkspace(cfg, { workspace: 'ws' }).token, undefined);
        } finally {
            server.close();
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('Blocker 4: list-doc-tree filters denied child documents before building tree and counting stats', async () => {
        const nb = '20240101000000-nb12345';
        const allowedId = '20240101000000-allow11';
        const deniedId = '20240101000000-deny222';
        const engine = PermissionEngine.fromPolicy(
            resolveEffectivePolicy({ deny: { docs: [deniedId] } }, undefined, undefined),
            dummyClient
        );
        const result = await listDocTreeTool.run(
            {
                args: {},
                permission: engine,
                callEndpoint: async () => [
                    { id: allowedId, box: nb, path: `/${allowedId}.sy`, hpath: '/Public', content: 'Public' },
                    { id: deniedId, box: nb, path: `/${deniedId}.sy`, hpath: '/Secret', content: 'Secret Title' }
                ]
            } as any,
            { entry: nb, depth: -1 }
        );
        assert.doesNotMatch(result.content, /Secret Title/);
        assert.doesNotMatch(JSON.stringify(result.details), new RegExp(deniedId));
        assert.doesNotMatch((result.warnings ?? []).join('\n'), new RegExp(deniedId));
        assert.equal((result.details as any).stats.nodeCount, 1);
        assert.equal(result.meta?.filteredCount, 1);
        assert.ok(result.warnings?.some((w) => w.includes('CONTENT_FILTERED')));
    });

    it('Round-2: cross-layer v1 migration keeps workspace/project deny above defaults allow', () => {
        const nb = '20240101000000-nb12345';
        const doc = '20240101000000-doc1234';
        const { config } = convertRawV1ConfigToV2({
            schemaVersion: 1,
            current: 'local',
            defaults: {
                permission: {
                    default: 'allow',
                    rules: [{ endpoint: 'block.getBlockKramdown', effect: 'allow' }]
                }
            },
            workspaces: {
                local: {
                    baseUrl: 'http://127.0.0.1:6806',
                    permission: {
                        default: 'allow',
                        rules: [{ notebook: nb, effect: 'deny' }]
                    }
                }
            }
        });
        const proj = convertRawV1ProjectConfigToV2(
            {
                schemaVersion: 1,
                workspace: 'local',
                permission: {
                    default: 'allow',
                    rules: [{ root_id: doc, effect: 'deny' }]
                }
            },
            '/tmp/.siyuan-cli.yaml'
        );
        const engine = PermissionEngine.fromPolicy(
            resolveEffectivePolicy(config.defaults, config.workspaces['local'], proj.config.patch),
            dummyClient
        );
        // Workspace deny must beat defaults allow.
        assert.equal(engine.evaluateDecision({ endpoint: 'block.getBlockKramdown', operation: 'read', notebook: nb }).effect, 'deny');
        // Project deny must beat defaults allow.
        assert.equal(engine.evaluateDecision({ endpoint: 'block.getBlockKramdown', operation: 'read', path: `/${doc}.sy` }).effect, 'deny');
        // Non-restricted doc still hits defaults allow.
        assert.equal(engine.evaluateDecision({ endpoint: 'block.getBlockKramdown', operation: 'read', path: '/20240102000000-pub1111.sy' }).effect, 'allow');
    });

    it('Round-3: v1 default approval template preserves workspace confirm above defaults allow', () => {
        const { config } = convertRawV1ConfigToV2({
            schemaVersion: 1,
            current: 'local',
            defaults: {
                permission: {
                    default: 'allow',
                    rules: [{ endpoint: 'block.updateBlock', effect: 'allow' }]
                }
            },
            workspaces: {
                local: {
                    baseUrl: 'http://127.0.0.1:6806',
                    permission: {
                        default: 'allow',
                        rules: [
                            { action: 'write', effect: 'approval' },
                            { action: 'invoke', effect: 'approval' }
                        ]
                    }
                }
            }
        });
        const engine = PermissionEngine.fromPolicy(
            resolveEffectivePolicy(config.defaults, config.workspaces['local'], undefined),
            dummyClient
        );
        assert.equal(
            engine.evaluateDecision({ endpoint: 'block.updateBlock', operation: 'edit' }).effect,
            'confirm'
        );
        assert.equal(
            engine.evaluateDecision({ endpoint: 'block.getBlockKramdown', operation: 'read' }).effect,
            'allow'
        );
    });

    it('Round-2: config migrate redacts multiline YAML tokens and @cmd: secrets', () => {
        const dir = mkdtempSync(join(tmpdir(), 'sy-mig-multiline-'));
        try {
            const cfgPath = join(dir, 'config.yaml');
            writeFileSync(
                cfgPath,
                [
                    'schemaVersion: 1',
                    'current: multi',
                    'workspaces:',
                    '  multi:',
                    '    baseUrl: http://127.0.0.1:6806',
                    '    token: >',
                    '      multiline-secret-token-999',
                    '  cmdws:',
                    '    baseUrl: http://127.0.0.1:6806',
                    '    tokenSource:',
                    '      type: command',
                    '      value: \'curl -H "X-Key: cmd-secret-888" https://vault.local\''
                ].join('\n'),
                'utf-8'
            );
            const dryText = execFileSync('node', ['bin/siyuan.mjs', 'config', 'migrate', '--file', cfgPath, '--dry-run'], { encoding: 'utf-8' });
            assert.doesNotMatch(dryText, /multiline-secret-token-999/);
            assert.doesNotMatch(dryText, /cmd-secret-888/);
            assert.match(dryText, /@cmd:<REDACTED>/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('Round-2: get-asset does not fall back on unrelated KERNEL_ERROR or generic exit code 1', async () => {
        await assert.rejects(
            () =>
                getAssetTool.run(
                    {
                        args: {},
                        callEndpoint: async (ep: string) => {
                            if (ep === 'asset.resolveAssetPath') assert.fail('must not fall back on permission/auth error');
                            throw { errorType: 'KERNEL_ERROR', message: 'permission denied', details: { kernelCode: 403 } };
                        }
                    } as any,
                    { assetPath: 'assets/plain.png' }
                ),
            { errorType: 'KERNEL_ERROR', message: 'permission denied' }
        );
    });

    it('Major 5: saveConfig refuses to overwrite a v1 config file without backup', () => {
        const dir = mkdtempSync(join(tmpdir(), 'sy-save-v1-'));
        try {
            const cfgPath = join(dir, 'config.yaml');
            writeFileSync(cfgPath, 'schemaVersion: 1\ncurrent: dev\nworkspaces: {}\n', 'utf-8');
            const cfg = loadConfig(cfgPath);
            assert.throws(() => saveConfig(cfg, cfgPath), /CONFIG_MIGRATION_REQUIRED|backup/i);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('Major 6: template.render honors baseActions.add: confirm even with read-only payloadTargets', async () => {
        const reg = new EndpointRegistry();
        reg.register(templateRenderSchema);
        const client = { call: async () => [{ id: '20240101000000-doc1111', box: 'nb', path: '/doc.sy' }] } as any;
        const engine = PermissionEngine.fromPolicy(
            resolveEffectivePolicy({ baseActions: { add: 'confirm' } }, undefined, undefined),
            client
        );
        const preview = (await executeEndpoint({
            entry: reg.get('template.render')!,
            payload: { id: '20240101000000-doc1111', path: 'data/templates/a.md', preview: true },
            client,
            engine,
            config: { schemaVersion: 2, current: 'dev', workspaces: {} },
            dryRun: true
        })) as any;
        assert.equal(preview.wouldRequestApproval, true);
    });

    it('Major 7: get-asset reads plain global assets without calling system.getWorkspaceInfo', async () => {
        const called: string[] = [];
        const result = await getAssetTool.run(
            {
                args: { dryRun: true },
                callEndpoint: async (ep: string, payload: unknown) => {
                    called.push(ep);
                    if (ep === 'system.getWorkspaceInfo') assert.fail('must not call getWorkspaceInfo for plain global asset');
                    assert.equal(ep, 'file.getFile');
                    assert.deepEqual(payload, { path: 'data/assets/plain.png' });
                    return { dryRun: true };
                }
            } as any,
            { assetPath: 'assets/plain.png' }
        );
        assert.deepEqual(called, ['file.getFile']);
        assert.equal((result.details as any).kernelPath, 'data/assets/plain.png');
    });

    it('Major 8: query.sql normalizes SiYuan v3.8.0 null data to empty array', async () => {
        const reg = new EndpointRegistry();
        reg.register(querySqlSchema);
        const client = { call: async () => null } as any;
        const engine = PermissionEngine.fromPolicy(
            resolveEffectivePolicy(undefined, undefined, undefined),
            client
        );
        const result = await executeEndpoint({
            entry: reg.get('query.sql')!,
            payload: { stmt: 'SELECT 1 LIMIT 0' },
            client,
            engine,
            config: { schemaVersion: 2, current: 'dev', workspaces: {} }
        });
        assert.deepEqual(result, []);
    });
});
