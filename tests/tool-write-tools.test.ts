import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, openSync, closeSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parsePayload } from '../src/shared/argv.ts';
import type { EndpointSchema } from '../src/shared/schema.ts';
import { CliError } from '../src/shared/errors.ts';
import { schema as updateBlockEndpoint } from '../src/api/endpoints/block/updateBlock.ts';
import { schema as batchUpdateBlockEndpoint } from '../src/api/endpoints/block/batchUpdateBlock.ts';
import { planAndApply, tool as bruteEdit } from '../src/tool/builtins/brute-edit.ts';
import { tool as updateBlock } from '../src/tool/builtins/update-block.ts';

// ————— Tests —————

test('brute-edit: basic single replacement', () => {
    const res = planAndApply('hello world', [{ search: 'world', replace: 'there' }]);
    if ('error' in res) assert.fail(`Unexpected error: ${res.error}`);
    assert.equal(res.result, 'hello there');
    assert.equal(res.planned.length, 1);
    assert.deepEqual(res.planned[0], { search: 'world', replace: 'there', start: 6, end: 11 });
});

test('brute-edit: multiple non-overlapping replacements', () => {
    const res = planAndApply('foo bar baz', [
        { search: 'foo', replace: 'one' },
        { search: 'baz', replace: 'three' }
    ]);
    if ('error' in res) assert.fail(`Unexpected error: ${res.error}`);
    assert.equal(res.result, 'one bar three');
});

test('brute-edit: original-span model — later replacement does not match introduced text', () => {
    // "foo bar" → "bar baz" (NOT "baz bar" as sequential .replace would produce)
    const res = planAndApply('foo bar', [
        { search: 'foo', replace: 'bar' },
        { search: 'bar', replace: 'baz' }
    ]);
    if ('error' in res) assert.fail(`Unexpected error: ${res.error}`);
    assert.equal(res.result, 'bar baz');
});

test('brute-edit: search-not-found', () => {
    const res = planAndApply('hello world', [{ search: 'missing', replace: 'x' }]);
    assert.equal(res.error, 'search-not-found');
});

test('brute-edit: search-ambiguous (multiple matches)', () => {
    const res = planAndApply('abc abc xyz', [{ search: 'abc', replace: 'def' }]);
    if (!('error' in res)) assert.fail('Expected error');
    assert.equal(res.error, 'search-ambiguous');
    if ('details' in res) assert.equal((res.details as Record<string, unknown>).matchCount, 2);
});

test('brute-edit: overlapping ranges rejected', () => {
    // "foobar" — "foo" and "obar" overlap at "o"
    const res = planAndApply('foobar', [
        { search: 'foo', replace: 'one' },
        { search: 'obar', replace: 'two' }
    ]);
    if (!('error' in res)) assert.fail('Expected error');
    assert.equal(res.error, 'overlapping-replacements');
});

test('brute-edit: adjacent (non-overlapping) ranges succeed', () => {
    // "foo bar" — "foo" ends at 3, " bar" starts at 3 — not overlapping
    const res = planAndApply('foo bar', [
        { search: 'foo', replace: 'hello' },
        { search: ' bar', replace: ' world' }
    ]);
    if ('error' in res) assert.fail(`Unexpected error: ${res.error}`);
    assert.equal(res.result, 'hello world');
});

test('brute-edit: empty replacements okay', () => {
    const res = planAndApply('hello world', [{ search: ' world', replace: '' }]);
    if ('error' in res) assert.fail(`Unexpected error: ${res.error}`);
    assert.equal(res.result, 'hello');
});

test('brute-edit: sequential-like replacements with non-conflicting searches still work', () => {
    // Original: "alpha beta gamma"
    // Replace "alpha" → "delta" and "beta" → "epsilon"
    const res = planAndApply('alpha beta gamma', [
        { search: 'alpha', replace: 'delta' },
        { search: 'beta', replace: 'epsilon' }
    ]);
    if ('error' in res) assert.fail(`Unexpected error: ${res.error}`);
    assert.equal(res.result, 'delta epsilon gamma');
});

test('brute-edit: three replacements applied end-to-start', () => {
    const res = planAndApply('a b c', [
        { search: 'a', replace: 'A' },
        { search: 'b', replace: 'B' },
        { search: 'c', replace: 'C' }
    ]);
    if ('error' in res) assert.fail(`Unexpected error: ${res.error}`);
    assert.equal(res.result, 'A B C');
});

test('brute-edit: replacement introduces text that looks like a search string but is not matched', () => {
    // Replace "foo" with "bar" — "bar" is in original, should still match original position
    const res = planAndApply('foo bar', [
        { search: 'foo', replace: 'baz' },
        { search: 'bar', replace: 'qux' }
    ]);
    if ('error' in res) assert.fail(`Unexpected error: ${res.error}`);
    assert.equal(res.result, 'baz qux');
});

const bruteEditSchemaForSourceTest: EndpointSchema = {
    endpoint: '/api/tool/brute-edit',
    summary: bruteEdit.summary,
    payload: bruteEdit.input,
    classification: bruteEdit.classification,
    cli: bruteEdit.cli
};

test('brute-edit: replacements can be sourced from stdin', () => {
    const schema = bruteEditSchemaForSourceTest;

    const dir = mkdtempSync(join(tmpdir(), 'siyuan-cli-stdin-'));
    const stdinFile = join(dir, 'stdin.txt');
    writeFileSync(stdinFile, '[{"search":"foo","replace":"bar"}]', 'utf8');

    const originalTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    const originalFd = Object.getOwnPropertyDescriptor(process.stdin, 'fd');
    const fd = openSync(stdinFile, 'r');

    try {
        Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
        Object.defineProperty(process.stdin, 'fd', { value: fd, configurable: true });

        const payload = parsePayload({
            schema,
            args: {
                id: '20260507131852-5604q2q',
                replacements: '@stdin'
            }
        });

        assert.equal(payload.id, '20260507131852-5604q2q');
        assert.equal(payload.replacements, '[{"search":"foo","replace":"bar"}]');
    } finally {
        closeSync(fd);
        if (originalTTY) Object.defineProperty(process.stdin, 'isTTY', originalTTY);
        else delete (process.stdin as { isTTY?: boolean }).isTTY;
        if (originalFd) Object.defineProperty(process.stdin, 'fd', originalFd);
        else delete (process.stdin as { fd?: number }).fd;
        rmSync(dir, { recursive: true, force: true });
    }
});

test('brute-edit: replacements can be sourced from file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'siyuan-cli-file-'));
    const replacementsFile = join(dir, 'replacements.json');
    writeFileSync(replacementsFile, '[{"search":"foo","replace":"bar"}]', 'utf8');

    try {
        const payload = parsePayload({
            schema: bruteEditSchemaForSourceTest,
            args: {
                id: '20260507131852-5604q2q',
                replacements: `@file:${replacementsFile}`
            }
        });

        assert.equal(payload.id, '20260507131852-5604q2q');
        assert.equal(payload.replacements, '[{"search":"foo","replace":"bar"}]');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('brute-edit: overwrite can be sourced from file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'siyuan-cli-overwrite-file-'));
    const markdownFile = join(dir, 'doc.md');
    writeFileSync(markdownFile, '# Title\n\nBody', 'utf8');

    try {
        const payload = parsePayload({
            schema: bruteEditSchemaForSourceTest,
            args: {
                id: '20260507131852-5604q2q',
                overwrite: `@file:${markdownFile}`
            }
        });

        assert.equal(payload.id, '20260507131852-5604q2q');
        assert.equal(payload.overwrite, '# Title\n\nBody');
        assert.equal(payload.check, false);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('block.updateBlock and block.batchUpdateBlock schemas accept optional lockType', () => {
    const single = parsePayload({
        schema: updateBlockEndpoint,
        args: {
            id: '20241220120000-abcdefg',
            data: 'Updated text',
            lockType: true
        }
    });
    assert.equal(single.lockType, true);
    assert.equal(single.dataType, 'markdown');

    const batch = parsePayload({
        schema: batchUpdateBlockEndpoint,
        args: {
            blocks: JSON.stringify([
                { id: '20241220120000-abcdefg', data: 'Updated', dataType: 'markdown', lockType: true }
            ])
        }
    });
    assert.deepEqual(batch.blocks, [
        { id: '20241220120000-abcdefg', data: 'Updated', dataType: 'markdown', lockType: true }
    ]);
});

test('update-block preserves custom-* and built-in named attrs, allows unlocked type change with receipt report, and honors explicit lockType=true', async () => {
    const id = '20241220120000-abcdefg';
    let restored: unknown = null;
    let batchPayload: unknown = null;
    const makeCtx = (dryRun: boolean, receiptDomType = 'NodeHeading') => ({
        args: { dryRun },
        permission: { checkContentRef: async () => 'allow' },
        callEndpoint: async (endpoint: string, payload: unknown) => {
            if (endpoint === 'query.sql') return [{ id, root_id: '20241220120000-docroot', type: 'h', ial: `{: id="${id}" updated="20241220120000"}`, markdown: '# Old' }];
            if (endpoint === 'block.batchUpdateBlock') {
                batchPayload = payload;
                return [
                    {
                        timestamp: 1,
                        doOperations: [
                            {
                                action: 'update',
                                id,
                                data: `<div data-node-id="${id}" data-type="${receiptDomType}">content</div>`
                            }
                        ],
                        undoOperations: []
                    }
                ];
            }
            if (endpoint === 'attr.batchGetBlockAttrs') {
                return {
                    [id]: {
                        id,
                        updated: '20241220120000',
                        'custom-tag': 'keep',
                        style: 'color: red;',
                        bookmark: 'fav',
                        name: 'my-block',
                        alias: 'alt',
                        memo: 'note',
                        fold: '1',
                        'heading-fold': '1'
                    }
                };
            }
            if (endpoint === 'attr.batchSetBlockAttrs') {
                restored = payload;
                return null;
            }
            assert.fail(`Unexpected endpoint for leaf-only batch: ${endpoint}`);
        },
        callEndpointRaw: async (endpoint: string) => {
            assert.fail(`Unexpected raw endpoint: ${endpoint}`);
        }
    } as any);

    const preview = await updateBlock.run(makeCtx(true), {
        blocks: JSON.stringify([{ id, data: '# Updated' }])
    });
    assert.deepEqual((preview.details as any).blocks, [{
        id,
        exists: true,
        customAttrs: ['custom-tag'],
        namedAttrs: ['style', 'bookmark', 'name', 'alias', 'memo', 'fold', 'heading-fold']
    }]);
    assert.equal(restored, null);
    assert.equal(batchPayload, null);

    // Default omits lockType and preserves all target block attrs
    const applied = await updateBlock.run(makeCtx(false, 'NodeHeading'), {
        blocks: JSON.stringify([{ id, data: '# Updated' }])
    });
    assert.deepEqual((applied.details as any).updated, [{ id, attrsPreserved: 8 }]);
    assert.deepEqual(batchPayload, {
        blocks: [{ id, data: '# Updated', dataType: 'markdown' }]
    });
    assert.deepEqual(restored, {
        blockAttrs: [{
            id,
            attrs: {
                'custom-tag': 'keep',
                style: 'color: red;',
                bookmark: 'fav',
                name: 'my-block',
                alias: 'alt',
                memo: 'note',
                fold: '1',
                'heading-fold': '1'
            }
        }]
    });

    // Default unlocked mode allows heading -> paragraph and reports type change from kernel receipt
    const demoted = await updateBlock.run(makeCtx(false, 'NodeParagraph'), {
        blocks: JSON.stringify([{ id, data: 'Paragraph now' }])
    });
    assert.deepEqual(batchPayload, {
        blocks: [{ id, data: 'Paragraph now', dataType: 'markdown' }]
    });
    assert.deepEqual((demoted.details as any).updated, [
        { id, attrsPreserved: 8, typeChanged: { from: 'h', to: 'p' } }
    ]);
    assert.match(demoted.content, /type changed: .* h -> p/);

    // Explicit per-item lockType=true enforces heading syntax and hints how to unlock
    await assert.rejects(
        () =>
            updateBlock.run(makeCtx(false), {
                blocks: JSON.stringify([{ id, data: 'Paragraph now', lockType: true }])
            }),
        (err: unknown) =>
            err instanceof CliError &&
            err.errorType === 'INVALID_HEADING_CONTENT' &&
            /lockType/.test(err.hint ?? '')
    );

    // Explicit per-item lockType=true forwards lockType=true on valid same-type update
    await updateBlock.run(makeCtx(false, 'NodeHeading'), {
        blocks: JSON.stringify([{ id, data: '## Still Heading', lockType: true }])
    });
    assert.deepEqual(batchPayload, {
        blocks: [{ id, data: '## Still Heading', dataType: 'markdown', lockType: true }]
    });
});

test('update-block rejects document roots, tables, thematic breaks, and unsafe native/opaque types', async () => {
    const id = '20241220120000-abcdefg';

    const runWith = async (
        row: { id: string; type: string; ial?: string },
        attrs: Record<string, string> = {}
    ) => {
        const writes: string[] = [];
        const ctx = {
            args: { dryRun: false },
            permission: { checkContentRef: async () => 'allow' },
            callEndpoint: async (endpoint: string) => {
                if (endpoint === 'query.sql') return [row];
                if (endpoint === 'attr.batchGetBlockAttrs') return { [id]: attrs };
                writes.push(endpoint);
                return null;
            }
        } as any;
        await assert.rejects(
            () => updateBlock.run(ctx, { blocks: JSON.stringify([{ id, data: 'replacement' }]) }),
            (err: unknown) => err instanceof CliError && err.errorType === 'UNSAFE_UPDATE_TARGET'
        );
        assert.deepEqual(writes, []);
    };

    for (const type of ['d', 't', 'tb', 'tabs', 'tab', 'mindmap', 'mindmap_item', 'av', 'custom', 'html', 'query_embed', 'audio', 'video', 'iframe', 'widget']) {
        await runWith({ id, type });
    }
    await runWith({ id, type: '' }, { 'custom-sy-table-rich': '1' });
    await runWith({ id, type: '', ial: `{: id="${id}" caption="Sales"}` });
    await runWith({ id, type: '', ial: `{: id="${id}" colgroup="|:|"}` });
    await runWith({ id, type: 'p', ial: `{: id="${id}" tabs-active-id="20241220120000-bbbbbbb"}` });
});

test('update-block --dry-run warns on rich inline content without blocking intentional whole-block replacement', async () => {
    const id = '20241220120000-rich001';
    let batchPayload: unknown = null;
    const makeCtx = (dryRun: boolean) => ({
        args: { dryRun },
        permission: { checkContentRef: async () => 'allow' },
        callEndpoint: async (endpoint: string, payload: unknown) => {
            if (endpoint === 'query.sql') return [{ id, type: 'p', ial: `{: id="${id}"}`, markdown: '今天甲<sup>（备注）</sup>' }];
            if (endpoint === 'attr.batchGetBlockAttrs') return { [id]: {} };
            if (endpoint === 'block.getBlockKramdowns') {
                return {
                    [id]: `今天 <span data-type="inline-memo" data-inline-memo-content="备注">甲</span>\n{: id="${id}"}`
                };
            }
            if (endpoint === 'block.batchUpdateBlock') {
                batchPayload = payload;
                return null;
            }
            throw new Error(`Unexpected endpoint: ${endpoint}`);
        }
    } as any);

    const preview = await updateBlock.run(makeCtx(true), {
        blocks: JSON.stringify([{ id, data: 'Plain intentional replacement' }])
    });
    assert.equal((preview.details as any).blocks[0].contentFormat, 'textmark');
    assert.ok(preview.warnings && preview.warnings.some((w) => /inline-memo/.test(w)));

    // Actual whole-block replacement is NOT blocked
    const applied = await updateBlock.run(makeCtx(false), {
        blocks: JSON.stringify([{ id, data: 'Plain intentional replacement' }])
    });
    assert.deepEqual((applied.details as any).updated, [{ id, attrsPreserved: 0 }]);
    assert.ok(batchPayload);
});

test('update-block rejects multi-block silent truncation and non-restorable block IAL attrs', async () => {
    const id = '20241220120000-abcdefg';

    const runExpectReject = async (
        data: string,
        opts: { type?: string; ial?: string; attrs?: Record<string, string>; expectedCode: string }
    ) => {
        const writes: string[] = [];
        const ctx = {
            args: { dryRun: false },
            permission: { checkContentRef: async () => 'allow' },
            callEndpoint: async (endpoint: string) => {
                if (endpoint === 'query.sql') return [{ id, type: opts.type ?? 'p', ial: opts.ial ?? '', markdown: 'first' }];
                if (endpoint === 'attr.batchGetBlockAttrs') return { [id]: opts.attrs ?? {} };
                writes.push(endpoint);
                return null;
            }
        } as any;
        await assert.rejects(
            () => updateBlock.run(ctx, { blocks: JSON.stringify([{ id, data }]) }),
            (err: unknown) => err instanceof CliError && err.errorType === opts.expectedCode
        );
        assert.deepEqual(writes, []);
    };

    for (const multiBlock of [
        'first\n# Heading',
        'first\n- item',
        'first\n> quote',
        'first\n---',
        'first\n\nsecond'
    ]) {
        await runExpectReject(multiBlock, { expectedCode: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET' });
    }

    await runExpectReject('updated', {
        attrs: { icon: '1f4dd' },
        expectedCode: 'UNSAFE_UPDATE_TARGET'
    });
    await runExpectReject('updated', {
        ial: `{: id="${id}" text-align="center"}`,
        expectedCode: 'UNSAFE_UPDATE_TARGET'
    });

    // Heading followed by second line also splits into 2 blocks and truncates
    await runExpectReject('# Heading\nTrailing line', {
        type: 'h',
        expectedCode: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET'
    });

    // Multi-container inputs in unlocked mode still blocked
    await runExpectReject('- a\n* b', {
        type: 'p',
        expectedCode: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET'
    });
    await runExpectReject('> quote 1\n\n> quote 2', {
        type: 'p',
        expectedCode: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET'
    });
    await runExpectReject('{{{col\nA\n}}}\n{{{col\nB\n}}}', {
        type: 'p',
        expectedCode: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET'
    });
});

test('update-block supports clean ordinary containers, guards protected descendants & nested list items, and warns on fold/rich inline', async () => {
    const DOC = '20241220120000-doc0001';
    const LIST = '20241220120000-lst0001';
    const I1 = '20241220120000-itm0001';
    const P1 = '20241220120000-par0001';
    const I2 = '20241220120000-itm0002';
    const P2 = '20241220120000-par0002';
    const SUB_L = '20241220120000-sub0001';
    const SUB_I = '20241220120000-sbi0001';
    const SUB_P = '20241220120000-sbp0001';
    const QUOTE = '20241220120000-quo0001';
    const QP1 = '20241220120000-qpa0001';

    const makeContainerCtx = (opts: {
        dryRun?: boolean;
        refs?: Array<{ def_block_id: string }>;
        extraAttrs?: Record<string, Record<string, string>>;
        tmOverrides?: Record<string, string>;
        extraTypeOverride?: Record<string, string>;
        receiptDomType?: string;
    } = {}) => {
        const writes: Array<{ endpoint: string; payload: unknown }> = [];
        const order = [LIST, I1, P1, I2, P2, SUB_L, SUB_I, SUB_P, QUOTE, QP1];
        const treeInfos: Record<string, { type: string; parentID: string; previousID?: string; nextID?: string }> = {
            [DOC]: { type: 'NodeDocument', parentID: '' },
            [LIST]: { type: 'NodeList', parentID: DOC },
            [I1]: { type: 'NodeListItem', parentID: LIST },
            [P1]: { type: opts.extraTypeOverride?.[P1] ?? 'NodeParagraph', parentID: I1 },
            [I2]: { type: 'NodeListItem', parentID: LIST },
            [P2]: { type: 'NodeParagraph', parentID: I2 },
            [SUB_L]: { type: 'NodeList', parentID: I2 },
            [SUB_I]: { type: 'NodeListItem', parentID: SUB_L },
            [SUB_P]: { type: 'NodeParagraph', parentID: SUB_I },
            [QUOTE]: { type: 'NodeBlockquote', parentID: DOC },
            [QP1]: { type: opts.extraTypeOverride?.[QP1] ?? 'NodeParagraph', parentID: QUOTE }
        };
        const sqlRows: Record<string, { id: string; root_id: string; type: string; ial: string; markdown: string }> = {
            [LIST]: { id: LIST, root_id: DOC, type: 'l', ial: `{: id="${LIST}" custom-list="L"}`, markdown: '- One\n- Two' },
            [I1]: { id: I1, root_id: DOC, type: 'i', ial: `{: id="${I1}"}`, markdown: '- One' },
            [P1]: { id: P1, root_id: DOC, type: 'p', ial: `{: id="${P1}"}`, markdown: 'One' },
            [I2]: { id: I2, root_id: DOC, type: 'i', ial: `{: id="${I2}"}`, markdown: '- Two\n  - Sub' },
            [QUOTE]: { id: QUOTE, root_id: DOC, type: 'b', ial: `{: id="${QUOTE}"}`, markdown: '> Quote' },
            [QP1]: { id: QP1, root_id: DOC, type: 'p', ial: `{: id="${QP1}"}`, markdown: 'Quote' }
        };
        const baseAttrs: Record<string, Record<string, string>> = {
            [LIST]: { id: LIST, 'custom-list': 'L' },
            [I1]: { id: I1 },
            [P1]: { id: P1 },
            [I2]: { id: I2 },
            [P2]: { id: P2 },
            [SUB_L]: { id: SUB_L },
            [SUB_I]: { id: SUB_I },
            [SUB_P]: { id: SUB_P },
            [QUOTE]: { id: QUOTE },
            [QP1]: { id: QP1 }
        };
        for (const [k, v] of Object.entries(opts.extraAttrs ?? {})) {
            baseAttrs[k] = { ...(baseAttrs[k] ?? { id: k }), ...v };
        }
        const tmData: Record<string, string> = {
            [LIST]: `- One\n- Two\n{: id="${LIST}" custom-list="L"}`,
            [I1]: `- One\n{: id="${I1}"}`,
            [P1]: `One\n{: id="${P1}"}`,
            [I2]: `- Two\n  - Sub\n{: id="${I2}"}`,
            [P2]: `Two\n{: id="${P2}"}`,
            [SUB_L]: `- Sub\n{: id="${SUB_L}"}`,
            [SUB_I]: `- Sub\n{: id="${SUB_I}"}`,
            [SUB_P]: `Sub\n{: id="${SUB_P}"}`,
            [QUOTE]: `> Quote\n{: id="${QUOTE}"}`,
            [QP1]: `Quote\n{: id="${QP1}"}`,
            ...(opts.tmOverrides ?? {})
        };

        const ctx = {
            args: { dryRun: opts.dryRun ?? false },
            permission: { checkContentRef: async () => 'allow' },
            callEndpoint: async (endpoint: string, payload: Record<string, unknown>) => {
                if (endpoint === 'query.sql') {
                    const stmt = String(payload.stmt);
                    if (stmt.includes('FROM refs')) return opts.refs ?? [];
                    return Object.values(sqlRows).filter((r) => stmt.includes(r.id));
                }
                if (endpoint === 'block.getDocBlocksOrders') return order;
                if (endpoint === 'block.getBlockTreeInfos') {
                    const out: Record<string, unknown> = {};
                    for (const id of payload.ids as string[]) {
                        if (treeInfos[id]) out[id] = treeInfos[id];
                    }
                    return out;
                }
                if (endpoint === 'block.getBlockKramdowns') {
                    const out: Record<string, string> = {};
                    for (const id of payload.ids as string[]) {
                        if (tmData[id]) out[id] = tmData[id];
                    }
                    return out;
                }
                if (endpoint === 'attr.batchGetBlockAttrs') {
                    const out: Record<string, Record<string, string>> = {};
                    for (const id of payload.ids as string[]) {
                        if (baseAttrs[id]) out[id] = baseAttrs[id];
                    }
                    return out;
                }
                if (endpoint === 'block.batchUpdateBlock') {
                    writes.push({ endpoint, payload });
                    const reqBlocks = payload.blocks as Array<{ id: string; data?: string }>;
                    return [
                        {
                            timestamp: 1,
                            doOperations: reqBlocks.map((b) => ({
                                action: 'update',
                                id: b.id,
                                data: `<div data-node-id="${b.id}" data-type="${opts.receiptDomType ?? 'NodeList'}">${b.data ?? 'ok'}</div>`
                            })),
                            undoOperations: []
                        }
                    ];
                }
                if (endpoint === 'attr.batchSetBlockAttrs') {
                    writes.push({ endpoint, payload });
                    return null;
                }
                throw new Error(`Unexpected endpoint: ${endpoint}`);
            }
        } as any;
        return { ctx, writes };
    };

    // 1. Clean list update succeeds, preserves list's own custom-* attr, and emits no truncation warning when receipt echoes content
    {
        const { ctx, writes } = makeContainerCtx();
        const res = await updateBlock.run(ctx, {
            blocks: JSON.stringify([{ id: LIST, data: '- Alpha\n- Beta\n- Gamma' }])
        });
        assert.deepEqual((res.details as any).updated, [{ id: LIST, attrsPreserved: 1 }]);
        assert.equal(res.warnings, undefined);
        assert.equal(writes.length, 2);
        assert.equal(writes[0]!.endpoint, 'block.batchUpdateBlock');
        assert.equal(writes[1]!.endpoint, 'attr.batchSetBlockAttrs');
    }

    // 2. Clean single-child list item `i` succeeds, whereas nested `i` is rejected with child p & parent l hints
    {
        const { ctx } = makeContainerCtx({ receiptDomType: 'NodeListItem' });
        const okI = await updateBlock.run(ctx, {
            blocks: JSON.stringify([{ id: I1, data: '- One edited' }])
        });
        assert.deepEqual((okI.details as any).updated, [{ id: I1, attrsPreserved: 0 }]);

        const { ctx: nestedCtx, writes } = makeContainerCtx();
        await assert.rejects(
            () => updateBlock.run(nestedCtx, { blocks: JSON.stringify([{ id: I2, data: '- Two edited' }]) }),
            (err: unknown) =>
                err instanceof CliError &&
                err.errorType === 'UNSAFE_UPDATE_TARGET' &&
                (err.hint ?? '').includes(P2) &&
                (err.hint ?? '').includes(LIST)
        );
        assert.deepEqual(writes, []);
    }

    // 3. Container cross-type conversion (b -> callout) allowed & reported
    {
        const { ctx } = makeContainerCtx({ receiptDomType: 'NodeCallout' });
        const res = await updateBlock.run(ctx, {
            blocks: JSON.stringify([{ id: QUOTE, data: '> [!NOTE]\n> Now a callout' }])
        });
        assert.deepEqual((res.details as any).updated, [
            { id: QUOTE, attrsPreserved: 0, typeChanged: { from: 'b', to: 'callout' } }
        ]);
        assert.match(res.content, /b -> callout/);
    }

    // 4. Protected descendants rejected with zero writes: inbound refs, attrs via live IAL (even if batchGetBlockAttrs lags), inline list-item IAL, and opaque/tabs child
    for (const badOpts of [
        { refs: [{ def_block_id: P1 }] },
        {
            tmOverrides: {
                [I1]: `- {: id="${I1}"}One\n  {: id="${P1}" custom-live="keep"}`,
                [P1]: `One\n{: id="${P1}" custom-live="keep"}`
            }
        },
        {
            tmOverrides: {
                [I1]: `- {: id="${I1}" custom-item-live="keep"}One\n  {: id="${P1}"}`
            }
        },
        { extraAttrs: { [P1]: { bookmark: 'pinned' } } },
        { extraTypeOverride: { [P1]: 'NodeAttributeView' } },
        { extraTypeOverride: { [P1]: 'NodeTabs' } }
    ]) {
        const { ctx, writes } = makeContainerCtx(badOpts);
        await assert.rejects(
            () => updateBlock.run(ctx, { blocks: JSON.stringify([{ id: LIST, data: '- Replaced' }]) }),
            (err: unknown) => err instanceof CliError && err.errorType === 'CONTAINER_HAS_PROTECTED_DESCENDANTS'
        );
        assert.deepEqual(writes, []);
    }

    // 5. Fold-only and rich-inline descendants are ALLOWED with non-blocking warnings
    {
        const { ctx } = makeContainerCtx({
            extraAttrs: { [I1]: { fold: '1' } },
            tmOverrides: {
                [P1]: `Hello <span data-type="inline-memo" data-inline-memo-content="m">word</span>\n{: id="${P1}"}`
            }
        });
        const res = await updateBlock.run(ctx, {
            blocks: JSON.stringify([{ id: LIST, data: '- Rewritten' }])
        });
        assert.equal((res.details as any).updated.length, 1);
        assert.ok(res.warnings?.some((w) => /fold attributes/i.test(w)));
        assert.ok(res.warnings?.some((w) => /rich inline markup/i.test(w)));
    }

    // 6. Conflicting ancestor + descendant in same batch rejected with zero writes
    {
        const { ctx, writes } = makeContainerCtx();
        await assert.rejects(
            () =>
                updateBlock.run(ctx, {
                    blocks: JSON.stringify([
                        { id: LIST, data: '- Rewritten' },
                        { id: P1, data: 'Leaf edit' }
                    ])
                }),
            (err: unknown) => err instanceof CliError && err.errorType === 'CONFLICTING_UPDATE_TARGETS'
        );
        assert.deepEqual(writes, []);
    }

    // 7. Single-child list item `i` rejects multi-item truncation and non-list-item text
    {
        const { ctx, writes } = makeContainerCtx();
        await assert.rejects(
            () => updateBlock.run(ctx, { blocks: JSON.stringify([{ id: I1, data: '- A\n- B' }]) }),
            (err: unknown) => err instanceof CliError && err.errorType === 'MULTI_BLOCK_NOT_ALLOWED_IN_SET'
        );
        await assert.rejects(
            () => updateBlock.run(ctx, { blocks: JSON.stringify([{ id: I1, data: 'Plain text' }]) }),
            (err: unknown) => err instanceof CliError && err.errorType === 'INVALID_LIST_CONTENT'
        );
        assert.deepEqual(writes, []);
    }
});

test('update-block warns when kernel doOperations receipt drops tail of multi-line input (e.g. single-line math + trailing line)', async () => {
    const id = '20241220120000-math001';
    const makeCtx = (receiptDom: string) => ({
        args: { dryRun: false },
        permission: { checkContentRef: async () => 'allow' },
        callEndpoint: async (endpoint: string) => {
            if (endpoint === 'query.sql') return [{ id, root_id: '20241220120000-docroot', type: 'p', ial: `{: id="${id}"}`, markdown: 'Old' }];
            if (endpoint === 'attr.batchGetBlockAttrs') return { [id]: { id } };
            if (endpoint === 'block.batchUpdateBlock') {
                return [
                    {
                        timestamp: 1,
                        doOperations: [{ action: 'update', id, data: receiptDom }],
                        undoOperations: []
                    }
                ];
            }
            throw new Error(`Unexpected endpoint: ${endpoint}`);
        }
    } as any);

    // Kernel truncated "Following paragraph" and kept only the math block
    const truncated = await updateBlock.run(
        makeCtx(`<div data-node-id="${id}" data-type="NodeMathBlock" data-content="E=mc^2"><div></div></div>`),
        { blocks: JSON.stringify([{ id, data: '$$E=mc^2$$\nFollowing paragraph' }]) }
    );
    assert.deepEqual((truncated.details as any).updated, [
        { id, attrsPreserved: 0, typeChanged: { from: 'p', to: 'm' } }
    ]);
    assert.ok(
        truncated.warnings?.some((w) => /Following paragraph/.test(w) && /first top-level block/.test(w)),
        `Expected tail-truncation warning, got: ${JSON.stringify(truncated.warnings)}`
    );

    // Multi-line paragraph where kernel kept both lines produces no warning
    const intact = await updateBlock.run(
        makeCtx(`<div data-node-id="${id}" data-type="NodeParagraph"><div>First line\nSecond line</div></div>`),
        { blocks: JSON.stringify([{ id, data: 'First line\nSecond line' }]) }
    );
    assert.equal(intact.warnings, undefined);
});
