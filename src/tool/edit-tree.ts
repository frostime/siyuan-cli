import type { ToolContext } from '@/shared/schema.js';
import type { BlockTreeInfo } from '@/api/endpoints/block/getBlockTreeInfos.js';
import { CliError, ExitCode } from '@/shared/errors.js';
import { normalizeBlockType } from '@/shared/block-safety.js';

const BATCH_CHUNK_SIZE = 200;
function chunkIds(ids: string[], size = BATCH_CHUNK_SIZE): string[][] {
    const out: string[][] = [];
    for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
    return out;
}

export interface LiveDocTree {
    docId: string;
    order: string[];
    orderSet: Set<string>;
    treeInfos: Record<string, BlockTreeInfo>;
    childrenByParent: Map<string, string[]>;
}

/** Physical siblings, unlike indexed parent_id, do not group paragraphs under headings. */
export async function readEditTree(ctx: ToolContext, docId: string): Promise<LiveDocTree> {
    const order = await ctx.callEndpoint<string[]>('block.getDocBlocksOrders', { id: docId });
    const allIds = [docId, ...order];
    const treeInfos: Record<string, BlockTreeInfo> = {};
    for (const chunk of chunkIds(allIds)) {
        const part = await ctx.callEndpoint<Record<string, BlockTreeInfo>>('block.getBlockTreeInfos', {
            ids: chunk
        });
        Object.assign(treeInfos, part);
    }

    // Fail closed if any block in document order was filtered or missing from getBlockTreeInfos
    const missingTreeIds = allIds.filter((id) => !treeInfos[id] || !normalizeBlockType(treeInfos[id]?.type));
    if (missingTreeIds.length > 0) {
        throw new CliError(
            ExitCode.PERMISSION,
            'BLOCK_READ_INCOMPLETE',
            `Live tree metadata was missing or filtered for ${missingTreeIds.length} block(s) (e.g. ${missingTreeIds.slice(0, 4).join(', ')}). Refusing to assume defaults.`,
            'Verify read permissions and document state before retrying.'
        );
    }

    const childrenByParent = new Map<string, string[]>();
    for (const id of order) {
        const parentId = treeInfos[id]!.parentID;
        if (!parentId || !treeInfos[parentId]) {
            throw new CliError(ExitCode.GENERAL, 'BLOCK_READ_INCOMPLETE',
                `No physical parent found for ${id} in document ${docId}. Re-read the document.`);
        }
        const list = childrenByParent.get(parentId) ?? [];
        list.push(id);
        childrenByParent.set(parentId, list);
    }

    return {
        docId,
        order,
        orderSet: new Set(order),
        treeInfos,
        childrenByParent
    };
}

/**
 * Strictly fetch live textmark, optional md, and block attrs for `ids` (excluding `docId` from
 * kramdown reads since document-level edits track structural child order instead).
 * Fails closed if ANY requested ID is missing/filtered — never fabricates `''` or `{}`.
 */
export async function fetchBlockContentsStrict(
    ctx: ToolContext,
    docId: string,
    ids: string[],
    needMd: boolean
): Promise<{
    textmark: Record<string, string>;
    md: Record<string, string>;
    attrs: Record<string, Record<string, string>>;
}> {
    const uniqueIds = [...new Set(ids)];
    const nonDocIds = uniqueIds.filter((id) => id !== docId);
    const textmark: Record<string, string> = {};
    const md: Record<string, string> = {};
    const attrs: Record<string, Record<string, string>> = {};

    for (const chunk of chunkIds(nonDocIds)) {
        const tm = await ctx.callEndpoint<Record<string, string>>('block.getBlockKramdowns', {
            ids: chunk,
            mode: 'textmark'
        });
        Object.assign(textmark, tm);
        if (needMd) {
            const m = await ctx.callEndpoint<Record<string, string>>('block.getBlockKramdowns', {
                ids: chunk,
                mode: 'md'
            });
            Object.assign(md, m);
        }
    }

    for (const chunk of chunkIds(uniqueIds)) {
        const a = await ctx.callEndpoint<Record<string, Record<string, string>>>(
            'attr.batchGetBlockAttrs',
            { ids: chunk }
        );
        Object.assign(attrs, a);
    }

    const missingTm = nonDocIds.filter((id) => typeof textmark[id] !== 'string');
    const missingMd = needMd ? nonDocIds.filter((id) => typeof md[id] !== 'string') : [];
    const missingAttrs = uniqueIds.filter((id) => !attrs[id] || typeof attrs[id] !== 'object');
    if (missingTm.length > 0 || missingMd.length > 0 || missingAttrs.length > 0) {
        const sample = [...new Set([...missingTm, ...missingMd, ...missingAttrs])].slice(0, 5);
        throw new CliError(
            ExitCode.PERMISSION,
            'BLOCK_READ_INCOMPLETE',
            `Live content or attribute read was incomplete/filtered for block(s): ${sample.join(', ')}. Refusing to proceed with fabricated defaults.`,
            'Check read permissions and confirm the target blocks still exist.'
        );
    }

    return { textmark, md, attrs };
}
