import test from 'node:test';
import assert from 'node:assert/strict';
import { tool as getBlockInfo } from '../src/tool/builtins/get-block-info.ts';
import { tool as listDocTree } from '../src/tool/builtins/list-doc-tree.ts';

const root = {
    id: '20241220120000-abcdefg', box: 'notebook',
    path: '/20241220120000-abcdefg.sy', hpath: '/Research/Notes',
    content: 'Research/Notes', type: 'd', markdown: '',
    created: '20241220120000', updated: '20241220120000'
};

test('get-block-info keeps headings nested through both outline response fields', async () => {
    const result = await getBlockInfo.run({
        callEndpoint: async (endpoint: string, payload: { stmt?: string }) => {
            if (endpoint === 'query.sql') {
                if (payload.stmt?.includes('WHERE id IN')) return [root];
                if (payload.stmt?.includes('COUNT(*)')) return [{ cnt: 0 }];
                return [];
            }
            if (endpoint === 'block.getChildBlocks') return [];
            assert.equal(endpoint, 'outline.getDocOutline');
            return [{
                id: 'heading-a', name: '<span style="color: red;">Top &amp; More</span>', subType: 'h1',
                blocks: [{
                    id: 'heading-b', content: '<span style="font-weight: bold;">Middle</span> \u200b<span data-type="code">\u2060code</span>\u200b', subType: 'h2',
                    children: [{ id: 'heading-c', content: '<span data-type="a" data-title="a > b">Deep</span> &lt;keep&gt;', subType: 'h4', children: [] }]
                }]
            }];
        },
        callEndpointRaw: async () => []
    } as any, { id: root.id });
    const { toc } = result.details as { toc: any[] };
    assert.deepEqual(toc, [{
        blockId: 'heading-a', content: 'Top & More', level: 1,
        children: [{
            blockId: 'heading-b', content: 'Middle code', level: 2,
            children: [{ blockId: 'heading-c', content: 'Deep <keep>', level: 4, children: [] }]
        }]
    }]);
    assert.match(result.content, /Deep/);
});

test('get-block-info outline fallback uses document order without the kernel SQL row cap', async () => {
    const headers = Array.from({ length: 70 }, (_, index) => ({
        id: `h${index}`, content: `H${index}`, subtype: 'h2'
    }));
    const documentOrder = [...headers].reverse().map(header => header.id);
    let sawOrderQuery = false;
    const result = await getBlockInfo.run({
        callEndpoint: async (endpoint: string, payload: { stmt?: string; id?: string }) => {
            if (endpoint === 'query.sql') {
                const stmt = payload.stmt ?? '';
                if (stmt.includes('WHERE id IN')) return [root];
                if (stmt.includes("type = 'h'")) {
                    assert.doesNotMatch(stmt, /ORDER BY rowid/i);
                    assert.match(stmt, /LIMIT -1/);
                    return headers;
                }
                if (stmt.includes('COUNT(*)')) return [{ cnt: 0 }];
                return [];
            }
            if (endpoint === 'block.getChildBlocks') return [];
            if (endpoint === 'outline.getDocOutline') throw new Error('outline unavailable');
            if (endpoint === 'block.getDocBlocksOrders') {
                sawOrderQuery = true;
                return documentOrder;
            }
            throw new Error(`Unexpected endpoint: ${endpoint}`);
        },
        callEndpointRaw: async () => []
    } as any, { id: root.id });
    assert.equal(sawOrderQuery, true);
    const toc = (result.details as { toc: Array<{ blockId: string }> }).toc;
    assert.equal(toc.length, 70);
    assert.equal(toc[0]?.blockId, 'h69');
    assert.equal(toc[69]?.blockId, 'h0');
});

test('list-doc-tree keeps slashes in document titles without changing ID-based hierarchy', async () => {
    const child = {
        id: '20241220120001-abcdefg', box: root.box,
        path: `/${root.id}/20241220120001-abcdefg.sy`,
        hpath: '/Research/Notes/API/CLI', content: 'API/CLI'
    };
    const result = await listDocTree.run({
        permission: {
            checkContentRef: async () => 'allow',
            filterItems: async (items: unknown[]) => ({ kept: items, removed: 0, reasons: {} })
        },
        callEndpoint: async (endpoint: string, payload: { stmt: string }) => {
            assert.equal(endpoint, 'query.sql');
            return payload.stmt.includes('WHERE id =') ? [root] : [root, child];
        }
    } as any, { entry: root.id });
    const details = result.details as {
        root: { title: string };
        tree: Array<{ id: string; title: string; children: unknown[] }>;
    };
    assert.equal(details.root.title, 'Research/Notes');
    assert.equal(details.tree[0]?.id, child.id);
    assert.equal(details.tree[0]?.title, `API/CLI (${child.id})`);
    assert.deepEqual(details.tree[0]?.children, []);
    assert.equal((details.tree[0] as any)?.meta, undefined);
    assert.match(result.content, /Research\/Notes/);

    const withMeta = await listDocTree.run({
        permission: {
            checkContentRef: async () => 'allow',
            filterItems: async (items: unknown[]) => ({ kept: items, removed: 0, reasons: {} })
        },
        callEndpoint: async (endpoint: string, payload: { stmt: string }) => {
            assert.equal(endpoint, 'query.sql');
            assert.match(payload.stmt, /created, updated/);
            const childWithMeta = { ...child, created: '20241220120001', updated: '20241220120500' };
            return payload.stmt.includes('WHERE id =') ? [root] : [root, childWithMeta];
        }
    } as any, { entry: root.id, includeMeta: true });
    const metaDetails = withMeta.details as {
        tree: Array<{ id: string; meta?: { box: string; path: string; created?: string; updated?: string } }>;
    };
    assert.deepEqual(metaDetails.tree[0]?.meta, {
        box: root.box,
        path: child.path,
        created: '20241220120001',
        updated: '20241220120500'
    });
});
