import { formatRecords, isRecord } from '@/shared/output.js';
import type { EndpointSchema } from '@/shared/schema.js';

export const schema: EndpointSchema<Array<Record<string, unknown>>> = {
    endpoint: '/api/query/sql',
    summary: 'Query SiYuan database via SQL',
    description: 'Permission rules can filter results by notebook or document path. A filtered result is incomplete.',
    payload: {
        type: 'object',
        required: ['stmt'],
        additionalProperties: false,
        properties: {
            stmt: { type: 'string', description: 'SQL query statement' }
        }
    },
    classification: {
        action: 'read',
        domain: 'content',
        cardinality: 'global',
    },
    cli: {
        guideline: `Use SELECT with an explicit LIMIT. Scope text searches by box, root_id or type.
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
        response: {
            itemsAt: '[*]',
            fieldMap: { id: 'id', path: 'path', notebook: 'box' }
        }
    },
    format: ({ responseData }) => {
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
