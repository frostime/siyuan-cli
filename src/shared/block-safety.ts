/**
 * Shared block-type, IAL, and edit-capability helpers.
 *
 * Grounded in SiYuan v3.8.10 kernel semantics:
 * - `kernel/sql/database.go` (`isAttr`): SQL `attributes` only indexes `custom-*`,
 *   `name`, `alias`, `memo`, `bookmark`, `fold`, `heading-fold`, and `style`.
 *   Other block attributes (`caption`, `colgroup`, `tabs-*`, etc.) live in `blocks.ial`,
 *   and inline span IALs live in `attributes` (`type='s'`) and `spans.ial`.
 * - `kernel/treenode/node.go` (`typeAbbrMap`): block type abbreviations used in SQL `blocks.type`
 *   and `Node*` names returned by `block.getBlockTreeInfos`.
 */

/** Mapping from Lute/kernel AST NodeType names (`getBlockTreeInfos`) to SQL abbreviations. */
export const NODE_TYPE_TO_ABBR: Readonly<Record<string, string>> = {
    NodeDocument: 'd',
    NodeHeading: 'h',
    NodeList: 'l',
    NodeListItem: 'i',
    NodeCodeBlock: 'c',
    NodeMathBlock: 'm',
    NodeTable: 't',
    NodeBlockquote: 'b',
    NodeSuperBlock: 's',
    NodeParagraph: 'p',
    NodeHTMLBlock: 'html',
    NodeBlockQueryEmbed: 'query_embed',
    NodeAttributeView: 'av',
    NodeKramdownBlockIAL: 'ial',
    NodeIFrame: 'iframe',
    NodeWidget: 'widget',
    NodeThematicBreak: 'tb',
    NodeVideo: 'video',
    NodeAudio: 'audio',
    NodeCustomBlock: 'custom',
    NodeCallout: 'callout',
    NodeTabs: 'tabs',
    NodeTabItem: 'tab',
    NodeMindmap: 'mindmap',
    NodeMindmapItem: 'mindmap_item'
};

/** Normalize either a Lute NodeType (`NodeParagraph`) or abbreviation (`p`) to its abbreviation. */
export function normalizeBlockType(rawType: string | null | undefined): string {
    if (!rawType) return '';
    return NODE_TYPE_TO_ABBR[rawType] ?? rawType;
}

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

/** Leaf block types safe for direct Markdown updates in `update-block`. */
export const SAFE_UPDATE_LEAF_BLOCK_TYPES = new Set([
    'p',
    'h',
    'c',
    'm',
    'tb'
]);

/** Leaf block types that carry editable text/body content in `tool patch` `text`/`set`. */
export const PATCH_EDITABLE_LEAF_TYPES = new Set([
    'p',
    'h',
    'c',
    'm'
]);

/** Physical container block types in SiYuan's AST (headings are NOT physical containers). */
export const PHYSICAL_CONTAINER_BLOCK_TYPES = new Set([
    'd',
    'b',
    'l',
    'i',
    's',
    'callout',
    'tabs',
    'tab',
    'mindmap',
    'mindmap_item'
]);

/** Containers allowed as targets of explicit high-risk `set-container` (never `d`, `tab`, or `mindmap*`). */
export const SET_CONTAINER_ALLOWED_TYPES = new Set([
    'b',
    'l',
    'i',
    's',
    'callout',
    'tabs'
]);

/** Containers that safely accept general Markdown `prepend`/`append` child insertions. */
export const PREPEND_APPEND_CONTAINER_TYPES = new Set([
    'd',
    'b',
    'l',
    'i',
    's',
    'callout',
    'tab'
]);

/** Opaque / native / media block types that cannot be content-edited as Markdown (anchor-only). */
export const OPAQUE_ANCHOR_ONLY_TYPES = new Set([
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

/** Block types that `update-block` refuses to overwrite via Markdown. */
export const UNSAFE_UPDATE_BLOCK_TYPES = new Set([
    'd',
    't',
    'l',
    'i',
    'b',
    's',
    'callout',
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

/** Built-in named block attributes preserved on Markdown update alongside `custom-*`. */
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

/**
 * Return non-system block attribute keys that are NOT automatically restored after a
 * Markdown `updateBlock`/`batchUpdateBlock` (anything other than `id`, `updated`,
 * `custom-*`, and `PRESERVED_BLOCK_NAMED_ATTRS`, e.g. `tabs-position`, `icon`, `text-align`).
 */
export function findUnrestorableBlockAttrs(
    attrs?: Record<string, string>,
    ial?: string | null
): string[] {
    const keys = new Set<string>([
        ...Object.keys(attrs ?? {}),
        ...parseIalAttrKeys(ial)
    ]);
    const unrestorable: string[] = [];
    for (const key of keys) {
        if (
            SYSTEM_IAL_KEYS.has(key) ||
            key.startsWith('custom-') ||
            PRESERVED_BLOCK_NAMED_ATTRS.has(key)
        ) {
            continue;
        }
        unrestorable.push(key);
    }
    return unrestorable.sort();
}

/** Strip a single trailing block-level Kramdown IAL line (`{: ...}`) from Kramdown text. */
export function splitTrailingBlockIal(kramdown: string): { body: string; ialLine: string | null } {
    const normalized = kramdown.replace(/\r\n/g, '\n');
    const lines = normalized.split('\n');
    while (lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop();
    }
    const last = lines[lines.length - 1]?.trim() ?? '';
    if (last.startsWith('{:') && last.endsWith('}')) {
        return {
            body: lines.slice(0, -1).join('\n'),
            ialLine: lines[lines.length - 1]!
        };
    }
    return { body: lines.join('\n'), ialLine: null };
}

export type BlockEditMode = 'md' | 'textmark' | 'unsupported';

export interface BlockEditCapability {
    type: string;
    mode: BlockEditMode;
    isContainer: boolean;
    reason?: string;
}

/**
 * Shared capability classifier used by both read (`get-block-content --edit`)
 * and write (`tool patch`) paths so read hints and write gates never drift.
 */
export function classifyBlockEditCapability(input: {
    type: string;
    attrs?: Record<string, string>;
    ial?: string;
    textmarkKramdown?: string;
}): BlockEditCapability {
    const type = normalizeBlockType(input.type);
    const attrs = input.attrs ?? {};
    const ialKeys = new Set([...Object.keys(attrs), ...parseIalAttrKeys(input.ial)]);
    const tm = input.textmarkKramdown ?? '';
    const { body: tmBody } = splitTrailingBlockIal(tm);
    const isContainer = PHYSICAL_CONTAINER_BLOCK_TYPES.has(type);

    if (type === 'd') {
        return {
            type,
            mode: 'unsupported',
            isContainer: true,
            reason: 'document root cannot be directly replaced by block edits'
        };
    }

    if (OPAQUE_ANCHOR_ONLY_TYPES.has(type)) {
        return {
            type,
            mode: 'unsupported',
            isContainer,
            reason: `block type "${type}" is opaque or native-only for Markdown editing`
        };
    }

    if (type === 'tb') {
        return {
            type,
            mode: 'unsupported',
            isContainer: false,
            reason: 'thematic break has no editable text content'
        };
    }

    if (type === 't') {
        if (
            attrs['custom-sy-table-rich'] === '1' ||
            ialKeys.has('custom-sy-table-rich') ||
            tmBody.includes('table-cell-rich=')
        ) {
            return {
                type,
                mode: 'unsupported',
                isContainer: false,
                reason: 'rich-text table cells use encoded metadata and cannot be safely edited as Markdown or textmark'
            };
        }
        if (
            ialKeys.has('caption') ||
            ialKeys.has('colgroup') ||
            ialKeys.has('row-style') ||
            tmBody.includes('row-style=') ||
            /<table\b/i.test(tmBody)
        ) {
            return {
                type,
                mode: 'unsupported',
                isContainer: false,
                reason: 'table carries layout or row metadata (caption/colgroup/row-style) that Markdown replacement can corrupt or drop'
            };
        }
        return {
            type,
            mode: 'unsupported',
            isContainer: false,
            reason: 'table content editing is conservatively restricted; edit in SiYuan or use table block as an insertion anchor'
        };
    }

    if (type === 'tabs' || type === 'tab' || [...ialKeys].some((k) => TABS_UNSAFE_ATTRS.has(k))) {
        return {
            type: type || 'tabs',
            mode: 'textmark',
            isContainer: true,
            reason: 'tabs structure requires textmark mode'
        };
    }

    // Inline rich marks in textmark body (span IALs, styled text, block refs, links, inline math, sup/sub)
    if (
        tmBody.includes('</span>{: ') ||
        /<span\s+data-type="[^"]*(?:text|block-ref|inline-math|sup|sub)[^"]*"/i.test(tmBody) ||
        /<span\s+data-type="a"[^>]*>[^<]*<\/span>\{:/i.test(tmBody) ||
        /!\[[^\]]*\]\([^)]*\)\{:/i.test(tmBody)
    ) {
        return {
            type,
            mode: 'textmark',
            isContainer,
            reason: 'block contains inline span attributes or rich inline elements; use textmark mode'
        };
    }

    return { type, mode: 'md', isContainer };
}
