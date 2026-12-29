import test from 'node:test';
import assert from 'node:assert/strict';
import { tool } from '../src/tool/builtins/brute-edit.ts';

const id = '20241220120000-abcdefg';

interface FixtureOptions {
    attrs?: Array<{ name: string; value: string; type?: string }>;
    childBlocks?: Array<{ id: string; type: string; subtype?: string; ial?: string }>;
    spans?: Array<{ id: string; block_id: string; type?: string; ial?: string }>;
    liveChildren?: Array<{ id: string; type: string; subType?: string; markdown: string }>;
    refs?: Array<{ def_block_id: string }>;
    markdown?: string;
}

function fixture(options: FixtureOptions = {}) {
    const attrs = options.attrs ?? [];
    const childBlocks = options.childBlocks ?? [{ id: 'child', type: 'p', ial: `{: id="child" updated="20241220120000"}` }];
    const spans = options.spans ?? [];
    const refs = options.refs ?? [];
    const markdown = options.markdown ?? 'original';
    const liveChildren = options.liveChildren ?? [{ id: 'child', type: 'p', markdown }];
    const writes: unknown[] = [];

    const ctx = {
        args: {},
        callEndpoint: async (endpoint: string, payload: { stmt?: string }) => {
            if (endpoint === 'query.sql') {
                const sql = payload.stmt!;
                if (sql.includes('SELECT id, type FROM blocks WHERE id =')) return [{ id, type: 'd' }];
                if (sql.includes('SELECT id, type, subtype, ial FROM blocks')) return childBlocks;
                if (sql.includes('FROM attributes')) {
                    return attrs.map((attr) => ({ id: 'child', ...attr }));
                }
                if (sql.includes('FROM spans')) return spans;
                if (sql.includes('FROM refs')) return refs;
                assert.fail(`Unexpected query: ${sql}`);
            }
            if (endpoint === 'block.getChildBlocks') return liveChildren;
            assert.equal(endpoint, 'block.updateBlock');
            writes.push(payload);
            return null;
        }
    } as any;
    return { ctx, writes };
}

test('brute-edit blocks named child attributes, folds, and custom attrs (including AV/flashcard bindings)', async () => {
    for (const name of ['bookmark', 'alias', 'memo', 'style', 'name', 'fold', 'heading-fold']) {
        const { ctx, writes } = fixture({ attrs: [{ name, value: 'preserve me' }] });
        const audit = await tool.run(ctx, { id, check: true });
        assert.equal((audit.details as any).safeForBruteEdit, false, name);
        for (const edit of [{ overwrite: 'new body' }, { replacements: '[{"search":"original","replace":"new"}]' }]) {
            const result = await tool.run(ctx, { id, ...edit });
            assert.equal((result.details as any).canApply, false, name);
        }
        assert.deepEqual(writes, [], name);
    }

    for (const customName of ['custom-owner', 'custom-avs', 'custom-riff-decks']) {
        const { ctx, writes } = fixture({ attrs: [{ name: customName, value: 'v1' }] });
        const audit = await tool.run(ctx, { id, check: true });
        assert.equal((audit.details as any).safeForBruteEdit, false, customName);
        assert.ok((audit.details as any).blockingReasons.includes('custom-attrs'), customName);
        assert.deepEqual(writes, [], customName);
    }

    const { ctx } = fixture({
        attrs: [
            { name: 'custom-owner', value: 'alice' },
            { name: 'style', value: 'color: red;' }
        ]
    });
    const combined = await tool.run(ctx, { id, overwrite: 'new body' });
    assert.match(combined.content, /custom-attrs, child-attrs/);
    assert.match(combined.content, /custom attributes/);
    assert.match(combined.content, /styles/);
});

test('brute-edit blocks non-whitelist block types from SQL blocks and live getChildBlocks', async () => {
    for (const unsafeType of ['tabs', 'tab', 'mindmap', 'mindmap_item', 't', 'av', 'custom', 'html', 'query_embed', 'callout', 's']) {
        const { ctx, writes } = fixture({
            childBlocks: [{ id: 'child-unsafe', type: unsafeType, ial: `{: id="child-unsafe" updated="20241220120000"}` }]
        });
        const audit = await tool.run(ctx, { id, check: true });
        assert.equal((audit.details as any).safeForBruteEdit, false, unsafeType);
        assert.ok((audit.details as any).blockingReasons.includes('unsupported-block-types'), unsafeType);
        const applied = await tool.run(ctx, { id, overwrite: 'new body' });
        assert.equal((applied.details as any).canApply, false, unsafeType);
        assert.deepEqual(writes, [], unsafeType);
    }

    // Live tree catches an unsafe top-level block even if SQL indexing lagged behind
    const { ctx, writes } = fixture({
        childBlocks: [{ id: 'child', type: 'p', ial: '{: id="child" updated="20241220120000"}' }],
        liveChildren: [
            { id: 'child', type: 'p', markdown: 'original' },
            { id: 'child-live-tabs', type: 'tabs', markdown: 'flattened tab' }
        ]
    });
    const liveCheck = await tool.run(ctx, { id, overwrite: 'new body' });
    assert.equal((liveCheck.details as any).canApply, false);
    assert.ok((liveCheck.details as any).blockingReasons.includes('unsupported-block-types'));
    assert.deepEqual(writes, []);
});

test('brute-edit blocks unindexed blocks.ial attributes and inline span IALs', async () => {
    // `caption`, `colgroup`, `tabs-active-id`, `text-align` are omitted from SQL `attributes`
    const ialFixture = fixture({
        childBlocks: [
            { id: 'child', type: 'p', ial: '{: id="child" updated="20241220120000" text-align="center"}' }
        ]
    });
    const ialAudit = await tool.run(ialFixture.ctx, { id, check: true });
    assert.equal((ialAudit.details as any).safeForBruteEdit, false);
    assert.ok((ialAudit.details as any).blockingReasons.includes('block-ial-attrs'));
    const ialApply = await tool.run(ialFixture.ctx, { id, overwrite: 'new body' });
    assert.equal((ialApply.details as any).canApply, false);
    assert.deepEqual(ialFixture.writes, []);

    const spanFixture = fixture({
        spans: [
            { id: 'span-1', block_id: 'child', type: 'textmark', ial: '{: style="color: red;"}' }
        ]
    });
    const spanAudit = await tool.run(spanFixture.ctx, { id, check: true });
    assert.equal((spanAudit.details as any).safeForBruteEdit, false);
    assert.ok((spanAudit.details as any).blockingReasons.includes('span-attrs'));
    assert.deepEqual(spanFixture.writes, []);
});

test('brute-edit no longer blocks large safe plain-block documents and still reports byte lengths', async () => {
    const { ctx, writes } = fixture({
        childBlocks: [
            { id: 'child-1', type: 'h', ial: '{: id="child-1" updated="20241220120000"}' },
            { id: 'child-2', type: 'p', ial: '{: id="child-2" updated="20241220120000"}' }
        ],
        markdown: 'a'.repeat(60000)
    });
    ctx.args.dryRun = true;
    const result = await tool.run(ctx, { id, overwrite: 'b'.repeat(70000) });
    assert.equal((result.details as any).canApply, true);
    assert.equal((result.details as any).oldByteLength, 60000);
    assert.equal((result.details as any).newByteLength, 70000);
    assert.equal('maxSize' in (result.details as any).doc, false);
    assert.deepEqual(writes, []);
    ctx.args.dryRun = false;
    await tool.run(ctx, { id, overwrite: 'new large-safe body' });
    assert.deepEqual(writes, [{ id, data: 'new large-safe body', dataType: 'markdown' }]);
});

test('block-safety IAL parser extracts non-system keys and ignores malformed or system-only IALs', async () => {
    const { parseIalAttrKeys, getNonSystemIalKeys } = await import('../src/shared/block-safety.ts');
    assert.deepEqual(parseIalAttrKeys(''), []);
    assert.deepEqual(parseIalAttrKeys('plain text'), []);
    assert.deepEqual(
        parseIalAttrKeys('{: id="20241220120000-abcdefg" updated="20241220120000" custom-avs="av1" caption="A \\"B\\"" style="color: red;"}'),
        ['id', 'updated', 'custom-avs', 'caption', 'style']
    );
    assert.deepEqual(
        getNonSystemIalKeys('{: id="20241220120000-abcdefg" updated="20241220120000"}'),
        []
    );
    assert.deepEqual(
        getNonSystemIalKeys('{: id="20241220120000-abcdefg" updated="20241220120000" colgroup="|:|" fold="1"}'),
        ['colgroup', 'fold']
    );
});

test('brute-edit fails closed when SQL safety queries hit their truncation cap', async () => {
    const manyBlocks = Array.from({ length: 10001 }, (_, idx) => ({
        id: `child-${idx}`,
        type: 'p',
        ial: `{: id="child-${idx}" updated="20241220120000"}`
    }));
    const { ctx, writes } = fixture({ childBlocks: manyBlocks });
    const audit = await tool.run(ctx, { id, check: true });
    assert.equal((audit.details as any).safeForBruteEdit, false);
    assert.ok((audit.details as any).blockingReasons.includes('safety-check-truncated'));
    assert.deepEqual((audit.details as any).truncatedChecks, ['blocks']);

    const applied = await tool.run(ctx, { id, overwrite: 'new body' });
    assert.equal((applied.details as any).canApply, false);
    assert.deepEqual(writes, []);
});

test('brute-edit blocks documents containing inline-memo spans even without span IAL', async () => {
    const { ctx, writes } = fixture({
        childBlocks: [{ id: 'child-memo', type: 'p', ial: '{: id="child-memo"}' }],
        spans: [
            {
                id: 'span-memo-1',
                block_id: 'child-memo',
                type: 'textmark inline-memo',
                ial: ''
            }
        ],
        children: [{ id: 'child-memo', type: 'p', markdown: '今天甲<sup>（备注）</sup>' }]
    });
    const audit = await tool.run(ctx, { id, check: true });
    const details = audit.details as any;
    assert.equal(details.safeForBruteEdit, false);
    assert.ok(details.blockingReasons.includes('span-attrs'));
    assert.equal(details.spanAttrBlocks.length, 1);
    assert.deepEqual(details.spanAttrBlocks[0].lossyTypes, ['inline-memo']);

    const applied = await tool.run(ctx, { id, overwrite: 'new body' });
    assert.equal((applied.details as any).canApply, false);
    assert.deepEqual(writes, []);
});
