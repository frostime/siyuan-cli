import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractTopLevelDomBlockIds } from '../src/tool/patch/dom-receipt.ts';
import { parsePatchDsl } from '../src/tool/patch/parser.ts';
import { prepareEditPlan, verifyPlanFreshness } from '../src/tool/patch/planner.ts';
import { executeEditPlan } from '../src/tool/patch/executor.ts';
import { verifyExecutedPlan } from '../src/tool/patch/verify.ts';
import { tool as patchTool } from '../src/tool/builtins/patch.ts';
import { CliError } from '../src/shared/errors.ts';

const DOC = '20260201000000-doc0001';
const P1 = '20260201000001-par0001';
const P2 = '20260201000002-par0002';
const P3 = '20260201000003-par0003';
const P4 = '20260201000004-par0004';
const P5 = '20260201000005-par0005';
const LIST = '20260201000006-lst0001';
const ITEM1 = '20260201000007-itm0001';
const ITEM1_P = '20260201000008-par0006';
const ITEM2 = '20260201000009-itm0002';
const ITEM2_P = '20260201000010-par0007';
const TB = '20260201000011-tbr0001';
const RICH_P = '20260201000012-par0008';
const TABLE = '20260201000013-tbl0001';
const AV = '20260201000014-av00001';

interface RangeMockOptions {
    version?: string;
    refs?: Array<{ def_block_id: string }>;
    spans?: Array<{ block_id: string; ial: string }>;
    extraAttrs?: Record<string, Record<string, string>>;
    extraIal?: Record<string, string>;
    insertReceiptMode?: 'normal' | 'missing-dom' | 'gap-mismatch' | 'empty-content';
}

function makeRangeDocCtx(options: RangeMockOptions = {}) {
    const version = options.version ?? '3.8.10';
    const writeCalls: Array<{ endpoint: string; payload: unknown }> = [];
    const docOrder = [P1, P2, P3, P4, P5, LIST, ITEM1, ITEM1_P, ITEM2, ITEM2_P, TB, RICH_P, TABLE, AV];
    let createdCounter = 0;

    const treeInfos: Record<string, Record<string, unknown>> = {
        [DOC]: { id: DOC, type: 'NodeDocument' },
        [P1]: { id: P1, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument', nextID: P2 },
        [P2]: { id: P2, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument', previousID: P1, nextID: P3 },
        [P3]: { id: P3, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument', previousID: P2, nextID: P4 },
        [P4]: { id: P4, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument', previousID: P3, nextID: P5 },
        [P5]: { id: P5, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument', previousID: P4, nextID: LIST },
        [LIST]: { id: LIST, type: 'NodeList', parentID: DOC, parentType: 'NodeDocument', previousID: P5, nextID: TB },
        [ITEM1]: { id: ITEM1, type: 'NodeListItem', parentID: LIST, parentType: 'NodeList', nextID: ITEM2 },
        [ITEM1_P]: { id: ITEM1_P, type: 'NodeParagraph', parentID: ITEM1, parentType: 'NodeListItem' },
        [ITEM2]: { id: ITEM2, type: 'NodeListItem', parentID: LIST, parentType: 'NodeList', previousID: ITEM1 },
        [ITEM2_P]: { id: ITEM2_P, type: 'NodeParagraph', parentID: ITEM2, parentType: 'NodeListItem' },
        [TB]: { id: TB, type: 'NodeThematicBreak', parentID: DOC, parentType: 'NodeDocument', previousID: LIST, nextID: RICH_P },
        [RICH_P]: { id: RICH_P, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument', previousID: TB, nextID: TABLE },
        [TABLE]: { id: TABLE, type: 'NodeTable', parentID: DOC, parentType: 'NodeDocument', previousID: RICH_P, nextID: AV },
        [AV]: { id: AV, type: 'NodeAttributeView', parentID: DOC, parentType: 'NodeDocument', previousID: TABLE }
    };

    const makeIal = (id: string) => options.extraIal?.[id] ?? `{: id="${id}"}`;
    const mdData: Record<string, string> = {
        [P1]: `Paragraph one\n${makeIal(P1)}`,
        [P2]: `Paragraph two\n${makeIal(P2)}`,
        [P3]: `Paragraph three\n${makeIal(P3)}`,
        [P4]: `Paragraph four\n${makeIal(P4)}`,
        [P5]: `Paragraph five\n${makeIal(P5)}`,
        [LIST]: `- Item one\n- Item two\n${makeIal(LIST)}`,
        [ITEM1]: `- Item one\n${makeIal(ITEM1)}`,
        [ITEM1_P]: `Item one\n${makeIal(ITEM1_P)}`,
        [ITEM2]: `- Item two\n${makeIal(ITEM2)}`,
        [ITEM2_P]: `Item two\n${makeIal(ITEM2_P)}`,
        [TB]: `---\n${makeIal(TB)}`,
        [RICH_P]: `Memo text here\n${makeIal(RICH_P)}`,
        [TABLE]: `| a |\n| --- |\n| b |\n${makeIal(TABLE)}`,
        [AV]: `<div data-type="NodeAttributeView"></div>\n${makeIal(AV)}`
    };
    const tmData: Record<string, string> = {
        ...mdData,
        [RICH_P]: `Memo <span data-type="inline-memo" data-inline-memo-content="note">text</span>{: custom-inline="1"} here\n${makeIal(RICH_P)}`
    };
    const attrs: Record<string, Record<string, string>> = {
        ...(options.extraAttrs ?? {})
    };
    let liveRefs = options.refs ?? [];

    const ctx = {
        args: {},
        workspaceIdentity: { name: 'dev', baseUrl: 'http://127.0.0.1:6806' },
        async preflightEndpoints(calls: Array<{ endpoint: string; payload: unknown }>) {
            return {
                allowed: true,
                approvalRequired: false,
                reasons: [],
                calls: calls.map((c) => ({ endpoint: c.endpoint, payload: c.payload, decision: 'allow' }))
            };
        },
        async approveEndpoints() {
            return { token: 'mock-receipt' };
        },
        async callEndpoint(endpoint: string, payload: Record<string, unknown>) {
            if (endpoint === 'system.version') return version;
            if (endpoint === 'block.getBlockInfo') {
                return { rootID: DOC, rootTitle: 'Range Doc', box: 'box1', path: `/${DOC}.sy` };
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
                if (stmt.includes('FROM refs')) return liveRefs;
                if (stmt.includes('FROM spans')) return options.spans ?? [];
                return [];
            }

            writeCalls.push({ endpoint, payload });

            if (endpoint === 'block.batchUpdateBlock') {
                const blocks = payload.blocks as Array<{ id: string; data: string }>;
                for (const b of blocks) {
                    mdData[b.id] = `${b.data}\n{: id="${b.id}"}`;
                    tmData[b.id] = `${b.data}\n{: id="${b.id}"}`;
                }
                return [{ timestamp: 1, doOperations: [] }];
            }
            if (endpoint === 'attr.batchSetBlockAttrs') {
                return null;
            }
            if (endpoint === 'block.insertBlock') {
                const nextId = String(payload.nextID ?? '');
                const parentId = String(treeInfos[nextId]?.parentID ?? DOC);
                const parentType = String(treeInfos[parentId]?.type ?? 'NodeDocument');
                const chunks = String(payload.data ?? '')
                    .replace(/\r\n/g, '\n')
                    .split(/\n\s*\n/)
                    .map((s) => s.trim())
                    .filter(Boolean);

                const createdIds: string[] = [];
                const domParts: string[] = [];
                const insertAt = docOrder.indexOf(nextId);

                for (let idx = 0; idx < Math.max(1, chunks.length); idx++) {
                    createdCounter++;
                    const cid = `202602010001${String(createdCounter).padStart(2, '0')}-new00${String(createdCounter).padStart(2, '0')}`;
                    createdIds.push(cid);
                    treeInfos[cid] = { id: cid, type: 'NodeParagraph', parentID: parentId, parentType };
                    const body = options.insertReceiptMode === 'empty-content' ? '' : (chunks[idx] ?? '');
                    mdData[cid] = `${body}\n{: id="${cid}"}`;
                    tmData[cid] = `${body}\n{: id="${cid}"}`;
                    domParts.push(`<div data-node-id="${cid}" data-type="NodeParagraph"><div>${body}</div></div>`);
                }

                if (insertAt !== -1) {
                    docOrder.splice(insertAt, 0, ...createdIds);
                    if (options.insertReceiptMode === 'gap-mismatch') {
                        // Inject an unexpected stray block into the gap
                        const strayId = '20260201009999-stray01';
                        treeInfos[strayId] = { id: strayId, type: 'NodeParagraph', parentID: parentId, parentType };
                        mdData[strayId] = `stray\n{: id="${strayId}"}`;
                        tmData[strayId] = `stray\n{: id="${strayId}"}`;
                        docOrder.splice(insertAt, 0, strayId);
                    }
                }

                const receiptData = options.insertReceiptMode === 'missing-dom' ? '' : domParts.join('');
                return [
                    {
                        timestamp: 1,
                        doOperations: [
                            {
                                action: 'insert',
                                id: createdIds[0],
                                data: receiptData
                            }
                        ]
                    }
                ];
            }
            if (endpoint === 'block.deleteBlock') {
                const delId = String(payload.id);
                const toRemove = new Set<string>([delId]);
                let added = true;
                while (added) {
                    added = false;
                    for (const id of docOrder) {
                        const p = String(treeInfos[id]?.parentID ?? '');
                        if (toRemove.has(p) && !toRemove.has(id)) {
                            toRemove.add(id);
                            added = true;
                        }
                    }
                }
                for (let i = docOrder.length - 1; i >= 0; i--) {
                    if (toRemove.has(docOrder[i]!)) {
                        delete treeInfos[docOrder[i]!];
                        docOrder.splice(i, 1);
                    }
                }
                return [{ timestamp: 1, doOperations: [{ action: 'delete', id: delId }] }];
            }

            throw new Error(`Unexpected endpoint: ${endpoint}`);
        }
    };

    return {
        ctx: ctx as unknown as Parameters<typeof prepareEditPlan>[0],
        writeCalls,
        docOrder,
        mdData,
        tmData,
        setRefs(refs: Array<{ def_block_id: string }>) {
            liveRefs = refs;
        }
    };
}

test('extractTopLevelDomBlockIds extracts only depth-0 block IDs cleanly', () => {
    const html = [
        '<!-- <div data-node-id="20260201000099-comm001"></div> -->',
        `<div data-node-id="${P1}" data-type="NodeParagraph" data-note="x > <div>fake</div>">`,
        `<div contenteditable="true">Hello <span data-type="inline-memo" data-inline-memo-content="a > b">memo</span></div>`,
        `</div>`,
        `<div data-node-id="${LIST}" data-type="NodeList">`,
        `<div data-node-id="${ITEM1}" data-type="NodeListItem">`,
        `<div data-node-id="${ITEM1_P}" data-type="NodeParagraph">Item</div>`,
        `</div>`,
        `</div>`,
        `<div data-node-id="${P2}" data-type="NodeParagraph">Tail</div>`
    ].join('');

    assert.deepEqual(extractTopLevelDomBlockIds(html), [P1, LIST, P2]);
    assert.deepEqual(extractTopLevelDomBlockIds(''), []);
    assert.deepEqual(extractTopLevelDomBlockIds('<div data-node-id="not-an-id">x</div>'), []);
});

test('parsePatchDsl parses @@ replace ranges and rejects malformed headers/bodies', () => {
    const okMulti = parsePatchDsl(`@@ replace ${P1}..${P3}\nFirst\n\nSecond`);
    assert.equal(okMulti.issues.length, 0);
    assert.equal(okMulti.ops.length, 1);
    assert.deepEqual(okMulti.ops[0], {
        index: 1,
        verb: 'replace',
        startId: P1,
        endId: P3,
        content: 'First\n\nSecond',
        line: 1
    });

    const okSingle = parsePatchDsl(`@@ replace ${P1}..${P1}\nPart A\n\nPart B`);
    assert.equal(okSingle.issues.length, 0);
    assert.equal(okSingle.ops[0]?.verb, 'replace');

    // Code fence inside replace body ignores literal `@@ replace`
    const fenced = parsePatchDsl(`@@ replace ${P1}..${P2}\n\`\`\`md\n@@ replace ${P3}..${P4}\n\`\`\``);
    assert.equal(fenced.issues.length, 0);
    assert.equal(fenced.ops.length, 1);

    // Missing `..` gives helpful single-ID hint
    const singleIdNoDots = parsePatchDsl(`@@ replace ${P1}\nBody`);
    assert.equal(singleIdNoDots.issues[0]?.code, 'INVALID_RANGE');
    assert.match(singleIdNoDots.issues[0]?.hint ?? '', /@@ set .* or @@ replace/);

    // Extra modifier rejected
    const withModifier = parsePatchDsl(`@@ replace ${P1}..${P2} textmark\nBody`);
    assert.equal(withModifier.issues[0]?.code, 'INVALID_HEADER');

    // Empty body rejected
    const emptyBody = parsePatchDsl(`@@ replace ${P1}..${P2}\n   \n`);
    assert.equal(emptyBody.issues[0]?.code, 'EMPTY_CONTENT');
});

test('planner validates endpoints, order, parent compatibility, and kernel version for @@ replace', async () => {
    const { ctx } = makeRangeDocCtx({ version: '3.8.7' });
    const oldKernel = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ replace ${P1}..${P2}\nNew`).ops
    });
    assert.equal(oldKernel.ok, false);
    if (!oldKernel.ok) assert.equal(oldKernel.issues[0]?.code, 'UNSUPPORTED_KERNEL_VERSION');

    const { ctx: ctx2 } = makeRangeDocCtx();
    const diffParent = await prepareEditPlan(ctx2, {
        docId: DOC,
        ops: parsePatchDsl(`@@ replace ${P1}..${ITEM1}\nNew`).ops
    });
    assert.equal(diffParent.ok, false);
    if (!diffParent.ok) assert.equal(diffParent.issues[0]?.code, 'REPLACE_DIFFERENT_PARENTS');

    const reversed = await prepareEditPlan(ctx2, {
        docId: DOC,
        ops: parsePatchDsl(`@@ replace ${P3}..${P1}\nNew`).ops
    });
    assert.equal(reversed.ok, false);
    if (!reversed.ok) assert.equal(reversed.issues[0]?.code, 'REPLACE_INVALID_ORDER');

    const docRoot = await prepareEditPlan(ctx2, {
        docId: DOC,
        ops: parsePatchDsl(`@@ replace ${DOC}..${P1}\nNew`).ops
    });
    assert.equal(docRoot.ok, false);
    if (!docRoot.ok) assert.equal(docRoot.issues[0]?.code, 'DOCUMENT_ROOT_FORBIDDEN');

    // Replacing inside a list requires valid list Markdown
    const badListContent = await prepareEditPlan(ctx2, {
        docId: DOC,
        ops: parsePatchDsl(`@@ replace ${ITEM1}..${ITEM2}\nPlain paragraph not list`).ops
    });
    assert.equal(badListContent.ok, false);
    if (!badListContent.ok) assert.equal(badListContent.issues[0]?.code, 'INVALID_LIST_INSERT');

    const goodListContent = await prepareEditPlan(ctx2, {
        docId: DOC,
        ops: parsePatchDsl(`@@ replace ${ITEM1}..${ITEM2}\n- New A\n- New B\n- New C`).ops
    });
    assert.equal(goodListContent.ok, true);
});

test('planner enforces order-independent conflict rules and allows split replace around surviving block', async () => {
    const { ctx } = makeRangeDocCtx();

    // Adjacent replaces rejected regardless of order
    for (const dsl of [
        `@@ replace ${P1}..${P2}\nA\n\n@@ replace ${P3}..${P4}\nB`,
        `@@ replace ${P3}..${P4}\nB\n\n@@ replace ${P1}..${P2}\nA`
    ]) {
        const res = await prepareEditPlan(ctx, { docId: DOC, ops: parsePatchDsl(dsl).ops });
        assert.equal(res.ok, false);
        if (!res.ok) assert.equal(res.issues[0]?.code, 'ADJACENT_REPLACE_OPS');
    }

    // Overlapping replaces rejected
    const overlap = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ replace ${P1}..${P3}\nA\n\n@@ replace ${P2}..${P4}\nB`).ops
    });
    assert.equal(overlap.ok, false);
    if (!overlap.ok) assert.equal(overlap.issues[0]?.code, 'OVERLAPPING_REPLACE_OPS');

    // Insert on replace boundary gap rejected
    for (const dsl of [
        `@@ replace ${P2}..${P3}\nNew\n\n@@ after ${P1}\nBoundary`,
        `@@ replace ${P2}..${P3}\nNew\n\n@@ before ${P4}\nBoundary`
    ]) {
        const res = await prepareEditPlan(ctx, { docId: DOC, ops: parsePatchDsl(dsl).ops });
        assert.equal(res.ok, false);
        if (!res.ok) assert.equal(res.issues[0]?.code, 'AMBIGUOUS_REPLACE_BOUNDARY');
    }

    // Targeting descendant inside replaced list rejected
    const descendantConflict = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ replace ${P5}..${LIST}\nNew\n\n@@ set ${ITEM1_P}\nEdit`).ops
    });
    assert.equal(descendantConflict.ok, false);
    if (!descendantConflict.ok) assert.equal(descendantConflict.issues[0]?.code, 'DEPENDENCY_CONFLICT');

    // Non-adjacent replaces sharing surviving middle block P3 (`set P3`) is allowed
    const splitAllowed = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(
            `@@ replace ${P1}..${P2}\nMerged top\n\n@@ set ${P3}\nKeep P3 ID\n\n@@ replace ${P4}..${P5}\nMerged bottom`
        ).ops
    });
    assert.equal(splitAllowed.ok, true);
    if (splitAllowed.ok) {
        assert.equal(splitAllowed.plan.highRisk, true);
        assert.equal(splitAllowed.plan.summary.updates, 1);
        assert.equal(splitAllowed.plan.summary.replaces, 2);
        assert.deepEqual(
            splitAllowed.plan.endpointCalls.map((c) => c.endpoint),
            [
                'block.batchUpdateBlock',
                'block.insertBlock',
                'block.insertBlock',
                'block.deleteBlock',
                'block.deleteBlock',
                'block.deleteBlock',
                'block.deleteBlock'
            ]
        );
    }
});

test('planner subtree safety: rejects refs/protected attrs/opaque types, allows fold (warn), span IAL, and rich inline', async () => {
    // 1. Inbound ref on descendant inside replaced range -> hard reject
    {
        const { ctx } = makeRangeDocCtx({ refs: [{ def_block_id: ITEM1_P }] });
        const res = await prepareEditPlan(ctx, {
            docId: DOC,
            ops: parsePatchDsl(`@@ replace ${P5}..${LIST}\nNew`).ops
        });
        assert.equal(res.ok, false);
        if (!res.ok) assert.equal(res.issues[0]?.code, 'REPLACE_HAS_INBOUND_REFS');
    }

    // 2. Protected block attr (custom-*, bookmark, custom-avs) on descendant -> hard reject
    {
        const { ctx } = makeRangeDocCtx({ extraAttrs: { [ITEM2_P]: { 'custom-owner': 'bob' } } });
        const res = await prepareEditPlan(ctx, {
            docId: DOC,
            ops: parsePatchDsl(`@@ replace ${P5}..${LIST}\nNew`).ops
        });
        assert.equal(res.ok, false);
        if (!res.ok) assert.equal(res.issues[0]?.code, 'REPLACE_HAS_PROTECTED_ATTRS');
    }

    // 3. Opaque / table blocks in range -> hard reject
    {
        const { ctx } = makeRangeDocCtx();
        const res = await prepareEditPlan(ctx, {
            docId: DOC,
            ops: parsePatchDsl(`@@ replace ${RICH_P}..${TABLE}\nNew`).ops
        });
        assert.equal(res.ok, false);
        if (!res.ok) assert.equal(res.issues[0]?.code, 'REPLACE_HAS_UNSUPPORTED_BLOCKS');
    }

    // 4. Folded blocks + thematic break + span IAL + rich inline (inline-memo) -> ALLOWED with fold warning
    {
        const { ctx } = makeRangeDocCtx({
            extraAttrs: { [LIST]: { fold: '1' }, [P5]: { 'heading-fold': '1' } },
            spans: [{ block_id: RICH_P, ial: '{: custom-inline="1"}' }]
        });
        const res = await prepareEditPlan(ctx, {
            docId: DOC,
            ops: parsePatchDsl(`@@ replace ${P5}..${RICH_P}\nRewritten **md** and <span data-type="inline-memo" data-inline-memo-content="m">text</span>`).ops
        });
        assert.equal(res.ok, true);
        if (res.ok) {
            const repAction = res.plan.actions[0];
            assert.equal(repAction?.kind, 'replace');
            if (repAction?.kind === 'replace') {
                assert.equal(repAction.replacedIds.length, 4); // P5, LIST, TB, RICH_P
                assert.equal(repAction.totalRemovedCount, 8); // + ITEM1, ITEM1_P, ITEM2, ITEM2_P
                assert.match(repAction.preview.warning, /Fold state on 2 block\(s\) will be reset/);
            }
        }
    }

    // 5. Single block start === end -> ALLOWED with explicit @@ set hint in warning
    {
        const { ctx } = makeRangeDocCtx();
        const res = await prepareEditPlan(ctx, {
            docId: DOC,
            ops: parsePatchDsl(`@@ replace ${P1}..${P1}\nSplit one\n\nSplit two`).ops
        });
        assert.equal(res.ok, true);
        if (res.ok) {
            const repAction = res.plan.actions[0];
            assert.equal(repAction?.kind, 'replace');
            if (repAction?.kind === 'replace') {
                assert.match(repAction.preview.warning, new RegExp(`use @@ set ${P1} only for single-block in-place edits`));
            }
        }
    }
});

test('executor and verifier complete full insert -> pre-delete -> delete -> post-delete lifecycle', async () => {
    const { ctx, writeCalls, docOrder } = makeRangeDocCtx();
    const prep = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ replace ${P1}..${P2}\nNew paragraph A\n\nNew paragraph B\n\n@@ set ${P3}\nUpdated P3`).ops
    });
    assert.equal(prep.ok, true);
    if (!prep.ok) return;

    let preDeleteRan = false;
    const { completed, createdBlockIds } = await executeEditPlan(ctx, prep.plan, undefined, {
        beforeDeletes: async ({ completed: done, createdBlockIds: created, skippedDeletes }) => {
            preDeleteRan = true;
            // Old blocks MUST still exist during pre-delete gate
            assert.ok(docOrder.includes(P1));
            assert.ok(docOrder.includes(P2));
            assert.equal(created.length, 2);
            const pre = await verifyExecutedPlan(ctx, prep.plan, created, {
                phase: 'pre-delete',
                completed: done,
                skippedDeletes
            });
            assert.equal(pre.passed, true);
        }
    });

    assert.equal(preDeleteRan, true);
    assert.equal(createdBlockIds.length, 2);

    const post = await verifyExecutedPlan(ctx, prep.plan, createdBlockIds, {
        phase: 'post-delete',
        completed
    });
    assert.equal(post.passed, true);
    assert.equal(docOrder.includes(P1), false);
    assert.equal(docOrder.includes(P2), false);
    assert.equal(docOrder.includes(P3), true);
    for (const cid of createdBlockIds) {
        assert.equal(docOrder.includes(cid), true);
    }
    assert.deepEqual(
        writeCalls.map((c) => c.endpoint),
        ['block.batchUpdateBlock', 'block.insertBlock', 'block.deleteBlock', 'block.deleteBlock']
    );
});

test('pre-delete gate halts all deletions and reports inserted_not_deleted when verification fails', async () => {
    for (const mode of ['missing-dom', 'gap-mismatch', 'empty-content'] as const) {
        const { ctx, writeCalls, docOrder } = makeRangeDocCtx({ insertReceiptMode: mode });
        const prep = await prepareEditPlan(ctx, {
            docId: DOC,
            ops: parsePatchDsl(`@@ replace ${P1}..${P2}\nNew paragraph A\n\nNew paragraph B`).ops
        });
        assert.equal(prep.ok, true);
        if (!prep.ok) continue;

        let caught: unknown;
        try {
            await executeEditPlan(ctx, prep.plan, undefined, {
                beforeDeletes: async ({ completed, createdBlockIds, skippedDeletes }) => {
                    await verifyExecutedPlan(ctx, prep.plan, createdBlockIds, {
                        phase: 'pre-delete',
                        completed,
                        skippedDeletes
                    });
                }
            });
        } catch (err) {
            caught = err;
        }

        assert.ok(caught instanceof CliError, `expected CliError for mode=${mode}`);
        assert.equal(caught.errorType, 'PATCH_VERIFICATION_FAILED');
        const details = caught.details as Record<string, unknown>;
        assert.equal(details.writesOccurred, true);
        assert.equal(details.partial, true);
        assert.equal(details.state, 'inserted_not_deleted');
        const insertedByReplace = details.insertedByReplace as Array<{
            range: string;
            skippedDeleteIds: string[];
        }>;
        assert.equal(insertedByReplace.length, 1);
        assert.equal(insertedByReplace[0]?.range, `${P1}..${P2}`);
        assert.deepEqual(insertedByReplace[0]?.skippedDeleteIds, [P1, P2]);

        // Zero deleteBlock calls executed; both old blocks remain intact
        assert.equal(
            writeCalls.filter((c) => c.endpoint === 'block.deleteBlock').length,
            0,
            `must not delete any block in mode=${mode}`
        );
        assert.ok(docOrder.includes(P1));
        assert.ok(docOrder.includes(P2));
    }
});

test('verifyPlanFreshness marks @@ replace stale if inbound ref is added before confirm', async () => {
    const { ctx, setRefs } = makeRangeDocCtx();
    const prep = await prepareEditPlan(ctx, {
        docId: DOC,
        ops: parsePatchDsl(`@@ replace ${P1}..${P2}\nReplacement`).ops
    });
    assert.equal(prep.ok, true);
    if (!prep.ok) return;

    const freshBefore = await verifyPlanFreshness(ctx, prep.plan);
    assert.equal(freshBefore.fresh, true);

    setRefs([{ def_block_id: P2 }]);
    const freshAfter = await verifyPlanFreshness(ctx, prep.plan);
    assert.equal(freshAfter.fresh, false);
    if (!freshAfter.fresh) {
        assert.ok(freshAfter.staleBlocks.some((s) => s.id === `${P1}..${P2}` && /inbound references/.test(s.reason)));
    }
});

test('tool patch --apply blocks high-risk @@ replace, saves plan, and --confirm executes end-to-end', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'siyuan-cli-range-test-'));
    try {
        const { ctx, writeCalls, docOrder } = makeRangeDocCtx();
        (ctx as { workspaceIdentity: { name: string; baseUrl: string; configPath?: string } }).workspaceIdentity = {
            name: 'dev',
            baseUrl: 'http://127.0.0.1:6806',
            configPath: join(tmpDir, '.siyuan-cli.yaml')
        };

        const prepRes = await patchTool.run(ctx as Parameters<typeof patchTool.run>[0], {
            id: DOC,
            patch: `@@ replace ${P1}..${P2}\nMerged first\n\nMerged second`,
            apply: true
        });
        const prepDetails = prepRes.details as Record<string, unknown>;
        assert.equal(prepDetails.planReady, true);
        assert.equal(prepDetails.highRisk, true);
        assert.equal(prepDetails.highRiskBlockedApply, true);
        assert.equal(writeCalls.length, 0);
        assert.match(prepRes.content, /REPLACE .*20260201000001-par0001\.\.20260201000002-par0002/);
        assert.match(prepRes.content, /1 range replacement\(s\)/);
        assert.match(prepRes.content, /checkpoint-doc/);

        const planId = String(prepDetails.planId);
        const applyRes = await patchTool.run(ctx as Parameters<typeof patchTool.run>[0], {
            confirm: planId
        });
        const applyDetails = applyRes.details as Record<string, unknown>;
        assert.equal(applyDetails.applied, true);
        assert.match(applyRes.content, /Range replacements: 1/);
        assert.match(applyRes.content, /New block\(s\):/);
        assert.equal(docOrder.includes(P1), false);
        assert.equal(docOrder.includes(P2), false);
        assert.equal((applyDetails.createdBlockIds as string[]).length, 2);
    } finally {
        rmSync(tmpDir, { recursive: true, force: true });
    }
});
