import test from 'node:test';
import assert from 'node:assert/strict';
import { tool } from '../src/tool/builtins/brute-edit.ts';

const id = '20241220120000-abcdefg';

function fixture(attrs: { name: string; value: string }[], markdown = 'original') {
    const writes: unknown[] = [];
    const ctx = {
        args: {},
        callEndpoint: async (endpoint: string, payload: { stmt?: string }) => {
            if (endpoint === 'query.sql') {
                const sql = payload.stmt!;
                if (sql.includes('SELECT id, type')) return [{ id, type: 'd' }];
                if (sql.includes('FROM attributes')) {
                    return attrs.filter(attr => sql.includes(`'${attr.name}'`) || attr.name.startsWith('custom-'))
                        .map(attr => ({ id: 'child', ...attr }));
                }
                if (sql.includes('FROM refs')) return [];
                assert.fail('Unexpected query');
            }
            if (endpoint === 'block.getChildBlocks') return [{ id: 'child', type: 'p', markdown }];
            assert.equal(endpoint, 'block.updateBlock');
            writes.push(payload);
            return null;
        }
    } as any;
    return { ctx, writes };
}

test('brute-edit blocks named child attributes in audit, replacement and overwrite modes', async () => {
    for (const name of ['bookmark', 'alias', 'memo', 'style', 'name']) {
        const { ctx, writes } = fixture([{ name, value: 'preserve me' }]);
        const audit = await tool.run(ctx, { id, check: true });
        assert.equal((audit.details as any).safeForBruteEdit, false, name);
        for (const edit of [{ overwrite: 'new body' }, { replacements: '[{"search":"original","replace":"new"}]' }]) {
            const result = await tool.run(ctx, { id, ...edit });
            assert.equal((result.details as any).canApply, false, name);
        }
        assert.deepEqual(writes, [], name);
    }

    const { ctx } = fixture([
        { name: 'custom-owner', value: 'alice' },
        { name: 'style', value: 'color: red;' }
    ]);
    const combined = await tool.run(ctx, { id, overwrite: 'new body' });
    assert.match(combined.content, /custom-attrs, child-attrs/);
    assert.match(combined.content, /custom attributes/);
    assert.match(combined.content, /styles/);
});

test('brute-edit no longer blocks large safe documents and still reports byte lengths', async () => {
    const { ctx, writes } = fixture([], 'a'.repeat(60000));
    ctx.args.dryRun = true;
    const result = await tool.run(ctx, { id, overwrite: 'b'.repeat(70000) });
    assert.equal((result.details as any).canApply, true);
    assert.equal((result.details as any).oldByteLength, 60000);
    assert.equal((result.details as any).newByteLength, 70000);
    assert.equal('maxSize' in (result.details as any).doc, false);
    assert.deepEqual(writes, []);
    ctx.args.dryRun = false;
    await tool.run(ctx, { id, overwrite: 'new large-safe body' });
    assert.deepEqual(writes, [{ id, data: 'new large-safe body', dataType: 'markdown' }]);
});
