import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePatchDsl } from '../src/tool/patch/parser.ts';
import { prepareEditPlan } from '../src/tool/patch/planner.ts';
import { executeEditPlan } from '../src/tool/patch/executor.ts';
import { verifyExecutedPlan } from '../src/tool/patch/verify.ts';
import { CliError } from '../src/shared/errors.ts';
import { KernelError } from '../src/shared/client.ts';

const DOC = '20260101000000-doc0001';
const P1 = '20260101000001-par0001';
const P2 = '20260101000002-par0002';
const LIST = '20260101000003-lst0001';
const ITEM = '20260101000004-itm0001';
const ITEM_P = '20260101000005-par0003';
const RICH_P = '20260101000006-par0004';
const TABLE = '20260101000007-tbl0001';
const TABS = '20260101000008-tab0000';
const TAB_ITEM = '20260101000009-tab0001';
const TAB_P = '20260101000010-par0005';
const AV = '20260101000011-av00001';

interface MockDocOptions {
    version?: string;
    refs?: Array<{ def_block_id: string }>;
    spans?: Array<{ block_id: string; ial: string }>;
    extraAttrs?: Record<string, Record<string, string>>;
    failOnCallIndex?: number;
    failWithKernelError?: boolean;
}

function makeDocCtx(options: MockDocOptions = {}) {
    const version = options.version ?? '3.8.10';
    const writeCalls: Array<{ endpoint: string; payload: unknown }> = [];
    let writeIdx = 0;

    const treeInfos: Record<string, Record<string, unknown>> = {
        [DOC]: { id: DOC, type: 'NodeDocument' },
        [P1]: { id: P1, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument', nextID: P2 },
        [P2]: { id: P2, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument', previousID: P1, nextID: LIST },
        [LIST]: { id: LIST, type: 'NodeList', parentID: DOC, parentType: 'NodeDocument', previousID: P2, nextID: RICH_P },
        [ITEM]: { id: ITEM, type: 'NodeListItem', parentID: LIST, parentType: 'NodeList' },
        [ITEM_P]: { id: ITEM_P, type: 'NodeParagraph', parentID: ITEM, parentType: 'NodeListItem' },
        [RICH_P]: { id: RICH_P, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument', previousID: LIST, nextID: TABLE },
        [TABLE]: { id: TABLE, type: 'NodeTable', parentID: DOC, parentType: 'NodeDocument', previousID: RICH_P, nextID: TABS },
        [TABS]: { id: TABS, type: 'NodeTabs', parentID: DOC, parentType: 'NodeDocument', previousID: TABLE, nextID: AV },
        [TAB_ITEM]: { id: TAB_ITEM, type: 'NodeTabItem', parentID: TABS, parentType: 'NodeTabs' },
        [TAB_P]: { id: TAB_P, type: 'NodeParagraph', parentID: TAB_ITEM, parentType: 'NodeTabItem' },
        [AV]: { id: AV, type: 'NodeAttributeView', parentID: DOC, parentType: 'NodeDocument', previousID: TABS }
    };

    const mdData: Record<string, string> = {
        [P1]: `Alpha beta gamma\n{: id="${P1}"}`,
        [P2]: `Unique target sentence here\n{: id="${P2}"}`,
        [LIST]: `- Item body\n{: id="${LIST}"}`,
        [ITEM]: `- Item body\n{: id="${ITEM}"}`,
        [ITEM_P]: `Item body\n{: id="${ITEM_P}"}`,
        [RICH_P]: `Check **styled** word\n{: id="${RICH_P}"}`,
        [TABLE]: `| a |\n| --- |\n| b |\n{: id="${TABLE}"}`,
        [TABS]: `::: tabs\n@tab A\nTab paragraph\n:::\n{: id="${TABS}"}`,
        [TAB_ITEM]: `@tab A\nTab paragraph\n{: id="${TAB_ITEM}"}`,
        [TAB_P]: `Tab paragraph\n{: id="${TAB_P}"}`,
        [AV]: `<div data-type="NodeAttributeView" data-av-id="20260101000099-avdata1"></div>\n{: id="${AV}"}`
    };

    const tmData: Record<string, string> = {
        ...mdData,
        [RICH_P]: `Check <span data-type="text" style="color: red;">styled</span> word\n{: id="${RICH_P}"}`,
        [TABLE]: `| a |\n| --- |\n| {: table-cell-rich="eyJzcGVjIjoxfQ"}b |\n{: id="${TABLE}" custom-sy-table-rich="1"}`
    };

    const attrs: Record<string, Record<string, string>> = {
        [P1]: { 'custom-owner': 'alice' },
        [TABLE]: { 'custom-sy-table-rich': '1' },
        ...(options.extraAttrs ?? {})
    };

    const ctx = {
        args: {},
        workspaceIdentity: { name: 'dev', baseUrl: 'http://127.0.0.1:6806' },
        async callEndpoint(endpoint: string, payload: Record<string, unknown>) {
            if (endpoint === 'system.version') return version;
            if (endpoint === 'block.getBlockInfo') {
                return { rootID: DOC, rootTitle: 'Test Doc', box: 'box1', path: `/${DOC}.sy` };
            }
            if (endpoint === 'block.getDocBlocksOrders') {
                return [P1, P2, LIST, ITEM, ITEM_P, RICH_P, TABLE, TABS, TAB_ITEM, TAB_P, AV];
            }
            if (endpoint === 'block.getBlockTreeInfos') {
                const ids = payload.ids as string[];
                const out: Record<string, unknown> = {};
                for (const id of ids) {
                    if (treeInfos[id]) out[id] = treeInfos[id];
                }
                return out;
            }
            if (endpoint === 'block.getBlockKramdowns') {
                const ids = payload.ids as string[];
                const src = payload.mode === 'textmark' ? tmData : mdData;
                const out: Record<string, string> = {};
                for (const id of ids) out[id] = src[id] ?? '';
                return out;
            }
            if (endpoint === 'attr.batchGetBlockAttrs') {
                const ids = payload.ids as string[];
                const out: Record<string, Record<string, string>> = {};
                for (const id of ids) out[id] = attrs[id] ?? {};
                return out;
            }
            if (endpoint === 'query.sql') {
                const stmt = String(payload.stmt);
                if (stmt.includes('FROM refs')) return options.refs ?? [];
                if (stmt.includes('FROM spans')) return options.spans ?? [];
                return [];
            }

            // Write calls
            writeIdx++;
            if (options.failOnCallIndex === writeIdx) {
                if (options.failWithKernelError) {
                    throw new KernelError(-1, 'kernel rejected op', endpoint);
                }
                throw new Error('socket hang up');
            }
            writeCalls.push({ endpoint, payload });
            if (endpoint === 'block.batchUpdateBlock') {
                const blocks = payload.blocks as Array<{ id: string; data: string }>;
                for (const b of blocks) {
                    tmData[b.id] = `${b.data}\n{: id="${b.id}"}`;
                    mdData[b.id] = `${b.data}\n{: id="${b.id}"}`;
                }
                return [{ timestamp: 1, doOperations: [] }];
            }
            if (endpoint === 'attr.batchSetBlockAttrs') {
                return null;
            }
            if (endpoint === 'block.insertBlock' || endpoint === 'block.appendBlock' || endpoint === 'block.prependBlock') {
                const createdId = `202601010000${String(50 + writeIdx).padStart(2, '0')}-new000${writeIdx}`;
                treeInfos[createdId] = { id: createdId, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument' };
                return [{ timestamp: 1, doOperations: [{ action: 'insert', id: createdId }] }];
            }
            if (endpoint === 'block.deleteBlock') {
                delete treeInfos[String(payload.id)];
                return null;
            }
            throw new Error(`Unexpected endpoint: ${endpoint}`);
        }
    } as any;

    return { ctx, writeCalls, treeInfos, tmData, attrs };
}

test('planner enforces order-independent conflicts regardless of DSL order', async () => {
    const pairs = [
        [`@@ delete ${LIST}\n\n@@ set ${ITEM_P}\nnew`, `@@ set ${ITEM_P}\nnew\n\n@@ delete ${LIST}`],
        [`@@ delete ${P1}\n\n@@ after ${P1}\nnew`, `@@ after ${P1}\nnew\n\n@@ delete ${P1}`],
        [`@@ prepend ${P1}\nnew`, `@@ prepend ${P1}\nnew`],
        [
            `@@ text ${P1}\n<<<\nAlpha beta\n===\nOne\n>>>\n\n@@ text ${P1}\n<<<\nbeta gamma\n===\nTwo\n>>>`,
            `@@ text ${P1}\n<<<\nbeta gamma\n===\nTwo\n>>>\n\n@@ text ${P1}\n<<<\nAlpha beta\n===\nOne\n>>>`
        ]
    ];

    const { ctx } = makeDocCtx();
    for (const [a, b] of pairs) {
        const resA = await prepareEditPlan(ctx, { docId: DOC, ops: parsePatchDsl(a).ops });
        const resB = await prepareEditPlan(ctx, { docId: DOC, ops: parsePatchDsl(b).ops });
        assert.equal(resA.ok, false);
        assert.equal(resB.ok, false);
    }
});

test('planner supports non-overlapping multi-text on same block, special-block anchors, and declaration-ordered inserts', async () => {
    const dsl = [
        `@@ text ${P1}`,
        '<<<',
        'Alpha',
        '===',
        'ALPHA',
        '>>>',
        '',
        `@@ text ${P1}`,
        '<<<',
        'gamma',
        '===',
        'GAMMA',
        '>>>',
        '',
        '@@ text',
        '<<<',
        'Unique target',
        '===',
        'Updated target',
        '>>>',
        '',
        // Special rich table and AV can be used as anchors without being rewritten!
        `@@ after ${TABLE}`,
        'First after table',
        '',
        `@@ after ${TABLE}`,
        'Second after table',
        '',
        `@@ before ${AV}`,
        'First before AV',
        '',
        `@@ before ${AV}`,
        'Second before AV'
    ].join('\n');

    const { ctx, writeCalls } = makeDocCtx();
    const res = await prepareEditPlan(ctx, { docId: DOC, ops: parsePatchDsl(dsl).ops });
    assert.equal(res.ok, true);
    if (!res.ok) return;

    assert.equal(res.plan.highRisk, false);
    assert.equal(res.plan.requiredKernelVersion, '3.8.8');

    // Verify `after TABLE` calls are reversed (Second then First => TABLE, First, Second)
    // and `before AV` calls are forward (First then Second => First, Second, AV)
    const insertCalls = res.plan.endpointCalls.filter((c) => c.endpoint === 'block.insertBlock');
    assert.deepEqual(
        insertCalls.map((c) => c.payload),
        [
            { previousID: TABLE, data: 'Second after table', dataType: 'markdown' },
            { previousID: TABLE, data: 'First after table', dataType: 'markdown' },
            { nextID: AV, data: 'First before AV', dataType: 'markdown' },
            { nextID: AV, data: 'Second before AV', dataType: 'markdown' }
        ]
    );

    const exec = await executeEditPlan(ctx, res.plan);
    assert.equal(exec.completed.length, res.plan.endpointCalls.length);
    assert.equal(writeCalls[0]!.endpoint, 'block.batchUpdateBlock');
    assert.deepEqual(
        (writeCalls[0]!.payload as any).blocks.map((b: any) => ({ id: b.id, data: b.data, lockType: b.lockType })),
        [
            { id: P1, data: 'ALPHA beta GAMMA', lockType: true },
            { id: P2, data: 'Updated target sentence here', lockType: true }
        ]
    );
    // Preserved custom attr on P1 restored
    assert.equal(writeCalls[1]!.endpoint, 'attr.batchSetBlockAttrs');

    const verify = await verifyExecutedPlan(ctx, res.plan, exec.createdBlockIds);
    assert.equal(verify.passed, true);
});

test('planner rejects rich-inline set without textmark (with inline textmark source) and rejects protected set-container', async () => {
    const { ctx } = makeDocCtx({
        refs: [{ def_block_id: ITEM_P }]
    });

    const richSet = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ set ${RICH_P}\nPlain replacement`).ops
    });
    assert.equal(richSet.ok, false);
    if (!richSet.ok) {
        assert.equal(richSet.issues[0]!.code, 'REQUIRES_TEXTMARK');
        assert.match(richSet.issues[0]!.textmarkSource ?? '', /<span data-type="text"/);
    }

    // Explicit textmark succeeds
    const richSetTm = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ set ${RICH_P} textmark\nCheck <span data-type="text" style="color: blue;">styled</span> word`).ops
    });
    assert.equal(richSetTm.ok, true);

    // set-container on LIST with referenced child ITEM_P rejected
    const containerProtected = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ set-container ${LIST}\n- Reordered`).ops
    });
    assert.equal(containerProtected.ok, false);
    if (!containerProtected.ok) {
        assert.equal(containerProtected.issues[0]!.code, 'CONTAINER_HAS_PROTECTED_DESCENDANTS');
    }

    // Cannot delete sole child of tab item
    const soleTabDel = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ delete ${TAB_P}`).ops
    });
    assert.equal(soleTabDel.ok, false);
    if (!soleTabDel.ok) {
        assert.equal(soleTabDel.issues[0]!.code, 'CANNOT_EMPTY_TAB_ITEM');
    }
});

test('planner enforces kernel version gates (3.8.0 for updates, 3.8.8 for structural writes)', async () => {
    const updateOps = parsePatchDsl(`@@ set ${P1}\nUpdated`).ops;
    const structOps = parsePatchDsl(`@@ after ${P1}\nInserted`).ops;

    // 3.8.7 allows update-only, rejects structural insert
    const ctx387 = makeDocCtx({ version: '3.8.7' }).ctx;
    assert.equal((await prepareEditPlan(ctx387, { docId: DOC, ops: updateOps })).ok, true);
    const rej387 = await prepareEditPlan(ctx387, { docId: DOC, ops: structOps });
    assert.equal(rej387.ok, false);
    if (!rej387.ok) assert.equal(rej387.issues[0]!.code, 'UNSUPPORTED_KERNEL_VERSION');

    // 3.7.9 rejects even update-only
    const ctx379 = makeDocCtx({ version: '3.7.9' }).ctx;
    const rej379 = await prepareEditPlan(ctx379, { docId: DOC, ops: updateOps });
    assert.equal(rej379.ok, false);
    if (!rej379.ok) assert.equal(rej379.issues[0]!.code, 'UNSUPPORTED_KERNEL_VERSION');
});

test('executor stops on first error and distinguishes completed, failed outcome, and skipped steps', async () => {
    const dsl = `@@ set ${P1}\nUpdated\n\n@@ after ${P1}\nNew 1\n\n@@ delete ${P2}`;
    const { ctx } = makeDocCtx({ failOnCallIndex: 3, failWithKernelError: false });
    const prep = await prepareEditPlan(ctx, { docId: DOC, ops: parsePatchDsl(dsl).ops });
    assert.equal(prep.ok, true);
    if (!prep.ok) return;

    // Endpoint calls: 1=batchUpdateBlock, 2=batchSetBlockAttrs(P1), 3=insertBlock, 4=deleteBlock
    await assert.rejects(
        () => executeEditPlan(ctx, prep.plan),
        (err: unknown) => {
            assert.ok(err instanceof CliError);
            assert.equal(err.errorType, 'PATCH_PARTIAL_FAILURE');
            const d = err.details as any;
            assert.equal(d.completed.length, 2);
            assert.equal(d.failed.stepIndex, 3);
            assert.equal(d.failed.outcome, 'state_unknown');
            assert.equal(d.skipped.length, 1);
            assert.equal(d.skipped[0].endpoint, 'block.deleteBlock');
            return true;
        }
    );

    // Kernel error on step 1 -> PATCH_EXECUTION_FAILED (partial=false, rejected_by_kernel)
    const { ctx: ctxK } = makeDocCtx({ failOnCallIndex: 1, failWithKernelError: true });
    await assert.rejects(
        () => executeEditPlan(ctxK, prep.plan),
        (err: unknown) => {
            assert.ok(err instanceof CliError);
            assert.equal(err.errorType, 'PATCH_EXECUTION_FAILED');
            const d = err.details as any;
            assert.equal(d.partial, false);
            assert.equal(d.failed.outcome, 'rejected_by_kernel');
            assert.equal(d.completed.length, 0);
            return true;
        }
    );
});
