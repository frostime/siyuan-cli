import type { ToolSchema } from '@/shared/schema.js';
import { escapeSqliteLiteral } from '@/shared/sql.js';

export const tool: ToolSchema = {
    id: 'brute-edit',
    summary:
        'Replace text or overwrite a document, regenerating child block IDs',
    description: 'Rejects rewrites if child blocks have custom attributes, bookmarks, names, aliases, memos, styles or inbound references. Each replacement must match the original text exactly once without overlapping another match.',
    tags: ['write'],    operation: 'edit',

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
                    'JSON array of {search, replace} pairs. Choose either --replacements or --overwrite.'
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
        guideline: `For local edits, prefer siyuan-cli tool update-block to preserve custom attributes.
Before a document rewrite, run --check true. If UNSAFE, use block-level edits instead.
If SAFE, run siyuan-cli tool checkpoint-doc <doc-id> once per high-risk edit group.
Preview with --dry-run and review the changes before applying them.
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

        // STEP 1: Verify document
        const docRows = await ctx.callEndpoint<
            Array<{ id: string; type: string }>
        >('query.sql', {
            stmt: `SELECT id, type FROM blocks WHERE id = '${escapeSqliteLiteral(id)}' LIMIT 1`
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

        // STEP 2: Safety — child attributes lost when their IDs are regenerated.
        const attributeRows = await ctx.callEndpoint<
            Array<{ id: string; name: string; value: string }>
        >('query.sql', {
            stmt: `SELECT a.block_id AS id, a.name, a.value FROM attributes a
                    JOIN blocks b ON a.block_id = b.id
                    WHERE b.root_id = '${escapeSqliteLiteral(id)}' AND b.type != 'd'
                      AND (a.name LIKE 'custom-%' OR a.name IN ('bookmark', 'name', 'alias', 'memo', 'style'))
                    LIMIT 1000`
        });

        const customRows = attributeRows.filter(row => row.name.startsWith('custom-'));
        const namedRows = attributeRows.filter(row => !row.name.startsWith('custom-'));

        // STEP 3: Safety — inbound refs
        const refRows = await ctx.callEndpoint<Array<{ def_block_id: string }>>('query.sql', {
            stmt: `SELECT DISTINCT r.def_block_id FROM refs r
                    WHERE r.def_block_id IN (
                      SELECT id FROM blocks WHERE root_id = '${escapeSqliteLiteral(id)}' AND type != 'd'
                    ) LIMIT 1000`
        });

        // #TODO 检查 Doc 中是否有 Block 被某个数据库(av)引用，不过目前没有高效的方法实现，如果逐个遍历 block 效率低
        // 留待后续

        // STEP 4: Read Markdown; byte lengths are informational, not a safety gate.
        const children = await ctx.callEndpoint<
            Array<{ id: string; type: string; subType?: string; markdown: string }>
        >('block.getChildBlocks', { id });
        const markdown = children.map((c) => c.markdown ?? '').join('\n\n');
        const byteLength = Buffer.byteLength(markdown, 'utf8');
        const overwriteByteLength = overwriteMode ? Buffer.byteLength(overwrite, 'utf8') : undefined;
        const blockingReasons = [
            ...(customRows.length > 0 ? ['custom-attrs'] : []),
            ...(namedRows.length > 0 ? ['child-attrs'] : []),
            ...(refRows.length > 0 ? ['inbound-refs'] : [])
        ];
        const safety = {
            safeForBruteEdit: blockingReasons.length === 0,
            blockingReasons,
            customAttrBlocks: customRows,
            childAttrBlocks: namedRows,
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
                    ? `SAFE: document ${id} can use brute-edit (${byteLength} bytes, ${children.length} child blocks)`
                    : `UNSAFE: document ${id} should not use brute-edit (${blockingReasons.join(', ')})`)
                    + (dryRunGuidance ? `\n\n${dryRunGuidance}` : ''),
                details: safety
            };
        }

        if (blockingReasons.length > 0) {
            const descriptions: string[] = [];
            if (customRows.length > 0) descriptions.push('custom attributes');
            if (namedRows.length > 0) descriptions.push('bookmarks, names, aliases, memos or styles');
            if (refRows.length > 0) descriptions.push('inbound references');
            return errorResult(
                blockingReasons[0]!,
                `SAFETY CHECK FAILED (${blockingReasons.join(', ')}) — child blocks have ${descriptions.join('; ')}`,
                {
                    canApply: false,
                    ...safety,
                    hint: 'Use siyuan-cli tool update-block on individual blocks to preserve block IDs and attributes.'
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

        // STEP 5: Plan and apply replacements using shared logic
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

        // STEP 7: dryRun check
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

        // STEP 8: Write back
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
