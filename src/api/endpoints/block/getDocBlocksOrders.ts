import type { EndpointSchema } from '@/shared/schema.js';

/** Kernel tree traversal contract checked in SiYuan v3.8.0 and v3.9.0. */
export const schema: EndpointSchema<string[]> = {
    endpoint: '/api/block/getDocBlocksOrders',
    summary: 'Get all body block IDs in document order',
    description: 'Returns IDs in tree traversal order, including nested blocks but excluding the document root. Requires a document ID, not a child block ID.',
    payload: {
        type: 'object',
        required: ['id'],
        additionalProperties: false,
        properties: {
            id: {
                type: 'string',
                description: 'Document ID',
                pattern: '^\\d{14}-[0-9a-z]{7}$'
            }
        }
    },    operation: 'read',

    classification: { action: 'read', domain: 'content', cardinality: 'batch' },
    guard: {
        payloadTargets: [{ path: 'id', kind: 'id', access: 'read' }]
    },
    formatStrategy: 'direct'
};
