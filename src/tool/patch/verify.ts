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
    ExecutedStepRecord,
    PatchVerificationResult,
    ResolvedDeleteOp,
    ResolvedInsertOp,
    ResolvedUpdateOp,
    StoredEditPlan
} from './types.js';
import type { SkippedStepRecord } from './executor.js';

export type VerifyPhase = 'full' | 'pre-delete' | 'post-delete';

export interface VerifyPlanOptions {
    phase?: VerifyPhase;
    completed?: ExecutedStepRecord[];
    skippedDeletes?: SkippedStepRecord[];
}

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

function tokenObservedInLive(opts: {
    liveNorm: string;
    livePlain: string;
    altLiveNorm?: string;
    token: string;
    allowMarkupStrip: boolean;
}): boolean {
    const { liveNorm, livePlain, altLiveNorm, token, allowMarkupStrip } = opts;
    if (!token) return true;
    if (liveNorm.includes(token)) return true;
    if (altLiveNorm && altLiveNorm.includes(token)) return true;
    if (allowMarkupStrip) {
        const plainToken = stripInlineMarkup(token);
        return plainToken.length > 0 && livePlain.includes(plainToken);
    }
    return false;
}

function resolveInsertGapBounds(
    ins: ResolvedInsertOp,
    survivingPre: string[]
): { leftBound: string | null; rightBound: string | null; anchorMissing: boolean } {
    if (ins.verb === 'prepend') {
        return { leftBound: null, rightBound: survivingPre[0] ?? null, anchorMissing: false };
    }
    if (ins.verb === 'append') {
        return {
            leftBound: survivingPre.length > 0 ? survivingPre[survivingPre.length - 1]! : null,
            rightBound: null,
            anchorMissing: false
        };
    }
    const idx = survivingPre.indexOf(ins.targetId);
    if (idx === -1) {
        return { leftBound: null, rightBound: null, anchorMissing: true };
    }
    if (ins.verb === 'before') {
        return {
            leftBound: idx > 0 ? survivingPre[idx - 1]! : null,
            rightBound: ins.targetId,
            anchorMissing: false
        };
    }
    return {
        leftBound: ins.targetId,
        rightBound: idx + 1 < survivingPre.length ? survivingPre[idx + 1]! : null,
        anchorMissing: false
    };
}

export async function verifyExecutedPlan(
    ctx: ToolContext,
    plan: StoredEditPlan,
    createdBlockIds: string[],
    opts: VerifyPlanOptions = {}
): Promise<PatchVerificationResult> {
    const phase: VerifyPhase = opts.phase ?? 'full';
    const updates = plan.actions.filter((a): a is ResolvedUpdateOp => a.kind === 'update');
    const inserts = plan.actions.filter((a): a is ResolvedInsertOp => a.kind === 'insert');
    const deletes = plan.actions.filter((a): a is ResolvedDeleteOp => a.kind === 'delete');
    const issues: Array<{ id: string; code: string; message: string }> = [];
    const warnings: string[] = [];

    // Fast post-delete verification: deletes disappeared AND previously verified update/insert IDs survive.
    if (phase === 'post-delete') {
        let docOrder: string[];
        try {
            docOrder = await ctx.callEndpoint<string[]>('block.getDocBlocksOrders', { id: plan.docId });
            if (!Array.isArray(docOrder)) throw new Error('Document traversal is unavailable.');
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new CliError(
                ExitCode.GENERAL,
                'PATCH_VERIFICATION_FAILED',
                `Post-delete verification failed during read-back: ${message}. Writes HAVE ALREADY OCCURRED — do NOT replay this plan.`,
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
        const docOrderSet = new Set(docOrder);
        for (const d of deletes) {
            if (docOrderSet.has(d.targetId)) {
                issues.push({
                    id: d.targetId,
                    code: 'VERIFY_DELETE_STILL_EXISTS',
                    message: `Deleted block ${d.targetId} still appears in the live document tree.`
                });
            }
        }
        for (const u of updates) {
            if (!docOrderSet.has(u.targetId)) {
                issues.push({
                    id: u.targetId,
                    code: 'VERIFY_BLOCK_MISSING',
                    message: `Updated block ${u.targetId} disappeared from the live document tree after deletes.`
                });
            }
        }
        for (const cid of createdBlockIds) {
            if (!docOrderSet.has(cid)) {
                issues.push({
                    id: cid,
                    code: 'VERIFY_CREATED_MISSING',
                    message: `Previously confirmed inserted block ${cid} disappeared from the live document tree after deletes.`
                });
            }
        }
        const verification: PatchVerificationResult = {
            passed: issues.length === 0,
            checkedBlocks: deletes.length + updates.length + createdBlockIds.length,
            issues
        };
        if (!verification.passed) {
            const summary = issues.map((i) => `${i.code} (${i.id}): ${i.message}`).join('; ');
            throw new CliError(
                ExitCode.GENERAL,
                'PATCH_VERIFICATION_FAILED',
                `Post-delete verification failed (${issues.length} issue(s)): ${summary}. Writes HAVE ALREADY OCCURRED — do NOT replay this plan.`,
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

    const checkDeletes = phase === 'full' && deletes.length > 0;
    const treeInfos: Record<string, BlockTreeInfo> = {};
    const liveMd: Record<string, string> = {};
    const liveTm: Record<string, string> = {};
    let liveAttrs: Record<string, Record<string, string>> = {};
    let docOrder: string[] = [];

    const checkIds = [
        ...new Set([
            ...updates.map((u) => u.targetId),
            ...inserts.map((ins) => ins.parentId),
            ...createdBlockIds
        ])
    ];

    try {
        // SiYuan rejects the entire getBlockTreeInfos request if it names a deleted ID.
        // Check absence against the live document traversal, not a failed lookup.
        if (inserts.length || checkDeletes) {
            docOrder = await ctx.callEndpoint<string[]>('block.getDocBlocksOrders', { id: plan.docId });
            if (!Array.isArray(docOrder)) throw new Error('Document traversal is unavailable.');
        }
        const ids = inserts.length ? [...new Set([...docOrder, ...checkIds])] : checkIds;
        for (let i = 0; i < ids.length; i += 200) {
            const part = await ctx.callEndpoint<Record<string, BlockTreeInfo>>('block.getBlockTreeInfos', {
                ids: ids.slice(i, i + 200)
            });
            Object.assign(treeInfos, part);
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
        const label = phase === 'pre-delete' ? 'Pre-delete verification' : 'Post-write verification';
        throw new CliError(
            ExitCode.GENERAL,
            'PATCH_VERIFICATION_FAILED',
            `${label} failed during read-back: ${message}. Writes HAVE ALREADY OCCURRED — do NOT replay this plan.`,
            'Inspect the live document (`tool get-block-content <doc-id> --edit true`) before taking any further action.',
            {
                planId: plan.planId,
                docId: plan.docId,
                writesOccurred: true,
                ...(phase === 'pre-delete' ? { partial: true, completed: opts.completed ?? [], skipped: opts.skippedDeletes ?? [] } : {}),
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

            // Lazy alternate-mode kernel read-back for non-code/math updates where kernel
            // legitimately re-serialized syntax (e.g., Markdown `**bold**` written into a textmark block
            // reads back as `<span data-type="strong">` in textmark, while `mode=md` preserves `**bold**`).
            let altLiveNorm: string | undefined;
            const getAltLiveNorm = async (): Promise<string | undefined> => {
                if (altLiveNorm !== undefined) return altLiveNorm;
                if (u.targetType === 'c' || u.targetType === 'm') return undefined;
                const altMode = u.writeMode === 'textmark' ? 'md' : 'textmark';
                const altMap = altMode === 'md' ? liveMd : liveTm;
                if (typeof altMap[u.targetId] !== 'string') {
                    try {
                        const fetched = await ctx.callEndpoint<Record<string, string>>('block.getBlockKramdowns', {
                            ids: [u.targetId],
                            mode: altMode
                        });
                        if (typeof fetched?.[u.targetId] === 'string') {
                            altMap[u.targetId] = fetched[u.targetId]!;
                        }
                    } catch {
                        // Best-effort alternate read-back; absence fails conservatively below
                    }
                }
                altLiveNorm = typeof altMap[u.targetId] === 'string' ? normalizeBodyForCompare(altMap[u.targetId]!) : '';
                return altLiveNorm || undefined;
            };

            const isCodeOrMath = u.targetType === 'c' || u.targetType === 'm';
            let usedAltSerialization = false;
            let allReplacementsOk = true;
            const altVerifiedTokens: string[] = [];

            // For `@@ text` updates, verify every non-empty replacement string is literally present
            // in the live block source (or alternate kernel serialization when syntax was re-serialized).
            if (u.preview.replacements) {
                for (const r of u.preview.replacements) {
                    const newTok = r.newText.replace(/\r\n/g, '\n').replace(/\u200b/g, '').trim();
                    if (newTok.length === 0) continue;
                    const primaryMatch = tokenObservedInLive({
                        liveNorm,
                        livePlain,
                        token: newTok,
                        allowMarkupStrip: !isCodeOrMath && stripInlineMarkup(newTok) === newTok
                    });
                    if (!primaryMatch) {
                        const altNorm = await getAltLiveNorm();
                        const altMatch = tokenObservedInLive({
                            liveNorm,
                            livePlain,
                            altLiveNorm: altNorm,
                            token: newTok,
                            allowMarkupStrip: false
                        });
                        if (altMatch) {
                            usedAltSerialization = true;
                            altVerifiedTokens.push(newTok);
                        } else {
                            allReplacementsOk = false;
                            issues.push({
                                id: u.targetId,
                                code: 'VERIFY_REPLACEMENT_MISSING',
                                message: `Expected replacement "${newTok.slice(0, 32)}" was not observed in live block ${u.targetId}.`
                            });
                        }
                    }
                }
            }

            // Verify first and last non-fence lines to catch head or tail truncation.
            // If an @@ text replacement was legitimately re-serialized across md/textmark (creating a
            // hybrid expected line combining new Markdown with untouched TextMark spans), verify every
            // untouched prefix/suffix fragment of that line against live read-back rather than skipping the line.
            const verifyExpectedLine = async (line: string): Promise<boolean> => {
                if (
                    tokenObservedInLive({
                        liveNorm,
                        livePlain,
                        token: line,
                        allowMarkupStrip: !isCodeOrMath
                    })
                ) {
                    return true;
                }
                const altNorm = await getAltLiveNorm();
                if (
                    tokenObservedInLive({
                        liveNorm,
                        livePlain,
                        altLiveNorm: altNorm,
                        token: line,
                        allowMarkupStrip: false
                    })
                ) {
                    return true;
                }
                if (usedAltSerialization && allReplacementsOk && !isCodeOrMath && altVerifiedTokens.length > 0) {
                    let segments = [line];
                    let matchedAny = false;
                    for (const tok of altVerifiedTokens) {
                        const nextSegments: string[] = [];
                        for (const seg of segments) {
                            const idx = seg.indexOf(tok);
                            if (idx === -1) {
                                nextSegments.push(seg);
                            } else {
                                matchedAny = true;
                                nextSegments.push(seg.slice(0, idx), seg.slice(idx + tok.length));
                            }
                        }
                        segments = nextSegments;
                    }
                    if (matchedAny) {
                        const untouched = segments.map((s) => s.trim()).filter((s) => s.length > 0);
                        return untouched.every((frag) =>
                            tokenObservedInLive({
                                liveNorm,
                                livePlain,
                                altLiveNorm: altNorm,
                                token: frag,
                                allowMarkupStrip: true
                            })
                        );
                    }
                }
                return false;
            };

            const expectedLines = nonFenceLines(expectedNorm);
            if (expectedLines.length > 0) {
                const firstLine = expectedLines[0]!;
                const lastLine = expectedLines[expectedLines.length - 1]!;
                if (!(await verifyExpectedLine(firstLine))) {
                    issues.push({
                        id: u.targetId,
                        code: 'VERIFY_CONTENT_MISMATCH',
                        message: `Leading expected content ("${firstLine.slice(0, 32)}") was not observed in live block ${u.targetId}.`
                    });
                }
                if (lastLine !== firstLine && !(await verifyExpectedLine(lastLine))) {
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

    // 2. Verify deletes disappeared from live tree (only when deletes have already executed)
    if (checkDeletes) {
        for (const d of deletes) {
            if (docOrder.includes(d.targetId)) {
                issues.push({
                    id: d.targetId,
                    code: 'VERIFY_DELETE_STILL_EXISTS',
                    message: `Deleted block ${d.targetId} still appears in the live document tree.`
                });
            }
        }
    }

    // 3. Verify inserts: anchor-bounded gaps, per-op direct new IDs, and declared opIndex order
    if (inserts.length > 0) {
        const liveChildrenByParent = new Map<string, string[]>();
        for (const id of docOrder) {
            const pId = treeInfos[id]?.parentID;
            if (!pId) continue;
            const children = liveChildrenByParent.get(pId) ?? [];
            children.push(id);
            liveChildrenByParent.set(pId, children);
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

        // Map per-op createdBlockIds via explicit opIndex on completed steps
        const createdByOpIndex = new Map<number, string[]>();
        const hasCompletedMap = Array.isArray(opts.completed);
        if (opts.completed) {
            for (const step of opts.completed) {
                if (step.opIndex !== undefined && step.createdBlockIds?.length) {
                    createdByOpIndex.set(step.opIndex, step.createdBlockIds);
                }
            }
        }

        const deletedSet = checkDeletes ? new Set(deletes.map((d) => d.targetId)) : new Set<string>();

        // Group inserts by canonical slot (parentId + verb + targetId) in declared opIndex order
        const slotGroups = new Map<string, ResolvedInsertOp[]>();
        for (const ins of inserts) {
            const key = `${ins.parentId}|${ins.verb}|${ins.targetId}`;
            const list = slotGroups.get(key) ?? [];
            list.push(ins);
            slotGroups.set(key, list);
        }

        for (const slotOps of slotGroups.values()) {
            slotOps.sort((a, b) => a.opIndex - b.opIndex);
            const sample = slotOps[0]!;
            const parentId = sample.parentId;
            const preSet = new Set(sample.preInsertParentChildren);
            const survivingPre = sample.preInsertParentChildren.filter((id) => !deletedSet.has(id));
            const liveKids = liveChildrenByParent.get(parentId) ?? [];

            const bounds = resolveInsertGapBounds(sample, survivingPre);
            if (bounds.anchorMissing) {
                issues.push({
                    id: sample.targetId,
                    code: 'VERIFY_INSERT_ANCHOR_MISSING',
                    message: `Insert anchor ${sample.targetId} was missing from surviving parent children.`
                });
                continue;
            }

            const leftPos = bounds.leftBound ? liveKids.indexOf(bounds.leftBound) : -1;
            const rightPos = bounds.rightBound ? liveKids.indexOf(bounds.rightBound) : liveKids.length;
            if (
                (bounds.leftBound !== null && leftPos === -1) ||
                (bounds.rightBound !== null && rightPos === -1) ||
                leftPos >= rightPos
            ) {
                issues.push({
                    id: sample.targetId,
                    code: 'VERIFY_INSERT_ANCHOR_MISSING',
                    message: `Expected insert gap around ${sample.verb} ${sample.targetId} under parent ${parentId} could not be located in live tree.`
                });
                continue;
            }

            const gapKids = liveKids.slice(leftPos + 1, rightPos);
            const newKidsInGap = gapKids.filter((kid) => !preSet.has(kid));
            if (newKidsInGap.length < slotOps.length) {
                issues.push({
                    id: parentId,
                    code: 'VERIFY_INSERT_NOT_OBSERVED',
                    message: `Expected at least ${slotOps.length} newly inserted block(s) at ${sample.verb} ${sample.targetId} under parent ${parentId}, but observed ${newKidsInGap.length} new child block(s) in that gap.`
                });
            }

            // Per-op direct ID placement & declared-order checks when step records are available
            if (hasCompletedMap) {
                let prevMaxPos: number | undefined;
                for (const op of slotOps) {
                    const rawIds = createdByOpIndex.get(op.opIndex) ?? [];
                    const directIds = rawIds.filter((cid) => treeInfos[cid]?.parentID === parentId);
                    if (rawIds.length > 0 && directIds.length === 0) {
                        issues.push({
                            id: op.targetId,
                            code: 'VERIFY_INSERT_WRONG_PARENT',
                            message: `Insert operation #${op.opIndex} (${op.verb} ${op.targetId}) returned block ID(s) (${rawIds.join(', ')}) none of which are direct children of parent ${parentId}.`
                        });
                        continue;
                    }
                    if (directIds.length === 0) {
                        if (phase === 'pre-delete') {
                            issues.push({
                                id: op.targetId,
                                code: 'VERIFY_INSERT_UNVERIFIABLE_BEFORE_DELETE',
                                message: `Insert operation #${op.opIndex} (${op.verb} ${op.targetId}) returned no verifiable block IDs; refusing to proceed with subsequent deletions.`
                            });
                        } else {
                            warnings.push(
                                `Limited insert verification for op #${op.opIndex} (${op.verb} ${op.targetId}): kernel returned no block IDs; verified new block count in target gap only (order not verified).`
                            );
                        }
                        continue;
                    }

                    const positions: number[] = [];
                    for (const cid of directIds) {
                        const pos = liveKids.indexOf(cid);
                        if (pos <= leftPos || pos >= rightPos) {
                            issues.push({
                                id: cid,
                                code: 'VERIFY_INSERT_WRONG_POSITION',
                                message: `Inserted block ${cid} from op #${op.opIndex} (${op.verb} ${op.targetId}) did not land inside the expected gap under parent ${parentId}.`
                            });
                        } else {
                            positions.push(pos);
                        }
                    }

                    if (positions.length > 0) {
                        const minPos = Math.min(...positions);
                        const maxPos = Math.max(...positions);
                        if (prevMaxPos !== undefined && minPos <= prevMaxPos) {
                            issues.push({
                                id: op.targetId,
                                code: 'VERIFY_INSERT_ORDER_MISMATCH',
                                message: `Insert operation #${op.opIndex} (${op.verb} ${op.targetId}) landed out of declared order relative to earlier insert(s) in the same slot.`
                            });
                        }
                        prevMaxPos = maxPos;
                    }
                }
            }
        }
    }

    const verification: PatchVerificationResult = {
        passed: issues.length === 0,
        checkedBlocks: checkIds.length + (checkDeletes ? deletes.length : 0),
        issues,
        ...(warnings.length > 0 ? { warnings } : {})
    };

    if (!verification.passed) {
        const summary = issues.map((i) => `${i.code} (${i.id}): ${i.message}`).join('; ');
        const label = phase === 'pre-delete'
            ? 'Pre-delete verification failed (subsequent deletions skipped)'
            : 'Post-write verification failed';
        throw new CliError(
            ExitCode.GENERAL,
            'PATCH_VERIFICATION_FAILED',
            `${label} (${issues.length} issue(s)): ${summary}. Writes HAVE ALREADY OCCURRED — do NOT replay this plan.`,
            'Inspect the live document (`tool get-block-content <doc-id> --edit true`) before issuing any new patch.',
            {
                planId: plan.planId,
                docId: plan.docId,
                writesOccurred: true,
                ...(phase === 'pre-delete' ? { partial: true, completed: opts.completed ?? [], skipped: opts.skippedDeletes ?? [] } : {}),
                createdBlockIds,
                verification
            }
        );
    }

    return verification;
}
