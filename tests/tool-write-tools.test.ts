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

test('update-block preserves custom-* and built-in named attrs (including fold) and defaults lockType=true', async () => {
    const id = '20241220120000-abcdefg';
    let restored: unknown = null;
    let batchPayload: unknown = null;
    const makeCtx = (dryRun: boolean) => ({
        args: { dryRun },
        permission: { checkContentRef: async () => 'allow' },
        callEndpoint: async (endpoint: string, payload: unknown) => {
            if (endpoint === 'query.sql') return [{ id, type: 'h', ial: `{: id="${id}" updated="20241220120000"}` }];
            if (endpoint === 'block.batchUpdateBlock') {
                batchPayload = payload;
                return null;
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
            assert.fail(`Unexpected endpoint: ${endpoint}`);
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

    const applied = await updateBlock.run(makeCtx(false), {
        blocks: JSON.stringify([{ id, data: '# Updated' }])
    });
    assert.deepEqual((applied.details as any).updated, [{ id, attrsPreserved: 8 }]);
    assert.deepEqual(batchPayload, {
        blocks: [{ id, data: '# Updated', dataType: 'markdown', lockType: true }]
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

    // Per-item lockType=false explicitly allows intentional type conversion
    await updateBlock.run(makeCtx(false), {
        blocks: JSON.stringify([{ id, data: 'Paragraph now', lockType: false }])
    });
    assert.deepEqual(batchPayload, {
        blocks: [{ id, data: 'Paragraph now', dataType: 'markdown', lockType: false }]
    });
});

test('update-block rejects document roots, containers, tables, and unsafe native/opaque types', async () => {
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

    for (const type of ['d', 't', 'tb', 'l', 'i', 'b', 's', 'callout', 'tabs', 'tab', 'mindmap', 'mindmap_item', 'av', 'custom', 'html', 'query_embed']) {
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
});
