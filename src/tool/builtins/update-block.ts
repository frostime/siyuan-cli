import type { ToolSchema } from '@/shared/schema.js';
import { CliError, ExitCode } from '@/shared/errors.js';
import { escapeSqliteLiteral } from '@/shared/sql.js';
import {
    PRESERVED_BLOCK_NAMED_ATTRS,
    TABLE_UNSAFE_ATTRS,
    TABS_UNSAFE_ATTRS,
    UNSAFE_UPDATE_BLOCK_TYPES,
    parseIalAttrKeys
} from '@/shared/block-safety.js';

interface BlockUpdate {
    id: string;
    data: string;
    lockType?: boolean;
}

interface ExistingBlockRow {
    id: string;
    type?: string;
    ial?: string;
}

export const tool: ToolSchema = {
    id: 'update-block',
    summary: 'Update block content (preserves attributes and locks block types by default)',
    description:
        'Restores custom-* and built-in block attributes (bookmark, name, alias, memo, style, fold, heading-fold) after updating Markdown. Sends lockType=true by default (SiYuan >= 3.8.0; empty paragraphs remain exempt). Rejects document roots, native/opaque structures (tabs, mindmap, av, custom, html, query_embed, media/embed blocks), and rich or layout-attributed tables. If restoration fails, the content may already have changed.',
    tags: ['write'],
    operation: 'edit',

    classification: { action: 'write', domain: 'content' },
    input: {
        type: 'object',
        required: ['blocks'],
        additionalProperties: false,
        properties: {
            blocks: {
                type: 'string',
                description:
                    'JSON array of {id, data, lockType?} objects (block ID, new Markdown, and optional per-item lockType override). Use --dry-run to preview target IDs and preserved attributes.'
            },
            allowTypeChange: {
                type: 'boolean',
                description:
                    'Allow Markdown updates to change block types by setting lockType=false when an item omits lockType. Default: false.',
                default: false
            }
        }
    },
    cli: {
        guideline: `Check each target with tool get-block-info and a bounded tool get-block-content --showId true.
For tabs, mindmaps, rich tables, or other unsupported structures, inspect with api block.getBlockDOM (or api block.getBlockKramdown --mode textmark) and update via api block.updateBlock --dataType dom --lockType true, or edit in SiYuan.
For broad rewrites on clean plain-block documents, first read: siyuan-cli skill read recipes/edit-content.md`,
        allowSource: { blocks: ['literal', 'file', 'stdin'] },
        examples: [
            {
                command:
                    "siyuan-cli tool update-block --blocks @stdin <<'EOF'\n[{\"id\":\"20241016135347-zlrn2cz\",\"data\":\"New content\"}]\nEOF",
                description: 'Update a single block via heredoc'
            },
            {
                command: 'siyuan-cli tool update-block --blocks @file:./updates.json',
                description: 'Batch update from file'
            }
        ]
    },
    run: async (ctx, input) => {
        const { blocks: blocksJson, allowTypeChange } = input as {
            blocks: string;
            allowTypeChange?: boolean;
        };
        const defaultLockType = !(allowTypeChange ?? false);

        // 1. Parse and validate input
        let parsed: unknown;
        try {
            parsed = JSON.parse(blocksJson);
        } catch {
            throw new Error('Invalid JSON in --blocks input.');
        }
        if (!Array.isArray(parsed)) {
            throw new Error('--blocks must be a JSON array.');
        }
        const blocks: BlockUpdate[] = [];
        for (let i = 0; i < parsed.length; i++) {
            const item = parsed[i];
            if (!item || typeof item !== 'object' || typeof item.id !== 'string' || typeof item.data !== 'string') {
                throw new Error(`blocks[${i}]: must have string "id" and "data" fields.`);
            }
            if (item.lockType !== undefined && typeof item.lockType !== 'boolean') {
                throw new Error(`blocks[${i}]: optional "lockType" field must be a boolean.`);
            }
            blocks.push({
                id: item.id,
                data: item.data,
                ...(item.lockType !== undefined ? { lockType: item.lockType } : {})
            });
        }
        if (blocks.length === 0) {
            return { content: 'No blocks to update.', details: { updated: [] }, warnings: ['Empty input array.'] };
        }

        const ids = blocks.map((b) => b.id);

        // 1b. Early permission check — reject before any network calls
        for (const id of ids) {
            await ctx.permission.checkContentRef(
                { kind: 'id', value: id, access: 'read' },
                { tool: 'update-block' },
                'read',
                'read'
            );
            await ctx.permission.checkContentRef(
                { kind: 'id', value: id, access: 'write' },
                { tool: 'update-block' },
                'write',
                'edit'
            );
        }

        // 2. Check block existence, types, and IAL via SQL
        const idList = ids.map((id) => `'${escapeSqliteLiteral(id)}'`).join(',');
        const existingRows = await ctx.callEndpoint<ExistingBlockRow[]>(
            'query.sql',
            { stmt: `SELECT id, type, ial FROM blocks WHERE id IN (${idList}) LIMIT ${new Set(ids).size}` },
            { bypassPermission: true }
        );
        const existingById = new Map(existingRows.map((r) => [r.id, r]));
        const missingIds = ids.filter((id) => !existingById.has(id));
        if (missingIds.length > 0) {
            throw new Error(`Block(s) not found: ${missingIds.join(', ')}`);
        }

        // 2b. Reject document roots and unsafe native/opaque block types before reading/writing
        for (const id of ids) {
            const row = existingById.get(id)!;
            const blockType = row.type ?? '';
            if (blockType === 'd') {
                throw new CliError(
                    ExitCode.GENERAL,
                    'UNSAFE_UPDATE_TARGET',
                    `Refusing to update document root ${id} with update-block: replacing a document block regenerates its entire child tree.`,
                    'Target individual child block IDs instead, or check whether the document qualifies for `siyuan-cli tool brute-edit <doc-id> --check true`.',
                    { id, type: blockType }
                );
            }
            if (blockType && UNSAFE_UPDATE_BLOCK_TYPES.has(blockType)) {
                throw new CliError(
                    ExitCode.GENERAL,
                    'UNSAFE_UPDATE_TARGET',
                    `Refusing to update block ${id} (type="${blockType}") as Markdown: update-block cannot preserve this structure safely.`,
                    'Inspect with `siyuan-cli api block.getBlockDOM --id ' + id + '` and update with `siyuan-cli api block.updateBlock --dataType dom --lockType true`, or edit this block in SiYuan.',
                    { id, type: blockType }
                );
            }
        }

        // 3. Read existing custom and built-in user attrs
        const attrsResponse = await ctx.callEndpoint<Record<string, Record<string, string>>>(
            'attr.batchGetBlockAttrs',
            { ids },
            { bypassPermission: true }
        );

        // 3b. Reject rich/layout-attributed tables and tabs-attributed blocks detected via attrs or blocks.ial
        for (const id of ids) {
            const row = existingById.get(id)!;
            const blockType = row.type ?? '';
            const attrs = attrsResponse[id] ?? {};
            const allKeys = new Set([...Object.keys(attrs), ...parseIalAttrKeys(row.ial)]);

            const tabsAttr = [...allKeys].find((key) => TABS_UNSAFE_ATTRS.has(key));
            if (tabsAttr) {
                throw new CliError(
                    ExitCode.GENERAL,
                    'UNSAFE_UPDATE_TARGET',
                    `Refusing to update block ${id} as Markdown: detected tabs attribute "${tabsAttr}".`,
                    'Inspect with `siyuan-cli api block.getBlockDOM --id ' + id + '` (or `api block.getBlockKramdown --id ' + id + ' --mode textmark`) and update with `api block.updateBlock --dataType dom --lockType true`, or edit in SiYuan.',
                    { id, type: blockType || 'tabs', attribute: tabsAttr }
                );
            }

            const tableUnsafeAttr = [...allKeys].find((key) =>
                key === 'custom-sy-table-rich'
                    ? attrs[key] === '1' || parseIalAttrKeys(row.ial).includes('custom-sy-table-rich')
                    : TABLE_UNSAFE_ATTRS.has(key)
            );
            if (tableUnsafeAttr && (blockType === '' || blockType === 't')) {
                throw new CliError(
                    ExitCode.GENERAL,
                    'UNSAFE_UPDATE_TARGET',
                    `Refusing to update table block ${id} as Markdown: detected "${tableUnsafeAttr}", which Markdown replacement can corrupt or drop.`,
                    'Inspect with `siyuan-cli api block.getBlockDOM --id ' + id + '` and update with `siyuan-cli api block.updateBlock --dataType dom --lockType true`, or edit this table in SiYuan.',
                    { id, type: blockType || 't', attribute: tableUnsafeAttr }
                );
            }
        }

        const savedAttrs = new Map<string, Record<string, string>>();
        for (const [id, attrs] of Object.entries(attrsResponse)) {
            const preserved = extractPreservedAttrs(attrs);
            if (preserved) savedAttrs.set(id, preserved);
        }

        // 4. Dry-run: report what would happen
        if (ctx.args.dryRun) {
            const preview = ids.map((id) => {
                const keys = savedAttrs.get(id) ? Object.keys(savedAttrs.get(id)!) : [];
                const customAttrs = keys.filter((k) => k.startsWith('custom-'));
                const namedAttrs = keys.filter((k) => !k.startsWith('custom-'));
                return {
                    id,
                    exists: true,
                    customAttrs,
                    ...(namedAttrs.length > 0 ? { namedAttrs } : {})
                };
            });
            const withAttrs = preview.filter((p) => p.customAttrs.length > 0 || (p.namedAttrs?.length ?? 0) > 0).length;
            return {
                content: `[dry-run] Would update ${blocks.length} block(s) (${withAttrs} with attrs to preserve, default lockType=${defaultLockType}).`,
                details: { dryRun: true, lockType: defaultLockType, blocks: preview }
            };
        }

        // 5. Update blocks
        await ctx.callEndpoint('block.batchUpdateBlock', {
            blocks: blocks.map((b) => ({
                id: b.id,
                data: b.data,
                dataType: 'markdown',
                lockType: b.lockType ?? defaultLockType
            }))
        });

        // 6. Restore custom and built-in user attrs
        if (savedAttrs.size > 0) {
            const blockAttrs = [...savedAttrs.entries()].map(([id, attrs]) => ({ id, attrs }));
            await ctx.callEndpoint('attr.batchSetBlockAttrs', { blockAttrs }, { bypassPermission: true });
        }

        // 7. Result
        const updated = ids.map((id) => ({
            id,
            attrsPreserved: savedAttrs.get(id) ? Object.keys(savedAttrs.get(id)!).length : 0
        }));
        const withAttrs = updated.filter((u) => u.attrsPreserved > 0).length;

        return {
            content: `Updated ${blocks.length} block(s) (${withAttrs} with attrs preserved).`,
            details: { updated }
        };
    }
};

function extractPreservedAttrs(attrs: Record<string, string>): Record<string, string> | null {
    const preserved: Record<string, string> = {};
    let hasAny = false;
    for (const [k, v] of Object.entries(attrs)) {
        if (k.startsWith('custom-') || PRESERVED_BLOCK_NAMED_ATTRS.has(k)) {
            preserved[k] = v;
            hasAny = true;
        }
    }
    return hasAny ? preserved : null;
}
