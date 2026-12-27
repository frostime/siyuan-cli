/**
 * Conservative, Lute-free content and structural guards for `tool patch`.
 *
 * - Never guesses lossless Markdown round-trips via a bundled local Lute.
 * - Rejects single-newline block interruptors, empty-paragraph type conversions
 *   (kernel `lockType` exempts empty paragraphs), protected syntax collisions
 *   (URLs, inline code, block-ref IDs/anchors, IALs, span tags, code/math fences),
 *   and syntax injection in replacement text.
 */
import { splitTrailingBlockIal } from '@/shared/block-safety.js';

/**
 * Lines starting with any of these patterns can interrupt a paragraph or heading
 * even after a SINGLE newline (no blank line required) in Lute/CommonMark/SiYuan.
 */
const BLOCK_INTERRUPTOR_LINE_RE =
    /^\s*(?:#{1,6}(?:\s|$)|>\s?|[-*+]\s|\d+[.)]\s|`{3,}|~{3,}|(?:(?:-\s*){3,}|(?:_\s*){3,}|(?:\*\s*){3,})\s*$|={3,}\s*$|\$\$|:{3,}\s*tabs\b|\{\{\{|;;;|<\/?(?:div|table|audio|video|iframe|pre|script|style)\b|<!--)/i;

const LIST_ITEM_START_RE = /^\s*(?:[-*+]\s|\d+[.)]\s)/;
const CODE_FENCE_OPEN_RE = /^(\s*)(`{3,}|~{3,})/;

/** Check whether a paragraph body is empty (whitespace or zero-width spaces only). */
export function isEmptyParagraphBody(body: string): boolean {
    return body.replace(/\u200b/g, '').trim().length === 0;
}

/**
 * Validate that replacement content for a leaf `set` operation stays strictly within a single
 * block of `targetType` (closing SiYuan's silent `firstContentBlock` multi-block truncation
 * and empty-paragraph `lockType` exemption).
 */
export function validateLeafSetContent(opts: {
    targetType: string;
    currentBody: string;
    newContent: string;
    allowTypeChange?: boolean;
}): { ok: true } | { ok: false; code: string; message: string; hint: string } {
    const { targetType, currentBody, newContent, allowTypeChange = false } = opts;
    const { body } = splitTrailingBlockIal(newContent);
    const lines = body.split('\n');

    // When targetType is unknown or caller explicitly allowed type conversion (`lockType: false`),
    // still enforce single-block boundaries if the content is not a fenced code/math block.
    if (allowTypeChange || targetType === '') {
        const firstTrim = lines[0]?.trim() ?? '';
        if (CODE_FENCE_OPEN_RE.test(lines[0] ?? '')) {
            return validateLeafSetContent({ targetType: 'c', currentBody, newContent, allowTypeChange: false });
        }
        if (firstTrim === '$$') {
            return validateLeafSetContent({ targetType: 'm', currentBody, newContent, allowTypeChange: false });
        }
        if (/\n\s*\n/.test(body)) {
            return {
                ok: false,
                code: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET',
                message: 'Block update cannot contain blank lines (multiple blocks would be silently truncated by SiYuan).',
                hint: 'Keep single-block updates to one block and insert additional blocks separately.'
            };
        }
        for (let i = 1; i < lines.length; i++) {
            if (BLOCK_INTERRUPTOR_LINE_RE.test(lines[i]!)) {
                return {
                    ok: false,
                    code: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET',
                    message: `Line ${i + 1} starts a new block ("${lines[i]!.trim().slice(0, 32)}"), which SiYuan silently truncates after a single newline.`,
                    hint: 'Keep single-block updates to one block and insert additional blocks separately.'
                };
            }
        }
        return { ok: true };
    }

    if (targetType === 'p' || targetType === 'h') {
        if (/\n\s*\n/.test(body)) {
            return {
                ok: false,
                code: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET',
                message: `@@ set on ${targetType} cannot contain blank lines (multiple blocks would be silently truncated by SiYuan).`,
                hint: 'Keep @@ set to a single block and use @@ after <id> to insert additional blocks.'
            };
        }

        for (let i = 1; i < lines.length; i++) {
            if (BLOCK_INTERRUPTOR_LINE_RE.test(lines[i]!)) {
                return {
                    ok: false,
                    code: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET',
                    message: `Line ${i + 1} inside @@ set starts a new block ("${lines[i]!.trim().slice(0, 32)}"), which SiYuan would silently truncate after a single newline.`,
                    hint: 'Keep @@ set to a single block and use @@ after <id> for headings, lists, quotes, rules, code/math blocks, or containers.'
                };
            }
        }

        if (targetType === 'h') {
            if (!/^#{1,6}\s+\S/.test(lines[0]!.trim())) {
                return {
                    ok: false,
                    code: 'INVALID_HEADING_CONTENT',
                    message: '@@ set on a heading block must start with an ATX heading marker (# .. ###### followed by text).',
                    hint: 'Prefix the heading text with `# ` .. `###### `.'
                };
            }
        } else if (targetType === 'p') {
            // Kernel lockType=true exempts empty paragraphs in SiYuan >= 3.8.0.
            // Reject block-level opening markers on line 1 for all paragraph `set` calls.
            if (BLOCK_INTERRUPTOR_LINE_RE.test(lines[0]!)) {
                return {
                    ok: false,
                    code: 'TYPE_CHANGE_NOT_ALLOWED_IN_SET',
                    message: `@@ set on paragraph cannot begin with block syntax ("${lines[0]!.trim().slice(0, 32)}")${isEmptyParagraphBody(currentBody) ? ' (empty paragraphs are exempt from kernel lockType)' : ''}.`,
                    hint: 'Provide plain paragraph text for @@ set, or insert a new block with @@ after <id> and delete the old paragraph.'
                };
            }
        }

        return { ok: true };
    }

    if (targetType === 'c') {
        const open = CODE_FENCE_OPEN_RE.exec(lines[0] ?? '');
        if (!open) {
            return {
                ok: false,
                code: 'INVALID_CODE_BLOCK',
                message: '@@ set on a code block must be wrapped in a matching ``` or ~~~ fence.',
                hint: 'Wrap the code block content with opening and closing code fences.'
            };
        }
        const fenceChar = open[2]![0]!;
        const fenceLen = open[2]!.length;
        const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
        const closeIdx = lines.findIndex((l, idx) => idx > 0 && closeRe.test(l));
        if (closeIdx === -1) {
            return {
                ok: false,
                code: 'INVALID_CODE_BLOCK',
                message: 'Unclosed code fence in @@ set on code block.',
                hint: `Close the code block with at least ${fenceLen} "${fenceChar}" characters.`
            };
        }
        if (lines.slice(closeIdx + 1).some((l) => l.trim().length > 0)) {
            return {
                ok: false,
                code: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET',
                message: 'Unexpected content after closing code fence in @@ set (would be silently truncated).',
                hint: 'Use @@ after <id> to insert blocks after the code block.'
            };
        }
        return { ok: true };
    }

    if (targetType === 'm') {
        const closeIdx = lines.findIndex((l, idx) => idx > 0 && l.trim() === '$$');
        if ((lines[0]?.trim() ?? '') !== '$$' || closeIdx === -1 || lines.slice(closeIdx + 1).some((l) => l.trim().length > 0)) {
            return {
                ok: false,
                code: 'INVALID_MATH_BLOCK',
                message: '@@ set on a math block must be a single closed $$ ... $$ block with no trailing content.',
                hint: 'Wrap the formula between $$ lines and use @@ after <id> for additional blocks.'
            };
        }
        return { ok: true };
    }

    return {
        ok: false,
        code: 'UNSUPPORTED_SET_TARGET',
        message: `@@ set does not support block type "${targetType}".`,
        hint: 'Only safe leaf blocks (p, h, c, m) support @@ set.'
    };
}

/**
 * Conservative closure validation for `@@ set-container` so extra top-level blocks
 * outside the container are not silently truncated by SiYuan's `firstContentBlock`.
 */
export function validateContainerSetContent(opts: {
    targetType: string;
    newContent: string;
}): { ok: true } | { ok: false; code: string; message: string; hint: string } {
    const { targetType, newContent } = opts;
    const { body } = splitTrailingBlockIal(newContent);
    const lines = body.split('\n');

    if (targetType === 'b') {
        if (lines.some((l) => !/^\s*>/.test(l))) {
            return {
                ok: false,
                code: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET',
                message: 'Every line in @@ set-container on a blockquote (including empty quote lines as ">") must start with ">"; blank lines split into two blockquotes and truncate the tail.',
                hint: 'Prefix blank lines inside the quote with ">", or use @@ after <id> for a second block.'
            };
        }
        return { ok: true };
    }

    if (targetType === 'callout') {
        if (!/^\s*>\s*\[![^\]]+\]/.test(lines[0] ?? '') || lines.length < 2) {
            return {
                ok: false,
                code: 'INVALID_CALLOUT_CONTENT',
                message: '@@ set-container on a callout must start with "> [!TYPE]" and include at least one body line prefixed with ">".',
                hint: 'A callout without a body line degrades into a plain blockquote in SiYuan.'
            };
        }
        if (lines.some((l) => !/^\s*>/.test(l))) {
            return {
                ok: false,
                code: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET',
                message: 'Every line in @@ set-container on a callout (including empty lines as ">") must start with ">"; blank lines split into multiple blocks and truncate the tail.',
                hint: 'Prefix blank lines inside the callout with ">", or use @@ after <id> for additional blocks.'
            };
        }
        return { ok: true };
    }

    if (targetType === 's') {
        if (!/^\{\{\{(?:col|row)?\s*$/.test(lines[0]?.trim() ?? '')) {
            return {
                ok: false,
                code: 'INVALID_SUPERBLOCK_CONTENT',
                message: '@@ set-container on a superblock must start with "{{{col", "{{{row", or "{{{" and end with "}}}".',
                hint: 'Keep the entire replacement inside one superblock enclosure.'
            };
        }
        let depth = 0;
        let inCodeFence: { char: '`' | '~'; len: number } | null = null;
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i]!;
            const trim = line.trim();
            if (inCodeFence) {
                if (new RegExp(`^${inCodeFence.char}{${inCodeFence.len},}$`).test(trim)) inCodeFence = null;
                continue;
            }
            const fence = CODE_FENCE_OPEN_RE.exec(line);
            if (fence) {
                inCodeFence = { char: fence[2]![0] as '`' | '~', len: fence[2]!.length };
                continue;
            }
            if (/^\{\{\{(?:col|row)?\s*$/.test(trim)) depth++;
            else if (trim === '}}}') depth--;
            if (depth <= 0 && i < lines.length - 1) {
                return {
                    ok: false,
                    code: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET',
                    message: `Superblock closed on line ${i + 1} before the end of @@ set-container; trailing blocks or parallel superblocks would be silently truncated.`,
                    hint: 'Keep replacement to a single superblock and use @@ after <id> for sibling blocks.'
                };
            }
        }
        if (depth !== 0) {
            return {
                ok: false,
                code: 'INVALID_SUPERBLOCK_CONTENT',
                message: 'Unbalanced "{{{" / "}}}" fences in @@ set-container on superblock.',
                hint: 'Ensure every "{{{" has a matching closing "}}}".'
            };
        }
        return { ok: true };
    }

    if (targetType === 'tabs') {
        const openMatch = /^(:{3,})\s+tabs\s*$/.exec(lines[0]?.trim() ?? '');
        if (!openMatch) {
            return {
                ok: false,
                code: 'INVALID_TABS_CONTENT',
                message: '@@ set-container on tabs must open with "::: tabs" (or a longer colon fence) and close with a matching colon fence.',
                hint: 'Use textmark mode for tabs containers.'
            };
        }
        const stack: number[] = [];
        let inCodeFence: { char: '`' | '~'; len: number } | null = null;
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i]!;
            const trim = line.trim();
            if (inCodeFence) {
                if (new RegExp(`^${inCodeFence.char}{${inCodeFence.len},}$`).test(trim)) inCodeFence = null;
                continue;
            }
            const fence = CODE_FENCE_OPEN_RE.exec(line);
            if (fence) {
                inCodeFence = { char: fence[2]![0] as '`' | '~', len: fence[2]!.length };
                continue;
            }
            const open = /^(:{3,})\s+tabs\s*$/.exec(trim);
            if (open) {
                stack.push(open[1]!.length);
                continue;
            }
            const close = /^(:{3,})\s*$/.exec(trim);
            if (close && stack.length > 0 && stack[stack.length - 1] === close[1]!.length) {
                stack.pop();
                if (stack.length === 0 && i < lines.length - 1) {
                    return {
                        ok: false,
                        code: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET',
                        message: `Tabs container closed on line ${i + 1} before the end of @@ set-container; trailing blocks or parallel tabs would be silently truncated.`,
                        hint: 'Keep replacement to a single tabs container and use @@ after <id> for sibling blocks.'
                    };
                }
            }
        }
        if (stack.length !== 0) {
            return {
                ok: false,
                code: 'INVALID_TABS_CONTENT',
                message: 'Unclosed colon fence in @@ set-container on tabs.',
                hint: 'Close every tabs container with a matching colon fence.'
            };
        }
        return { ok: true };
    }

    if (targetType === 'i') {
        if (!/^(?:[-*+]\s|\d+[.)]\s)/.test(lines[0] ?? '')) {
            return {
                ok: false,
                code: 'INVALID_LIST_CONTENT',
                message: '@@ set-container on a single list item ("i") must start at column 0 with a list item marker (- , * , + , or 1. ).',
                hint: 'To edit a paragraph inside the list item, use @@ set on the child paragraph ID.'
            };
        }
        for (let i = 1; i < lines.length; i++) {
            const line = lines[i]!;
            if (line.trim() === '') continue;
            if (!/^\s+/.test(line)) {
                return {
                    ok: false,
                    code: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET',
                    message: `Line ${i + 1} starts an unindented sibling ("${line.trim().slice(0, 32)}") inside @@ set-container on a single list item ("i"), which SiYuan silently truncates.`,
                    hint: 'Indent continuation/sublist lines under the item, or use @@ after <item-id> to insert a sibling list item.'
                };
            }
        }
        return { ok: true };
    }

    if (targetType === 'l') {
        const firstLine = lines[0] ?? '';
        const isUnordered = /^[-*+]\s/.test(firstLine);
        const isOrdered = /^\d+[.)]\s/.test(firstLine);
        if (!isUnordered && !isOrdered) {
            return {
                ok: false,
                code: 'INVALID_LIST_CONTENT',
                message: '@@ set-container on a list ("l") must start at column 0 with a list item marker (- , * , + , or 1. ).',
                hint: 'To edit a paragraph inside a list item, use @@ set on the child paragraph ID.'
            };
        }
        for (let i = 1; i < lines.length; i++) {
            const line = lines[i]!;
            if (line.trim() === '') continue;
            if (/^\s+/.test(line)) continue;
            const sameKind = isUnordered ? /^[-*+]\s/.test(line) : /^\d+[.)]\s/.test(line);
            if (!sameKind) {
                return {
                    ok: false,
                    code: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET',
                    message: `Line ${i + 1} breaks out of the list container ("${line.trim().slice(0, 32)}") into a second block, which SiYuan silently truncates.`,
                    hint: 'Keep all top-level items in the same list type and indent nested content, or use @@ after <list-id> for sibling blocks.'
                };
            }
        }
        return { ok: true };
    }

    return {
        ok: false,
        code: 'UNSUPPORTED_CONTAINER_EDIT',
        message: `@@ set-container cannot reliably guarantee single-container replacement for type "${targetType}".`,
        hint: 'Edit individual leaf child blocks or edit this structure directly in SiYuan.'
    };
}

/**
 * Compute protected character ranges inside a block body that `@@ text` must NOT overlap:
 * - Opening/closing fence lines of `c`/`m` blocks
 * - Kramdown IAL `{: ...}`
 * - Markdown block refs `((id ...))`, link/image destinations `](...)`, inline code `` `...` ``,
 *   inline math `$...$`, and bare URLs (`https://...`, `http://...`, `siyuan://...`)
 * - In `textmark` mode: entire `block-ref`, `code`, and `inline-math` spans (including their inner
 *   anchor/code text!) plus all `<span ...>` / `</span>` tags.
 */
export function computeProtectedRanges(
    body: string,
    opts: { targetType: string; mode: 'md' | 'textmark' }
): Array<[number, number]> {
    const ranges: Array<[number, number]> = [];
    const { targetType, mode } = opts;

    if (targetType === 'c' || targetType === 'm') {
        const firstNl = body.indexOf('\n');
        if (firstNl !== -1) {
            ranges.push([0, firstNl + 1]);
            const lastNl = body.lastIndexOf('\n');
            if (lastNl > firstNl) ranges.push([lastNl, body.length]);
        } else {
            ranges.push([0, body.length]);
        }
        return ranges;
    }

    const addMatches = (re: RegExp) => {
        for (const m of body.matchAll(re)) {
            if (m.index !== undefined) ranges.push([m.index, m.index + m[0].length]);
        }
    };

    // Always protect Kramdown IAL, Markdown block refs, link destinations, and bare URLs
    addMatches(/\{:[^}\n]*\}/g);
    addMatches(/\(\(\d{14}-[0-9a-z]{7}(?:\s+[^)\n]*)?\)\)/g);
    addMatches(/\]\(([^)\n]+)\)/g);
    addMatches(/(?:https?|siyuan):\/\/[^\s<>)\]"']+/gi);

    if (mode === 'md') {
        // Protect inline code spans (single or multi-backtick) and inline math
        addMatches(/(`+)[^\n]+?\1/g);
        addMatches(/(?<!\\)\$[^$\n]+\$/g);
    } else {
        // In textmark mode, protect entire block-ref (incl. anchor text), inline code, and inline-math spans
        addMatches(/<span\b[^>]*data-type="[^"]*(?:block-ref|code|inline-math)[^"]*"[^>]*>[\s\S]*?<\/span>/gi);
        // Protect all remaining span tags (attributes, hrefs, styles, etc.)
        addMatches(/<\/?span\b[^>]*>/gi);
    }

    return ranges;
}

export interface TextMatchResult {
    ok: true;
    start: number;
    end: number;
}

export interface TextMatchFailure {
    ok: false;
    code:
        | 'TEXT_NOT_FOUND'
        | 'AMBIGUOUS_MATCH'
        | 'PROTECTED_SYNTAX_MATCH'
        | 'TEXT_INJECTS_BLOCK_SYNTAX';
    message: string;
    matchCount?: number;
    hint?: string;
}

/**
 * Find a unique, safe occurrence of `oldText` inside `body` without overlapping any
 * protected range, and verify `newText` will not inject block-splitting or raw markup syntax.
 */
export function matchSafeTextEdit(opts: {
    body: string;
    oldText: string;
    newText: string;
    targetType: string;
    mode: 'md' | 'textmark';
}): TextMatchResult | TextMatchFailure {
    const { body, oldText, newText, targetType, mode } = opts;

    if (targetType !== 'c' && targetType !== 'm') {
        if (/\n\s*\n/.test(newText)) {
            return {
                ok: false,
                code: 'TEXT_INJECTS_BLOCK_SYNTAX',
                message: '@@ text replacement cannot contain blank lines (would split the block).',
                hint: 'Use @@ set + @@ after <id> to split or add blocks.'
            };
        }
        const newLines = newText.split('\n');
        for (let i = 1; i < newLines.length; i++) {
            if (BLOCK_INTERRUPTOR_LINE_RE.test(newLines[i]!)) {
                return {
                    ok: false,
                    code: 'TEXT_INJECTS_BLOCK_SYNTAX',
                    message: `@@ text replacement introduces block-level syntax after newline ("${newLines[i]!.trim().slice(0, 32)}").`,
                    hint: 'Use @@ after <id> to insert headings, lists, quotes, rules, or containers.'
                };
            }
        }
        if (/\{:[^}\n]*\}/.test(newText)) {
            return {
                ok: false,
                code: 'TEXT_INJECTS_BLOCK_SYNTAX',
                message: '@@ text cannot inject raw Kramdown IAL `{: ...}` syntax.',
                hint: 'Use `api attr.setBlockAttrs` for block attributes, or @@ set <id> textmark for span attributes.'
            };
        }
        if (/<\/?span\b/i.test(newText) || /<\/?div\b/i.test(newText)) {
            return {
                ok: false,
                code: 'TEXT_INJECTS_BLOCK_SYNTAX',
                message: '@@ text cannot inject raw HTML <span> or <div> tags.',
                hint: 'Use @@ set <id> textmark to modify span markup.'
            };
        }
        if (/\(\(\d{14}-[0-9a-z]{7}/.test(newText) || /\]\([^)\n]+\)/.test(newText) || /`/.test(newText)) {
            return {
                ok: false,
                code: 'TEXT_INJECTS_BLOCK_SYNTAX',
                message: '@@ text cannot inject Markdown link, block-ref, or inline-code syntax.',
                hint: 'Use @@ set <id> (or @@ set <id> textmark) to rewrite markup.'
            };
        }
    } else {
        const firstLine = body.split('\n')[0] ?? '';
        if (targetType === 'c') {
            const open = CODE_FENCE_OPEN_RE.exec(firstLine);
            if (open) {
                const closeRe = new RegExp(`^\\s*${open[2]![0]}{${open[2]!.length},}\\s*$`);
                if (newText.split('\n').some((l) => closeRe.test(l))) {
                    return {
                        ok: false,
                        code: 'TEXT_INJECTS_BLOCK_SYNTAX',
                        message: '@@ text replacement inside a code block cannot contain a closing code fence line.',
                        hint: 'Use @@ set on the code block with a longer outer fence.'
                    };
                }
            }
        } else if (newText.split('\n').some((l) => l.trim() === '$$')) {
            return {
                ok: false,
                code: 'TEXT_INJECTS_BLOCK_SYNTAX',
                message: '@@ text replacement inside a math block cannot contain a standalone $$ delimiter line.'
            };
        }
    }

    const protectedRanges = computeProtectedRanges(body, { targetType, mode });
    const overlapsProtected = (start: number, end: number): boolean =>
        protectedRanges.some(([ps, pe]) => start < pe && end > ps);

    const allHits: Array<{ start: number; end: number; blocked: boolean }> = [];
    let pos = 0;
    while (pos <= body.length) {
        const idx = body.indexOf(oldText, pos);
        if (idx === -1) break;
        const end = idx + oldText.length;
        allHits.push({ start: idx, end, blocked: overlapsProtected(idx, end) });
        pos = idx + 1;
    }

    if (allHits.length === 0) {
        return { ok: false, code: 'TEXT_NOT_FOUND', message: 'Search text not found in target block.' };
    }

    const safeHits = allHits.filter((h) => !h.blocked);
    if (safeHits.length === 0) {
        return {
            ok: false,
            code: 'PROTECTED_SYNTAX_MATCH',
            message:
                'Matched text overlaps protected syntax (link/bare URL, inline code, block-ref ID/anchor, IAL, span tag, inline math, or code/math fence).',
            hint: 'Use @@ text only on plain visible text, or use @@ set <id> [textmark] to rewrite the block.'
        };
    }

    if (allHits.length > 1) {
        return {
            ok: false,
            code: 'AMBIGUOUS_MATCH',
            matchCount: allHits.length,
            message: `Search text matches ${allHits.length} times in target block.`,
            hint: 'Include more surrounding words to make the match unique.'
        };
    }

    return { ok: true, start: safeHits[0]!.start, end: safeHits[0]!.end };
}

/** Validate that insertion content is structurally compatible with a parent container. */
export function validateInsertForParent(opts: {
    parentType: string;
    content: string;
}): { ok: true } | { ok: false; code: string; message: string; hint: string } {
    const { parentType, content } = opts;
    if (parentType === 'tabs' || parentType === 'mindmap' || parentType === 'mindmap_item') {
        return {
            ok: false,
            code: 'UNSUPPORTED_CONTAINER_INSERT',
            message: `Inserting arbitrary Markdown directly inside "${parentType}" is not supported in v1.`,
            hint:
                parentType === 'tabs'
                    ? 'Target a leaf block inside an existing tab item, or edit tabs structure in SiYuan.'
                    : 'Edit mindmap structure directly in SiYuan.'
        };
    }
    if (parentType === 'l') {
        const firstNonEmpty = content.split('\n').find((l) => l.trim().length > 0) ?? '';
        if (!LIST_ITEM_START_RE.test(firstNonEmpty)) {
            return {
                ok: false,
                code: 'INVALID_LIST_INSERT',
                message: 'Inserting into a list container ("l") requires list item Markdown starting with "- ", "* ", "+ ", or "1. ".',
                hint: 'Prefix the inserted content with a list marker, or target the enclosing list block with @@ after <list-id> to insert a non-list sibling.'
            };
        }
    }
    return { ok: true };
}
