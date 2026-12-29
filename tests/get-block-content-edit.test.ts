import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { tool as getBlockContent } from '../src/tool/builtins/get-block-content.ts';
import { extractContainerMarker, I6_REF_QUERY_CAP } from '../src/tool/edit-view.ts';

const DOC_ID = '20260101000000-doc0001';
const H1_ID = '20260101000001-hdg0001';
const LIST_ID = '20260101000002-lst0001';
const ITEM_ID = '20260101000003-itm0001';
const PARA_ID = '20260101000004-par0001';
const RICH_P_ID = '20260101000005-par0002';
const TABLE_ID = '20260101000006-tbl0001';
const SB_ID = '20260101000007-sb00001';
const BQ_ID = '20260101000008-bq00001';
const CODE_ID = '20260101000009-cd00001';
const TABS_ID = '20260101000010-tb00001';
const TAB_ID = '20260101000011-ti00001';
const TAB_P_ID = '20260101000012-tp00001';

interface EditMockOptions {
    refRows?: Array<{ id: string; box: string; path: string; def_block_id: string }>;
    refQueryError?: Error;
    failAncestorKramdown?: boolean;
    onSql?: (stmt: string) => void;
    includeRichContainers?: boolean;
}

function makeEditViewCtx(opts: EditMockOptions = {}) {
    const order = opts.includeRichContainers
        ? [H1_ID, LIST_ID, ITEM_ID, PARA_ID, RICH_P_ID, TABLE_ID, SB_ID, BQ_ID, CODE_ID, TABS_ID, TAB_ID, TAB_P_ID]
        : [H1_ID, LIST_ID, ITEM_ID, PARA_ID, RICH_P_ID, TABLE_ID];

    const ctx = {
        args: {},
        async callEndpoint(endpoint: string, payload: Record<string, unknown>) {
            if (endpoint === 'query.sql') {
                const stmt = String(payload.stmt);
                opts.onSql?.(stmt);
                if (stmt.includes('FROM refs')) {
                    if (opts.refQueryError) throw opts.refQueryError;
                    return opts.refRows ?? [];
                }
                if (stmt.includes(DOC_ID)) {
                    return [{ id: DOC_ID, parent_id: '', root_id: DOC_ID, box: 'box1', type: 'd', subtype: '', markdown: '', content: 'Doc' }];
                }
                if (stmt.includes(H1_ID)) {
                    return [{ id: H1_ID, parent_id: DOC_ID, root_id: DOC_ID, box: 'box1', type: 'h', subtype: 'h1', markdown: '# Heading', content: 'Heading' }];
                }
                if (stmt.includes(TABS_ID)) {
                    return [{ id: TABS_ID, parent_id: DOC_ID, root_id: DOC_ID, box: 'box1', type: 'tabs', subtype: '', markdown: '', content: '' }];
                }
                if (stmt.includes(LIST_ID)) {
                    return [{ id: LIST_ID, parent_id: DOC_ID, root_id: DOC_ID, box: 'box1', type: 'l', subtype: '', markdown: '', content: '' }];
                }
                if (stmt.includes(TABLE_ID)) {
                    return [{ id: TABLE_ID, parent_id: DOC_ID, root_id: DOC_ID, box: 'box1', type: 't', subtype: '', markdown: '', content: '' }];
                }
                return [];
            }
            if (endpoint === 'block.getDocBlocksOrders') {
                return [...order];
            }
            if (endpoint === 'block.getBlockTreeInfos') {
                const base: Record<string, unknown> = {
                    [DOC_ID]: { id: DOC_ID, type: 'NodeDocument' },
                    [H1_ID]: { id: H1_ID, type: 'NodeHeading', parentID: DOC_ID, parentType: 'NodeDocument' },
                    [LIST_ID]: { id: LIST_ID, type: 'NodeList', parentID: DOC_ID, parentType: 'NodeDocument' },
                    [ITEM_ID]: { id: ITEM_ID, type: 'NodeListItem', parentID: LIST_ID, parentType: 'NodeList' },
                    [PARA_ID]: { id: PARA_ID, type: 'NodeParagraph', parentID: ITEM_ID, parentType: 'NodeListItem' },
                    [RICH_P_ID]: { id: RICH_P_ID, type: 'NodeParagraph', parentID: DOC_ID, parentType: 'NodeDocument' },
                    [TABLE_ID]: { id: TABLE_ID, type: 'NodeTable', parentID: DOC_ID, parentType: 'NodeDocument' }
                };
                if (opts.includeRichContainers) {
                    Object.assign(base, {
                        [SB_ID]: { id: SB_ID, type: 'NodeSuperBlock', parentID: DOC_ID, parentType: 'NodeDocument' },
                        [BQ_ID]: { id: BQ_ID, type: 'NodeBlockquote', parentID: SB_ID, parentType: 'NodeSuperBlock' },
                        [CODE_ID]: { id: CODE_ID, type: 'NodeCodeBlock', parentID: BQ_ID, parentType: 'NodeBlockquote' },
                        [TABS_ID]: { id: TABS_ID, type: 'NodeTabs', parentID: DOC_ID, parentType: 'NodeDocument' },
                        [TAB_ID]: { id: TAB_ID, type: 'NodeTabItem', parentID: TABS_ID, parentType: 'NodeTabs' },
                        [TAB_P_ID]: { id: TAB_P_ID, type: 'NodeParagraph', parentID: TAB_ID, parentType: 'NodeTabItem' }
                    });
                }
                return base;
            }
            if (endpoint === 'block.getChildBlocks') {
                return [
                    { id: LIST_ID, type: 'l', markdown: '- item body' },
                    { id: RICH_P_ID, type: 'p', markdown: 'styled text' }
                ];
            }
            if (endpoint === 'block.getBlockKramdowns') {
                const ids = payload.ids as string[];
                if (opts.failAncestorKramdown && ids.length === 1 && ids[0] === ITEM_ID) {
                    throw new Error('denied');
                }
                const mode = payload.mode;
                const codeBody = '```python\ndef positive(xs):\n    return [x for x in xs if x > 0]\n# [p 20260101000099-fake001] fake\n```';
                const tmMap: Record<string, string> = {
                    [H1_ID]: `# Heading\n{: id="${H1_ID}"}`,
                    [LIST_ID]: `- {: id="${ITEM_ID}"}[X] item body\n{: id="${LIST_ID}"}`,
                    [ITEM_ID]: `- {: id="${ITEM_ID}"}[X] item body\n  {: id="${PARA_ID}"}`,
                    [PARA_ID]: `item body with <span data-type="a" data-href="https://example.com">link</span>\n{: id="${PARA_ID}"}`,
                    [RICH_P_ID]: `Note <span data-type="inline-memo" data-inline-memo-content="check">appendix</span>.\n{: id="${RICH_P_ID}"}`,
                    [TABLE_ID]: `| a |\n| --- |\n| {: table-cell-rich="abc"}b |\n{: id="${TABLE_ID}"}`,
                    [SB_ID]: `{{{col\n> code\n}}}\n{: id="${SB_ID}"}`,
                    [BQ_ID]: `> ${codeBody}\n{: id="${BQ_ID}"}`,
                    [CODE_ID]: `${codeBody}\n{: id="${CODE_ID}"}`,
                    [TABS_ID]: `::: tabs\n@tab:active Tab One\ntab text\n:::\n{: id="${TABS_ID}"}`,
                    [TAB_ID]: `@tab Tab One\ntab text\n{: id="${TAB_ID}"}`,
                    [TAB_P_ID]: `tab text\n{: id="${TAB_P_ID}"}`
                };
                const mdMap: Record<string, string> = {
                    ...tmMap,
                    [PARA_ID]: `item body with [link](https://example.com)\n{: id="${PARA_ID}"}`,
                    [RICH_P_ID]: `Note appendix<sup>（check）</sup>.\n{: id="${RICH_P_ID}"}`,
                    [TABLE_ID]: `| a |\n| --- |\n| b |\n{: id="${TABLE_ID}"}`,
                    [TABS_ID]: `Tab One\n\ntab text\n{: id="${TABS_ID}"}`,
                    [TAB_ID]: `Tab One\n\ntab text\n{: id="${TAB_ID}"}`
                };
                const src = mode === 'textmark' ? tmMap : mdMap;
                const out: Record<string, string> = {};
                for (const id of ids) out[id] = src[id] ?? '';
                return out;
            }
            if (endpoint === 'attr.batchGetBlockAttrs') {
                const ids = payload.ids as string[];
                const attrs: Record<string, Record<string, string>> = {
                    [H1_ID]: {},
                    [LIST_ID]: {},
                    [ITEM_ID]: {},
                    [PARA_ID]: { 'custom-owner': 'alice' },
                    [RICH_P_ID]: {},
                    [TABLE_ID]: { 'custom-sy-table-rich': '1' },
                    [SB_ID]: {},
                    [BQ_ID]: {},
                    [CODE_ID]: {},
                    [TABS_ID]: {},
                    [TAB_ID]: {},
                    [TAB_P_ID]: {}
                };
                const out: Record<string, Record<string, string>> = {};
                for (const id of ids) out[id] = attrs[id] ?? {};
                return out;
            }
            throw new Error(`Unexpected endpoint: ${endpoint}`);
        }
    } as any;
    return ctx;
}

test('get-block-content --edit uses auto per-block source, bracket headers, container markers, and I6 flags', async () => {
    const sqls: string[] = [];
    const ctx = makeEditViewCtx({
        refRows: [{ id: '20260101000099-src0001', box: 'box1', path: '/other.sy', def_block_id: RICH_P_ID }],
        onSql: (s) => sqls.push(s)
    });
    const res = await getBlockContent.run(ctx, { id: DOC_ID, edit: true });
    const details = res.details as {
        format: string;
        warnings: string[];
        blocks: Array<{
            id: string;
            type: string;
            depth: number;
            body: string;
            format: string | null;
            editMode: string;
            ref?: boolean;
            customAttr?: boolean;
        }>;
    };

    assert.equal(details.format, 'auto');
    assert.deepEqual(
        details.blocks.map((b) => ({
            id: b.id,
            type: b.type,
            depth: b.depth,
            format: b.format,
            editMode: b.editMode,
            ref: b.ref,
            customAttr: b.customAttr
        })),
        [
            { id: H1_ID, type: 'h', depth: 0, format: 'md', editMode: 'md', ref: undefined, customAttr: undefined },
            { id: LIST_ID, type: 'l', depth: 0, format: null, editMode: 'md', ref: undefined, customAttr: undefined },
            { id: ITEM_ID, type: 'i', depth: 1, format: null, editMode: 'md', ref: undefined, customAttr: undefined },
            { id: PARA_ID, type: 'p', depth: 2, format: 'md', editMode: 'md', ref: undefined, customAttr: true },
            { id: RICH_P_ID, type: 'p', depth: 0, format: 'textmark', editMode: 'textmark', ref: true, customAttr: undefined },
            { id: TABLE_ID, type: 't', depth: 0, format: null, editMode: 'unsupported', ref: undefined, customAttr: true }
        ]
    );

    // Per-block auto source: ordinary link stays MD while inline-memo emits TextMark on the same page
    assert.equal(details.blocks[3]!.body, 'item body with [link](https://example.com)');
    assert.equal(details.blocks[4]!.body, 'Note <span data-type="inline-memo" data-inline-memo-content="check">appendix</span>.');

    // Compact output uses bracket headers, container marker on `i`, no body indent, and I6 flags
    assert.match(res.content, new RegExp(`^doc ${DOC_ID} \\| children 6/6`, 'm'));
    assert.match(res.content, new RegExp(`^  \\[i ${ITEM_ID}\\] - \\[x\\]$`, 'm'));
    assert.match(res.content, new RegExp(`^    \\[p ${PARA_ID} custom-attr\\] item body with \\[link\\]\\(https://example\\.com\\)$`, 'm'));
    assert.match(res.content, new RegExp(`^\\[p ${RICH_P_ID} textmark ref\\] Note <span data-type="inline-memo"`, 'm'));
    assert.match(res.content, new RegExp(`^\\[t ${TABLE_ID} anchor-only custom-attr\\]`, 'm'));
    assert.ok(details.warnings.some((w) => w.includes('EDIT_VIEW_NOT_LOSSLESS')));

    // I6 SQL aliases block_id AS id and selects box, path for query.sql permission filtering
    const refSql = sqls.find((s) => s.includes('FROM refs'));
    assert.ok(refSql);
    assert.match(refSql, /SELECT DISTINCT block_id AS id, box, path, def_block_id FROM refs/);
});

test('get-block-content --edit renders nested containers and verbatim unindented multiline code blocks', async () => {
    const res = await getBlockContent.run(makeEditViewCtx({ includeRichContainers: true }), {
        id: DOC_ID,
        edit: true
    });

    assert.match(res.content, new RegExp(`^\\[s ${SB_ID}\\] \\{\\{\\{col$`, 'm'));
    assert.match(res.content, new RegExp(`^  \\[b ${BQ_ID}\\] >$`, 'm'));
    assert.match(
        res.content,
        new RegExp(
            `^    \\[c ${CODE_ID}\\]\\n\`\`\`python\\ndef positive\\(xs\\):\\n    return \\[x for x in xs if x > 0\\]\\n# \\[p 20260101000099-fake001\\] fake\\n\`\`\`$`,
            'm'
        )
    );
    // Tabs/tab markers are extracted from textmark even in default auto mode
    assert.match(res.content, new RegExp(`^\\[tabs ${TABS_ID} textmark\\] ::: tabs$`, 'm'));
    assert.match(res.content, new RegExp(`^  \\[tab ${TAB_ID} textmark\\] @tab Tab One$`, 'm'));
});

test('get-block-content --edit respects explicit --format md / --format textmark and container --range self auto', async () => {
    const explicitMd = await getBlockContent.run(makeEditViewCtx(), { id: DOC_ID, edit: true, format: 'md' });
    const mdDetails = explicitMd.details as { format: string; blocks: Array<{ id: string; format: string | null; body: string }> };
    assert.equal(mdDetails.format, 'md');
    assert.equal(mdDetails.blocks.find((b) => b.id === RICH_P_ID)!.format, 'md');
    assert.match(mdDetails.blocks.find((b) => b.id === RICH_P_ID)!.body, /<sup>/);

    const explicitTm = await getBlockContent.run(makeEditViewCtx(), { id: DOC_ID, edit: true, format: 'textmark' });
    const tmDetails = explicitTm.details as { format: string; blocks: Array<{ id: string; format: string | null; body: string }> };
    assert.equal(tmDetails.format, 'textmark');
    assert.equal(tmDetails.blocks.find((b) => b.id === PARA_ID)!.format, 'textmark');
    assert.match(tmDetails.blocks.find((b) => b.id === PARA_ID)!.body, /data-type="a"/);

    // Non-document container --range self follows auto (tabs -> textmark, list -> md)
    const tabsSelf = await getBlockContent.run(makeEditViewCtx({ includeRichContainers: true }), {
        id: TABS_ID,
        edit: true,
        range: 'self'
    });
    const tabsBlock = (tabsSelf.details as any).blocks[0];
    assert.equal((tabsSelf.details as any).format, 'auto');
    assert.equal(tabsBlock.format, 'textmark');
    assert.match(tabsBlock.body, /^::: tabs/);

    const listSelf = await getBlockContent.run(makeEditViewCtx(), {
        id: LIST_ID,
        edit: true,
        range: 'self'
    });
    const listBlock = (listSelf.details as any).blocks[0];
    assert.equal(listBlock.format, 'md');
    assert.match(listBlock.body, /^- /);
});

test('get-block-content --edit degrades gracefully when I6 ref query fails or truncates', async () => {
    const failed = await getBlockContent.run(
        makeEditViewCtx({ refQueryError: new Error('ENDPOINT_DENIED') }),
        { id: DOC_ID, edit: true }
    );
    const failedDetails = failed.details as { warnings: string[]; blocks: Array<{ ref?: boolean }> };
    assert.ok(failedDetails.warnings.some((w) => w.startsWith('REF_HINTS_DEGRADED:')));
    assert.match(failed.content, /^note: inbound ref hints unavailable/m);
    assert.ok(failedDetails.blocks.every((b) => !b.ref));

    const manyRows = Array.from({ length: I6_REF_QUERY_CAP + 1 }, (_, i) => ({
        id: `20260101000000-src${String(i).padStart(4, '0')}`,
        box: 'box1',
        path: '/p.sy',
        def_block_id: RICH_P_ID
    }));
    const truncated = await getBlockContent.run(makeEditViewCtx({ refRows: manyRows }), { id: DOC_ID, edit: true });
    const truncDetails = truncated.details as { warnings: string[]; blocks: Array<{ id: string; ref?: boolean }> };
    assert.ok(truncDetails.warnings.some((w) => w.startsWith('REF_HINTS_DEGRADED:')));
    assert.equal(truncDetails.blocks.find((b) => b.id === RICH_P_ID)!.ref, true);
});

test('get-block-content --edit reports missing ancestors on mid-list page without inflating limit or failing on denied ancestor read', async () => {
    // Cursor at ITEM_ID starts the next page directly on PARA_ID (depth 2 inside LIST_ID > ITEM_ID)
    const page = await getBlockContent.run(makeEditViewCtx(), {
        id: DOC_ID,
        edit: true,
        range: 'children',
        limit: 1,
        cursor: ITEM_ID
    });
    const details = page.details as { blocks: Array<{ id: string }>; ancestors?: Array<{ id: string; type: string; marker?: string }> };
    assert.deepEqual(details.blocks.map((b) => b.id), [PARA_ID]);
    assert.deepEqual(details.ancestors, [
        { id: LIST_ID, type: 'l' },
        { id: ITEM_ID, type: 'i', marker: '- [x]' }
    ]);
    assert.match(page.content, new RegExp(`^ancestors: \\[l ${LIST_ID}\\] > \\[i ${ITEM_ID}\\] - \\[x\\]$`, 'm'));

    // Best-effort ancestor marker fetch failure must not fail the page
    const fallbackPage = await getBlockContent.run(makeEditViewCtx({ failAncestorKramdown: true }), {
        id: DOC_ID,
        edit: true,
        range: 'children',
        limit: 1,
        cursor: ITEM_ID
    });
    assert.match(fallbackPage.content, new RegExp(`^ancestors: \\[l ${LIST_ID}\\] > \\[i ${ITEM_ID}\\]$`, 'm'));
});

test('extractContainerMarker handles inline list IALs, uppercase task checkboxes, and avoids literal bracket false positives', () => {
    assert.equal(
        extractContainerMarker({
            type: 'i',
            mdKramdown: '- {: id="20261229172719-j9ttwma" custom-tag="v1"}bullet one\n  {: id="20261229172722-r870nfx"}'
        }),
        '-'
    );
    assert.equal(
        extractContainerMarker({
            type: 'i',
            mdKramdown: '2. {: id="20261229172719-xttpc42"}second item'
        }),
        '2.'
    );
    assert.equal(
        extractContainerMarker({
            type: 'i',
            mdKramdown: '- {: id="20261229172722-u06mv7e"}[X] done task',
            firstChildBody: 'done task'
        }),
        '- [x]'
    );
    assert.equal(
        extractContainerMarker({
            type: 'i',
            mdKramdown: '- {: id="20261229172722-c65egkf"}[ ] literal bracket',
            firstChildBody: '[ ] literal bracket'
        }),
        '-'
    );
    assert.equal(extractContainerMarker({ type: 's', mdKramdown: '{{{row\na\n}}}' }), '{{{row');
    assert.equal(extractContainerMarker({ type: 'b', mdKramdown: '> hi' }), '>');
});

test('get-block-content --edit on heading expands physical children without duplicating blocks', async () => {
    const res = await getBlockContent.run(makeEditViewCtx(), { id: H1_ID, edit: true, range: 'children', format: 'textmark' });
    const details = res.details as { blocks: Array<{ id: string }> };
    const ids = details.blocks.map((b) => b.id);
    assert.deepEqual(ids, [LIST_ID, ITEM_ID, PARA_ID, RICH_P_ID]);
    assert.equal(new Set(ids).size, ids.length);
    assert.match(res.content, /data-type="inline-memo"/);
});

test('following edit-view next commands visits the original range exactly once across nested boundaries', async () => {
    for (const [id, range] of [[DOC_ID, 'children'], [H1_ID, 'children'], [H1_ID, 'after'], [TABLE_ID, 'before']] as const) {
        const options = { id, range, edit: true, format: 'textmark' as const };
        const ctx = makeEditViewCtx();
        const full = await getBlockContent.run(ctx, { ...options, limit: -1 });
        const expected = (full.details as any).blocks;
        for (const limit of [1, 2, 3]) {
            let page = await getBlockContent.run(ctx, { ...options, limit });
            const seen: unknown[] = [];
            for (;;) {
                const { blocks, truncated, nextCursor } = page.details as any;
                assert.ok(blocks.length && blocks.length <= limit);
                if (range === 'before') seen.unshift(...blocks);
                else seen.push(...blocks);
                assert.ok(seen.length <= expected.length, 'continuation repeated a page');
                const next = /^next: siyuan-cli tool get-block-content (.+)$/m.exec(page.content);
                if (!truncated) {
                    assert.equal(next, null);
                    assert.equal(nextCursor, undefined);
                    break;
                }
                assert.ok(next);
                const { positionals, values } = parseArgs({
                    args: next[1]!.split(' '), allowPositionals: true,
                    options: { range: { type: 'string' }, edit: { type: 'string' }, format: { type: 'string' },
                        limit: { type: 'string' }, cursor: { type: 'string' } }
                });
                assert.equal(positionals[0], id);
                assert.equal(values.range, range);
                assert.equal(values.format, 'textmark');
                assert.equal(values.cursor, nextCursor);
                page = await getBlockContent.run(ctx, {
                    ...values, id: positionals[0], limit: Number(values.limit), edit: values.edit === 'true'
                });
            }
            assert.deepEqual(seen, expected);
        }
    }
});

test('edit continuation rejects a cursor outside the original range instead of restarting', async () => {
    const read = (opts: object) => getBlockContent.run(makeEditViewCtx(), { id: H1_ID, cursor: TABLE_ID, ...opts });
    await assert.rejects(() => read({ edit: true, range: 'children' }), /cursor.*range/i);
    await assert.rejects(() => read({ edit: true, range: 'context' }), /cursor/i);
    await assert.rejects(() => read({ range: 'children' }), /cursor/i);
});
