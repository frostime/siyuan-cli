import test from 'node:test';
import assert from 'node:assert/strict';
import { tool } from '../src/tool/builtins/list-dailynote.ts';

function makeContext() {
    const calls: Array<{ id: string; payload: unknown }> = [];
    const ctx = {
        async callEndpoint(id: string, payload: unknown) {
            calls.push({ id, payload });
            if (id === 'notebook.lsNotebooks') return { notebooks: [] };
            if (id === 'query.sql') return [];
            throw new Error(`Unexpected endpoint: ${id}`);
        }
    } as any;
    return { ctx, calls };
}

function querySql(calls: Array<{ id: string; payload: unknown }>): string {
    const call = calls.find((c) => c.id === 'query.sql');
    assert.ok(call, 'expected query.sql call');
    return (call.payload as { stmt: string }).stmt;
}

async function withTimezone<T>(tz: string, fn: () => Promise<T>): Promise<T> {
    const previous = process.env.TZ;
    process.env.TZ = tz;
    try {
        return await fn();
    } finally {
        if (previous === undefined) delete process.env.TZ;
        else process.env.TZ = previous;
    }
}

test('list-dailynote treats explicit dates as local calendar days', async () => {
    await withTimezone('America/Los_Angeles', async () => {
        const single = makeContext();
        await tool.run(single.ctx, { atDate: '2026-02-15' });
        const singleSql = querySql(single.calls);
        assert.match(singleSql, /A\.value >= '20260215'/);
        assert.match(singleSql, /A\.value <= '20260215'/);

        const range = makeContext();
        await tool.run(range.ctx, {
            afterDate: '2026-02-14',
            beforeDate: '2026-02-16'
        });
        const rangeSql = querySql(range.calls);
        assert.match(rangeSql, /A\.value >= '20260214'/);
        assert.match(rangeSql, /A\.value <= '20260216'/);
    });
});

test('list-dailynote rejects invalid or malformed dates before any endpoint call', async () => {
    for (const date of ['2026-02-30', '2026-2-5', '2026/02/15']) {
        const { ctx, calls } = makeContext();
        await assert.rejects(tool.run(ctx, { atDate: date }), /Invalid date/);
        assert.equal(calls.length, 0);
    }
});
