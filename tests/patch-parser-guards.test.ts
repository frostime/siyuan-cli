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

test('text guard protects textmark block-ref anchor text, inline code, bare URLs, and blocks syntax injection', () => {
    // Textmark block-ref inner anchor text is protected!
    const tmRefAnchor = matchSafeTextEdit({
        body: `See <span data-type="block-ref" data-subtype="d" data-id="${ID1}">Linked Title</span> now.`,
        oldText: 'Linked Title',
        newText: 'Changed Title',
        targetType: 'p',
        mode: 'textmark'
    });
    assert.equal(tmRefAnchor.ok, false);
    if (!tmRefAnchor.ok) assert.equal(tmRefAnchor.code, 'PROTECTED_SYNTAX_MATCH');

    // Textmark inline code span inner text is protected
    const tmCode = matchSafeTextEdit({
        body: 'Run <span data-type="code">npm test</span> today.',
        oldText: 'npm test',
        newText: 'pnpm test',
        targetType: 'p',
        mode: 'textmark'
    });
    assert.equal(tmCode.ok, false);
    if (!tmCode.ok) assert.equal(tmCode.code, 'PROTECTED_SYNTAX_MATCH');

    // Markdown inline code and bare URLs are protected
    const mdCode = matchSafeTextEdit({
        body: 'Use `foo_bar` for testing.',
        oldText: 'foo_bar',
        newText: 'baz_qux',
        targetType: 'p',
        mode: 'md'
    });
    assert.equal(mdCode.ok, false);
    if (!mdCode.ok) assert.equal(mdCode.code, 'PROTECTED_SYNTAX_MATCH');

    const bareUrl = matchSafeTextEdit({
        body: 'Visit https://example.com/old-path or siyuan://blocks/20260101000001-aaaaaaa now.',
        oldText: 'old-path',
        newText: 'new-path',
        targetType: 'p',
        mode: 'md'
    });
    assert.equal(bareUrl.ok, false);
    if (!bareUrl.ok) assert.equal(bareUrl.code, 'PROTECTED_SYNTAX_MATCH');

    // Injecting raw IAL, HTML spans, inline code, or links via @@ text is rejected
    for (const badNew of [
        'plain {: style="color:red;"}',
        'plain <span data-type="strong">b</span>',
        'plain `code`',
        'plain [a](https://x.com)'
    ]) {
        const res = matchSafeTextEdit({
            body: 'Hello plain world',
            oldText: 'plain',
            newText: badNew,
            targetType: 'p',
            mode: 'md'
        });
        assert.equal(res.ok, false, `Expected injection block for: ${badNew}`);
        if (!res.ok) assert.equal(res.code, 'TEXT_INJECTS_BLOCK_SYNTAX');
    }

    // Spaced thematic break and setext underline after single newline rejected in leaf set
    for (const badSet of ['line 1\n- - -', 'line 1\n===', 'line 1\n* * *']) {
        const res = validateLeafSetContent({ targetType: 'p', currentBody: 'old', newContent: badSet });
        assert.equal(res.ok, false, `Expected rejection for: ${badSet}`);
    }
});

test('set-container guard rejects parallel/multi-block truncations on i, l, b, callout, s, tabs and rejects tab', () => {
    // List item (`i`) cannot accept two top-level items (- one\n- two)
    assert.equal(validateContainerSetContent({ targetType: 'i', newContent: '- one\n- two' }).ok, false);
    assert.equal(validateContainerSetContent({ targetType: 'i', newContent: '- one\n  - nested\n  continuation' }).ok, true);

    // List (`l`) cannot switch list family or break out to plain paragraph
    assert.equal(validateContainerSetContent({ targetType: 'l', newContent: '- one\n\n1. two' }).ok, false);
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

test('general rich-inline textmark replacement stays working for styled text and link labels', () => {
    const styled = matchSafeTextEdit({
        body: 'Check <span data-type="text" style="color: red;">styled</span> word',
        oldText: 'styled',
        newText: 'highlighted',
        targetType: 'p',
        mode: 'textmark'
    });
    assert.equal(styled.ok, true);

    const linkLabel = matchSafeTextEdit({
        body: 'Read <span data-type="a" data-href="https://example.com">old label</span> now',
        oldText: 'old label',
        newText: 'new label',
        targetType: 'p',
        mode: 'textmark'
    });
    assert.equal(linkLabel.ok, true);
});
