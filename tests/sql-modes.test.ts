import test from 'node:test';
import assert from 'node:assert/strict';
import { schema } from '../src/api/endpoints/query/sql.ts';
import { EndpointRegistry } from '../src/api/registry.ts';
import { executeEndpoint } from '../src/api/guard.ts';
import { parsePayload } from '../src/shared/argv.ts';
import { PermissionEngine } from '../src/shared/permission.ts';
import type { PermissionRule } from '../src/shared/schema.ts';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';

function fixture(rules: PermissionRule[] = [], defaultEffect: 'allow' | 'deny' = 'allow') {
    const registry = new EndpointRegistry();
    registry.register(schema);
    const calls: unknown[] = [];
    const client = { call: async (_endpoint: string, payload: unknown) => {
        calls.push(payload);
        return [];
    } } as any;
    return {
        calls,
        options: { entry: registry.get('query.sql')!, client, engine: new PermissionEngine(rules, defaultEffect, client), config: { schemaVersion: 1, workspaces: {} } as any }
    };
}

test('query.sql defaults to readonly for CLI parsing and internal guarded calls', async () => {
    assert.equal(parsePayload({ schema, args: { stmt: 'SELECT 1 LIMIT 1' } }).mode, 'readonly');
    const { calls, options } = fixture([{ action: 'write', effect: 'deny' }]);
    await executeEndpoint({ ...options, payload: { stmt: 'SELECT 1 LIMIT 1' } });
    assert.deepEqual(calls, [{ stmt: 'SELECT 1 LIMIT 1', mode: 'readonly' }]);
});

test('native single and multiple modes are forwarded but use write permission and dry-run', async () => {
    for (const mode of ['', 'multiple']) {
        const payload = { stmt: 'SELECT 1 LIMIT 1', mode };
        assert.deepEqual(parsePayload({ schema, args: { json: JSON.stringify(payload) } }), payload);
        const denied = fixture([{ action: 'write', effect: 'deny' }]);
        await assert.rejects(() => executeEndpoint({ ...denied.options, payload }), { errorType: 'ENDPOINT_DENIED' });
        assert.deepEqual(denied.calls, []);

        const approved = fixture([{ action: 'write', effect: 'approval' }]);
        const preview = await executeEndpoint({ ...approved.options, payload, dryRun: true });
        assert.equal((preview as any).wouldRequestApproval, true);
        assert.deepEqual(approved.calls, []);

        const allowed = fixture();
        await executeEndpoint({ ...allowed.options, payload });
        assert.deepEqual(allowed.calls, [payload]);
    }
});

test('document-scoped write permission cannot authorize unrestricted SQL changes', async () => {
    const { options, calls } = fixture([{ action: 'write', path: '/allowed/**', effect: 'allow' }], 'deny');
    await assert.rejects(() => executeEndpoint({ ...options, payload: { stmt: 'SELECT 1', mode: '' } }), { errorType: 'CONTENT_DENIED' });
    assert.deepEqual(calls, []);
});

test('SQL CLI forwards readonly by default and previews native modes without sending requests', async () => {
    const calls: unknown[] = [];
    const server = createServer(async (req, res) => {
        let body = '';
        for await (const chunk of req) body += chunk;
        calls.push(JSON.parse(body));
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ code: 0, msg: '', data: [{ value: 1 }] }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const run = (args: string[]) => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn(process.execPath, [
            '--import', import.meta.resolve('tsx'), 'src/cli.ts', 'api', 'query.sql',
            ...args, '--baseUrl', `http://127.0.0.1:${address.port}`
        ], { timeout: 15000 });
        let stdout = '', stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('error', reject);
        child.on('close', code => resolve({ code, stdout, stderr }));
    });
    try {
        const normal = await run(['SELECT 1 AS value LIMIT 1', '--print', 'json']);
        assert.equal(normal.code, 0, normal.stderr);
        assert.deepEqual(calls, [{ stmt: 'SELECT 1 AS value LIMIT 1', mode: 'readonly' }]);
        for (const mode of ['', 'multiple']) {
            // In v2, builtin-default denies non-readonly SQL by default unless explicitly overridden.
            const denied = await run(['--json', JSON.stringify({ stmt: 'SELECT 1', mode }), '--dry-run']);
            assert.equal(denied.code, 5, denied.stderr);
            assert.match(denied.stderr, /default:sql-non-readonly/);
            assert.equal(calls.length, 1, 'non-readonly dry-run must not send SQL');
        }
    } finally {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
});

test('numeric SQL diagnostic columns are not treated as block IDs', async () => {
    const { options } = fixture();
    options.client.call = async () => [{ id: 2, parent: 0, detail: 'SCAN blocks' }];
    const result = await executeEndpoint({ ...options, payload: { stmt: 'EXPLAIN QUERY PLAN SELECT 1', mode: '' } });
    assert.deepEqual(result, [{ id: 2, parent: 0, detail: 'SCAN blocks' }]);
});
