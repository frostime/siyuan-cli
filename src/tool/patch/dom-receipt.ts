/**
 * Lightweight BlockDOM receipt parser for SiYuan `block.insertBlock` / `appendBlock` / `prependBlock`
 * transaction responses (`doOperations[i].data`).
 *
 * Grounded in SiYuan v3.8.10 `kernel/model/transaction.go` (`doInsert0`) and live multi-container
 * spike verification (`d`, `b`, `l`, `i`, task `i`, `s` col/row, `callout`, `tab`):
 * every newly inserted direct sibling block appears as a top-level (depth 0) `<div ... data-node-id="...">`
 * element in `operation.data` in exact sibling insertion order.
 */
import { BLOCK_ID_PATTERN } from './parser.js';

/**
 * Extract the ordered list of top-level (`depth === 0`) SiYuan block IDs from a BlockDOM HTML string.
 * Skips HTML comments and quoted attribute values so `>` or `<div>` inside attributes never corrupts depth.
 */
export function extractTopLevelDomBlockIds(domHtml: string): string[] {
    if (!domHtml || typeof domHtml !== 'string') return [];

    const ids: string[] = [];
    const seen = new Set<string>();
    const len = domHtml.length;
    let i = 0;
    let divDepth = 0;

    while (i < len) {
        const lt = domHtml.indexOf('<', i);
        if (lt === -1) break;

        // Skip HTML comments: <!-- ... -->
        if (domHtml.startsWith('<!--', lt)) {
            const endComment = domHtml.indexOf('-->', lt + 4);
            if (endComment === -1) break;
            i = endComment + 3;
            continue;
        }

        // Find matching '>' outside single/double quotes
        let pos = lt + 1;
        let quote: '"' | "'" | null = null;
        while (pos < len) {
            const ch = domHtml[pos]!;
            if (quote !== null) {
                if (ch === quote) quote = null;
            } else if (ch === '"' || ch === "'") {
                quote = ch;
            } else if (ch === '>') {
                break;
            }
            pos++;
        }
        if (pos >= len) break;

        const tagInner = domHtml.slice(lt + 1, pos).trim();
        i = pos + 1;

        if (!tagInner) continue;

        if (/^\/\s*div\b/i.test(tagInner)) {
            divDepth = Math.max(0, divDepth - 1);
            continue;
        }

        if (/^div(?:\s|$|\/)/i.test(tagInner)) {
            const selfClosing = tagInner.endsWith('/');
            if (divDepth === 0) {
                const idMatch = /\bdata-node-id\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tagInner);
                const rawId = idMatch?.[1] ?? idMatch?.[2] ?? '';
                if (BLOCK_ID_PATTERN.test(rawId) && !seen.has(rawId)) {
                    seen.add(rawId);
                    ids.push(rawId);
                }
            }
            if (!selfClosing) {
                divDepth++;
            }
        }
    }

    return ids;
}
