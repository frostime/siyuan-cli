/**
 * Shared block-type and IAL safety helpers for content write tools.
 *
 * Grounded in SiYuan v3.8.10 kernel semantics:
 * - `kernel/sql/database.go` (`isAttr`): SQL `attributes` only indexes `custom-*`,
 *   `name`, `alias`, `memo`, `bookmark`, `fold`, `heading-fold`, and `style`.
 *   Other block attributes (`caption`, `colgroup`, `tabs-*`, etc.) live in `blocks.ial`,
 *   and inline span IALs live in `attributes` (`type='s'`) and `spans.ial`.
 * - `kernel/treenode/node.go` (`typeAbbrMap`): block type abbreviations used in SQL `blocks.type`.
 */

/** Block types allowed in `brute-edit` whole-document Markdown rewrites. */
export const SAFE_BRUTE_EDIT_BLOCK_TYPES = new Set([
    'p',
    'h',
    'l',
    'i',
    'b',
    'c',
    'm',
    'tb'
]);

/** Block types that `update-block` refuses to overwrite via Markdown. */
export const UNSAFE_UPDATE_BLOCK_TYPES = new Set([
    'd',
    'tabs',
    'tab',
    'mindmap',
    'mindmap_item',
    'av',
    'custom',
    'html',
    'query_embed',
    'audio',
    'video',
    'iframe',
    'widget'
]);

/** Built-in named block attributes preserved by `update-block` alongside `custom-*`. */
export const PRESERVED_BLOCK_NAMED_ATTRS = new Set([
    'bookmark',
    'name',
    'alias',
    'memo',
    'style',
    'fold',
    'heading-fold'
]);

/** Table attributes whose metadata can be lost or corrupted on Markdown rewrite. */
export const TABLE_UNSAFE_ATTRS = new Set([
    'custom-sy-table-rich',
    'caption',
    'colgroup',
    'row-style'
]);

/** Tabs-specific attributes indicating a native tabs container or tab item. */
export const TABS_UNSAFE_ATTRS = new Set([
    'tabs-active-id',
    'tabs-position',
    'tabs-task',
    'tabs-title'
]);

const SYSTEM_IAL_KEYS = new Set(['id', 'updated']);
const IAL_PAIR_PATTERN = /([A-Za-z0-9_:-]+)="((?:\\.|[^"\\])*)"/g;

/**
 * Extract all attribute names from a SiYuan Kramdown IAL string (`{: key="val" ...}`).
 */
export function parseIalAttrKeys(ial: string | null | undefined): string[] {
    if (!ial) return [];
    const trimmed = ial.trim();
    if (!trimmed.startsWith('{:') || !trimmed.endsWith('}')) return [];
    const inner = trimmed.slice(2, -1);
    const keys: string[] = [];
    const seen = new Set<string>();
    for (const match of inner.matchAll(IAL_PAIR_PATTERN)) {
        const key = match[1];
        if (key && !seen.has(key)) {
            seen.add(key);
            keys.push(key);
        }
    }
    return keys;
}

/**
 * Extract non-system attribute names from a Kramdown IAL string (excluding `id` and `updated`).
 */
export function getNonSystemIalKeys(ial: string | null | undefined): string[] {
    return parseIalAttrKeys(ial).filter((key) => !SYSTEM_IAL_KEYS.has(key));
}
