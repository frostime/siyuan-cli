import type { EndpointSchema } from '@/shared/schema.js';

export const schema: EndpointSchema = {
    endpoint: '/api/history/createDocHistory',
    summary: 'Request kernel history for a document',
    description: 'A successful response means the kernel accepted the request; it does not verify that the history was saved to disk.',
    payload: {
        type: 'object',
        required: ['id'],
        additionalProperties: false,
        properties: {
            id: {
                type: 'string',
                description: 'Document block ID',
                pattern: '^\\d{14}-[0-9a-z]{7}$'
            }
        }
    },    operation: 'add',

    classification: {
        action: 'write',
        domain: 'content',
        cardinality: 'single'
    },
    minKernelVersion: '3.7.0',
    cli: {
        primary: 'id',
        examples: [
            {
                command:
                    'siyuan-cli api history.createDocHistory 20241016135347-zlrn2cz'
            }
        ]
    },
    guard: {
        payloadTargets: [{ path: 'id', kind: 'id', access: 'write' }]
    },
    format: () => 'Kernel accepted the document history request; disk persistence is not verified.'
};
