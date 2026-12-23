import type { ToolContext } from './schema.js';
import { escapeSqliteLiteral } from './sql.js';

interface Anchor {
    id: string;
    parent_id: string;
    root_id: string;
}

/**
 * Preserve the SQL hierarchy (including heading sections), but order its members
 * by the kernel's document tree. Index rowids change when blocks are reindexed.
 */
export async function getOrderedSiblingIds(ctx: ToolContext, anchor: Anchor): Promise<string[]> {
    const parentId = anchor.parent_id || anchor.root_id;
    const rows = await ctx.callEndpoint<{ id: string }[]>('query.sql', {
        stmt: `SELECT id FROM blocks
            WHERE parent_id = '${escapeSqliteLiteral(parentId)}'
              AND root_id = '${escapeSqliteLiteral(anchor.root_id)}'
            LIMIT -1`
    });
    const order = await ctx.callEndpoint<string[]>('block.getDocBlocksOrders', { id: anchor.root_id });
    const candidates = new Set(rows.map(row => row.id));
    const siblings = order.filter(id => candidates.has(id));
    // Preserve document anchors as the start of their indexed child group.
    // The kernel body-order list itself excludes the document root.
    if (anchor.id === anchor.root_id) siblings.unshift(anchor.id);
    if (!siblings.includes(anchor.id)) {
        throw new Error(`Block ${anchor.id} is absent from the document's ordered sibling group. Re-read the block before continuing.`);
    }
    return siblings;
}
