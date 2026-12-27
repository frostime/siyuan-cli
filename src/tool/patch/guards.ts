/**
 * Conservative, Lute-free content and structural guards for `tool patch`.
 *
 * Design principle (from block-patch.METHOD.md):
 * - Never guess lossless Markdown round-trips via a bundled local Lute.
 * - Reject ambiguous or unprovably-safe edits explicitly before any write,
 *   including single-newline block interruptors, empty-paragraph lockType exemptions,
 *   protected inline targets (URLs, block-ref IDs, IALs, span attributes), and
 *   multi-block truncation in `set` / `set-container`.
 */
import { splitTrailingBlockIal } from '@/shared/block-safety.js';

/**
 * Lines starting with any of these patterns can interrupt a paragraph or heading
 * even after a SINGLE newline (no blank line required) in Lute/CommonMark/SiYuan.
 */
const BLOCK_INTERRUPTOR_LINE_RE =
    /^\s*(?:#{1,6}(?:\s|$)|>\s?|[-*+]\s|\d+[.)]\s|`{3,}|~{3,}|(?:---+|___+|\*\*\*+)\s*$|\$\$|:{3,}\s*tabs\b|\{\{\{|;;;|<\/?div\b)/i;

/** Opening marker on line 1 that turns an empty paragraph into a non-paragraph block (exempt from kernel lockType). */
const NON_PARAGRAPH_START_RE = BLOCK_INTERRUPTOR_LINE_RE;

const LIST_ITEM_START_RE = /^\s*(?:[-*+]\s|\d+[.)]\s)/;
const CODE_FENCE_OPEN_RE = /^(\s*)(`{3,}|~{3,})/;

/** Check whether a paragraph body is empty (whitespace or zero-width spaces only). */
export function isEmptyParagraphBody(body: string): boolean {
    return body.replace(/\u200b/g, '').trim().length === 0;
}

/**
 * Extract a representative non-empty tail line (normalized) to detect obvious silent
 * multi-block truncation during post-write live-tree verification.
 */
export function extractTailVerificationToken(content: string): string {
    const { body } = splitTrailingBlockIal(content);
    const lines = body
        .split('\n')
        .map((l) => l.replace(/\u200b/g, '').trim())
        .filter((l) => l.length > 0 && !/^(?:`{3,}|~{3,}|\$\$|:{3,}|\}\}\}|;;;)$/.test(l));
    const last = lines[lines.length - 1] ?? '';
    return last.slice(-48);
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
}): { ok: true } | { ok: false; code: string; message: string; hint: string } {
    const { targetType, currentBody, newContent } = opts;
    const { body } = splitTrailingBlockIal(newContent);
    const lines = body.split('\n');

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
                    hint: 'Keep @@ set to a single block and use @@ after <id> for headings, lists, quotes, code/math blocks, or containers.'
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
            // Even when kernel lockType=true, empty paragraphs are exempt in SiYuan >= 3.8.0.
            // Reject block-level opening markers on line 1 for all paragraph `set` calls.
            if (NON_PARAGRAPH_START_RE.test(lines[0]!)) {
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
        let closeIdx = -1;
        for (let i = 1; i < lines.length; i++) {
            if (closeRe.test(lines[i]!)) {
                closeIdx = i;
                break;
            }
        }
        if (closeIdx === -1) {
            return {
                ok: false,
                code: 'INVALID_CODE_BLOCK',
                message: 'Unclosed code fence in @@ set on code block.',
                hint: `Close the code block with at least ${fenceLen} "${fenceChar}" characters.`
            };
        }
        const trailing = lines.slice(closeIdx + 1).some((l) => l.trim().length > 0);
        if (trailing) {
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
        if ((lines[0]?.trim() ?? '') !== '$$') {
            return {
                ok: false,
                code: 'INVALID_MATH_BLOCK',
                message: '@@ set on a math block must start and end with $$ lines.',
                hint: 'Wrap the math formula between opening and closing $$ lines.'
            };
        }
        let closeIdx = -1;
        for (let i = 1; i < lines.length; i++) {
            if (lines[i]!.trim() === '$$') {
                closeIdx = i;
                break;
            }
        }
        if (closeIdx === -1 || lines.slice(closeIdx + 1).some((l) => l.trim().length > 0)) {
            return {
                ok: false,
                code: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET',
                message: 'Math block in @@ set must be a single closed $$ ... $$ block with no trailing content.',
                hint: 'Use @@ after <id> to insert additional blocks.'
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
        const bad = lines.find((l) => l.trim().length > 0 && !/^\s*>/.test(l));
        if (bad !== undefined) {
            return {
                ok: false,
                code: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET',
                message: 'All non-empty lines in @@ set-container on a blockquote must be prefixed with ">".',
                hint: 'Use @@ after <id> for content outside the blockquote.'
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
        const bad = lines.find((l) => l.trim().length > 0 && !/^\s*>/.test(l));
        if (bad !== undefined) {
            return {
                ok: false,
                code: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET',
                message: 'All non-empty lines in @@ set-container on a callout must stay inside ">" lines.',
                hint: 'Use @@ after <id> for content outside the callout.'
            };
        }
        return { ok: true };
    }

    if (targetType === 's') {
        if (!/^\{\{\{(?:col|row)?\s*$/.test(lines[0]?.trim() ?? '') || (lines[lines.length - 1]?.trim() ?? '') !== '}}}') {
            return {
                ok: false,
                code: 'INVALID_SUPERBLOCK_CONTENT',
                message: '@@ set-container on a superblock must start with "{{{col" / "{{{row" / "{{{" and end with "}}}".',
                hint: 'Keep the entire replacement inside one superblock enclosure.'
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
        const closeFence = openMatch[1]!;
        if ((lines[lines.length - 1]?.trim() ?? '') !== closeFence) {
            return {
                ok: false,
                code: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET',
                message: `@@ set-container on tabs must end with the matching closing fence "${closeFence}" with no trailing content.`,
                hint: 'Use @@ after <id> to insert content after the tabs block.'
            };
        }
        return { ok: true };
    }

    if (targetType === 'l' || targetType === 'i') {
        if (!LIST_ITEM_START_RE.test(lines[0] ?? '')) {
            return {
                ok: false,
                code: 'INVALID_LIST_CONTENT',
                message: `@@ set-container on "${targetType}" must begin with a list item marker (- , * , + , or 1. ).`,
                hint: 'To edit a single paragraph inside a list item, use @@ set on the child paragraph ID.'
            };
        }
        // Reject unindented non-list line after a blank line (breaks out of list into second top-level block)
        let sawBlank = false;
        for (let i = 1; i < lines.length; i++) {
            const line = lines[i]!;
            if (line.trim() === '') {
                sawBlank = true;
                continue;
            }
            if (sawBlank && !/^\s+/.test(line) && !LIST_ITEM_START_RE.test(line)) {
                return {
                    ok: false,
                    code: 'MULTI_BLOCK_NOT_ALLOWED_IN_SET',
                    message: `Line ${i + 1} breaks out of the list container ("${line.trim().slice(0, 32)}").`,
                    hint: 'Indent continuation lines inside the list or use @@ after <id> to insert a sibling block.'
                };
            }
            sawBlank = false;
        }
        return { ok: true };
    }

    return { ok: true };
}

/**
 * Compute protected character ranges inside a block body that `@@ text` must NOT overlap:
 * - Markdown link/image destinations `](...)`
 * - Block references `((id ...))`
 * - Inline/block Kramdown IAL `{: ...}`
 * - HTML `<span ...>` opening tags and `</span>` closing tags (in textmark mode)
 * - Opening/closing fence lines of `c`/`m` blocks
 */
export function computeProtectedRanges(
    body: string,
    opts: { targetType: string; mode: 'md' | 'textmark' }
): Array<[number, number]> {
    const ranges: Array<[number, number]> = [];
    const { targetType, mode } = opts;

    if (targetType === 'c' || targetType === 'm') {
        // Protect first line (opening fence) and last line (closing fence)
        const firstNl = body.indexOf('\n');
        if (firstNl !== -1) {
            ranges.push([0, firstNl + 1]);
            const lastNl = body.lastIndexOf('\n');
            if (lastNl > firstNl) {
                ranges.push([lastNl, body.length]);
            }
        } else {
            ranges.push([0, body.length]);
        }
        return ranges;
    }

    // Protect Kramdown IAL `{: ...}`
    for (const m of body.matchAll(/\{:[^}\n]*\}/g)) {
        if (m.index !== undefined) ranges.push([m.index, m.index + m[0].length]);
    }

    // Protect block refs `((id ...))`
    for (const m of body.matchAll(/\(\(\d{14}-[0-9a-z]{7}(?:\s+[^)\n]*)?\)\)/g)) {
        if (m.index !== undefined) ranges.push([m.index, m.index + m[0].length]);
    }

    // Protect Markdown link/image destinations `](...)`
    for (const m of body.matchAll(/\]\(([^)\n]+)\)/g)) {
        if (m.index !== undefined) ranges.push([m.index, m.index + m[0].length]);
    }

    // Protect inline math `$...$` in md mode (avoid corrupting LaTeX delimiters silently)
    if (mode === 'md') {
        for (const m of body.matchAll(/(?<!\\)\$[^$\n]+\$/g)) {
            if (m.index !== undefined) ranges.push([m.index, m.index + m[0].length]);
        }
    }

    // Protect `<span ...>` / `</span>` tags in textmark mode
    if (mode === 'textmark') {
        for (const m of body.matchAll(/<\/?span\b[^>]*>/gi)) {
            if (m.index !== undefined) ranges.push([m.index, m.index + m[0].length]);
        }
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
 * protected range (URLs, block-ref IDs, IALs, span tags, code/math fences), and verify
 * `newText` will not inject unintended block-splitting syntax.
 */
export function matchSafeTextEdit(opts: {
    body: string;
    oldText: string;
    newText: string;
    targetType: string;
    mode: 'md' | 'textmark';
    allowSpanCrossing?: boolean;
}): TextMatchResult | TextMatchFailure {
    const { body, oldText, newText, targetType, mode } = opts;

    // Prevent `newText` from splitting a non-code/math block or injecting raw IAL syntax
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
                    hint: 'Use @@ after <id> to insert headings, lists, quotes, or containers.'
                };
            }
        }
        if (mode === 'md' && /\{:[^}\n]*\}/.test(newText)) {
            return {
                ok: false,
                code: 'TEXT_INJECTS_BLOCK_SYNTAX',
                message: '@@ text in md mode cannot inject raw Kramdown IAL `{: ...}` syntax.',
                hint: 'Use `api attr.setBlockAttrs` for block attributes, or explicit textmark mode when editing span attributes.'
            };
        }
    } else {
        // Inside code/math blocks, forbid injecting a closing fence line that breaks the block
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
        } else if (targetType === 'm') {
            if (newText.split('\n').some((l) => l.trim() === '$$')) {
                return {
                    ok: false,
                    code: 'TEXT_INJECTS_BLOCK_SYNTAX',
                    message: '@@ text replacement inside a math block cannot contain a standalone $$ delimiter line.'
                };
            }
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
        return {
            ok: false,
            code: 'TEXT_NOT_FOUND',
            message: `Search text not found in target block.`
        };
    }

    const safeHits = allHits.filter((h) => !h.blocked);
    if (safeHits.length === 0) {
        return {
            ok: false,
            code: 'PROTECTED_SYNTAX_MATCH',
            message:
                'Matched text overlaps protected syntax (link URL, block-ref ID, IAL, span tag, inline math, or code/math fence).',
            hint: 'Use @@ text only on visible text, or use @@ set <id> [textmark] to rewrite the block.'
        };
    }

    // If total hits > 1 (even if one was inside protected syntax), refuse to guess which occurrence was meant.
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
            hint: parentType === 'tabs'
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
