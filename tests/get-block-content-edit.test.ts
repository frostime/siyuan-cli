import test from 'node:test';
import assert from 'node:assert/strict';
import { tool as getBlockContent } from '../src/tool/builtins/get-block-content.ts';

const DOC_ID = '20260101000000-doc0001';
const H1_ID = '20260101000001-hdg0001';
const LIST_ID = '20260101000002-lst0001';
const ITEM_ID = '20260101000003-itm0001';
const PARA_ID = '20260101000004-par0001';
const RICH_P_ID = '20260101000005-par0002';
const TABLE_ID = '20260101000006-tbl0001';

function makeEditViewCtx() {
    const ctx = {
        args: {},
        async callEndpoint(endpoint: string, payload: Record<string, unknown>) {
            if (endpoint === 'query.sql') {
                const stmt = String(payload.stmt);
                if (stmt.includes(DOC_ID)) {
                    return [{ id: DOC_ID, parent_id: '', root_id: DOC_ID, box: 'box1', type: 'd', subtype: '', markdown: '', content: 'Doc' }];
                }
                if (stmt.includes(H1_ID)) {
                    return [{ id: H1_ID, parent_id: DOC_ID, root_id: DOC_ID, box: 'box1', type: 'h', subtype: 'h1', markdown: '# Heading', content: 'Heading' }];
                }
                return [];
            }
            if (endpoint === 'block.getDocBlocksOrders') {
                return [H1_ID, LIST_ID, ITEM_ID, PARA_ID, RICH_P_ID, TABLE_ID];
            }
            if (endpoint === 'block.getBlockTreeInfos') {
                return {
                    [DOC_ID]: { id: DOC_ID, type: 'NodeDocument' },
                    [H1_ID]: { id: H1_ID, type: 'NodeHeading', parentID: DOC_ID, parentType: 'NodeDocument' },
                    [LIST_ID]: { id: LIST_ID, type: 'NodeList', parentID: DOC_ID, parentType: 'NodeDocument' },
                    [ITEM_ID]: { id: ITEM_ID, type: 'NodeListItem', parentID: LIST_ID, parentType: 'NodeList' },
                    [PARA_ID]: { id: PARA_ID, type: 'NodeParagraph', parentID: ITEM_ID, parentType: 'NodeListItem' },
                    [RICH_P_ID]: { id: RICH_P_ID, type: 'NodeParagraph', parentID: DOC_ID, parentType: 'NodeDocument' },
                    [TABLE_ID]: { id: TABLE_ID, type: 'NodeTable', parentID: DOC_ID, parentType: 'NodeDocument' }
                };
            }
            if (endpoint === 'block.getChildBlocks') {
                // Heading section includes LIST_ID and RICH_P_ID (not duplicating PARA_ID)
                return [
                    { id: LIST_ID, type: 'l', markdown: '- item body' },
                    { id: RICH_P_ID, type: 'p', markdown: 'styled text' }
                ];
            }
            if (endpoint === 'block.getBlockKramdowns') {
                const mode = payload.mode;
                if (mode === 'textmark') {
                    return {
                        [H1_ID]: `# Heading\n{: id="${H1_ID}"}`,
                        [LIST_ID]: `- item body\n{: id="${LIST_ID}"}`,
                        [ITEM_ID]: `- item body\n{: id="${ITEM_ID}"}`,
                        [PARA_ID]: `item body\n{: id="${PARA_ID}"}`,
                        [RICH_P_ID]: `<span data-type="text" style="color: red;">styled</span> text\n{: id="${RICH_P_ID}"}`,
                        [TABLE_ID]: `| a |\n| --- |\n| {: table-cell-rich="abc"}b |\n{: id="${TABLE_ID}"}`
                    };
                }
                return {
                    [H1_ID]: `# Heading\n{: id="${H1_ID}"}`,
                    [LIST_ID]: `- item body\n{: id="${LIST_ID}"}`,
                    [ITEM_ID]: `- item body\n{: id="${ITEM_ID}"}`,
                    [PARA_ID]: `item body\n{: id="${PARA_ID}"}`,
                    [RICH_P_ID]: `styled text\n{: id="${RICH_P_ID}"}`,
                    [TABLE_ID]: `| a |\n| --- |\n| b |\n{: id="${TABLE_ID}"}`
                };
            }
            if (endpoint === 'attr.batchGetBlockAttrs') {
                return {
                    [H1_ID]: {},
                    [LIST_ID]: {},
                    [ITEM_ID]: {},
                    [PARA_ID]: {},
                    [RICH_P_ID]: {},
                    [TABLE_ID]: { 'custom-sy-table-rich': '1' }
                };
            }
            throw new Error(`Unexpected endpoint: ${endpoint}`);
        }
    } as any;
    return ctx;
}

test('get-block-content --edit distinguishes physical list items from child paragraphs and marks capabilities', async () => {
    const res = await getBlockContent.run(makeEditViewCtx(), { id: DOC_ID, edit: true });
    const details = res.details as { blocks: Array<{ id: string; type: string; depth: number; editMode: string; isContainer: boolean }> };

    assert.deepEqual(
        details.blocks.map((b) => ({ id: b.id, type: b.type, depth: b.depth, editMode: b.editMode })),
        [
            { id: H1_ID, type: 'h', depth: 0, editMode: 'md' },
            { id: LIST_ID, type: 'l', depth: 0, editMode: 'md' },
            { id: ITEM_ID, type: 'i', depth: 1, editMode: 'md' },
            { id: PARA_ID, type: 'p', depth: 2, editMode: 'md' },
            { id: RICH_P_ID, type: 'p', depth: 0, editMode: 'textmark' },
            { id: TABLE_ID, type: 't', depth: 0, editMode: 'unsupported' }
        ]
    );
    assert.match(res.content, new RegExp(`@@${ITEM_ID}@@i`));
    assert.match(res.content, new RegExp(`    @@${PARA_ID}@@p\\n    item body`));
    assert.match(res.content, new RegExp(`@@${RICH_P_ID}@@p \\[textmark-required\\]`));
    assert.match(res.content, new RegExp(`@@${TABLE_ID}@@t \\[anchor-only:`));
    assert.match(res.content, /EDIT_VIEW_NOT_LOSSLESS/);
});

test('get-block-content --edit on heading expands physical children without duplicating blocks', async () => {
    const res = await getBlockContent.run(makeEditViewCtx(), { id: H1_ID, edit: true, range: 'children', format: 'textmark' });
    const details = res.details as { blocks: Array<{ id: string }> };
    const ids = details.blocks.map((b) => b.id);
    assert.deepEqual(ids, [LIST_ID, ITEM_ID, PARA_ID, RICH_P_ID]);
    assert.equal(new Set(ids).size, ids.length);
    assert.match(res.content, /<span data-type="text" style="color: red;">styled<\/span>/);
});

test('get-block-content --edit emits a next continuation hint when truncated', async () => {
    const res = await getBlockContent.run(makeEditViewCtx(), { id: DOC_ID, edit: true, limit: 2 });
    assert.equal((res.details as any).truncated, true);
    assert.match(res.content, /next: siyuan-cli tool get-block-content .* --range after --limit 2 --edit true/);
});
