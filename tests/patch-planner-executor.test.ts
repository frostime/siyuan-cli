import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePatchDsl } from '../src/tool/patch/parser.ts';
import { prepareEditPlan, verifyPlanFreshness } from '../src/tool/patch/planner.ts';
import { executeEditPlan } from '../src/tool/patch/executor.ts';
import { verifyExecutedPlan } from '../src/tool/patch/verify.ts';
import { tool as patchTool } from '../src/tool/builtins/patch.ts';
import { tool as getBlockContent } from '../src/tool/builtins/get-block-content.ts';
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
    const docOrder = [P1, P2, LIST, ITEM, ITEM_P, RICH_P, TABLE, TABS, TAB_ITEM, TAB_P, AV];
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
                return [...docOrder];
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
                const prevId = typeof payload.previousID === 'string' ? payload.previousID : undefined;
                const nextId = typeof payload.nextID === 'string' ? payload.nextID : undefined;
                const explicitParentId = typeof payload.parentID === 'string' ? payload.parentID : undefined;
                const parentId =
                    explicitParentId ??
                    (prevId ? String(treeInfos[prevId]?.parentID ?? DOC) : undefined) ??
                    (nextId ? String(treeInfos[nextId]?.parentID ?? DOC) : undefined) ??
                    DOC;
                const parentType = String(treeInfos[parentId]?.type ?? 'NodeDocument');
                treeInfos[createdId] = { id: createdId, type: 'NodeParagraph', parentID: parentId, parentType };
                if (prevId) {
                    const idx = docOrder.indexOf(prevId);
                    if (idx !== -1) docOrder.splice(idx + 1, 0, createdId);
                    else docOrder.push(createdId);
                } else if (nextId) {
                    const idx = docOrder.indexOf(nextId);
                    if (idx !== -1) docOrder.splice(idx, 0, createdId);
                    else docOrder.push(createdId);
                } else if (endpoint === 'block.prependBlock') {
                    const firstChildIdx = docOrder.findIndex((id) => treeInfos[id]?.parentID === parentId);
                    if (firstChildIdx !== -1) docOrder.splice(firstChildIdx, 0, createdId);
                    else docOrder.push(createdId);
                } else {
                    docOrder.push(createdId);
                }
                return [{ timestamp: 1, doOperations: [{ action: 'insert', id: createdId }] }];
            }
            if (endpoint === 'block.deleteBlock') {
                delete treeInfos[String(payload.id)];
                const idx = docOrder.indexOf(String(payload.id));
                if (idx !== -1) docOrder.splice(idx, 1);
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

test('standalone @@ delete on nested list item fingerprints real parent content and passes immediate freshness check', async () => {
    const { ctx } = makeDocCtx();
    const prep = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ delete ${ITEM}`).ops
    });
    assert.equal(prep.ok, true);
    if (!prep.ok) return;

    // Parent LIST must have a real contentHash (not empty string hash) and immediately pass verifyPlanFreshness
    assert.ok(prep.plan.fingerprints[LIST]?.contentHash);
    const freshness = await verifyPlanFreshness(ctx, prep.plan);
    assert.deepEqual(freshness, { fresh: true });
});

test('planner fails closed when live content/attrs are missing or filtered (no fabricated defaults)', async () => {
    const { ctx } = makeDocCtx();
    const filteredCtx = {
        ...ctx,
        async callEndpoint(endpoint: string, payload: Record<string, unknown>) {
            const res = await ctx.callEndpoint(endpoint, payload);
            if (endpoint === 'block.getBlockKramdowns') {
                delete (res as Record<string, string>)[P1];
            }
            return res;
        }
    } as any;

    await assert.rejects(
        () => prepareEditPlan(filteredCtx, { docId: DOC, ops: parsePatchDsl(`@@ set ${P1}\nUpdated`).ops }),
        (err: unknown) => err instanceof CliError && err.errorType === 'BLOCK_READ_INCOMPLETE'
    );
});

test('planner rejects combined deletes emptying a multi-child tab and detects newly added inbound refs on confirm', async () => {
    const TAB_P2 = '20260101000012-par0006';
    const refs: Array<{ def_block_id: string }> = [];
    const { ctx, treeInfos, tmData } = makeDocCtx({ refs });
    // Add a second paragraph inside TAB_ITEM
    treeInfos[TAB_P2] = { id: TAB_P2, type: 'NodeParagraph', parentID: TAB_ITEM, parentType: 'NodeTabItem' };
    tmData[TAB_P2] = `Second tab para\n{: id="${TAB_P2}"}`;
    const multiTabCtx = {
        ...ctx,
        async callEndpoint(endpoint: string, payload: Record<string, unknown>) {
            if (endpoint === 'block.getDocBlocksOrders') {
                return [P1, P2, LIST, ITEM, ITEM_P, RICH_P, TABLE, TABS, TAB_ITEM, TAB_P, TAB_P2, AV];
            }
            if (endpoint === 'block.getBlockKramdowns') {
                const res = (await ctx.callEndpoint(endpoint, payload)) as Record<string, string>;
                if ((payload.ids as string[]).includes(TAB_P2)) res[TAB_P2] = tmData[TAB_P2]!;
                return res;
            }
            return await ctx.callEndpoint(endpoint, payload);
        }
    } as any;

    // Combined delete of both TAB_P and TAB_P2 must be rejected
    const emptyTab = await prepareEditPlan(multiTabCtx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ delete ${TAB_P}\n\n@@ delete ${TAB_P2}`).ops
    });
    assert.equal(emptyTab.ok, false);
    if (!emptyTab.ok) assert.equal(emptyTab.issues[0]!.code, 'CANNOT_EMPTY_TAB_ITEM');

    // Confirm freshness re-checks newly added inbound ref on set-container / delete
    const delPrep = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ delete ${P2}`).ops
    });
    assert.equal(delPrep.ok, true);
    if (!delPrep.ok) return;
    refs.push({ def_block_id: P2 });
    const staleRes = await verifyPlanFreshness(ctx, delPrep.plan);
    assert.equal(staleRes.fresh, false);
    if (!staleRes.fresh) {
        assert.match(staleRes.staleBlocks[0]!.reason, /inbound references changed/);
    }
});

test('planner rejects mixed-anchor inserts into the same physical gap (adjacent before/after, prepend/before, append/after)', async () => {
    const { ctx } = makeDocCtx();
    for (const dsl of [
        `@@ before ${P2}\nFirst\n\n@@ after ${P1}\nSecond`,
        `@@ prepend ${DOC}\nFirst\n\n@@ before ${P1}\nSecond`,
        `@@ append ${DOC}\nFirst\n\n@@ after ${AV}\nSecond`
    ]) {
        const res = await prepareEditPlan(ctx, { docId: DOC, ops: parsePatchDsl(dsl).ops });
        assert.equal(res.ok, false, `Expected AMBIGUOUS_INSERT_SLOT for:\n${dsl}`);
        if (!res.ok) assert.equal(res.issues[0]!.code, 'AMBIGUOUS_INSERT_SLOT');
    }
});

test('verifyExecutedPlan catches short Chinese / head no-op updates, unobserved inserts without IDs, and read-back errors with non-zero CliError', async () => {
    // 1. Short 2-char Chinese update that had no effect in live tree
    const { ctx, tmData } = makeDocCtx();
    tmData[P1] = `测试\n{: id="${P1}"}`;
    const zhCtx = {
        ...ctx,
        async callEndpoint(endpoint: string, payload: Record<string, unknown>) {
            if (endpoint === 'block.getBlockKramdowns') {
                const ids = payload.ids as string[];
                const out: Record<string, string> = {};
                for (const id of ids) out[id] = id === P1 ? `测试\n{: id="${P1}"}` : '';
                return out;
            }
            return await ctx.callEndpoint(endpoint, payload);
        }
    } as any;

    const zhPrep = await prepareEditPlan(zhCtx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ text ${P1}\n<<<\n测试\n===\n修改\n>>>`).ops
    });
    assert.equal(zhPrep.ok, true);
    if (!zhPrep.ok) return;

    // Live block still reads "测试" -> verifyExecutedPlan MUST throw PATCH_VERIFICATION_FAILED
    await assert.rejects(
        () => verifyExecutedPlan(zhCtx, zhPrep.plan, []),
        (err: unknown) =>
            err instanceof CliError &&
            err.errorType === 'PATCH_VERIFICATION_FAILED' &&
            (err.details as any).writesOccurred === true &&
            /do NOT replay/i.test(err.message)
    );

    // 2. Insert with empty createdBlockIds and no new child observed under parent MUST fail
    const insPrep = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ after ${P1}\nInserted paragraph`).ops
    });
    assert.equal(insPrep.ok, true);
    if (!insPrep.ok) return;

    await assert.rejects(
        () => verifyExecutedPlan(ctx, insPrep.plan, []),
        (err: unknown) =>
            err instanceof CliError &&
            err.errorType === 'PATCH_VERIFICATION_FAILED' &&
            (err.details as any).verification.issues.some((i: any) => i.code === 'VERIFY_INSERT_NOT_OBSERVED')
    );

    // 3. Read-back error during verify MUST throw PATCH_VERIFICATION_FAILED with writesOccurred=true
    const brokenReadCtx = {
        ...ctx,
        async callEndpoint() {
            throw new Error('kernel connection reset');
        }
    } as any;
    await assert.rejects(
        () => verifyExecutedPlan(brokenReadCtx, insPrep.plan, []),
        (err: unknown) =>
            err instanceof CliError &&
            err.errorType === 'PATCH_VERIFICATION_FAILED' &&
            (err.details as any).writesOccurred === true &&
            /do NOT replay/i.test(err.message)
    );
});

test('planner rejects @@ text <doc-id> explicitly (never silent 0/0) and blocks non-restorable IAL attrs', async () => {
    const { ctx } = makeDocCtx({
        extraAttrs: {
            [P2]: { 'text-align': 'center', icon: '1f4dd' },
            [TABS]: { 'tabs-position': 'left' }
        }
    });

    // @@ text <doc-id> must reject with DOCUMENT_ROOT_FORBIDDEN, never produce 0/0 ready plan
    const docText = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ text ${DOC}\n<<<\nAlpha\n===\nBeta\n>>>`).ops
    });
    assert.equal(docText.ok, false);
    if (!docText.ok) assert.equal(docText.issues[0]!.code, 'DOCUMENT_ROOT_FORBIDDEN');

    // Non-restorable attrs on target block rejected for text, set, and set-container
    const unrestorableText = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ text ${P2}\n<<<\nUnique\n===\nUpdated\n>>>`).ops
    });
    assert.equal(unrestorableText.ok, false);
    if (!unrestorableText.ok) assert.equal(unrestorableText.issues[0]!.code, 'UNRESTORABLE_BLOCK_ATTRS');

    const unrestorableSet = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ set ${P2}\nNew text`).ops
    });
    assert.equal(unrestorableSet.ok, false);
    if (!unrestorableSet.ok) assert.equal(unrestorableSet.issues[0]!.code, 'UNRESTORABLE_BLOCK_ATTRS');

    const unrestorableContainer = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ set-container ${TABS} textmark\n::: tabs\n@tab A\nBody\n:::`).ops
    });
    assert.equal(unrestorableContainer.ok, false);
    if (!unrestorableContainer.ok) assert.equal(unrestorableContainer.issues[0]!.code, 'UNRESTORABLE_BLOCK_ATTRS');

    // General rich-inline @@ text on RICH_P (replacing visible word inside styled span) still succeeds!
    const richInlineEdit = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ text ${RICH_P} textmark\n<<<\nstyled\n===\nupdated\n>>>`).ops
    });
    assert.equal(richInlineEdit.ok, true);
    if (richInlineEdit.ok) {
        const upd = richInlineEdit.plan.actions[0]!;
        assert.equal(upd.kind, 'update');
        if (upd.kind === 'update') {
            assert.equal(upd.newData, 'Check <span data-type="text" style="color: red;">updated</span> word');
        }
    }
});

test('R2 planner rejects @@ after on self-folded headings (fold=1 && heading-fold!=1) and binds doc box/path', async () => {
    const H_FOLDED = '20260101000020-hd00001';
    const H_LEGACY = '20260101000021-hd00002';
    const base = makeDocCtx();
    // Inject two headings into the mock tree
    base.treeInfos[H_FOLDED] = { id: H_FOLDED, type: 'NodeHeading', parentID: DOC, parentType: 'NodeDocument' };
    base.treeInfos[H_LEGACY] = { id: H_LEGACY, type: 'NodeHeading', parentID: DOC, parentType: 'NodeDocument' };
    base.tmData[H_FOLDED] = `# Folded\n{: id="${H_FOLDED}" fold="1"}`;
    base.tmData[H_LEGACY] = `## Legacy\n{: id="${H_LEGACY}" fold="1" heading-fold="1"}`;
    base.attrs[H_FOLDED] = { fold: '1' };
    base.attrs[H_LEGACY] = { fold: '1', 'heading-fold': '1' };

    let currentBox = 'box1';
    let currentPath = `/${DOC}.sy`;
    const wrappedCtx = {
        ...base.ctx,
        async callEndpoint(endpoint: string, payload: Record<string, unknown>) {
            if (endpoint === 'block.getBlockInfo') {
                return { rootID: DOC, rootTitle: 'Test Doc', box: currentBox, path: currentPath };
            }
            if (endpoint === 'block.getDocBlocksOrders') {
                const orig = (await base.ctx.callEndpoint(endpoint, payload)) as string[];
                return [H_FOLDED, H_LEGACY, ...orig];
            }
            if (endpoint === 'block.getBlockKramdowns' && payload.mode === 'md') {
                const orig = (await base.ctx.callEndpoint(endpoint, payload)) as Record<string, string>;
                return { ...orig, [H_FOLDED]: '# Folded', [H_LEGACY]: '## Legacy' };
            }
            return base.ctx.callEndpoint(endpoint, payload);
        }
    } as any;

    // Self-folded heading (fold=1, heading-fold!=1) rejects @@ after
    const foldedAfter = await prepareEditPlan(wrappedCtx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ after ${H_FOLDED}\nInserted`).ops
    });
    assert.equal(foldedAfter.ok, false);
    if (!foldedAfter.ok) assert.equal(foldedAfter.issues[0]!.code, 'FOLDED_HEADING_AFTER_UNSUPPORTED');

    // Legacy descendant marker (fold=1 && heading-fold=1) is NOT self-folded and remains allowed
    const legacyAfter = await prepareEditPlan(wrappedCtx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ after ${H_LEGACY}\nInserted`).ops
    });
    assert.equal(legacyAfter.ok, true);
    if (!legacyAfter.ok) return;
    assert.equal(legacyAfter.plan.docBox, 'box1');
    assert.equal(legacyAfter.plan.docPath, `/${DOC}.sy`);

    // Moving document to another notebook/path fails verifyPlanFreshness
    currentBox = 'box2';
    const moved = await verifyPlanFreshness(wrappedCtx, legacyAfter.plan);
    assert.equal(moved.fresh, false);
    if (!moved.fresh) {
        assert.match(moved.staleBlocks[0]!.reason, /notebook changed/i);
    }
});

test('R2 pre-delete verification halts before deletes on truncation or unverifiable insert IDs, and insert order is checked by opIndex', async () => {
    // 1. Mixed update + delete where update is silently truncated -> pre-delete verify blocks deleteBlock!
    const { ctx, writeCalls, tmData } = makeDocCtx();
    const prep = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ set ${P1}\nLine one\nLine two\n\n@@ delete ${P2}`).ops
    });
    assert.equal(prep.ok, true);
    if (!prep.ok) return;

    const truncCtx = {
        ...ctx,
        async callEndpoint(endpoint: string, payload: Record<string, unknown>) {
            if (endpoint === 'block.batchUpdateBlock') {
                writeCalls.push({ endpoint, payload });
                // Kernel silently drops "Line two"
                tmData[P1] = `Line one\n{: id="${P1}"}`;
                return [{ timestamp: 1, doOperations: [] }];
            }
            if (endpoint === 'block.getBlockKramdowns') {
                const ids = payload.ids as string[];
                const out: Record<string, string> = {};
                for (const id of ids) out[id] = id === P1 ? `Line one\n{: id="${P1}"}` : (tmData[id] ?? '');
                return out;
            }
            return ctx.callEndpoint(endpoint, payload);
        }
    } as any;

    await assert.rejects(
        () =>
            executeEditPlan(truncCtx, prep.plan, undefined, {
                beforeDeletes: async ({ completed, createdBlockIds, skippedDeletes }) => {
                    await verifyExecutedPlan(truncCtx, prep.plan, createdBlockIds, {
                        phase: 'pre-delete',
                        completed,
                        skippedDeletes
                    });
                }
            }),
        (err: unknown) =>
            err instanceof CliError &&
            err.errorType === 'PATCH_VERIFICATION_FAILED' &&
            (err.details as any).partial === true &&
            (err.details as any).skipped.length === 1 &&
            (err.details as any).skipped[0].endpoint === 'block.deleteBlock'
    );
    assert.equal(writeCalls.some((c) => c.endpoint === 'block.deleteBlock'), false, 'deleteBlock must not run after failed pre-delete verify');

    // 2. Same-slot insert order mismatch is caught via opIndex mapping
    const { ctx: orderCtx, treeInfos: orderTree } = makeDocCtx();
    const insPrep = await prepareEditPlan(orderCtx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ after ${P1}\nFirst\n\n@@ after ${P1}\nSecond`).ops
    });
    assert.equal(insPrep.ok, true);
    if (!insPrep.ok) return;

    const op1 = insPrep.plan.actions[0]!;
    const op2 = insPrep.plan.actions[1]!;
    assert.equal(op1.kind, 'insert');
    assert.equal(op2.kind, 'insert');
    if (op1.kind !== 'insert' || op2.kind !== 'insert') return;

    const NEW_1 = '20260101000081-new0001';
    const NEW_2 = '20260101000082-new0002';
    orderTree[NEW_1] = { id: NEW_1, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument' };
    orderTree[NEW_2] = { id: NEW_2, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument' };
    const reversedOrderCtx = {
        ...orderCtx,
        async callEndpoint(endpoint: string, payload: Record<string, unknown>) {
            if (endpoint === 'block.getDocBlocksOrders') {
                // NEW_2 landed BEFORE NEW_1 (reversed!)
                return [P1, NEW_2, NEW_1, P2, LIST, ITEM, ITEM_P, RICH_P, TABLE, TABS, TAB_ITEM, TAB_P, AV];
            }
            return orderCtx.callEndpoint(endpoint, payload);
        }
    } as any;

    await assert.rejects(
        () =>
            verifyExecutedPlan(reversedOrderCtx, insPrep.plan, [NEW_2, NEW_1], {
                phase: 'full',
                completed: [
                    { stepIndex: 1, label: 'ins2', endpoint: 'block.insertBlock', targetIds: [P1], opIndex: op2.opIndex, createdBlockIds: [NEW_2] },
                    { stepIndex: 2, label: 'ins1', endpoint: 'block.insertBlock', targetIds: [P1], opIndex: op1.opIndex, createdBlockIds: [NEW_1] }
                ]
            }),
        (err: unknown) =>
            err instanceof CliError &&
            err.errorType === 'PATCH_VERIFICATION_FAILED' &&
            (err.details as any).verification.issues.some((i: any) => i.code === 'VERIFY_INSERT_ORDER_MISMATCH')
    );

    // 3. Pure insert without returned IDs passes gap count with explicit limited-verification warning
    const noIdRes = await verifyExecutedPlan(reversedOrderCtx, insPrep.plan, [], {
        phase: 'full',
        completed: [
            { stepIndex: 1, label: 'ins2', endpoint: 'block.insertBlock', targetIds: [P1], opIndex: op2.opIndex },
            { stepIndex: 2, label: 'ins1', endpoint: 'block.insertBlock', targetIds: [P1], opIndex: op1.opIndex }
        ]
    });
    assert.equal(noIdRes.passed, true);
    assert.ok(noIdRes.warnings && noIdRes.warnings.some((w) => /order not verified/i.test(w)));

    // 4. Faithful source matching: unaddressed @@ text matches the exact source of each block (so
    // `Unique` inside RICH_P's textmark data-href and P2's md body are 2 real matches -> AMBIGUOUS_MATCH)
    const { ctx: attrCtx, tmData: attrTm } = makeDocCtx();
    attrTm[RICH_P] = `Click <span data-type="a" data-href="https://example.org/Unique">here</span>{: custom-source="keep"}\n{: id="${RICH_P}"}`;
    const unaddr = await prepareEditPlan(attrCtx, {
        docId: DOC,
        ops: parsePatchDsl('@@ text\n<<<\nUnique\n===\nUpdated\n>>>').ops
    });
    assert.equal(unaddr.ok, false);
    if (!unaddr.ok) {
        assert.equal(unaddr.issues[0]!.code, 'AMBIGUOUS_MATCH');
        assert.equal(unaddr.issues[0]!.candidates?.length, 2);
    }

    // 5. Mixed md and textmark @@ text on the same block is rejected with CONFLICTING_OPS
    const mixedMode = await prepareEditPlan(attrCtx, {
        docId: DOC,
        ops: parsePatchDsl(
            `@@ text ${P1}\n<<<\nAlpha\n===\nALPHA\n>>>\n\n@@ text ${P1} textmark\n<<<\ngamma\n===\nGAMMA\n>>>`
        ).ops
    });
    assert.equal(mixedMode.ok, false);
    if (!mixedMode.ok) assert.equal(mixedMode.issues[0]!.code, 'CONFLICTING_OPS');

    // 6. Standalone block-level IAL line injection rejected in @@ text and @@ set, while same-line span IAL allowed
    const blockIalText = await prepareEditPlan(attrCtx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ text ${P1}\n<<<\ngamma\n===\ngamma\n{: custom-injected="1"}\n>>>`).ops
    });
    assert.equal(blockIalText.ok, false);
    if (!blockIalText.ok) assert.equal(blockIalText.issues[0]!.code, 'TEXT_INJECTS_BLOCK_SYNTAX');

    const blockIalSet = await prepareEditPlan(attrCtx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ set ${P1}\nClean line\n{: custom-injected="1"}`).ops
    });
    assert.equal(blockIalSet.ok, false);
    if (!blockIalSet.ok) assert.equal(blockIalSet.issues[0]!.code, 'TEXT_INJECTS_BLOCK_SYNTAX');

    const inlineSpanIalText = await prepareEditPlan(attrCtx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ text ${P1}\n<<<\ngamma\n===\n**gamma**{: custom-span="1"}\n>>>`).ops
    });
    assert.equal(inlineSpanIalText.ok, true);

    // 7. verifyExecutedPlan on-demand alternate-mode read-back accepts kernel-serialized **bold** in a textmark block
    // and rejects when bold markup was silently dropped
    const boldPrep = await prepareEditPlan(attrCtx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ text ${RICH_P}\n<<<\nClick\n===\n**Click**\n>>>`).ops
    });
    assert.equal(boldPrep.ok, true);
    if (!boldPrep.ok) return;

    const boldNormalizedCtx = {
        ...attrCtx,
        async callEndpoint(endpoint: string, payload: Record<string, unknown>) {
            if (endpoint === 'block.getBlockKramdowns' && payload.mode === 'textmark') {
                return {
                    [RICH_P]: `<span data-type="strong">Click</span> <span data-type="a" data-href="https://example.org/Unique">here</span>{: custom-source="keep"}\n{: id="${RICH_P}"}`
                };
            }
            if (endpoint === 'block.getBlockKramdowns' && payload.mode === 'md') {
                return {
                    [RICH_P]: `**Click** [here](https://example.org/Unique){: custom-source="keep"}\n{: id="${RICH_P}"}`
                };
            }
            return attrCtx.callEndpoint(endpoint, payload);
        }
    } as any;
    const verifiedBold = await verifyExecutedPlan(boldNormalizedCtx, boldPrep.plan, []);
    assert.equal(verifiedBold.passed, true);

    const boldDroppedCtx = {
        ...attrCtx,
        async callEndpoint(endpoint: string, payload: Record<string, unknown>) {
            if (endpoint === 'block.getBlockKramdowns' && payload.mode === 'textmark') {
                return {
                    [RICH_P]: `Click <span data-type="a" data-href="https://example.org/Unique">here</span>{: custom-source="keep"}!\n{: id="${RICH_P}"}`
                };
            }
            if (endpoint === 'block.getBlockKramdowns' && payload.mode === 'md') {
                return {
                    [RICH_P]: `Click [here](https://example.org/Unique){: custom-source="keep"}!\n{: id="${RICH_P}"}`
                };
            }
            return attrCtx.callEndpoint(endpoint, payload);
        }
    } as any;
    await assert.rejects(
        () => verifyExecutedPlan(boldDroppedCtx, boldPrep.plan, []),
        (err: unknown) =>
            err instanceof CliError &&
            err.errorType === 'PATCH_VERIFICATION_FAILED' &&
            (err.details as any).verification.issues.some((i: any) => i.code === 'VERIFY_REPLACEMENT_MISSING')
    );

    // 8. Single-line @@ text truncation counterexample: "今天开会，预算十万。" -> kernel returns only "明天"
    // MUST fail VERIFY_CONTENT_MISMATCH in pre-delete verification and block subsequent delete
    const { ctx: singleTruncBase, tmData: stTm } = makeDocCtx();
    stTm[P1] = `今天开会，预算十万。\n{: id="${P1}"}`;
    const singleTruncPrepCtx = {
        ...singleTruncBase,
        async callEndpoint(endpoint: string, payload: Record<string, unknown>) {
            if (endpoint === 'block.getBlockKramdowns' && payload.mode === 'md') {
                return { [P1]: `今天开会，预算十万。\n{: id="${P1}"}`, [P2]: `Unique target sentence here\n{: id="${P2}"}` };
            }
            return singleTruncBase.callEndpoint(endpoint, payload);
        }
    } as any;
    const singleTruncPrep = await prepareEditPlan(singleTruncPrepCtx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ text ${P1}\n<<<\n今天\n===\n明天\n>>>\n\n@@ delete ${P2}`).ops
    });
    assert.equal(singleTruncPrep.ok, true);
    if (!singleTruncPrep.ok) return;

    const truncatedReadCtx = {
        ...singleTruncBase,
        async callEndpoint(endpoint: string, payload: Record<string, unknown>) {
            if (endpoint === 'block.getBlockKramdowns') {
                return { [P1]: `明天\n{: id="${P1}"}` };
            }
            return singleTruncBase.callEndpoint(endpoint, payload);
        }
    } as any;
    await assert.rejects(
        () => verifyExecutedPlan(truncatedReadCtx, singleTruncPrep.plan, [], { phase: 'pre-delete' }),
        (err: unknown) =>
            err instanceof CliError &&
            err.errorType === 'PATCH_VERIFICATION_FAILED' &&
            (err.details as any).verification.issues.some((i: any) => i.code === 'VERIFY_CONTENT_MISMATCH')
    );

    // 9. Hybrid textmark line (**Click** + untouched tail): fails if untouched tail is truncated
    const boldTailTruncCtx = {
        ...attrCtx,
        async callEndpoint(endpoint: string, payload: Record<string, unknown>) {
            if (endpoint === 'block.getBlockKramdowns' && payload.mode === 'textmark') {
                return { [RICH_P]: `<span data-type="strong">Click</span>\n{: id="${RICH_P}"}` };
            }
            if (endpoint === 'block.getBlockKramdowns' && payload.mode === 'md') {
                return { [RICH_P]: `**Click**\n{: id="${RICH_P}"}` };
            }
            return attrCtx.callEndpoint(endpoint, payload);
        }
    } as any;
    await assert.rejects(
        () => verifyExecutedPlan(boldTailTruncCtx, boldPrep.plan, []),
        (err: unknown) =>
            err instanceof CliError &&
            err.errorType === 'PATCH_VERIFICATION_FAILED' &&
            (err.details as any).verification.issues.some((i: any) => i.code === 'VERIFY_CONTENT_MISMATCH')
    );
});

test('A1: auto edit-view bodies match @@ text directly, previews carry best-effort heading context, and disambiguation/hints work', async () => {
    const H_A = '20260101000020-hdga001';
    const S_A = '20260101000021-staa001';
    const H_B = '20260101000022-hdgb001';
    const S_B = '20260101000023-stab001';
    const MEMO = '20260101000024-memo001';
    const LINK = '20260101000025-link001';
    const LONG_P = '20260101000026-long001';

    const longPrefix = 'A'.repeat(160);
    const makeCtx = (failHeadingFetch = false) => {
        const order = [H_A, S_A, H_B, S_B, MEMO, LINK, LONG_P];
        const treeInfos: Record<string, Record<string, unknown>> = {
            [DOC]: { id: DOC, type: 'NodeDocument' },
            [H_A]: { id: H_A, type: 'NodeHeading', parentID: DOC, parentType: 'NodeDocument' },
            [S_A]: { id: S_A, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument' },
            [H_B]: { id: H_B, type: 'NodeHeading', parentID: DOC, parentType: 'NodeDocument' },
            [S_B]: { id: S_B, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument' },
            [MEMO]: { id: MEMO, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument' },
            [LINK]: { id: LINK, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument' },
            [LONG_P]: { id: LONG_P, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument' }
        };
        const mdMap: Record<string, string> = {
            [H_A]: `## 方案 A\n{: id="${H_A}"}`,
            [S_A]: `待确认。\n{: id="${S_A}"}`,
            [H_B]: `## 方案 B\n{: id="${H_B}"}`,
            [S_B]: `待确认。\n{: id="${S_B}"}`,
            [MEMO]: `验收：附录<sup>（待复核）</sup>。\n{: id="${MEMO}"}`,
            [LINK]: `文档见 [手册](https://example.com/old)\n{: id="${LINK}"}`,
            [LONG_P]: `${longPrefix} 尾部待确认。\n{: id="${LONG_P}"}`
        };
        const tmMap: Record<string, string> = {
            ...mdMap,
            [MEMO]: `验收：<span data-type="inline-memo" data-inline-memo-content="待复核">附录</span>。\n{: id="${MEMO}"}`,
            [LINK]: `文档见 <span data-type="a" data-href="https://example.com/old">手册</span>\n{: id="${LINK}"}`
        };
        return {
            args: {},
            workspaceIdentity: { name: 'dev', baseUrl: 'http://127.0.0.1:6806' },
            async preflightEndpoints(calls: unknown[]) {
                return { calls, approvalRequired: false, reasons: [] };
            },
            async approveEndpoints() {
                return {};
            },
            async callEndpoint(endpoint: string, payload: Record<string, unknown>) {
                if (endpoint === 'system.version') return '3.8.10';
                if (endpoint === 'query.sql') {
                    const stmt = String(payload.stmt);
                    if (stmt.includes(DOC)) {
                        return [{ id: DOC, parent_id: '', root_id: DOC, box: 'box1', type: 'd', subtype: '', markdown: '', content: '评审' }];
                    }
                    return [];
                }
                if (endpoint === 'block.getBlockInfo') {
                    return { rootID: DOC, rootTitle: '评审', box: 'box1', path: `/${DOC}.sy` };
                }
                if (endpoint === 'block.getDocBlocksOrders') return [...order];
                if (endpoint === 'block.getBlockTreeInfos') return treeInfos;
                if (endpoint === 'block.getBlockKramdowns') {
                    const ids = payload.ids as string[];
                    if (failHeadingFetch && ids.length === 1 && ids[0] === H_B) {
                        throw new Error('denied neighbor heading');
                    }
                    const src = payload.mode === 'textmark' ? tmMap : mdMap;
                    const out: Record<string, string> = {};
                    for (const id of ids) out[id] = src[id] ?? '';
                    return out;
                }
                if (endpoint === 'attr.batchGetBlockAttrs') {
                    const out: Record<string, Record<string, string>> = {};
                    for (const id of payload.ids as string[]) out[id] = {};
                    return out;
                }
                throw new Error(`Unexpected endpoint: ${endpoint}`);
            }
        } as any;
    };

    // 1. Default edit-view bodies feed directly into @@ text for both md (link) and textmark (inline-memo) blocks
    const view = await getBlockContent.run(makeCtx(), { id: DOC, edit: true });
    const viewBlocks = (view.details as any).blocks as Array<{ id: string; body: string }>;
    const memoBody = viewBlocks.find((b) => b.id === MEMO)!.body;
    const linkBody = viewBlocks.find((b) => b.id === LINK)!.body;
    assert.ok(memoBody.includes('data-inline-memo-content="待复核"'));
    assert.ok(linkBody.includes('[手册](https://example.com/old)'));

    const dsl = [
        `@@ text ${S_B}`,
        '<<<',
        '待确认。',
        '===',
        '已确认。',
        '>>>',
        '',
        `@@ text ${MEMO}`,
        '<<<',
        'data-inline-memo-content="待复核"',
        '===',
        'data-inline-memo-content="已复核"',
        '>>>',
        '',
        `@@ text ${LINK}`,
        '<<<',
        'https://example.com/old',
        '===',
        'https://example.com/new',
        '>>>'
    ].join('\n');

    const dryRunCtx = makeCtx();
    dryRunCtx.args.dryRun = true;
    const dryRunRes = await patchTool.run(dryRunCtx, { id: DOC, patch: dsl });
    assert.match(dryRunRes.content, /near ## 方案 B/);
    assert.match(dryRunRes.content, /Omit --dry-run to save a confirmable plan ID\./);
    assert.equal((dryRunRes.details as any).saved, false);

    // 2. Best-effort heading fetch failure must NOT fail a valid addressed patch
    const resilientPrep = await prepareEditPlan(makeCtx(true), {
        docId: DOC,
        ops: parsePatchDsl(`@@ text ${S_B}\n<<<\n待确认。\n===\n已确认。\n>>>`).ops
    });
    assert.equal(resilientPrep.ok, true);

    // 3. Unaddressed AMBIGUOUS_MATCH carries near-heading context and match-centered snippet for long blocks
    const ambig = await prepareEditPlan(makeCtx(), {
        docId: DOC,
        ops: parsePatchDsl('@@ text\n<<<\n待确认。\n===\n已确认。\n>>>').ops
    });
    assert.equal(ambig.ok, false);
    if (!ambig.ok) {
        const cands = ambig.issues[0]!.candidates!;
        assert.equal(cands.length, 3);
        assert.equal(cands[0]!.context, 'near ## 方案 A');
        assert.equal(cands[1]!.context, 'near ## 方案 B');
        assert.ok(cands[2]!.snippet.includes('尾部待确认。'), `expected match-centered snippet, got: ${cands[2]!.snippet}`);
    }

    // 4. Multiline unaddressed TEXT_NOT_FOUND gives single-block boundary hint
    const crossBlock = await prepareEditPlan(makeCtx(), {
        docId: DOC,
        ops: parsePatchDsl('@@ text\n<<<\n## 方案 B\n\n待确认。\n===\n## 方案 B\n\n已确认。\n>>>').ops
    });
    assert.equal(crossBlock.ok, false);
    if (!crossBlock.ok) {
        assert.equal(crossBlock.issues[0]!.code, 'TEXT_NOT_FOUND');
        assert.match(crossBlock.issues[0]!.message, /No single editable block/);
        assert.match(crossBlock.issues[0]!.hint ?? '', /one leaf block/);
    }

    // 5. Direction B hint: md block searched with textmark snippet without `textmark` flag
    const dirB = await prepareEditPlan(makeCtx(), {
        docId: DOC,
        ops: parsePatchDsl(`@@ text ${LINK}\n<<<\n<span data-type="a" data-href="https://example.com/old">手册</span>\n===\n<span data-type="a" data-href="https://example.com/new">手册</span>\n>>>`).ops
    });
    assert.equal(dirB.ok, false);
    if (!dirB.ok) {
        assert.equal(dirB.issues[0]!.code, 'TEXT_NOT_FOUND');
        assert.match(dirB.issues[0]!.hint ?? '', /Match exists in textmark source/);
    }

    // 6. Multiline insert preview preserves line breaks via `↵` instead of flattening lines into one space-joined line
    const multiInsertCtx = makeCtx();
    multiInsertCtx.args.dryRun = true;
    const multiInsertRes = await patchTool.run(multiInsertCtx, {
        id: DOC,
        patch: `@@ after ${S_B}\n- [ ] 补回归测试\n- [ ] 核对清单`
    });
    assert.match(multiInsertRes.content, /\+ - \[ \] 补回归测试↵- \[ \] 核对清单/);
});

test('set-container shares container-safety rules: allows fold (warn), textmark span IAL, and --apply on clean containers while keeping nested i highRisk', async () => {
    // 1. Fold-only descendant on clean ordinary list -> allowed with fold warning, low-risk (eligible for --apply)
    {
        const { ctx } = makeDocCtx({
            extraAttrs: { [ITEM]: { fold: '1' } }
        });
        const prep = await prepareEditPlan(ctx, {
            docId: DOC,
            ops: parsePatchDsl(`@@ set-container ${LIST}\n- Rewritten item`).ops
        });
        assert.equal(prep.ok, true);
        if (prep.ok) {
            assert.equal(prep.plan.highRisk, false);
            assert.ok(prep.plan.riskFlags.includes('has-set-container'));
            assert.ok(prep.plan.warnings.some((w) => /fold attributes/i.test(w)));
        }
    }

    // 2. Nested list item `i` (multiple direct children) remains highRisk (blocks --apply)
    {
        const SUB_P2 = '20241016135351-subp002';
        const base = makeDocCtx();
        const nestedCtx = {
            ...base.ctx,
            async callEndpoint(endpoint: string, payload: Record<string, unknown>) {
                if (endpoint === 'block.getDocBlocksOrders') {
                    return [P1, P2, LIST, ITEM, ITEM_P, SUB_P2, RICH_P, TABLE, TABS, TAB_ITEM, TAB_P, AV];
                }
                if (endpoint === 'block.getBlockTreeInfos') {
                    const out = (await base.ctx.callEndpoint(endpoint, payload)) as Record<string, unknown>;
                    if ((payload.ids as string[]).includes(SUB_P2)) {
                        out[SUB_P2] = { type: 'NodeParagraph', parentID: ITEM, previousID: ITEM_P };
                    }
                    return out;
                }
                if (endpoint === 'block.getBlockKramdowns') {
                    const out = (await base.ctx.callEndpoint(endpoint, payload)) as Record<string, string>;
                    if ((payload.ids as string[]).includes(SUB_P2)) out[SUB_P2] = `Second child\n{: id="${SUB_P2}"}`;
                    return out;
                }
                if (endpoint === 'attr.batchGetBlockAttrs') {
                    const out = (await base.ctx.callEndpoint(endpoint, payload)) as Record<string, Record<string, string>>;
                    if ((payload.ids as string[]).includes(SUB_P2)) out[SUB_P2] = { id: SUB_P2 };
                    return out;
                }
                return await base.ctx.callEndpoint(endpoint, payload);
            }
        } as any;
        const prep = await prepareEditPlan(nestedCtx, {
            docId: DOC,
            ops: parsePatchDsl(`@@ set-container ${ITEM}\n- Flattened item`).ops
        });
        assert.equal(prep.ok, true);
        if (prep.ok) {
            assert.equal(prep.plan.highRisk, true);
        }
    }

    // 3. Rich-inline span IAL descendant -> REQUIRES_TEXTMARK without flag, ALLOWED with explicit textmark
    {
        const base = makeDocCtx({
            spans: [{ block_id: ITEM_P, ial: '{: custom-span="1"}' }]
        });
        base.tmData[ITEM_P] = `<span data-type="a" data-href="https://example.org">Item</span>{: custom-span="1"}\n{: id="${ITEM_P}"}`;
        const noTm = await prepareEditPlan(base.ctx, {
            docId: DOC,
            ops: parsePatchDsl(`@@ set-container ${LIST}\n- Plain`).ops
        });
        assert.equal(noTm.ok, false);
        if (!noTm.ok) assert.equal(noTm.issues[0]!.code, 'REQUIRES_TEXTMARK');

        const withTm = await prepareEditPlan(base.ctx, {
            docId: DOC,
            ops: parsePatchDsl(`@@ set-container ${LIST} textmark\n- <span data-type="a" data-href="https://example.org">Updated</span>{: custom-span="1"}`).ops
        });
        assert.equal(withTm.ok, true);
        if (withTm.ok) assert.equal(withTm.plan.highRisk, false);
    }

    // 4. Non-fold custom attr on descendant -> still rejected as CONTAINER_HAS_PROTECTED_DESCENDANTS
    {
        const { ctx } = makeDocCtx({
            extraAttrs: { [ITEM_P]: { 'custom-meta': 'keep' } }
        });
        const prep = await prepareEditPlan(ctx, {
            docId: DOC,
            ops: parsePatchDsl(`@@ set-container ${LIST}\n- Rewritten`).ops
        });
        assert.equal(prep.ok, false);
        if (!prep.ok) assert.equal(prep.issues[0]!.code, 'CONTAINER_HAS_PROTECTED_DESCENDANTS');
    }
});
