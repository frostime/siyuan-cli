import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { KernelError, SiyuanClient } from '../src/shared/client.ts';
import { executeEndpoint } from '../src/api/guard.ts';
import { EndpointRegistry } from '../src/api/registry.ts';
import { PermissionEngine } from '../src/shared/permission.ts';
import { createJsonPrintExtra } from '../src/shared/output.ts';
import { schema as sql } from '../src/api/endpoints/query/sql.ts';
import { schema as daily } from '../src/api/endpoints/filetree/createDailyNote.ts';
import { schema as legacyPath } from '../src/api/endpoints/filetree/getIDsByHPath.ts';
import { schema as createDoc } from '../src/api/endpoints/filetree/createDocWithMd.ts';
import { parsePayload } from '../src/shared/argv.ts';

async function fixture(run: (client: SiyuanClient, respond: (body: unknown) => void) => Promise<void>) {
    let response: unknown = { code: 0, msg: '', data: [] };
    const server = createServer(async (req, res) => {
        for await (const _ of req) { /* consume request */ }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(response));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address(); assert.ok(addr && typeof addr === 'object');
    try { await run(new SiyuanClient({ baseUrl: `http://127.0.0.1:${addr.port}` }), body => { response = body; }); }
    finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

function options(schema: typeof sql | typeof daily | typeof legacyPath | typeof createDoc, client: SiyuanClient) {
    const registry = new EndpointRegistry(); registry.register(schema);
    const entry = registry.get(schema.endpoint.slice(5).replace('/', '.'))!;
    return { entry, client, engine: new PermissionEngine([], 'allow', client), config: { schemaVersion: 1, workspaces: {} } as any };
}

test('SQL limit metadata survives the HTTP envelope without changing data rows or guessing old-kernel state', async () => fixture(async (client, respond) => {
    const extra = createJsonPrintExtra();
    respond({ code: 0, msg: '', data: [{ answer: 1 }], limit: 64, truncated: true });
    const rows = await executeEndpoint({ ...options(sql, client), payload: { stmt: 'SELECT 1' }, jsonExtra: extra });
    assert.deepEqual(rows, [{ answer: 1 }]);
    assert.ok(extra.notices.some((notice: any) => notice.limit === 64 && notice.truncated === true));
    assert.ok(extra.warnings.some((warning: any) => warning.warning === 'SQL_TRUNCATED'));
    respond({ code: 0, msg: '', data: [] });
    const oldExtra = createJsonPrintExtra();
    await executeEndpoint({ ...options(sql, client), payload: { stmt: 'SELECT 1' }, jsonExtra: oldExtra });
    assert.deepEqual(oldExtra.notices, []);
}));

test('successful SQL reads do not emit limit notices unless the kernel truncated rows', async () => fixture(async (client, respond) => {
    for (const limit of [0, 64]) {
        respond({ code: 0, msg: '', data: [{ answer: 1 }], limit, truncated: false });
        const extra = createJsonPrintExtra();
        const rows = await executeEndpoint({ ...options(sql, client), payload: { stmt: 'SELECT 1 LIMIT 1' }, jsonExtra: extra });
        assert.deepEqual(rows, [{ answer: 1 }]);
        assert.deepEqual(extra.notices, []);
        assert.deepEqual(extra.warnings, []);
    }
}));

test('createDocWithMd rejects local filesystem paths before writing and preserves ordinary human paths', async () => {
    let writes = 0;
    const client = { call: async () => { writes++; return 'new-doc'; } } as any;
    const opts = options(createDoc, client);
    const payload = { notebook: '20241220120000-abcdefg', markdown: 'content' };
    for (const path of ['G:/Enviroment/msys2/Doc', 'C:\\Users\\Doc', '/C:/Users/Doc', '\\\\server\\share\\Doc', '//server/share/Doc', 'file:///C:/Doc']) {
        await assert.rejects(() => executeEndpoint({ ...opts, payload: { ...payload, path } }), { errorType: 'PAYLOAD_INVALID' });
    }
    assert.equal(writes, 0);
    for (const path of ['/Project: notes/Q:summary', 'Project/Notes']) {
        assert.equal(await executeEndpoint({ ...opts, payload: { ...payload, path } }), 'new-doc');
    }
    assert.equal(writes, 2);
});

test('known document error data keeps only allowed candidates and excludes unrelated fields', async () => fixture(async (client, respond) => {
    respond({ code: -1, msg: 'ambiguous', data: { notebook: 'nb', secret: 'do not expose', ambiguity: {
        index: 1, title: 'Day', parentID: null, time: '2026-01-01', targetRevision: 'rev', candidatesTruncated: false,
        candidates: [{ id: 'yes', notebook: 'nb', path: '/ok.sy', revision: 'a' }, { id: 'no', notebook: 'nb', path: '/secret/no.sy', revision: 'b' }]
    } } });
    const opts = options(daily, client);
    opts.engine = new PermissionEngine([{ action: 'read', path: '/secret/**', effect: 'deny' }], 'allow', client);
    await assert.rejects(() => executeEndpoint({ ...opts, payload: { notebook: 'nb' }, jsonExtra: createJsonPrintExtra() }), (error: any) => {
        assert.equal(error.errorType, 'KERNEL_ERROR');
        assert.equal(error.details.kernelCode, -1);
        assert.equal(error.details.data.secret, undefined);
        assert.deepEqual(error.details.data.ambiguity.candidates.map((candidate: any) => candidate.id), ['yes']);
        assert.equal(error.details.data.ambiguity.candidatesFiltered, true);
        return true;
    });
}));

test('document error filtering preserves visible IDs without masking the kernel error when another ID cannot be resolved', async () => {
    const visible = '20241220120000-abcdefg';
    const denied = '20241220120002-abcdefg';
    const missing = '20241220120001-abcdefg';
    const missingTwo = '20241220120003-abcdefg';
    let sqlCalls = 0;
    const client = {
        call: async (endpoint: string, payload: { stmt?: string }) => {
            if (endpoint === '/api/query/sql') {
                sqlCalls++;
                const stmt = payload.stmt ?? '';
                const rows = [];
                if (stmt.includes(`'${visible}'`)) rows.push({ id: visible, box: 'nb', path: '/ok.sy' });
                if (stmt.includes(`'${denied}'`)) rows.push({ id: denied, box: 'nb', path: '/secret/no.sy' });
                return rows;
            }
            throw new KernelError(-1, 'ambiguous', {
                reason: 'pathAmbiguous',
                cleanIDs: [visible, denied, missing],
                unsupportedIDs: [missing, missingTwo]
            });
        }
    } as any;
    const opts = options(legacyPath, client);
    opts.engine = new PermissionEngine([{ action: 'read', path: '/secret/**', effect: 'deny' }], 'allow', client);
    await assert.rejects(
        () => executeEndpoint({
            ...opts,
            payload: { notebook: 'nb', path: '/Parent' }
        }),
        (error: any) => {
            assert.equal(error.errorType, 'KERNEL_ERROR');
            assert.equal(error.details.kernelCode, -1);
            assert.equal(error.details.data.reason, 'pathAmbiguous');
            assert.deepEqual(error.details.data.cleanIDs, [visible]);
            assert.deepEqual(error.details.data.unsupportedIDs, []);
            return true;
        }
    );
    // One batch query per list (cleanIDs and unsupportedIDs); no per-item SQL re-querying.
    assert.equal(sqlCalls, 2);
});

test('document error filtering fails closed without retrying per item on SQL transport errors', async () => {
    let sqlCalls = 0;
    const client = {
        call: async (endpoint: string) => {
            if (endpoint === '/api/query/sql') {
                sqlCalls++;
                throw new Error('sql timed out');
            }
            throw new KernelError(-1, 'ambiguous', {
                reason: 'pathAmbiguous',
                cleanIDs: ['20241220120000-abcdefg', '20241220120001-abcdefg'],
                unsupportedIDs: []
            });
        }
    } as any;
    await assert.rejects(
        () => executeEndpoint({
            ...options(legacyPath, client),
            payload: { notebook: 'nb', path: '/Parent' }
        }),
        (error: any) => {
            assert.equal(error.errorType, 'KERNEL_ERROR');
            assert.equal(error.details.data.reason, 'pathAmbiguous');
            assert.deepEqual(error.details.data.cleanIDs, []);
            assert.deepEqual(error.details.data.unsupportedIDs, []);
            return true;
        }
    );
    assert.equal(sqlCalls, 1);
});

test('daily-note field version gates never send unsupported fields to old kernels', async () => {
    const id = '20241220120000-abcdefg';
    assert.throws(() => parsePayload({ schema: daily, args: { notebook: id, date: '2026-02-30' } }), { errorType: 'PAYLOAD_INVALID' });
    for (const [version, payload, expected] of [
        ['3.8.0', { notebook: id }, true],
        ['3.8.6', { notebook: id, date: '2026-02-03' }, false],
        ['3.8.7', { notebook: id, date: '2026-02-03' }, true],
        ['3.8.9', { notebook: id, selection: { time: 'time', targetRevision: 'rev', ancestorChoices: [] } }, false],
        ['3.8.10', { notebook: id, selection: { time: 'time', targetRevision: 'rev', ancestorChoices: [] } }, true]
    ] as const) {
        let writes = 0;
        const client = { call: async (endpoint: string) => {
            if (endpoint === '/api/system/version') return version;
            writes++; return { id };
        } } as any;
        const opts = options(daily, client);
        const call = () => executeEndpoint({ ...opts, payload });
        if (expected) await call();
        else await assert.rejects(call, { errorType: 'UNSUPPORTED_KERNEL_VERSION' });
        assert.equal(writes, expected ? 1 : 0);
    }
});

test('ping recognizes native version strings and warns below the maintained minimum without failing', async () => fixture(async (client, respond) => {
    respond({ code: 0, msg: '', data: '3.7.9' });
    const old = await client.ping();
    assert.equal(old.ok, true);
    assert.equal(old.version, '3.7.9');
    assert.match(old.warnings![0]!, /3\.8\.0/);
    respond({ code: 0, msg: '', data: '3.8.0' });
    assert.equal((await client.ping()).warnings, undefined);
}));
