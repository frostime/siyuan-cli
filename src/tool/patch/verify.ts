/**
 * Live memory-tree post-write verification (never reads stale SQL index).
 *
 * - Reads updated blocks back in their exact `writeMode` (`md` or `textmark`) and verifies
 *   actual delta (including short Chinese / head-of-block edits and tail presence).
 * - Verifies inserts against live physical parent children even when `createdBlockIds` is empty.
 * - Throws a non-zero `CliError('PATCH_VERIFICATION_FAILED')` on verification failure or
 *   read-back error, explicitly warning that writes ALREADY occurred and MUST NOT be replayed.
 */
import type { ToolContext } from '@/shared/schema.js';
import type { BlockTreeInfo } from '@/api/endpoints/block/getBlockTreeInfos.js';
import { CliError, ExitCode } from '@/shared/errors.js';
import { normalizeBlockType, splitTrailingBlockIal } from '@/shared/block-safety.js';
import type {
    PatchVerificationResult,
    ResolvedDeleteOp,
    ResolvedInsertOp,
    ResolvedUpdateOp,
    StoredEditPlan
} from './types.js';

function normalizeBodyForCompare(raw: string): string {
    return splitTrailingBlockIal(raw)
        .body.replace(/\r\n/g, '\n')
        .replace(/\u200b/g, '')
        .trim();
}

function stripInlineMarkup(text: string): string {
    return text
        .replace(/<\/?span\b[^>]*>/gi, '')
        .replace(/\{:[^}\n]*\}/g, '')
        .trim();
}

function nonFenceLines(body: string): string[] {
    return body
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !/^(?:`{3,}|~{3,}|\$\$|:{3,}|\}\}\}|;;;)$/.test(l));
}

function bodyContainsToken(liveBody: string, livePlain: string, token: string): boolean {
    if (!token) return true;
    if (liveBody.includes(token)) return true;
    const plainToken = stripInlineMarkup(token);
    return plainToken.length > 0 && livePlain.includes(plainToken);
}

export async function verifyExecutedPlan(
    ctx: ToolContext,
    plan: StoredEditPlan,
    createdBlockIds: string[]
): Promise<PatchVerificationResult> {
    const updates = plan.actions.filter((a): a is ResolvedUpdateOp => a.kind === 'update');
    const inserts = plan.actions.filter((a): a is ResolvedInsertOp => a.kind === 'insert');
    const deletes = plan.actions.filter((a): a is ResolvedDeleteOp => a.kind === 'delete');
    const issues: Array<{ id: string; code: string; message: string }> = [];

    let treeInfos: Record<string, BlockTreeInfo>;
    const liveMd: Record<string, string> = {};
    const liveTm: Record<string, string> = {};
    let liveAttrs: Record<string, Record<string, string>> = {};
    let docOrder: string[] = [];

    const checkIds = [
        ...new Set([
            ...updates.map((u) => u.targetId),
            ...deletes.map((d) => d.targetId),
            ...inserts.map((ins) => ins.parentId),
            ...createdBlockIds
        ])
    ];

    try {
        if (inserts.length > 0) {
            docOrder = await ctx.callEndpoint<string[]>('block.getDocBlocksOrders', { id: plan.docId });
            const orderIds = [plan.docId, ...docOrder, ...checkIds];
            const uniqueOrderIds = [...new Set(orderIds)];
            treeInfos = {};
            for (let i = 0; i < uniqueOrderIds.length; i += 200) {
                const part = await ctx.callEndpoint<Record<string, BlockTreeInfo>>('block.getBlockTreeInfos', {
                    ids: uniqueOrderIds.slice(i, i + 200)
                });
                Object.assign(treeInfos, part);
            }
        } else if (checkIds.length > 0) {
            treeInfos = await ctx.callEndpoint<Record<string, BlockTreeInfo>>('block.getBlockTreeInfos', {
                ids: checkIds
            });
        } else {
            return { passed: true, checkedBlocks: 0, issues: [] };
        }

        const mdUpdateIds = updates.filter((u) => u.writeMode === 'md').map((u) => u.targetId);
        const tmUpdateIds = updates.filter((u) => u.writeMode === 'textmark').map((u) => u.targetId);

        if (mdUpdateIds.length > 0) {
            Object.assign(
                liveMd,
                await ctx.callEndpoint<Record<string, string>>('block.getBlockKramdowns', {
                    ids: mdUpdateIds,
                    mode: 'md'
                })
            );
        }
        if (tmUpdateIds.length > 0) {
            Object.assign(
                liveTm,
                await ctx.callEndpoint<Record<string, string>>('block.getBlockKramdowns', {
                    ids: tmUpdateIds,
                    mode: 'textmark'
                })
            );
        }
        const allUpdateIds = updates.map((u) => u.targetId);
        if (allUpdateIds.length > 0) {
            liveAttrs = await ctx.callEndpoint<Record<string, Record<string, string>>>(
                'attr.batchGetBlockAttrs',
                { ids: allUpdateIds }
            );
        }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new CliError(
            ExitCode.GENERAL,
            'PATCH_VERIFICATION_FAILED',
            `Post-write verification failed during read-back: ${message}. Writes HAVE ALREADY OCCURRED — do NOT replay this plan.`,
            'Inspect the live document (`tool get-block-content <doc-id> --edit true`) before taking any further action.',
            {
                planId: plan.planId,
                docId: plan.docId,
                writesOccurred: true,
                createdBlockIds,
                readError: message
            }
        );
    }

    // 1. Verify updates in their exact writeMode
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

        const liveMap = u.writeMode === 'textmark' ? liveTm : liveMd;
        if (typeof liveMap[u.targetId] !== 'string') {
            issues.push({
                id: u.targetId,
                code: 'VERIFY_CONTENT_UNREADABLE',
                message: `Live ${u.writeMode} content for updated block ${u.targetId} was missing or filtered during verification.`
            });
        } else {
            const liveNorm = normalizeBodyForCompare(liveMap[u.targetId]!);
            const livePlain = stripInlineMarkup(liveNorm);
            const expectedNorm = normalizeBodyForCompare(u.newData);
            const oldNorm = normalizeBodyForCompare(u.oldBody);

            // Detect no-op writes (including short Chinese / head-of-block edits)
            if (expectedNorm !== oldNorm && liveNorm === oldNorm) {
                issues.push({
                    id: u.targetId,
                    code: 'VERIFY_UPDATE_NO_EFFECT',
                    message: `Live content of block ${u.targetId} remained unchanged after write.`
                });
            }

            // For `@@ text` updates, verify every non-empty replacement string is present
            if (u.preview.replacements) {
                for (const r of u.preview.replacements) {
                    const newTok = r.newText.replace(/\r\n/g, '\n').replace(/\u200b/g, '').trim();
                    if (newTok.length > 0 && !bodyContainsToken(liveNorm, livePlain, newTok)) {
                        issues.push({
                            id: u.targetId,
                            code: 'VERIFY_REPLACEMENT_MISSING',
                            message: `Expected replacement "${newTok.slice(0, 32)}" was not observed in live block ${u.targetId}.`
                        });
                    }
                }
            }

            // Verify both first and last non-fence lines (even 1-character Chinese!) to catch head or tail truncation
            const expectedLines = nonFenceLines(expectedNorm);
            if (expectedLines.length > 0) {
                const firstLine = expectedLines[0]!;
                const lastLine = expectedLines[expectedLines.length - 1]!;
                if (!bodyContainsToken(liveNorm, livePlain, firstLine)) {
                    issues.push({
                        id: u.targetId,
                        code: 'VERIFY_CONTENT_MISMATCH',
                        message: `Leading expected content ("${firstLine.slice(0, 32)}") was not observed in live block ${u.targetId}.`
                    });
                }
                if (lastLine !== firstLine && !bodyContainsToken(liveNorm, livePlain, lastLine)) {
                    issues.push({
                        id: u.targetId,
                        code: 'VERIFY_TRUNCATION_SUSPECTED',
                        message: `Trailing expected content ("${lastLine.slice(-32)}") was not observed in live block ${u.targetId}; possible silent truncation.`
                    });
                }
            }
        }

        const attrs = liveAttrs[u.targetId];
        if (Object.keys(u.preservedAttrs).length > 0) {
            if (!attrs || typeof attrs !== 'object') {
                issues.push({
                    id: u.targetId,
                    code: 'VERIFY_ATTRS_UNREADABLE',
                    message: `Attributes for updated block ${u.targetId} were missing/filtered during verification.`
                });
            } else {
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
            }
        }
    }

    // 2. Verify deletes disappeared from live tree
    for (const d of deletes) {
        if (normalizeBlockType(treeInfos[d.targetId]?.type)) {
            issues.push({
                id: d.targetId,
                code: 'VERIFY_DELETE_STILL_EXISTS',
                message: `Deleted block ${d.targetId} still appears in the live document tree.`
            });
        }
    }

    // 3. Verify inserts (never pass with 0 checks when createdBlockIds is empty!)
    if (inserts.length > 0) {
        const liveChildrenByParent = new Map<string, string[]>();
        for (const id of docOrder) {
            const pId = treeInfos[id]?.parentID;
            if (!pId) continue;
            (liveChildrenByParent.get(pId) ?? liveChildrenByParent.set(pId, []).get(pId)!).push(id);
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

        // Check each target parent gained at least as many new child IDs as insert ops into that parent
        const insertCountByParent = new Map<string, { count: number; preChildren: Set<string> }>();
        for (const ins of inserts) {
            const entry = insertCountByParent.get(ins.parentId) ?? {
                count: 0,
                preChildren: new Set(ins.preInsertParentChildren)
            };
            entry.count++;
            insertCountByParent.set(ins.parentId, entry);
        }
        for (const [parentId, info] of insertCountByParent.entries()) {
            const liveKids = liveChildrenByParent.get(parentId) ?? [];
            const newKids = liveKids.filter((kid) => !info.preChildren.has(kid));
            if (newKids.length < info.count) {
                issues.push({
                    id: parentId,
                    code: 'VERIFY_INSERT_NOT_OBSERVED',
                    message: `Expected at least ${info.count} newly inserted block(s) under parent ${parentId}, but observed ${newKids.length} new child block(s) in live tree.`
                });
            }
        }
    }

    const verification: PatchVerificationResult = {
        passed: issues.length === 0,
        checkedBlocks: checkIds.length,
        issues
    };

    if (!verification.passed) {
        const summary = issues.map((i) => `${i.code} (${i.id}): ${i.message}`).join('; ');
        throw new CliError(
            ExitCode.GENERAL,
            'PATCH_VERIFICATION_FAILED',
            `Post-write verification failed (${issues.length} issue(s)): ${summary}. Writes HAVE ALREADY OCCURRED — do NOT replay this plan.`,
            'Inspect the live document (`tool get-block-content <doc-id> --edit true`) before issuing any new patch.',
            {
                planId: plan.planId,
                docId: plan.docId,
                writesOccurred: true,
                createdBlockIds,
                verification
            }
        );
    }

    return verification;
}
