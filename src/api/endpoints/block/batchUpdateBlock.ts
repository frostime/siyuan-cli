import type { EndpointSchema } from '@/shared/schema.js';

export const schema: EndpointSchema = {
    endpoint: '/api/block/batchUpdateBlock',
    summary: 'Batch update block content in one transaction',
    description:
        'Updates multiple blocks atomically and removes their custom-* and built-in block attributes unless restored. Updating a document block replaces its entire child tree. Pass lockType=true per item (SiYuan >= 3.8.0) to reject block type changes; empty paragraphs remain exempt.',
    payload: {
        type: 'object',
        required: ['blocks'],
        additionalProperties: false,
        properties: {
            blocks: {
                type: 'array',
                description: 'Block updates to execute atomically',
                items: {
                    type: 'object',
                    required: ['id', 'data', 'dataType'],
                    additionalProperties: false,
                    properties: {
                        id: {
                            type: 'string',
                            description: 'Block ID',
                            pattern: '^\\d{14}-[0-9a-z]{7}$'
                        },
                        data: {
                            type: 'string',
                            description: 'New block content'
                        },
                        dataType: {
                            type: 'string',
                            enum: ['markdown', 'dom'],
                            default: 'markdown',
                            description: 'Content type; use markdown by default'
                        },
                        lockType: {
                            type: 'boolean',
                            description:
                                'Reject block type changes for this item (empty paragraphs are exempt). Supported in SiYuan >= 3.8.0.'
                        }
                    }
                }
            }
        }
    },
    operation: 'edit',

    classification: {
        action: 'write',
        domain: 'content',
        cardinality: 'batch',
    },
    cli: {
        guideline: `For ordinary Markdown batches, use siyuan-cli tool update-block to preserve block attributes and lock block types by default.
Use dataType="dom" with lockType=true for native or rich structures (tabs, mindmaps, rich tables). For document rewrites, first read: siyuan-cli skill read recipes/edit-content.md`,
        examples: [
            {
                command:
                    'siyuan-cli api block.batchUpdateBlock --blocks @file:./blocks.json',
                description:
                    'blocks.json contains an array of {id,data,dataType,lockType?}; use dataType="markdown" by default'
            },
            {
                command:
                    'siyuan-cli api block.batchUpdateBlock --blocks @stdin <<\'EOF\'\n[{"id":"20230315180000-abcdefg","data":"New markdown","dataType":"markdown","lockType":true}]\nEOF'
            }
        ],
        allowSource: { blocks: ['literal', 'file', 'stdin'] }
    },
    guard: {
        payloadTargets: [{ path: 'blocks[*].id', kind: 'id', access: 'write' }]
    },
    formatStrategy: 'transaction'
};

export interface BatchUpdateBlockItem {
    id: string;
    data: string;
    dataType: 'markdown' | 'dom';
    lockType?: boolean;
}

export interface BatchUpdateOperation {
    action: string;
    data: string;
    id: string;
}

export interface BatchUpdateTransaction {
    timestamp: number;
    doOperations: BatchUpdateOperation[];
    undoOperations: BatchUpdateOperation[];
}

export interface BatchUpdateBlockResponse {
    code: number;
    msg: string;
    data: BatchUpdateTransaction[] | null;
}
