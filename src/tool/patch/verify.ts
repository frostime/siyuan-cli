/**
 * Live memory-tree post-write verification (never reads stale SQL index).
 */
import type { ToolContext } from '@/shared/schema.js';
import type { BlockTreeInfo } from '@/api/endpoints/block/getBlockTreeInfos.js';
import { normalizeBlockType, splitTrailingBlockIal } from '@/shared/block-safety.js';
import type {
    PatchVerificationResult,
    ResolvedDeleteOp,
    ResolvedUpdateOp,
    StoredEditPlan
} from './types.js';

export async function verifyExecutedPlan(
    ctx: ToolContext,
    plan: StoredEditPlan,
    createdBlockIds: string[]
): Promise<PatchVerificationResult> {
    const updates = plan.actions.filter((a): a is ResolvedUpdateOp => a.kind === 'update');
    const deletes = plan.actions.filter((a): a is ResolvedDeleteOp => a.kind === 'delete');
    const issues: Array<{ id: string; code: string; message: string }> = [];

    const checkIds = [
        ...new Set([
            ...updates.map((u) => u.targetId),
            ...deletes.map((d) => d.targetId),
            ...createdBlockIds
        ])
    ];

    if (checkIds.length === 0) {
        return { passed: true, checkedBlocks: 0, issues: [] };
    }

    const treeInfos = await ctx.callEndpoint<Record<string, BlockTreeInfo>>('block.getBlockTreeInfos', {
        ids: checkIds
    });

    const updateIds = updates.map((u) => u.targetId);
    const liveTm =
        updateIds.length > 0
            ? await ctx.callEndpoint<Record<string, string>>('block.getBlockKramdowns', {
                  ids: updateIds,
                  mode: 'textmark'
              })
            : {};
    const liveAttrs =
        updateIds.length > 0
            ? await ctx.callEndpoint<Record<string, Record<string, string>>>('attr.batchGetBlockAttrs', {
                  ids: updateIds
              })
            : {};

    for (const u of updates) {
        const info = treeInfos[u.targetId];
        const liveType = normalizeBlockType(info?.type);
        if (!liveType) {
            issues.push({
                id: u.targetId,
                code: 'VERIFY_BLOCK_MISSING',
                message: `Updated block ${u.targetId} was not found in the live document tree after write.`
            });
            continue;
        }
        if (liveType !== u.targetType) {
            issues.push({
                id: u.targetId,
                code: 'VERIFY_TYPE_CHANGED',
                message: `Block ${u.targetId} changed type from "${u.targetType}" to "${liveType}".`
            });
        }

        const attrs = liveAttrs[u.targetId] ?? {};
        const missingAttrs = Object.entries(u.preservedAttrs)
            .filter(([k, v]) => attrs[k] !== v)
            .map(([k]) => k);
        if (missingAttrs.length > 0) {
            issues.push({
                id: u.targetId,
                code: 'VERIFY_ATTRS_MISMATCH',
                message: `Preserved attributes did not match after update on ${u.targetId}: ${missingAttrs.join(', ')}.`
            });
        }

        // Tail check: detect obvious silent multi-block truncation when updating leaf/container blocks
        if (u.expectedTailToken.length >= 4) {
            const liveBody = splitTrailingBlockIal(liveTm[u.targetId] ?? '').body.replace(/\u200b/g, '');
            const strippedPlain = liveBody.replace(/<\/?span\b[^>]*>/gi, '').replace(/\{:[^}\n]*\}/g, '');
            const tokenPlain = u.expectedTailToken
                .replace(/<\/?span\b[^>]*>/gi, '')
                .replace(/\{:[^}\n]*\}/g, '')
                .replace(/[*_`~=#>]/g, '')
                .trim();
            if (tokenPlain.length >= 4 && !liveBody.includes(u.expectedTailToken) && !strippedPlain.includes(tokenPlain)) {
                issues.push({
                    id: u.targetId,
                    code: 'VERIFY_TRUNCATION_SUSPECTED',
                    message: `Tail content ("${tokenPlain.slice(-24)}") was not observed in live block ${u.targetId} after update; inspect the live block.`
                });
            }
        }
    }

    for (const d of deletes) {
        const info = treeInfos[d.targetId];
        if (normalizeBlockType(info?.type)) {
            issues.push({
                id: d.targetId,
                code: 'VERIFY_DELETE_STILL_EXISTS',
                message: `Deleted block ${d.targetId} still appears in the live document tree.`
            });
        }
    }

    for (const cid of createdBlockIds) {
        if (!normalizeBlockType(treeInfos[cid]?.type)) {
            issues.push({
                id: cid,
                code: 'VERIFY_CREATED_MISSING',
                message: `Newly inserted block ${cid} was not readable in the live document tree.`
            });
        }
    }

    return {
        passed: issues.length === 0,
        checkedBlocks: checkIds.length,
        issues
    };
}
