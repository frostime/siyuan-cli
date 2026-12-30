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

test('list-doc-tree rejects missing entries rather than returning a successful empty tree', async () => {
    await assert.rejects(() => listDocTree.run({
        permission: {
            checkContentRef: async () => 'allow',
            filterItems: async (items: unknown[]) => ({ kept: items, removed: 0, reasons: {} })
        },
        callEndpoint: async (endpoint: string) => {
            if (endpoint === 'query.sql') return [];
            assert.equal(endpoint, 'notebook.lsNotebooks');
            return { notebooks: [{ id: root.box, name: 'Devs' }] };
        }
    } as any, { entry: '20990101000000-abcdefg' }), { errorType: 'ENTRY_NOT_FOUND' });
});

test('list-doc-tree returns a real notebook name and allows an empty notebook', async () => {
    const result = await listDocTree.run({
        permission: {
            checkContentRef: async () => 'allow',
            filterItems: async (items: unknown[]) => ({ kept: items, removed: 0, reasons: {} })
        },
        callEndpoint: async (endpoint: string) => {
            if (endpoint === 'query.sql') return [];
            assert.equal(endpoint, 'notebook.lsNotebooks');
            return { notebooks: [{ id: root.box, name: 'Devs' }] };
        }
    } as any, { entry: root.box });
    assert.deepEqual(result.details, {
        root: { id: root.box, path: '/', title: 'Devs' },
        tree: [],
        stats: { nodeCount: 0 }
    });
    assert.match(result.content, /Devs/);
});

test('get-block-info reports single-block advisory content format and scopes custom attrs to type=b', async () => {
    const pMemo = '20241220120010-par0001';
    const pPlain = '20241220120011-par0002';
    const seenAttrQueries: string[] = [];

    const result = await getBlockInfo.run({
        callEndpoint: async (endpoint: string, payload: { stmt?: string; ids?: string[] }) => {
            if (endpoint === 'query.sql') {
                const stmt = payload.stmt ?? '';
                if (stmt.includes('WHERE id IN')) {
                    return [
                        { id: pMemo, box: 'nb', path: '/doc.sy', hpath: '/Doc', root_id: root.id, parent_id: root.id, type: 'p', subtype: '', content: '甲', markdown: '甲', ial: `{: id="${pMemo}"}`, created: '1', updated: '1' },
                        { id: pPlain, box: 'nb', path: '/doc.sy', hpath: '/Doc', root_id: root.id, parent_id: root.id, type: 'p', subtype: '', content: 'ok', markdown: 'ok', ial: `{: id="${pPlain}"}`, created: '1', updated: '1' }
                    ];
                }
                if (stmt.includes('FROM attributes')) {
                    seenAttrQueries.push(stmt);
                    assert.match(stmt, /type = 'b'/);
                    return [{ name: 'custom-owner', value: 'me' }];
                }
                if (stmt.includes('COUNT(*)')) return [{ cnt: 0 }];
                return [];
            }
            if (endpoint === 'block.getBlockKramdowns') {
                return {
                    [pMemo]: `Read <span data-type="inline-memo" data-inline-memo-content="note">甲</span>\n{: id="${pMemo}"}`,
                    [pPlain]: `Plain <span data-type="inline-math" data-subtype="math" data-content="E=mc^2"></span>\n{: id="${pPlain}"}`
                };
            }
            if (endpoint === 'block.getBlockBreadcrumb') return [];
            return [];
        },
        callEndpointRaw: async () => []
    } as any, { id: `${pMemo},${pPlain}` });

    assert.equal(seenAttrQueries.length, 2);
    const blocks = (result.details as { blocks: any[] }).blocks;
    assert.equal(blocks[0].contentFormat, 'textmark');
    assert.match(blocks[0].formatReason, /inline-memo/);
    assert.equal(blocks[1].contentFormat, 'md');
    assert.match(result.content, /content format: textmark/);
    assert.match(result.content, /content format: md/);
});

test('get-block-info reports document special structures and textmark-recommended block IDs with capped samples', async () => {
    const tabs1 = '20241220120101-tabs001';
    const tbl1 = '20241220120102-tbl0001';
    const memoBlocks = Array.from({ length: 6 }, (_, i) => `2024122012011${i}-memo00${i}`);

    const result = await getBlockInfo.run({
        callEndpoint: async (endpoint: string, payload: { stmt?: string }) => {
            if (endpoint === 'query.sql') {
                const stmt = payload.stmt ?? '';
                if (stmt.includes('WHERE id IN')) return [root];
                if (stmt.includes("type NOT IN ('d','p','h','l','i','b','c','m','tb','tab')")) {
                    return [
                        { id: tbl1, box: root.box, path: root.path, type: 't' },
                        { id: tabs1, box: root.box, path: root.path, type: 'tabs' }
                    ];
                }
                if (stmt.includes('FROM spans')) {
                    // Two spans in the same block should deduplicate to one block_id
                    return [
                        ...memoBlocks.map((bid) => ({
                            id: bid,
                            box: root.box,
                            path: root.path,
                            type: 'textmark inline-memo',
                            ial: '',
                            markdown: ''
                        })),
                        {
                            id: memoBlocks[0],
                            box: root.box,
                            path: root.path,
                            type: 'textmark inline-memo',
                            ial: '',
                            markdown: ''
                        }
                    ];
                }
                if (stmt.includes('COUNT(*)')) return [{ cnt: 0 }];
                return [];
            }
            if (endpoint === 'block.getChildBlocks') return [];
            if (endpoint === 'block.getDocBlocksOrders') return [tabs1, tbl1, ...memoBlocks];
            if (endpoint === 'outline.getDocOutline') return [];
            return [];
        },
        callEndpointRaw: async () => []
    } as any, { id: root.id });

    const details = result.details as any;
    assert.deepEqual(details.specialStructures, [
        { kind: 'table', count: 1, blockIds: [tbl1] },
        { kind: 'tabs', count: 1, blockIds: [tabs1] }
    ]);
    assert.deepEqual(details.textmarkRecommended, [
        { kind: 'tabs', count: 1, blockIds: [tabs1] },
        { kind: 'inline-memo', count: 6, blockIds: memoBlocks.slice(0, 5) }
    ]);
    assert.match(result.content, /special structures \(indexed\):/);
    assert.match(result.content, /textmark recommended \(indexed\):/);
    assert.match(result.content, /inline-memo \(6\):.*\(\+1 more\)/);
});
