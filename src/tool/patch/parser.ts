/**
 * Fence-aware parser for the single `tool patch` DSL.
 *
 * Syntax:
 *   @@ text [block-id] [textmark]
 *   <<<
 *   old text (raw multiline)
 *   ===
 *   new text (raw multiline)
 *   >>>
 *
 *   @@ set <block-id> [textmark]
 *   replacement leaf content
 *
 *   @@ set-container <block-id> [textmark]
 *   replacement container content
 *
 *   @@ replace <start-id>..<end-id>
 *   replacement markdown (or mixed markdown+textmark) content
 *
 *   @@ before|after|prepend|append <block-id>
 *   new markdown content
 *
 *   @@ delete <block-id>
 */
import type { ParsedPatchOp, PatchFormatHint, PatchIssue, PatchVerb } from './types.js';

export const BLOCK_ID_PATTERN = /^\d{14}-[0-9a-z]{7}$/;

const VALID_VERBS = new Set<PatchVerb>([
    'text',
    'set',
    'set-container',
    'replace',
    'before',
    'after',
    'prepend',
    'append',
    'delete'
]);

const HEADER_PATTERN = /^@@\s+(\S+)(?:\s+(.*))?$/;
const FENCE_OPEN_PATTERN = /^(\s*)(`{3,}|~{3,})/;

interface RawBlock {
    verbRaw: string;
    argsRaw: string;
    bodyLines: string[];
    line: number;
}

/**
 * Trim empty separator lines between operations without stripping meaningful internal blank lines.
 */
function trimSurroundingBlankLines(lines: string[]): string[] {
    let start = 0;
    let end = lines.length;
    while (start < end && lines[start] === '') start++;
    while (end > start && lines[end - 1] === '') end--;
    return lines.slice(start, end);
}

/**
 * Parse a `@@ text` body delimited by matching `<{3,}` / `={3,}` / `>{3,}` fence lines.
 * Supports longer fences (e.g. `<<<<` / `====` / `>>>>`) when content itself contains `===` or `>>>`.
 */
function parseTextBlockBody(
    lines: string[],
    opIndex: number,
    lineNo: number,
    targetId?: string
): { oldText: string; newText: string } | PatchIssue {
    const trimmed = trimSurroundingBlankLines(lines);
    if (trimmed.length === 0) {
        return {
            opIndex,
            verb: 'text',
            targetId,
            code: 'INVALID_TEXT_SYNTAX',
            message: `Line ${lineNo}: @@ text requires a <<< / === / >>> replacement block.`,
            hint: 'Wrap old and new text as:\n<<<\nold text\n===\nnew text\n>>>'
        };
    }

    const openMatch = /^(<{3,})\s*$/.exec(trimmed[0]!);
    if (!openMatch) {
        return {
            opIndex,
            verb: 'text',
            targetId,
            code: 'INVALID_TEXT_SYNTAX',
            message: `Line ${lineNo}: @@ text body must start with a <<< delimiter line (not line-prefixed -/+).`,
            hint: 'Use <<< / === / >>> (or longer matching <<<< / ==== / >>>> if content contains === or >>>).'
        };
    }

    const len = openMatch[1]!.length;
    const sepLine = '='.repeat(len);
    const closeLine = '>'.repeat(len);

    const sepIndices: number[] = [];
    const closeIndices: number[] = [];
    for (let i = 1; i < trimmed.length; i++) {
        const line = trimmed[i]!.trimEnd();
        if (line === sepLine) sepIndices.push(i);
        else if (line === closeLine) closeIndices.push(i);
    }

    if (sepIndices.length === 0 || closeIndices.length === 0) {
        return {
            opIndex,
            verb: 'text',
            targetId,
            code: 'INVALID_TEXT_SYNTAX',
            message: `Line ${lineNo}: unclosed @@ text block (expected "${sepLine}" and "${closeLine}").`,
            hint: `Ensure the block contains "${sepLine}" between old and new text and ends with "${closeLine}".`
        };
    }

    const closeIdx = closeIndices[closeIndices.length - 1]!;
    if (closeIdx !== trimmed.length - 1) {
        return {
            opIndex,
            verb: 'text',
            targetId,
            code: 'INVALID_TEXT_SYNTAX',
            message: `Line ${lineNo}: unexpected trailing content after closing "${closeLine}" delimiter.`,
            hint: 'Start the next operation with a new @@ header.'
        };
    }

    const validSeps = sepIndices.filter((idx) => idx < closeIdx);
    if (validSeps.length !== 1) {
        return {
            opIndex,
            verb: 'text',
            targetId,
            code: 'INVALID_TEXT_SYNTAX',
            message: `Line ${lineNo}: expected exactly one "${sepLine}" separator inside @@ text block, found ${validSeps.length}.`,
            hint: 'If your text contains "===", use longer matching delimiters such as <<<< / ==== / >>>>.'
        };
    }

    const sepIdx = validSeps[0]!;
    const oldText = trimmed.slice(1, sepIdx).join('\n');
    const newText = trimmed.slice(sepIdx + 1, closeIdx).join('\n');

    if (oldText.length === 0) {
        return {
            opIndex,
            verb: 'text',
            targetId,
            code: 'EMPTY_SEARCH_TEXT',
            message: `Line ${lineNo}: @@ text old text must not be empty.`,
            hint: 'Provide a non-empty substring to replace, or use before/after/prepend/append to insert new blocks.'
        };
    }

    return { oldText, newText };
}

export function parsePatchDsl(rawInput: string): {
    ops: ParsedPatchOp[];
    issues: PatchIssue[];
} {
    const normalized = rawInput.replace(/\r\n/g, '\n');
    const lines = normalized.split('\n');
    const rawBlocks: RawBlock[] = [];
    const issues: PatchIssue[] = [];

    let current: RawBlock | null = null;
    let activeCodeFence: { char: '`' | '~'; len: number } | null = null;
    let activeTextClose: string | null = null;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        const lineNo = i + 1;

        // Inside an active `@@ text` <<< ... >>> block, only look for the matching >>> closer.
        if (activeTextClose !== null) {
            current!.bodyLines.push(line);
            if (line.trimEnd() === activeTextClose) {
                activeTextClose = null;
            }
            continue;
        }

        // Inside a Markdown fenced code block (``` or ~~~), ignore `@@ ` headers.
        if (activeCodeFence !== null) {
            current!.bodyLines.push(line);
            const closeRe = new RegExp(`^\\s*${activeCodeFence.char}{${activeCodeFence.len},}\\s*$`);
            if (closeRe.test(line)) {
                activeCodeFence = null;
            }
            continue;
        }

        const headerMatch = HEADER_PATTERN.exec(line);
        if (headerMatch) {
            if (current) rawBlocks.push(current);
            current = {
                verbRaw: headerMatch[1]!.toLowerCase(),
                argsRaw: (headerMatch[2] ?? '').trim(),
                bodyLines: [],
                line: lineNo
            };
            continue;
        }

        if (!current) {
            if (line.trim() !== '') {
                issues.push({
                    opIndex: 0,
                    verb: 'parse',
                    code: 'UNEXPECTED_CONTENT_BEFORE_HEADER',
                    message: `Line ${lineNo}: unexpected text before the first @@ operation header.`,
                    hint: 'Every patch operation must start with an @@ header (e.g. @@ text, @@ set <id>, @@ after <id>).'
                });
                // Consume until next header to avoid flooding errors per line
                current = { verbRaw: '__invalid__', argsRaw: '', bodyLines: [], line: lineNo };
            }
            continue;
        }

        current.bodyLines.push(line);

        // Track opening delimiters inside valid blocks
        if (current.verbRaw === 'text') {
            const openText = /^(<{3,})\s*$/.exec(line);
            if (openText && current.bodyLines.every((l, idx) => idx === current!.bodyLines.length - 1 || l === '')) {
                activeTextClose = '>'.repeat(openText[1]!.length);
                continue;
            }
        }

        const fenceMatch = FENCE_OPEN_PATTERN.exec(line);
        if (fenceMatch) {
            const fenceStr = fenceMatch[2]!;
            const char = fenceStr[0] as '`' | '~';
            activeCodeFence = { char, len: fenceStr.length };
        }
    }

    if (current && current.verbRaw !== '__invalid__') {
        rawBlocks.push(current);
    }

    if (rawBlocks.length === 0 && issues.length === 0) {
        issues.push({
            opIndex: 0,
            verb: 'parse',
            code: 'EMPTY_PATCH',
            message: 'Patch contains no operations.',
            hint: 'Provide at least one @@ operation (text, set, set-container, replace, before, after, prepend, append, delete).'
        });
        return { ops: [], issues };
    }

    const ops: ParsedPatchOp[] = [];

    for (let idx = 0; idx < rawBlocks.length; idx++) {
        const block = rawBlocks[idx]!;
        const opIndex = idx + 1;

        if (!VALID_VERBS.has(block.verbRaw as PatchVerb)) {
            issues.push({
                opIndex,
                verb: 'parse',
                code: 'UNKNOWN_VERB',
                message: `Line ${block.line}: unknown patch verb "${block.verbRaw}".`,
                hint: 'Supported verbs: text, set, set-container, replace, before, after, prepend, append, delete.'
            });
            continue;
        }

        const verb = block.verbRaw as PatchVerb;
        const tokens = block.argsRaw ? block.argsRaw.split(/\s+/) : [];

        if (verb === 'text') {
            let targetId: string | undefined;
            let format: PatchFormatHint | undefined;
            let headerInvalid = false;

            for (const tok of tokens) {
                if (tok === 'textmark' || tok === 'md') {
                    if (format) {
                        headerInvalid = true;
                        issues.push({
                            opIndex,
                            verb,
                            code: 'INVALID_HEADER',
                            message: `Line ${block.line}: duplicate format modifier "${tok}".`
                        });
                        break;
                    }
                    format = tok;
                } else if (!targetId) {
                    if (!BLOCK_ID_PATTERN.test(tok)) {
                        headerInvalid = true;
                        issues.push({
                            opIndex,
                            verb,
                            code: 'INVALID_BLOCK_ID',
                            message: `Line ${block.line}: invalid block ID "${tok}".`,
                            hint: 'Expected a 22-character SiYuan block ID (14 digits, hyphen, 7 lowercase alphanumerics).'
                        });
                        break;
                    }
                    targetId = tok;
                } else {
                    headerInvalid = true;
                    issues.push({
                        opIndex,
                        verb,
                        code: 'INVALID_HEADER',
                        message: `Line ${block.line}: unexpected extra argument "${tok}" in @@ text header.`
                    });
                    break;
                }
            }
            if (headerInvalid) continue;

            const parsedBody = parseTextBlockBody(block.bodyLines, opIndex, block.line, targetId);
            if ('code' in parsedBody) {
                issues.push(parsedBody);
                continue;
            }
            ops.push({
                index: opIndex,
                verb: 'text',
                ...(targetId ? { targetId } : {}),
                ...(format ? { format } : {}),
                oldText: parsedBody.oldText,
                newText: parsedBody.newText,
                line: block.line
            });
            continue;
        }

        if (verb === 'set' || verb === 'set-container') {
            const targetId = tokens[0];
            if (!targetId || !BLOCK_ID_PATTERN.test(targetId)) {
                issues.push({
                    opIndex,
                    verb,
                    code: 'INVALID_BLOCK_ID',
                    message: `Line ${block.line}: @@ ${verb} requires a valid SiYuan block ID.`,
                    hint: `Usage: @@ ${verb} <block-id> [textmark]`
                });
                continue;
            }
            let format: PatchFormatHint | undefined;
            if (tokens.length === 2) {
                if (tokens[1] === 'textmark' || tokens[1] === 'md') {
                    format = tokens[1];
                } else {
                    issues.push({
                        opIndex,
                        verb,
                        targetId,
                        code: 'INVALID_HEADER',
                        message: `Line ${block.line}: unexpected modifier "${tokens[1]}" in @@ ${verb}.`,
                        hint: 'Only optional "md" or "textmark" modifier is allowed.'
                    });
                    continue;
                }
            } else if (tokens.length > 2) {
                issues.push({
                    opIndex,
                    verb,
                    targetId,
                    code: 'INVALID_HEADER',
                    message: `Line ${block.line}: too many arguments in @@ ${verb} header.`
                });
                continue;
            }

            const body = trimSurroundingBlankLines(block.bodyLines).join('\n');
            if (body.trim().length === 0) {
                issues.push({
                    opIndex,
                    verb,
                    targetId,
                    code: 'EMPTY_CONTENT',
                    message: `Line ${block.line}: @@ ${verb} requires non-empty replacement content.`,
                    hint: 'To remove a block, use @@ delete <block-id>.'
                });
                continue;
            }

            ops.push({
                index: opIndex,
                verb,
                targetId,
                ...(format ? { format } : {}),
                content: body,
                line: block.line
            });
            continue;
        }

        if (verb === 'replace') {
            if (tokens.length !== 1) {
                issues.push({
                    opIndex,
                    verb,
                    code: 'INVALID_HEADER',
                    message: `Line ${block.line}: @@ replace expects exactly one range argument "<start-id>..<end-id>".`,
                    hint: 'Usage: @@ replace <start-id>..<end-id> (no format modifier; Markdown and TextMark can be mixed directly).'
                });
                continue;
            }
            const rawRange = tokens[0]!;
            if (!rawRange.includes('..')) {
                issues.push({
                    opIndex,
                    verb,
                    ...(BLOCK_ID_PATTERN.test(rawRange) ? { targetId: rawRange } : {}),
                    code: 'INVALID_RANGE',
                    message: `Line ${block.line}: invalid range "${rawRange}" in @@ replace.`,
                    hint: BLOCK_ID_PATTERN.test(rawRange)
                        ? `Use @@ set ${rawRange} to keep its ID, or @@ replace ${rawRange}..${rawRange} to replace/split it.`
                        : 'Usage: @@ replace <start-id>..<end-id>.'
                });
                continue;
            }
            const parts = rawRange.split('..');
            const startId = parts[0] ?? '';
            const endId = parts[1] ?? '';
            if (parts.length !== 2 || !BLOCK_ID_PATTERN.test(startId) || !BLOCK_ID_PATTERN.test(endId)) {
                issues.push({
                    opIndex,
                    verb,
                    code: 'INVALID_RANGE',
                    message: `Line ${block.line}: invalid block ID range "${rawRange}" in @@ replace.`,
                    hint: 'Both endpoints must be 22-character SiYuan block IDs separated by ".." (e.g. @@ replace <start-id>..<end-id>).'
                });
                continue;
            }

            const body = trimSurroundingBlankLines(block.bodyLines).join('\n');
            if (body.trim().length === 0) {
                issues.push({
                    opIndex,
                    verb,
                    targetId: `${startId}..${endId}`,
                    code: 'EMPTY_CONTENT',
                    message: `Line ${block.line}: @@ replace requires non-empty replacement content.`,
                    hint: 'To remove blocks without replacement, use @@ delete <block-id>.'
                });
                continue;
            }

            ops.push({
                index: opIndex,
                verb: 'replace',
                startId,
                endId,
                content: body,
                line: block.line
            });
            continue;
        }

        if (verb === 'delete') {
            if (tokens.length !== 1 || !BLOCK_ID_PATTERN.test(tokens[0]!)) {
                issues.push({
                    opIndex,
                    verb,
                    code: 'INVALID_BLOCK_ID',
                    message: `Line ${block.line}: @@ delete requires exactly one valid SiYuan block ID.`
                });
                continue;
            }
            const body = trimSurroundingBlankLines(block.bodyLines);
            if (body.length > 0) {
                issues.push({
                    opIndex,
                    verb,
                    targetId: tokens[0],
                    code: 'UNEXPECTED_BODY',
                    message: `Line ${block.line}: @@ delete does not accept a body.`
                });
                continue;
            }
            ops.push({
                index: opIndex,
                verb: 'delete',
                targetId: tokens[0]!,
                line: block.line
            });
            continue;
        }

        // before | after | prepend | append
        if (tokens.length !== 1 || !BLOCK_ID_PATTERN.test(tokens[0]!)) {
            issues.push({
                opIndex,
                verb,
                code: 'INVALID_BLOCK_ID',
                message: `Line ${block.line}: @@ ${verb} requires exactly one valid SiYuan block ID.`
            });
            continue;
        }
        const body = trimSurroundingBlankLines(block.bodyLines).join('\n');
        if (body.trim().length === 0) {
            issues.push({
                opIndex,
                verb,
                targetId: tokens[0],
                code: 'EMPTY_CONTENT',
                message: `Line ${block.line}: @@ ${verb} requires non-empty Markdown content.`
            });
            continue;
        }
        ops.push({
            index: opIndex,
            verb,
            targetId: tokens[0]!,
            content: body,
            line: block.line
        });
    }

    return { ops, issues };
}
