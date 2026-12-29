import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePatchDsl } from '../src/tool/patch/parser.ts';
import {
    containsStandaloneBlockIalLine,
    matchSafeTextEdit,
    validateContainerSetContent,
    validateInsertForParent,
    validateLeafSetContent
} from '../src/tool/patch/guards.ts';
import { classifyBlockEditCapability } from '../src/shared/block-safety.ts';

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

    assert.equal(validateLeafSetContent({
        targetType: 'h', currentBody: '## Title', newContent: '## Heading\nTrailing paragraph'
    }).ok, false);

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

test('text guard performs faithful literal source matching while blocking fence corruption and block-splitting', () => {
    // Editing URLs, block refs, inline code, inline math, span tags/attrs, and adding inline Markdown are allowed
    for (const [body, oldText, newText, mode] of [
        ['See [docs](https://example.com/old) here.', 'example.com/old', 'example.com/new', 'md'],
        ['See [manual](https://example.org/wiki/Title_(sub)/suffix) here', 'suffix', 'newpath', 'md'],
        [`Ref ((${ID1} 'anchor')) text`, ID1, ID2, 'md'],
        ['Use `foo_bar` for testing.', 'foo_bar', 'baz_qux', 'md'],
        ['Formula $E=mc^2$ here.', '$E=mc^2$', '$E=hf$', 'md'],
        ['Hello Python world', 'Python', '**Python**', 'md'],
        ['Hello plain world', 'plain', 'plain [a](https://x.com)', 'md'],
        ['<span data-type="strong">alpha</span> beta', 'data-type="strong"', 'data-type="em"', 'textmark'],
        ['Read <span data-type="inline-memo" data-inline-memo-content="校勘说明">甲文</span> end', '校勘说明', '新说明', 'textmark'],
        ['<span data-type="a" data-href="https://a.com">link</span>{: custom-a="1"}', 'custom-a="1"', 'custom-a="2"', 'textmark']
    ] as const) {
        const res = matchSafeTextEdit({ body, oldText, newText, targetType: 'p', mode });
        assert.equal(res.ok, true, `Expected faithful source edit to succeed for ${oldText} -> ${newText}`);
    }

    // Same literal word in attribute and visible text is 2 real source matches -> AMBIGUOUS_MATCH
    const dupAttrAndBody = matchSafeTextEdit({
        body: '<span data-type="inline-memo" data-inline-memo-content="解释预算的来源">预算</span>',
        oldText: '预算',
        newText: '开支',
        targetType: 'p',
        mode: 'textmark'
    });
    assert.equal(dupAttrAndBody.ok, false);
    if (!dupAttrAndBody.ok) {
        assert.equal(dupAttrAndBody.code, 'AMBIGUOUS_MATCH');
        assert.equal(dupAttrAndBody.matchCount, 2);
    }

    // Code block outer fence line remains protected; interior code allowed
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

    // Standalone block-level IAL line detected, while same-line inline span IAL is allowed
    assert.equal(containsStandaloneBlockIalLine('Hello\n{: custom-x="1"}'), true);
    assert.equal(containsStandaloneBlockIalLine('{: id="20240101000000-aaaaaaa"}'), true);
    assert.equal(containsStandaloneBlockIalLine('**bold**{: custom-x="1"}'), false);
    assert.equal(
        containsStandaloneBlockIalLine('<span data-type="a" data-href="https://a.com">link</span>{: custom-source="keep"}'),
        false
    );

    // Spaced thematic break and setext underline after single newline rejected in leaf set
    for (const badSet of ['line 1\n- - -', 'line 1\n===', 'line 1\n* * *', 'first\n{{SELECT * FROM blocks}}']) {
        const res = validateLeafSetContent({ targetType: 'p', currentBody: 'old', newContent: badSet });
        assert.equal(res.ok, false, `Expected rejection for: ${badSet}`);
    }
});

test('insert parent guard enforces list markers inside lists and rejects direct tabs/mindmap inserts', () => {
    assert.equal(validateInsertForParent({ parentType: 'l', content: 'plain text' }).ok, false);
    assert.equal(validateInsertForParent({ parentType: 'l', content: '- new item' }).ok, true);
    assert.equal(validateInsertForParent({ parentType: 'tabs', content: 'para' }).ok, false);
    assert.equal(validateInsertForParent({ parentType: 'mindmap', content: '- item' }).ok, false);
});

test('set-container guard rejects parallel/multi-block truncations on i, l, b, callout, s, tabs and rejects tab', () => {
    // List item (`i`) requires indentation >= opening marker width
    assert.equal(validateContainerSetContent({ targetType: 'i', newContent: '- one\n- two' }).ok, false);
    assert.equal(validateContainerSetContent({ targetType: 'i', newContent: '- first\n - second' }).ok, false);
    assert.equal(validateContainerSetContent({ targetType: 'i', newContent: '1. first\n  2. second' }).ok, false);
    assert.equal(validateContainerSetContent({ targetType: 'i', newContent: '1. first\n   continuation' }).ok, true);
    assert.equal(validateContainerSetContent({ targetType: 'i', newContent: '- one\n  - nested\n  continuation' }).ok, true);

    // List (`l`) cannot switch list marker/delimiter (even with insufficient 1-space indent) or break out
    assert.equal(validateContainerSetContent({ targetType: 'l', newContent: '- one\n\n1. two' }).ok, false);
    assert.equal(validateContainerSetContent({ targetType: 'l', newContent: '- first\n* second' }).ok, false);
    assert.equal(validateContainerSetContent({ targetType: 'l', newContent: '- one\n * two' }).ok, false);
    assert.equal(validateContainerSetContent({ targetType: 'l', newContent: '1. first\n2) second' }).ok, false);
    assert.equal(validateContainerSetContent({ targetType: 'l', newContent: '1. first\n2. second' }).ok, true);
    assert.equal(validateContainerSetContent({ targetType: 'l', newContent: '- one\n- two\n  - nested' }).ok, true);

    // Blockquote (`b`) & callout cannot have bare blank lines (> a\n\n> b splits into 2 blockquotes!)
    assert.equal(validateContainerSetContent({ targetType: 'b', newContent: '> a\n\n> b' }).ok, false);
    assert.equal(validateContainerSetContent({ targetType: 'b', newContent: '> a\n>\n> b' }).ok, true);
    assert.equal(validateContainerSetContent({ targetType: 'callout', newContent: '> [!NOTE] T\n> a\n\n> b' }).ok, false);

    // Parallel superblocks / parallel tabs rejected (closed before last line)
    assert.equal(
        validateContainerSetContent({ targetType: 's', newContent: '{{{col\na\n}}}\n\n{{{col\nb\n}}}' }).ok,
        false
    );
    assert.equal(
        validateContainerSetContent({ targetType: 's', newContent: '{{{col\n{{{row\na\n}}}\n}}}' }).ok,
        true
    );
    assert.equal(
        validateContainerSetContent({ targetType: 'tabs', newContent: '::: tabs\n@tab A\na\n:::\n\n::: tabs\n@tab B\nb\n:::' }).ok,
        false
    );
    assert.equal(
        validateContainerSetContent({ targetType: 'tabs', newContent: ':::: tabs\n@tab A\n::: tabs\n@tab Inner\nb\n:::\n::::' }).ok,
        true
    );

    // Single `tab` item cannot be safely replaced standalone via Markdown
    assert.equal(validateContainerSetContent({ targetType: 'tab', newContent: '@tab A\nbody' }).ok, false);
});

test('R2 block-safety: MD-first for plain refs/math/sup/sub; textmark for inline-memo, multiline math, quoted static ref, and span IAL', () => {
    assert.equal(
        classifyBlockEditCapability({
            type: 'p',
            textmarkKramdown: 'See <span data-type="block-ref" data-subtype="s" data-id="20241016135347-zlrn2cz">函数 f(x)</span> and <span data-type="inline-math" data-subtype="math" data-content="x + \\$y"></span> H<span data-type="sub">2</span>O x<span data-type="sup">2</span>'
        }).mode,
        'md'
    );

    assert.equal(
        classifyBlockEditCapability({
            type: 'p',
            textmarkKramdown: '今天 <span data-type="inline-memo" data-inline-memo-content="校勘">甲</span>'
        }).mode,
        'textmark'
    );
    assert.equal(
        classifyBlockEditCapability({
            type: 'p',
            textmarkKramdown: 'Formula <span data-type="inline-math" data-subtype="math" data-content="a_esc_newline_b"></span>'
        }).mode,
        'textmark'
    );
    assert.equal(
        classifyBlockEditCapability({
            type: 'p',
            textmarkKramdown: 'Ref <span data-type="block-ref" data-subtype="s" data-id="20241016135347-zlrn2cz">他说 &quot;ok&quot;</span>'
        }).mode,
        'textmark'
    );
    assert.equal(
        classifyBlockEditCapability({
            type: 'p',
            textmarkKramdown: '<span data-type="a" data-href="https://example.org">link</span>{:custom-source="keep"}'
        }).mode,
        'textmark'
    );
});
