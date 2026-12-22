import type { EndpointSchema } from '@/shared/schema.js';

export const schema: EndpointSchema = {
    endpoint: '/api/block/getChildBlocks',
    summary: 'Get child block list',
    payload: {
        type: 'object',
        required: ['id'],
        additionalProperties: false,
        properties: {
            id: {
                type: 'string',
                description: 'Parent block ID',
                pattern: '^\\d{14}-[0-9a-z]{7}$'
            }
        }
    },    operation: 'read',

    classification: {
        action: 'read',
        domain: 'content',
        cardinality: 'batch',
    },
    guard: {
        payloadTargets: [{ path: 'id', kind: 'id', access: 'read' }]
    },
    formatStrategy: 'records'
};

/**
 * Child block info
 */
export interface ChildBlockInfo {
    id: string;
    type: string;
    subType?: string;
}

/**
 * Response data type for getChildBlocks
 */
export interface GetChildBlocksResponse {
    code: number;
    msg: string;
    data: ChildBlockInfo[];
}
