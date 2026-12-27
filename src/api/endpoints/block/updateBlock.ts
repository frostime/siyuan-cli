import type { EndpointSchema } from '@/shared/schema.js';

export const schema: EndpointSchema = {
    endpoint: '/api/block/updateBlock',
    summary: 'Update block content',
    description:
        'Updating a block removes its custom-* and built-in block attributes unless restored. Updating a document block replaces its entire child tree. Pass lockType=true (SiYuan >= 3.8.0) to reject block type changes; empty paragraphs remain exempt.',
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
            },
            lockType: {
                type: 'boolean',
                description:
                    'Reject block type changes (empty paragraphs are exempt). Supported in SiYuan >= 3.8.0.'
            }
        }
    },
    operation: 'edit',

    classification: {
        action: 'write',
        domain: 'content',
        cardinality: 'single',
    },
    cli: {
        allowSource: { data: ['literal', 'file', 'stdin'] },
        guideline: `For ordinary Markdown edits, use siyuan-cli tool update-block to preserve block attributes and lock block types by default.
For native or rich structures (tabs, mindmaps, rich tables), inspect with api block.getBlockDOM and pass --dataType dom --lockType true.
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
