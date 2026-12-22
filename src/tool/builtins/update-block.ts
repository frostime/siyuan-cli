import type { ToolSchema } from '@/shared/schema.js';
import { escapeSqliteLiteral } from '@/shared/sql.js';

interface BlockUpdate {
    id: string;
    data: string;
}

const PRESERVED_NAMED_ATTRS = new Set(['bookmark', 'name', 'alias', 'memo', 'style']);

export const tool: ToolSchema = {
    id: 'update-block',
    summary: 'Update block content (preserves custom and built-in block attributes)',
    description: 'Restores custom-* and built-in block attributes (bookmark, name, alias, memo, style) after updating Markdown. If restoration fails, the content may already have changed. Updating a document block replaces its entire child tree.',
    tags: ['write'],    operation: 'edit',

    classification: { action: 'write', domain: 'content' },
    input: {
        type: 'object',
        required: ['blocks'],
        additionalProperties: false,
        properties: {
            blocks: {
                type: 'string',
                description:
                    'JSON array of {id, data} pairs (block ID and new Markdown). Use --dry-run to preview target IDs and preserved attributes.'
            }
        }
    },
    cli: {
        guideline: `Check each target with tool get-block-info and a bounded tool get-block-content --showId true.
For broad rewrites, first read: siyuan-cli skill read recipes/edit-content.md`,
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
        const { blocks: blocksJson } = input as { blocks: string };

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
            blocks.push({ id: item.id, data: item.data });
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

        // 2. Check block existence via SQL
        const idList = ids.map((id) => `'${escapeSqliteLiteral(id)}'`).join(',');
        const existingRows = await ctx.callEndpoint<{ id: string }[]>(
            'query.sql',
            { stmt: `SELECT id FROM blocks WHERE id IN (${idList}) LIMIT ${new Set(ids).size}` },
            { bypassPermission: true }
        );
        const existingIds = new Set(existingRows.map((r) => r.id));
        const missingIds = ids.filter((id) => !existingIds.has(id));
        if (missingIds.length > 0) {
            throw new Error(`Block(s) not found: ${missingIds.join(', ')}`);
        }

        // 3. Read existing custom and built-in user attrs
        const attrsResponse = await ctx.callEndpoint<Record<string, Record<string, string>>>(
            'attr.batchGetBlockAttrs',
            { ids },
            { bypassPermission: true }
        );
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
                content: `[dry-run] Would update ${blocks.length} block(s) (${withAttrs} with attrs to preserve).`,
                details: { dryRun: true, blocks: preview }
            };
        }

        // 5. Update blocks
        await ctx.callEndpoint('block.batchUpdateBlock', {
            blocks: blocks.map((b) => ({ id: b.id, data: b.data, dataType: 'markdown' }))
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
        if (k.startsWith('custom-') || PRESERVED_NAMED_ATTRS.has(k)) {
            preserved[k] = v;
            hasAny = true;
        }
    }
    return hasAny ? preserved : null;
}
