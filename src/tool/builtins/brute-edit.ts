import type { ToolSchema } from '@/shared/schema.js';
import { escapeSqliteLiteral } from '@/shared/sql.js';
import {
    SAFE_BRUTE_EDIT_BLOCK_TYPES,
    getNonSystemIalKeys,
    parseIalAttrKeys
} from '@/shared/block-safety.js';

export const tool: ToolSchema = {
    id: 'brute-edit',
    summary:
        'Replace text or overwrite a clean plain-block document, regenerating child block IDs',
    description:
        'Only permits documents whose child blocks use the plain-block whitelist (p, h, l, i, b, c, m, tb) with no non-system block IAL attributes, indexed block/span attributes, span IALs, or inbound references. Rejects tables, tabs, mindmaps, callouts, superblocks, databases, custom blocks, HTML, and embeds. Supports whole-document --overwrite and cross-block --replacements; each replacement must match the original text once without overlapping another match. SQL checks can lag briefly after recent edits and do not detect external siyuan://blocks/ links.',
    tags: ['write'],
    operation: 'edit',

    classification: { action: 'write', domain: 'content', severity: 'high' },
    guard: {
        payloadTargets: [
            { path: 'id', kind: 'id', access: 'read' },
            { path: 'id', kind: 'id', access: 'write' }
        ]
    },
    input: {
        type: 'object',
        required: ['id'],
        additionalProperties: false,
        properties: {
            id: {
                type: 'string',
                description: 'Document ID to edit',
                pattern: '^\\d{14}-[0-9a-z]{7}$'
            },
            replacements: {
                type: 'string',
                description:
                    'JSON array of {search, replace} pairs (supports cross-block matches on SAFE documents). Choose either --replacements or --overwrite.'
            },
            overwrite: {
                type: 'string',
                description:
                    'New Markdown for the entire document body.'
            },
            check: {
                type: 'boolean',
                description: 'Only check whether the document is safe for brute-edit. Cannot be combined with --replacements or --overwrite.',
                default: false
            }
        }
    },
    cli: {
        guideline: `For routine or local edits to existing documents, prefer siyuan-cli tool patch (preserves block IDs, attributes, and complex structures).
Use brute-edit --overwrite only when intentionally rewriting a clean plain-block draft end-to-end (regenerates all child block IDs).
Before a document rewrite, run --check true. If UNSAFE, use tool patch instead.
If SAFE, run siyuan-cli tool checkpoint-doc <doc-id> once per high-risk edit group, then preview with --dry-run.
Full workflow: siyuan-cli skill read recipes/edit-content.md`,
        primary: 'id',
        allowSource: {
            replacements: ['literal', 'file', 'stdin'],
            overwrite: ['literal', 'file', 'stdin']
        },
        examples: [
            {
                command: 'siyuan-cli tool brute-edit 20241016135347-zlrn2cz --check true',
                description: 'Run the previews below only if this check reports SAFE.'
            },
            {
                command:
                    'siyuan-cli tool brute-edit 20241016135347-zlrn2cz --replacements \'[{"search":"old","replace":"new"}]\' --dry-run'
            },
            {
                command: 'siyuan-cli tool brute-edit 20241016135347-zlrn2cz --replacements @file:./replacements.json --dry-run'
            },
            {
                command: 'cat replacements.json | siyuan-cli tool brute-edit 20241016135347-zlrn2cz --replacements @stdin --dry-run'
            },
            {
                command: 'siyuan-cli tool brute-edit 20241016135347-zlrn2cz --overwrite @file:/tmp/doc.md --dry-run'
            },
            {
                command: 'cat /tmp/doc.md | siyuan-cli tool brute-edit 20241016135347-zlrn2cz --overwrite @stdin --dry-run'
            }
        ]
    },

    async run(ctx, input) {
        const { id, replacements, overwrite, check } = input as { id: string; replacements?: string; overwrite?: string; check?: boolean };
        const dryRun = ctx.args.dryRun;
        const checkOnly = check ?? false;
        const overwriteMode = overwrite !== undefined;
        const replaceMode = replacements !== undefined;

        if (overwriteMode && replaceMode) {
            throw new Error('--overwrite and --replacements are mutually exclusive.');
        }

        if (checkOnly && (overwriteMode || replaceMode)) {
            throw new Error(
                '--check true cannot be combined with --replacements or --overwrite. Run the check alone first. See siyuan-cli tool brute-edit --help for the rewrite workflow.'
            );
        }

        let mode: 'audit' | 'replace' | 'overwrite';
        let dryRunGuidance: string | undefined;

        if (overwriteMode) {
            mode = 'overwrite';
        } else if (replaceMode) {
            mode = 'replace';
        } else if (checkOnly) {
            mode = 'audit';
        } else if (dryRun) {
            mode = 'audit';
            dryRunGuidance = 'Hint: For the rewrite workflow, see siyuan-cli tool brute-edit --help.';
        } else {
            throw new Error('replacements is required unless --check true or --overwrite is used.');
        }

        let pairs: Array<{ search: string; replace: string }> = [];
        if (mode === 'replace') {
            try {
                pairs = JSON.parse(replacements!);
                if (!Array.isArray(pairs) || pairs.length === 0) {
                    throw new Error('replacements must be a non-empty JSON array.');
                }
                for (const p of pairs) {
                    if (typeof p.search !== 'string' || typeof p.replace !== 'string') {
                        throw new Error('Each replacement must have string "search" and "replace".');
                    }
                }
            } catch (e: unknown) {
                if (e instanceof SyntaxError) {
                    throw new Error(`Invalid replacements JSON: ${(e as Error).message}`);
                }
                throw e;
            }
        }

        const escapedId = escapeSqliteLiteral(id);

        // STEP 1: Verify document
        const docRows = await ctx.callEndpoint<
            Array<{ id: string; type: string }>
        >('query.sql', {
            stmt: `SELECT id, type FROM blocks WHERE id = '${escapedId}' LIMIT 1`
        });
        if (docRows.length === 0) {
            return errorResult('not-found', `Document not found: ${id}`, {
                hint: 'Check the document ID.'
            });
        }
        if (docRows[0]!.type !== 'd') {
            return errorResult(
                'not-document',
                `${id} is type='${docRows[0]!.type}', not a document`,
                { hint: 'brute-edit only works on documents (type=d).' }
            );
        }

        // STEP 2: Safety — child block type whitelist + full blocks.ial inspection.
        // SQL `attributes` omits keys such as `caption`, `colgroup`, and `tabs-*`,
        // so inspecting `blocks.ial` directly closes that blind spot.
        // Fetch cap+1 rows and fail closed if truncated so tail blocks are never missed.
        const CHILD_BLOCKS_CAP = 10000;
        const SECONDARY_CAP = 1000;
        const truncatedChecks: string[] = [];

        const rawChildBlockRows = await ctx.callEndpoint<
            Array<{ id: string; type: string; subtype?: string; ial?: string }>
        >('query.sql', {
            stmt: `SELECT id, type, subtype, ial FROM blocks
                    WHERE root_id = '${escapedId}' AND type != 'd'
                    LIMIT ${CHILD_BLOCKS_CAP + 1}`
        });
        if (rawChildBlockRows.length > CHILD_BLOCKS_CAP) {
            truncatedChecks.push('blocks');
        }
        const childBlockRows = rawChildBlockRows.slice(0, CHILD_BLOCKS_CAP);

        const unsupportedTypeMap = new Map<string, { id: string; type: string; subtype?: string }>();
        const blockIalBlocks: Array<{ id: string; type: string; keys: string[] }> = [];
        for (const row of childBlockRows) {
            if (!SAFE_BRUTE_EDIT_BLOCK_TYPES.has(row.type)) {
                unsupportedTypeMap.set(row.id, {
                    id: row.id,
                    type: row.type,
                    ...(row.subtype ? { subtype: row.subtype } : {})
                });
            }
            const nonSystemKeys = getNonSystemIalKeys(row.ial);
            if (nonSystemKeys.length > 0) {
                blockIalBlocks.push({ id: row.id, type: row.type, keys: nonSystemKeys });
            }
        }

        // STEP 3: Safety — all indexed block & span attributes (including custom-avs,
        // custom-riff-decks, fold, heading-fold, style, and type='s' span attributes).
        const rawAttributeRows = await ctx.callEndpoint<
            Array<{ id: string; name: string; value: string; type?: string }>
        >('query.sql', {
            stmt: `SELECT a.block_id AS id, a.name, a.value, a.type FROM attributes a
                    JOIN blocks b ON a.block_id = b.id
                    WHERE b.root_id = '${escapedId}' AND b.type != 'd'
                    LIMIT ${SECONDARY_CAP + 1}`
        });
        if (rawAttributeRows.length > SECONDARY_CAP) {
            truncatedChecks.push('attributes');
        }
        const attributeRows = rawAttributeRows.slice(0, SECONDARY_CAP);

        const customRows = attributeRows.filter((row) => row.name.startsWith('custom-'));
        const namedRows = attributeRows.filter((row) => !row.name.startsWith('custom-'));
        const indexedAttrKeysByBlock = new Map<string, Set<string>>();
        for (const row of attributeRows) {
            if (!indexedAttrKeysByBlock.has(row.id)) indexedAttrKeysByBlock.set(row.id, new Set());
            indexedAttrKeysByBlock.get(row.id)!.add(row.name);
        }
        const unindexedBlockIalBlocks = blockIalBlocks
            .map((entry) => {
                const seen = indexedAttrKeysByBlock.get(entry.id);
                const extraKeys = seen ? entry.keys.filter((k) => !seen.has(k)) : entry.keys;
                return { ...entry, keys: extraKeys };
            })
            .filter((entry) => entry.keys.length > 0);

        // STEP 4: Safety — span-level IALs and Markdown-lossy inline spans (inline-memo, styled text)
        // not covered by `blocks.ial` or `attributes` (e.g. inline-memo without IAL degrades to <sup> on MD write).
        const rawSpanRows = await ctx.callEndpoint<
            Array<{ id: string; block_id: string; type?: string; ial?: string }>
        >('query.sql', {
            stmt: `SELECT id, block_id, type, ial FROM spans
                    WHERE root_id = '${escapedId}'
                      AND (ial != '' OR (' ' || type || ' ') LIKE '% inline-memo %' OR (' ' || type || ' ') LIKE '% text %')
                    LIMIT ${SECONDARY_CAP + 1}`
        });
        if (rawSpanRows.length > SECONDARY_CAP) {
            truncatedChecks.push('spans');
        }
        const spanRows = rawSpanRows.slice(0, SECONDARY_CAP);
        const spanAttrRows = spanRows
            .map((row) => {
                const keys = parseIalAttrKeys(row.ial);
                const paddedType = ` ${row.type ?? ''} `;
                const lossyTypes: string[] = [];
                if (paddedType.includes(' inline-memo ')) lossyTypes.push('inline-memo');
                if (paddedType.includes(' text ')) lossyTypes.push('text');
                return {
                    id: row.id,
                    blockId: row.block_id,
                    type: row.type ?? '',
                    keys,
                    ...(lossyTypes.length > 0 ? { lossyTypes } : {})
                };
            })
            .filter((row) => row.keys.length > 0 || (row.lossyTypes?.length ?? 0) > 0);

        // STEP 5: Safety — inbound refs (includes block refs and AV rich-text block refs)
        const rawRefRows = await ctx.callEndpoint<Array<{ def_block_id: string }>>('query.sql', {
            stmt: `SELECT DISTINCT r.def_block_id FROM refs r
                    WHERE r.def_block_id IN (
                      SELECT id FROM blocks WHERE root_id = '${escapedId}' AND type != 'd'
                    ) LIMIT ${SECONDARY_CAP + 1}`
        });
        if (rawRefRows.length > SECONDARY_CAP) {
            truncatedChecks.push('refs');
        }
        const refRows = rawRefRows.slice(0, SECONDARY_CAP);

        // STEP 6: Read live Markdown children and cross-check top-level types against the whitelist
        // so recently added unsafe blocks are caught even if SQL indexing has not caught up yet.
        const children = await ctx.callEndpoint<
            Array<{ id: string; type: string; subType?: string; markdown: string }>
        >('block.getChildBlocks', { id });
        for (const child of children) {
            if (!SAFE_BRUTE_EDIT_BLOCK_TYPES.has(child.type) && !unsupportedTypeMap.has(child.id)) {
                unsupportedTypeMap.set(child.id, {
                    id: child.id,
                    type: child.type,
                    ...(child.subType ? { subtype: child.subType } : {})
                });
            }
        }

        const unsupportedTypeBlocks = [...unsupportedTypeMap.values()];
        const markdown = children.map((c) => c.markdown ?? '').join('\n\n');
        const byteLength = Buffer.byteLength(markdown, 'utf8');
        const overwriteByteLength = overwriteMode ? Buffer.byteLength(overwrite, 'utf8') : undefined;
        const blockingReasons = [
            ...(truncatedChecks.length > 0 ? ['safety-check-truncated'] : []),
            ...(unsupportedTypeBlocks.length > 0 ? ['unsupported-block-types'] : []),
            ...(customRows.length > 0 ? ['custom-attrs'] : []),
            ...(namedRows.length > 0 ? ['child-attrs'] : []),
            ...(unindexedBlockIalBlocks.length > 0 ? ['block-ial-attrs'] : []),
            ...(spanAttrRows.length > 0 ? ['span-attrs'] : []),
            ...(refRows.length > 0 ? ['inbound-refs'] : [])
        ];
        const safety = {
            safeForBruteEdit: blockingReasons.length === 0,
            blockingReasons,
            ...(truncatedChecks.length > 0 ? { truncatedChecks } : {}),
            unsupportedTypeBlocks,
            customAttrBlocks: customRows,
            childAttrBlocks: namedRows,
            blockIalBlocks,
            spanAttrBlocks: spanAttrRows,
            inboundRefBlocks: refRows,
            doc: {
                id,
                childBlockCount: children.length,
                byteLength,
                ...(overwriteByteLength !== undefined ? { newByteLength: overwriteByteLength } : {})
            }
        };

        if (mode === 'audit') {
            return {
                content: (safety.safeForBruteEdit
                    ? `SAFE: document ${id} can use brute-edit (${byteLength} bytes, ${children.length} child blocks; plain-block whitelist passed)`
                    : `UNSAFE: document ${id} should not use brute-edit (${blockingReasons.join(', ')})`)
                    + (dryRunGuidance ? `\n\n${dryRunGuidance}` : ''),
                details: safety
            };
        }

        if (blockingReasons.length > 0) {
            const descriptions: string[] = [];
            if (truncatedChecks.length > 0) {
                descriptions.push(`truncated safety queries (${truncatedChecks.join(', ')})`);
            }
            if (unsupportedTypeBlocks.length > 0) {
                const types = [...new Set(unsupportedTypeBlocks.map((b) => b.type))].join(', ');
                descriptions.push(`non-whitelist block types (${types})`);
            }
            if (customRows.length > 0) descriptions.push('custom attributes (including AV/flashcard bindings)');
            if (namedRows.length > 0) descriptions.push('bookmarks, names, aliases, memos, folds or styles');
            if (unindexedBlockIalBlocks.length > 0) descriptions.push('additional block IAL attributes');
            if (spanAttrRows.length > 0) descriptions.push('inline span IAL attributes or lossy inline spans (e.g. inline-memo)');
            if (refRows.length > 0) descriptions.push('inbound references');
            return errorResult(
                blockingReasons[0]!,
                `SAFETY CHECK FAILED (${blockingReasons.join(', ')}) — child blocks have ${descriptions.join('; ')}`,
                {
                    canApply: false,
                    ...safety,
                    hint: 'Use siyuan-cli tool patch for local edits on documents with attributes, refs, or special blocks, or edit unsupported structures directly in SiYuan.'
                }
            );
        }
        if (mode === 'overwrite') {
            const overwriteContent = overwrite!;
            const newByteLength = Buffer.byteLength(overwriteContent, 'utf8');
            const unchanged = overwriteContent === markdown;
            if (dryRun) {
                return {
                    content: unchanged
                        ? `DRY RUN: overwrite would make no changes to document ${id} (${byteLength} bytes)`
                        : `DRY RUN: document ${id} would be overwritten (${byteLength} → ${newByteLength} bytes)`,
                    details: {
                        canApply: true,
                        ...safety,
                        mode: 'overwrite',
                        oldByteLength: byteLength,
                        newByteLength,
                        byteDelta: newByteLength - byteLength,
                        unchanged,
                        dryRun: true
                    }
                };
            }
            if (!unchanged) {
                await ctx.callEndpoint('block.updateBlock', {
                    id,
                    data: overwriteContent,
                    dataType: 'markdown'
                });
            }
            return {
                content: unchanged
                    ? `No changes for document ${id}: overwrite content is identical (${byteLength} bytes)`
                    : `Overwrote document ${id}: ${byteLength} → ${newByteLength} bytes`,
                details: {
                    canApply: true,
                    docId: id,
                    mode: 'overwrite',
                    oldByteLength: byteLength,
                    newByteLength,
                    byteDelta: newByteLength - byteLength,
                    unchanged
                }
            };
        }

        // STEP 7: Plan and apply replacements using shared logic
        const planResult = planAndApply(markdown, pairs);
        if ('error' in planResult) {
            const d = planResult.details as Record<string, unknown>;
            const contentMsg =
                planResult.error === 'search-not-found' ? 'PRE-CHECK FAILED: Search string not found' :
                planResult.error === 'search-ambiguous' ? `PRE-CHECK FAILED: Search string matches ${d['matchCount']} times` :
                planResult.error === 'overlapping-replacements' ? 'PRE-CHECK FAILED: Replacement ranges overlap in original document' :
                `PRE-CHECK FAILED: ${planResult.error}`;
            return errorResult(planResult.error, contentMsg, {
                canApply: false,
                ...safety,
                reason: planResult.error,
                ...planResult.details
            });
        }
        const { result, planned } = planResult;

        const plannedWithContext = planned.map((item) => ({
            search: item.search,
            replace: item.replace,
            start: item.start,
            end: item.end,
            beforeContext: markdown.slice(Math.max(0, item.start - 80), item.start),
            afterContext: markdown.slice(item.end, Math.min(markdown.length, item.end + 80))
        }));

        const newByteLength = Buffer.byteLength(result, 'utf8');

        // STEP 8: dryRun check
        if (dryRun) {
            return {
                content: `DRY RUN: ${planned.length} replacements would be applied to document ${id} (${byteLength} bytes)`,
                details: {
                    canApply: true,
                    ...safety,
                    replacements: plannedWithContext,
                    replacementCount: planned.length,
                    oldByteLength: byteLength,
                    newByteLength,
                    byteDelta: newByteLength - byteLength,
                    dryRun: true
                }
            };
        }

        // STEP 9: Write back
        await ctx.callEndpoint('block.updateBlock', {
            id,
            data: result,
            dataType: 'markdown'
        });

        return {
            content: `Replaced in document ${id}: ${planned.length} replacements, ${newByteLength} bytes`,
            details: {
                canApply: true,
                docId: id,
                replacementCount: planned.length,
                byteLength: newByteLength
            }
        };
    }
};

function errorResult(reason: string, content: string, details: Record<string, unknown>) {
    return { content, details: { reason, ...details } };
}

export interface PlannedReplacement {
    search: string;
    replace: string;
    start: number;
    end: number;
}

/**
 * Plan search→replace pairs against the original markdown (no sequential drift),
 * then apply end-to-start.
 */
export function planAndApply(
    markdown: string,
    pairs: Array<{ search: string; replace: string }>
): { result: string; planned: PlannedReplacement[] } | { error: string; details: Record<string, unknown> } {
    const planned: PlannedReplacement[] = [];

    for (const { search, replace } of pairs) {
        const first = markdown.indexOf(search);
        if (first === -1) {
            return { error: 'search-not-found', details: { search, hint: 'Check spelling or use a broader search.' } };
        }
        const second = markdown.indexOf(search, first + 1);
        if (second !== -1) {
            let count = 1;
            let pos = second;
            while (pos !== -1) {
                count++;
                pos = markdown.indexOf(search, pos + 1);
            }
            return {
                error: 'search-ambiguous',
                details: { search, matchCount: count, hint: 'Use a more specific search string.' }
            };
        }
        planned.push({ search, replace, start: first, end: first + search.length });
    }

    // Check overlapping ranges
    const sorted = [...planned].sort((a, b) => a.start - b.start);
    for (let i = 1; i < sorted.length; i++) {
        if (sorted[i]!.start < sorted[i - 1]!.end) {
            return {
                error: 'overlapping-replacements',
                details: {
                    conflicts: [
                        { search: sorted[i - 1]!.search, range: [sorted[i - 1]!.start, sorted[i - 1]!.end] },
                        { search: sorted[i]!.search, range: [sorted[i]!.start, sorted[i]!.end] }
                    ],
                    hint: 'Split the edit into separate calls or make the search strings non-overlapping.'
                }
            };
        }
    }

    // Apply from end to start
    let result = markdown;
    const sortedDesc = [...planned].sort((a, b) => b.start - a.start);
    for (const { replace, start, end } of sortedDesc) {
        result = result.slice(0, start) + replace + result.slice(end);
    }

    return { result, planned };
}
