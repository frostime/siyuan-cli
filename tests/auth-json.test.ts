import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { execFileSync } from 'node:child_process';
import {
    getAuthToken,
    removeAuthToken,
    saveAuthToken
} from '../src/workspace/auth.js';
import { loadConfig, resolveWorkspace } from '../src/workspace/config.js';

function withTempConfigDir(fn: (dir: string, cfgPath: string) => void): void {
    const dir = mkdtempSync(join(tmpdir(), 'sy-auth-json-'));
    try {
        fn(dir, join(dir, 'config.yaml'));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

describe('auth.json credential store', () => {
    it('round-trips tokens and removes entries cleanly', () => {
        withTempConfigDir((_dir, cfgPath) => {
            assert.equal(getAuthToken('home', cfgPath), undefined);
            const authPath = saveAuthToken('home', 'secret-1', cfgPath);
            assert.equal(getAuthToken('home', cfgPath), 'secret-1');
            assert.equal(removeAuthToken('missing', cfgPath), false);
            assert.equal(removeAuthToken('home', cfgPath), true);
            assert.equal(getAuthToken('home', cfgPath), undefined);
            assert.deepEqual(JSON.parse(readFileSync(authPath, 'utf-8')), {});
        });
    });

    it('rejects malformed auth.json without leaking token content', () => {
        withTempConfigDir((dir, cfgPath) => {
            writeFileSync(join(dir, 'auth.json'), '{"home": "super-secret-leak"', 'utf-8');
            assert.throws(
                () => getAuthToken('home', cfgPath),
                (err: unknown) => {
                    const msg = err instanceof Error ? err.message : String(err);
                    assert.doesNotMatch(msg, /super-secret-leak/);
                    assert.match(msg, /parse JSON/i);
                    return true;
                }
            );
        });
    });

    it('enforces priority: flag > env > config.yaml token > auth.json', () => {
        withTempConfigDir((dir, cfgPath) => {
            writeFileSync(
                cfgPath,
                'schemaVersion: 2\ncurrent: home\nworkspaces:\n  home:\n    baseUrl: http://127.0.0.1:6806\n  cfg:\n    baseUrl: http://127.0.0.1:6806\n    token: from-config\n',
                'utf-8'
            );
            saveAuthToken('home', 'from-auth-json', cfgPath);
            saveAuthToken('cfg', 'from-auth-json', cfgPath);

            const prevEnv = process.env['SIYUAN_CLI_TOKEN'];
            delete process.env['SIYUAN_CLI_TOKEN'];
            try {
                const cfg = loadConfig(cfgPath);
                assert.equal(resolveWorkspace(cfg, { workspace: 'home' }).token, 'from-auth-json');
                assert.equal(resolveWorkspace(cfg, { workspace: 'cfg' }).token, 'from-config');

                process.env['SIYUAN_CLI_TOKEN'] = 'from-env';
                assert.equal(resolveWorkspace(cfg, { workspace: 'home' }).token, 'from-env');
                assert.equal(resolveWorkspace(cfg, { workspace: 'home', token: 'from-flag' }).token, 'from-flag');
            } finally {
                if (prevEnv === undefined) delete process.env['SIYUAN_CLI_TOKEN'];
                else process.env['SIYUAN_CLI_TOKEN'] = prevEnv;
            }
            void dir;
        });
    });

    it('workspace add/show/remove keep config.yaml free of literal tokens', () => {
        withTempConfigDir((dir, cfgPath) => {
            const env = { ...process.env, SIYUAN_CLI_CONFIG: dir };
            execFileSync(
                'node',
                ['bin/siyuan.mjs', 'workspace', 'add', 'demo', '--url', 'http://127.0.0.1:6806', '--token', 'tok-xyz', '--skip-verify'],
                { env, encoding: 'utf-8' }
            );
            const cfgYaml = readFileSync(cfgPath, 'utf-8');
            assert.doesNotMatch(cfgYaml, /tok-xyz/);
            const authJson = JSON.parse(readFileSync(join(dir, 'auth.json'), 'utf-8'));
            assert.equal(authJson.demo, 'tok-xyz');

            const shown = JSON.parse(
                execFileSync('node', ['bin/siyuan.mjs', 'workspace', 'show', 'demo'], { env, encoding: 'utf-8' })
            );
            assert.equal(shown.token, '[hidden]');
            assert.equal(shown.tokenLocation, 'auth.json');

            const revealed = JSON.parse(
                execFileSync('node', ['bin/siyuan.mjs', 'workspace', 'show', 'demo', '--reveal-token'], { env, encoding: 'utf-8' })
            );
            assert.equal(revealed.token, 'tok-xyz');

            execFileSync('node', ['bin/siyuan.mjs', 'workspace', 'remove', 'demo'], { env, encoding: 'utf-8' });
            const authAfter = JSON.parse(readFileSync(join(dir, 'auth.json'), 'utf-8'));
            assert.equal('demo' in authAfter, false);
        });
    });
});
