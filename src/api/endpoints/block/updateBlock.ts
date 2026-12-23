import type { EndpointSchema } from '@/shared/schema.js';

export const schema: EndpointSchema = {
    endpoint: '/api/block/updateBlock',
    summary: 'Update block content',
    description: 'Updating a block removes its custom-* attributes. Updating a document block replaces its entire child tree.',
    payload: {
        type: 'object',
        required: ['dataType', 'data', 'id'],
        additionalProperties: false,
        properties: {
            dataType: {
                type: 'string',
                enum: ['markdown', 'dom'],
                default: 'markdown',
                description: 'Content type'
            },
            data: { type: 'string', description: 'New content' },
            id: {
                type: 'string',
                description: 'Block ID',
                pattern: '^\\d{14}-[0-9a-z]{7}$'
            }
        }
    },    operation: 'edit',

    classification: {
        action: 'write',
        domain: 'content',
        cardinality: 'single',
    },
    cli: {
        allowSource: { data: ['literal', 'file', 'stdin'] },
        guideline: `For Markdown edits, use siyuan-cli tool update-block to preserve custom attributes.
For document rewrites, first read: siyuan-cli skill read recipes/edit-content.md`
    },
    guard: {
        payloadTargets: [{ path: 'id', kind: 'id', access: 'write' }]
    },
    formatStrategy: 'transaction'
};

/**
 * Update operation
 */
export interface UpdateOperation {
    action: string;
    data: string;
    id: string;
}

/**
 * Update transaction
 */
export interface UpdateTransaction {
    timestamp: number;
    doOperations: UpdateOperation[];
    undoOperations: null;
}

/**
 * Response data type for updateBlock
 */
export interface UpdateBlockResponse {
    code: number;
    msg: string;
    data: UpdateTransaction[];
}
