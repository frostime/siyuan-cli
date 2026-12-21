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
                id: 'heading-a', name: 'Top', subType: 'h1',
                blocks: [{
                    id: 'heading-b', content: 'Middle', subType: 'h2',
                    children: [{ id: 'heading-c', content: 'Deep', subType: 'h4', children: [] }]
                }]
            }];
        },
        callEndpointRaw: async () => []
    } as any, { id: root.id });
    const { toc } = result.details as { toc: any[] };
    assert.deepEqual(toc, [{
        blockId: 'heading-a', content: 'Top', level: 1,
        children: [{
            blockId: 'heading-b', content: 'Middle', level: 2,
            children: [{ blockId: 'heading-c', content: 'Deep', level: 4, children: [] }]
        }]
    }]);
    assert.match(result.content, /Deep/);
});

test('list-doc-tree keeps slashes in document titles without changing ID-based hierarchy', async () => {
    const child = {
        id: '20241220120001-abcdefg', box: root.box,
        path: `/${root.id}/20241220120001-abcdefg.sy`,
        hpath: '/Research/Notes/API/CLI', content: 'API/CLI'
    };
    const result = await listDocTree.run({
        permission: { checkContentRef: async () => 'allow' },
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
    assert.match(result.content, /Research\/Notes/);
});
