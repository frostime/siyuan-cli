import test from 'node:test';
import assert from 'node:assert/strict';
import { tool as getContent } from '../src/tool/builtins/get-block-content.ts';
import { tool as locateBlock } from '../src/tool/builtins/locate-block.ts';

// B was reindexed after C. Nested blocks and another heading section are not siblings.
const blocks = [
    { id: 'a', rowid: 10, parent_id: 'heading', markdown: 'A' },
    { id: 'b', rowid: 40, parent_id: 'heading', markdown: 'B' },
    { id: 'nested', rowid: 25, parent_id: 'list-item', markdown: 'Nested' },
    { id: 'c', rowid: 30, parent_id: 'heading', markdown: 'C' },
    { id: 'other', rowid: 50, parent_id: 'other-heading', markdown: 'Other section' }
].map(row => ({ ...row, root_id: 'doc', type: 'p', subtype: '', content: row.markdown }));

function context() {
    return {
        callEndpoint: async (endpoint: string, payload: { id?: string; stmt?: string }) => {
            if (endpoint === 'block.getDocBlocksOrders') return ['heading', 'a', 'b', 'nested', 'c', 'other'];
            if (endpoint === 'block.getBlockBreadcrumb') return [];
            if (endpoint === 'block.getBlockSiblingID') return { previous: '', next: '' };
            assert.equal(endpoint, 'query.sql');
            const sql = payload.stmt!;
            if (sql.includes('LIKE')) return [blocks[1]];
            const id = /WHERE id = '([^']+)'/.exec(sql)?.[1];
            if (id) return blocks.filter(row => row.id === id);
            const ids = /WHERE id IN \(([^)]+)\)/.exec(sql)?.[1];
            if (ids) return blocks.filter(row => ids.includes(`'${row.id}'`)).reverse();
            const parent = /parent_id = '([^']+)'/.exec(sql)?.[1];
            assert.equal(parent, 'heading');
            let rows = blocks.filter(row => row.parent_id === parent);
            const position = /rowid ([<>]) (\d+)/.exec(sql);
            if (position) {
                rows = rows.filter(row => position[1] === '<' ? row.rowid < +position[2]! : row.rowid > +position[2]!);
                rows.sort((a, b) => sql.includes('rowid DESC') ? b.rowid - a.rowid : a.rowid - b.rowid);
            }
            return rows;
        }
    } as any;
}

function ids(result: Awaited<ReturnType<typeof getContent.run>>) {
    return (result.details as { blocks: { id: string }[] }).blocks.map(block => block.id);
}

test('block context follows document order after reindexing and stays in its heading section', async () => {
    const result = await getContent.run(context(), { id: 'b', range: 'context', limit: 3 });
    assert.deepEqual(ids(result), ['a', 'b', 'c']);
    assert.equal((result.details as any).truncated, false);
    assert.equal(result.content.split('--- BEGIN BLOCK CONTENT ---\n')[1], 'A\n\nB\n\nC');
});

test('before/after windows use document order and can continue without repeats', async () => {
    const before = await getContent.run(context(), { id: 'c', range: 'before', limit: 1 });
    assert.deepEqual(ids(before), ['b']);
    assert.equal((before.details as any).truncated, true);
    const continued = await getContent.run(context(), { id: 'b', range: 'before', limit: 1 });
    assert.deepEqual(ids(continued), ['a']);
    assert.equal((continued.details as any).truncated, false);
    const after = await getContent.run(context(), { id: 'a', range: 'after', limit: -1 });
    assert.deepEqual(ids(after), ['b', 'c']);
    assert.equal((after.details as any).truncated, false);
});

test('unlimited sibling reads do not inherit the kernel default SQL cap', async () => {
    const many = Array.from({ length: 90 }, (_, index) => ({
        id: `p${index}`, parent_id: 'section', root_id: 'doc', type: 'p', subtype: '', markdown: String(index)
    }));
    const ctx = {
        callEndpoint: async (endpoint: string, payload: { stmt?: string }) => {
            if (endpoint === 'block.getDocBlocksOrders') return many.map(row => row.id);
            assert.equal(endpoint, 'query.sql');
            const sql = payload.stmt!;
            const limit = Number(/LIMIT (-?\d+)/.exec(sql)?.[1] ?? 64);
            const selected = sql.includes("WHERE id = 'p0'") ? many.slice(0, 1) :
                sql.includes('WHERE id IN') ? many.slice(1) : many;
            return limit < 0 ? selected : selected.slice(0, limit);
        }
    } as any;
    const result = await getContent.run(ctx, { id: 'p0', range: 'after', limit: -1 });
    assert.deepEqual(ids(result), many.slice(1).map(row => row.id));
    assert.equal((result.details as any).truncated, false);
});

test('context limit one returns only the anchor', async () => {
    const result = await getContent.run(context(), { id: 'b', range: 'context', limit: 1 });
    assert.deepEqual(ids(result), ['b']);
    assert.equal((result.details as any).truncated, true);
});

test('document context places its title before its indexed body group', async () => {
    const doc = { id: 'doc', root_id: 'doc', parent_id: '', type: 'd', subtype: '', markdown: 'Title' };
    const ctx = context();
    const call = ctx.callEndpoint;
    ctx.callEndpoint = async (endpoint: string, payload: { stmt?: string }) => {
        if (endpoint === 'query.sql' && payload.stmt?.includes("WHERE id = 'doc'")) return [doc];
        if (endpoint === 'query.sql' && payload.stmt?.includes("parent_id = 'doc'")) return [{ id: 'a' }, { id: 'b' }];
        return call(endpoint, payload);
    };
    const result = await getContent.run(ctx, { id: 'doc', range: 'context', limit: -1 });
    assert.deepEqual(ids(result), ['doc', 'a', 'b']);
});

test('locate-block fallback previews actual neighboring blocks rather than index row order', async () => {
    const result = await locateBlock.run(context(), { pattern: '%B%' });
    assert.match(result.content, /↑ a \[para\] A/);
    assert.match(result.content, /↓ c \[para\] C/);
    assert.doesNotMatch(result.content, /Nested|Other section/);
});
