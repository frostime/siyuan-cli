/**
 * Shared live-tree container descendant inspection used by `tool update-block`
 * and `tool patch @@ set-container` so both enforce the same hidden-asset boundary.
 */
import type { ToolContext } from '@/shared/schema.js';
import { escapeSqliteLiteral } from '@/shared/sql.js';
import {
    FOLD_ONLY_ATTRS,
    PHYSICAL_CONTAINER_BLOCK_TYPES,
    classifyBlockEditCapability,
    extractOwnBlockIal,
    getNonSystemIalKeys,
    normalizeBlockType
} from '@/shared/block-safety.js';
import type { LiveDocTree } from './edit-tree.js';

const SQL_CHECK_CAP = 1000;

export function collectPhysicalDescendants(tree: LiveDocTree, rootId: string): string[] {
    const out: string[] = [];
    const stack = [...(tree.childrenByParent.get(rootId) ?? [])];
    const visited = new Set<string>();
    while (stack.length > 0) {
        const current = stack.shift()!;
        if (visited.has(current)) continue;
        visited.add(current);
        out.push(current);
        const kids = tree.childrenByParent.get(current);
        if (kids && kids.length > 0) stack.unshift(...kids);
    }
    return out;
}

export function isPhysicalDescendantOf(
    tree: LiveDocTree,
    candidateId: string,
    ancestorId: string
): boolean {
    let cur = tree.treeInfos[candidateId]?.parentID;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
        if (cur === ancestorId) return true;
        seen.add(cur);
        cur = tree.treeInfos[cur]?.parentID;
    }
    return false;
}

export async function checkInboundRefs(
    ctx: ToolContext,
    blockIds: string[],
    opts?: { bypassPermission?: boolean }
): Promise<{ refTargetIds: string[]; truncated: boolean }> {
    const unique = [...new Set(blockIds)];
    if (unique.length === 0) return { refTargetIds: [], truncated: false };
    const idList = unique.map((id) => `'${escapeSqliteLiteral(id)}'`).join(',');
    const rows = await ctx.callEndpoint<Array<{ def_block_id: string }>>(
        'query.sql',
        {
            stmt: `SELECT DISTINCT def_block_id FROM refs WHERE def_block_id IN (${idList}) LIMIT ${SQL_CHECK_CAP + 1}`
        },
        opts?.bypassPermission ? { bypassPermission: true } : undefined
    );
    const truncated = rows.length > SQL_CHECK_CAP;
    const sorted = rows
        .slice(0, SQL_CHECK_CAP)
        .map((r) => r.def_block_id)
        .sort();
    return { refTargetIds: sorted, truncated };
}

export interface NestedListItemInfo {
    nested: boolean;
    directChildCount: number;
    firstParagraphChildId?: string;
    parentListId?: string;
}

/**
 * Detect whether a list item (`i`) contains multiple direct children or any nested
 * container (e.g., a nested sub-list), where a single-line update would silently
 * amputate the nested subtree.
 */
export function inspectListItemNesting(tree: LiveDocTree, itemId: string): NestedListItemInfo {
    const directChildren = tree.childrenByParent.get(itemId) ?? [];
    const hasNestedContainer = directChildren.some((cid) =>
        PHYSICAL_CONTAINER_BLOCK_TYPES.has(normalizeBlockType(tree.treeInfos[cid]?.type))
    );
    const nested = directChildren.length > 1 || hasNestedContainer;
    const firstParagraphChildId = directChildren.find(
        (cid) => normalizeBlockType(tree.treeInfos[cid]?.type) === 'p'
    );
    const parentId = tree.treeInfos[itemId]?.parentID;
    const parentListId =
        parentId && normalizeBlockType(tree.treeInfos[parentId]?.type) === 'l'
            ? parentId
            : undefined;
    return {
        nested,
        directChildCount: directChildren.length,
        ...(firstParagraphChildId ? { firstParagraphChildId } : {}),
        ...(parentListId ? { parentListId } : {})
    };
}

export interface ContainerDescendantInspection {
    protectedReasons: string[];
    foldDescendantIds: string[];
    textmarkDescendantIds: string[];
    refTargetIds: string[];
}

/**
 * Inspect all physical descendants of a container before whole-container Markdown rewrite:
 * - Hard-blocks unsupported/opaque/table descendants (and nested tabs unless container itself is tabs),
 *   non-fold block-level attributes (unioning attrs + live trailing Kramdown IAL), and inbound refs
 *   (failing closed on SQL truncation).
 * - Reports fold-only attributes (`fold`, `heading-fold`) and rich-inline textmark descendants
 *   separately so callers can warn or enforce source-format gates without conflating them with
 *   protected block identity.
 */
export async function inspectContainerDescendants(
    ctx: ToolContext,
    opts: {
        tree: LiveDocTree;
        containerType: string;
        descendants: string[];
        attrsMap: Record<string, Record<string, string>>;
        tmMap: Record<string, string>;
        bypassPermission?: boolean;
    }
): Promise<ContainerDescendantInspection> {
    const { tree, containerType, descendants, attrsMap, tmMap, bypassPermission } = opts;
    const protectedReasons: string[] = [];
    const foldDescendantIds: string[] = [];
    const textmarkDescendantIds: string[] = [];
    const allowTabsDescendants = containerType === 'tabs';

    for (const descId of descendants) {
        const descType = normalizeBlockType(tree.treeInfos[descId]!.type);
        const descAttrs = attrsMap[descId]!;
        const descTm = tmMap[descId]!;
        const descCap = classifyBlockEditCapability({
            type: descType,
            attrs: descAttrs,
            textmarkKramdown: descTm
        });

        if (descCap.mode === 'textmark') {
            textmarkDescendantIds.push(descId);
        }

        const isUnsupportedTabs = (descType === 'tabs' || descType === 'tab') && !allowTabsDescendants;
        if ((descCap.mode === 'unsupported' && descType !== 'tb') || isUnsupportedTabs) {
            protectedReasons.push(`unsupported descendant ${descId} (type="${descType}")`);
        }

        // [SPEC] Union `batchGetBlockAttrs` with live Kramdown IAL: `getBlockAttrs` can lag
        // immediately after writes on SiYuan 3.8.10, and non-`isAttr` block IAL keys (e.g.
        // `caption`, `colgroup`, `tabs-*`) are absent from SQL `attributes`.
        const descNonSysKeys = new Set<string>([
            ...Object.keys(descAttrs).filter((k) => k !== 'id' && k !== 'updated'),
            ...getNonSystemIalKeys(extractOwnBlockIal(descTm, descId))
        ]);
        const nonFoldKeys = [...descNonSysKeys].filter((k) => !FOLD_ONLY_ATTRS.has(k)).sort();
        const hasFold = [...descNonSysKeys].some((k) => FOLD_ONLY_ATTRS.has(k));

        if (nonFoldKeys.length > 0) {
            protectedReasons.push(`descendant ${descId} has protected attrs (${nonFoldKeys.join(', ')})`);
        } else if (hasFold) {
            foldDescendantIds.push(descId);
        }
    }

    const { refTargetIds, truncated: refsTruncated } = await checkInboundRefs(
        ctx,
        descendants,
        { bypassPermission }
    );
    if (refsTruncated) {
        protectedReasons.push('inbound refs query hit truncation cap (failing closed)');
    } else if (refTargetIds.length > 0) {
        protectedReasons.push(`descendants have inbound refs (${refTargetIds.slice(0, 5).join(', ')})`);
    }

    return {
        protectedReasons,
        foldDescendantIds,
        textmarkDescendantIds,
        refTargetIds
    };
}
