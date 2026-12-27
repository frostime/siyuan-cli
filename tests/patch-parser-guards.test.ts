import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePatchDsl } from '../src/tool/patch/parser.ts';
import {
    matchSafeTextEdit,
    validateContainerSetContent,
    validateInsertForParent,
    validateLeafSetContent
} from '../src/tool/patch/guards.ts';

const ID1 = '20260101000001-aaaaaaa';
const ID2 = '20260101000002-bbbbbbb';

test('parser handles all 8 verbs, code fences containing @@ headers, and longer <<< delimiters', () => {
    const dsl = [
        '@@ text',
        '<<<<',
        'line with === inside',
        '====',
        'updated line with >>> inside',
        '>>>>',
        '',
        `@@ text ${ID1} textmark`,
        '<<<',
        'old',
        '===',
        'new',
        '>>>',
        '',
        `@@ set ${ID1}`,
        'Single paragraph replacement.',
        '',
        `@@ set-container ${ID2} textmark`,
        '::: tabs',
        '@tab A',
        'Body',
        ':::',
        '',
        `@@ after ${ID1}`,
        '```diff',
        '@@ -1,3 +1,4 @@',
        '-old line',
        '+new line',
        '```',
        '',
        `@@ before ${ID1}`,
        'Before paragraph',
        '',
        `@@ prepend ${ID2}`,
        '- first item',
        '',
        `@@ append ${ID2}`,
        '- last item',
        '',
        `@@ delete ${ID2}`
    ].join('\n');

    const { ops, issues } = parsePatchDsl(dsl);
    assert.deepEqual(issues, []);
    assert.equal(ops.length, 9);
    assert.equal(ops[0]!.verb, 'text');
    if (ops[0]!.verb === 'text') {
        assert.equal(ops[0]!.targetId, undefined);
        assert.equal(ops[0]!.oldText, 'line with === inside');
        assert.equal(ops[0]!.newText, 'updated line with >>> inside');
    }
    assert.equal(ops[1]!.verb, 'text');
    if (ops[1]!.verb === 'text') {
        assert.equal(ops[1]!.targetId, ID1);
        assert.equal(ops[1]!.format, 'textmark');
    }
    assert.equal(ops[4]!.verb, 'after');
    if (ops[4]!.verb === 'after') {
        assert.match(ops[4]!.content, /@@ -1,3 \+1,4 @@/);
    }
    assert.equal(ops[8]!.verb, 'delete');
});

test('parser collects multiple independent syntax errors in a single pass', () => {
    const dsl = [
        '@@ move 20260101000001-aaaaaaa',
        '',
        '@@ set bad-id',
        'hello',
        '',
        `@@ delete ${ID1}`,
        'unexpected body',
        '',
        `@@ text ${ID1}`,
        '<<<',
        '===',
        'new',
        '>>>'
    ].join('\n');

    const { issues } = parsePatchDsl(dsl);
    const codes = issues.map((i) => i.code);
    assert.ok(codes.includes('UNKNOWN_VERB'));
    assert.ok(codes.includes('INVALID_BLOCK_ID'));
    assert.ok(codes.includes('UNEXPECTED_BODY'));
    assert.ok(codes.includes('EMPTY_SEARCH_TEXT'));
});

test('leaf set guard blocks blank lines, single-newline block interruptors, and empty-paragraph type conversion', () => {
    assert.equal(
        validateLeafSetContent({ targetType: 'p', currentBody: 'old', newContent: 'line 1\nline 2' }).ok,
        true
    );

    const badSingleNewline = [
        'para\n# Heading',
        'para\n- list item',
        'para\n1. ordered',
        'para\n> quote',
        'para\n```js\ncode\n```',
        'para\n---',
        'para\n$$',
        'para\n::: tabs',
        'para\n{{{col',
        'para\n;;;custom',
        'para\n<div>html</div>',
        'para 1\n\npara 2'
    ];
    for (const content of badSingleNewline) {
        const res = validateLeafSetContent({ targetType: 'p', currentBody: 'old', newContent: content });
        assert.equal(res.ok, false, `Expected rejection for: ${JSON.stringify(content)}`);
        if (!res.ok) assert.equal(res.code, 'MULTI_BLOCK_NOT_ALLOWED_IN_SET');
    }

    // Empty paragraph exemption guard: line 1 block syntax rejected even though kernel lockType exempts empty p
    const emptyRes = validateLeafSetContent({
        targetType: 'p',
        currentBody: '\u200b',
        newContent: '# Sneaky Heading'
    });
    assert.equal(emptyRes.ok, false);
    if (!emptyRes.ok) assert.equal(emptyRes.code, 'TYPE_CHANGE_NOT_ALLOWED_IN_SET');

    // Code block trailing text after closing fence rejected
    const codeTrailing = validateLeafSetContent({
        targetType: 'c',
        currentBody: '```ts\n1\n```',
        newContent: '```ts\n2\n```\nextra para'
    });
    assert.equal(codeTrailing.ok, false);

    // Math block trailing text rejected
    const mathTrailing = validateLeafSetContent({
        targetType: 'm',
        currentBody: '$$\na\n$$',
        newContent: '$$\nb\n$$\nextra'
    });
    assert.equal(mathTrailing.ok, false);
});

test('container set guard rejects unclosed containers and callout without body', () => {
    assert.equal(
        validateContainerSetContent({ targetType: 'b', newContent: '> line 1\noutside' }).ok,
        false
    );
    assert.equal(
        validateContainerSetContent({ targetType: 'callout', newContent: '> [!NOTE] Title only' }).ok,
        false
    );
    assert.equal(
        validateContainerSetContent({ targetType: 'callout', newContent: '> [!NOTE] Title\n> Body' }).ok,
        true
    );
    assert.equal(
        validateContainerSetContent({ targetType: 'tabs', newContent: '::: tabs\n@tab A\nBody\n:::\nextra' }).ok,
        false
    );
    assert.equal(
        validateContainerSetContent({ targetType: 'l', newContent: '- one\n\noutside paragraph' }).ok,
        false
    );
});

test('text guard blocks protected syntax matches and block-splitting replacements', () => {
    // Link URL protected
    const urlHit = matchSafeTextEdit({
        body: 'See [docs](https://example.com/old) here.',
        oldText: 'example.com/old',
        newText: 'example.com/new',
        targetType: 'p',
        mode: 'md'
    });
    assert.equal(urlHit.ok, false);
    if (!urlHit.ok) assert.equal(urlHit.code, 'PROTECTED_SYNTAX_MATCH');

    // Block ref ID protected
    const refHit = matchSafeTextEdit({
        body: `Ref ((${ID1} 'anchor')) text`,
        oldText: ID1,
        newText: ID2,
        targetType: 'p',
        mode: 'md'
    });
    assert.equal(refHit.ok, false);
    if (!refHit.ok) assert.equal(refHit.code, 'PROTECTED_SYNTAX_MATCH');

    // Span tag protected in textmark mode; visible text inside span allowed
    const spanTagHit = matchSafeTextEdit({
        body: '<span data-type="strong">alpha</span> beta',
        oldText: 'data-type="strong"',
        newText: 'data-type="em"',
        targetType: 'p',
        mode: 'textmark'
    });
    assert.equal(spanTagHit.ok, false);
    if (!spanTagHit.ok) assert.equal(spanTagHit.code, 'PROTECTED_SYNTAX_MATCH');

    const spanTextHit = matchSafeTextEdit({
        body: '<span data-type="strong">alpha</span> beta',
        oldText: 'alpha',
        newText: 'gamma',
        targetType: 'p',
        mode: 'textmark'
    });
    assert.equal(spanTextHit.ok, true);

    // Code block fence line protected, interior code allowed
    const fenceHit = matchSafeTextEdit({
        body: '```ts\nconst x = 1;\n```',
        oldText: '```ts',
        newText: '```js',
        targetType: 'c',
        mode: 'md'
    });
    assert.equal(fenceHit.ok, false);
    const codeBodyHit = matchSafeTextEdit({
        body: '```ts\nconst x = 1;\n```',
        oldText: 'const x = 1;',
        newText: 'const x = 2;',
        targetType: 'c',
        mode: 'md'
    });
    assert.equal(codeBodyHit.ok, true);

    // Block-splitting newText rejected
    const splitInject = matchSafeTextEdit({
        body: 'Hello world',
        oldText: 'world',
        newText: 'world\n# Injected Heading',
        targetType: 'p',
        mode: 'md'
    });
    assert.equal(splitInject.ok, false);
    if (!splitInject.ok) assert.equal(splitInject.code, 'TEXT_INJECTS_BLOCK_SYNTAX');
});

test('insert parent guard enforces list markers inside lists and rejects direct tabs/mindmap inserts', () => {
    assert.equal(validateInsertForParent({ parentType: 'l', content: 'plain text' }).ok, false);
    assert.equal(validateInsertForParent({ parentType: 'l', content: '- new item' }).ok, true);
    assert.equal(validateInsertForParent({ parentType: 'tabs', content: 'para' }).ok, false);
    assert.equal(validateInsertForParent({ parentType: 'mindmap', content: '- item' }).ok, false);
});
