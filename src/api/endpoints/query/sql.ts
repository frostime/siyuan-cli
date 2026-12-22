import { formatRecords, isRecord } from '@/shared/output.js';
import type { EndpointSchema } from '@/shared/schema.js';

export const schema: EndpointSchema<Array<Record<string, unknown>>> = {
    endpoint: '/api/query/sql',
    summary: 'Query SiYuan database via SQL',
    description: 'Defaults to readonly mode. Non-readonly modes are not recommended: they can modify the index database and cannot be confined to a document by response filtering. They use write permission rules; --dry-run previews without executing them. Permission rules can filter returned content by notebook or document path, making the result incomplete.',
    payload: {
        type: 'object',
        required: ['stmt'],
        additionalProperties: false,
        properties: {
            stmt: { type: 'string', description: 'SQL query statement' },
            mode: {
                type: 'string',
                enum: ['readonly', '', 'multiple'],
                default: 'readonly',
                description: 'readonly: one read-only query. Empty string: native single-statement mode, which permits writes. multiple: native unchecked multi-statement mode. Non-readonly modes are not recommended; prefer dedicated write APIs. To select the empty mode, use --json with "mode":"".'
            }
        }
    },
    operation: 'read',
    globalRead: true,
    prepareRequest: (payload) => {
        const request = payload as { stmt: string; mode?: string };
        const mode = request.mode ?? 'readonly';
        const isReadonly = mode === 'readonly';
        return {
            payload: { ...request, mode },
            action: isReadonly ? 'read' : 'write',
            operation: isReadonly ? 'read' : 'edit',
            sqlWrite: !isReadonly
        };
    },
    classification: {
        action: 'read',
        domain: 'content',
        cardinality: 'global',
    },
    cli: {
        guideline: `Keep the default readonly mode; non-readonly modes are not recommended. Use SELECT with an explicit LIMIT. Scope text searches by box, root_id or type.
For tables, joins and block hierarchy: siyuan-cli skill read siyuan-guide/data-model.md
For text matches with context or backlinks, try tool locate-block or tool search-backlinks.`,
        primary: 'stmt',
        aliases: { stmt: 's' },
        allowSource: {
            stmt: ['literal', 'file', 'stdin']
        },
        examples: [
            { command: 'siyuan-cli api query.sql "SELECT id FROM blocks LIMIT 5"' },
            { command: 'siyuan-cli api query.sql --stmt @file:./query.sql' },
            { command: 'cat query.sql | siyuan-cli api query.sql --stmt @stdin' }
        ]
    },
    guard: {
        filterResponse: async (response, engine, context) => {
            // SiYuan v3.8.0 native SQL modes can return success with data: null.
            if (response === null || response === undefined) return [];
            if (!Array.isArray(response)) return response;
            const { kept, removed, reasons } = await engine.filterItems(
                response,
                (item) => {
                    const row = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
                    return {
                        id: typeof row['id'] === 'string' ? row['id'] : undefined,
                        path: typeof row['path'] === 'string' ? row['path'] : undefined,
                        notebook: typeof row['box'] === 'string' ? row['box'] : undefined
                    };
                },
                context?.caller,
                'read'
            );
            if (removed > 0) {
                const summary = Object.entries(reasons)
                    .map(([r, n]) => `${n}x: ${r}`)
                    .join('; ');
                context?.emitWarning?.({
                    warning: 'CONTENT_FILTERED',
                    removed,
                    reasons: summary
                });
            }
            return kept;
        }
    },
    format: ({ responseData }) => {
        // Write-mode dry-run returns a request plan, not query rows.
        if (!Array.isArray(responseData)) return JSON.stringify(responseData, null, 2);
        const first = responseData.find(isRecord);
        if (!first) return formatRecords(responseData, { label: 'rows' });
        // Use actual columns from the result, preserving order
        const keys = Object.keys(first);
        return formatRecords(responseData, { label: 'rows', keys });
    }
};

/**
 * Response data type for SQL query
 */
export interface SqlQueryResponse {
    code: number;
    msg: string;
    data: Array<Record<string, unknown>>;
}
