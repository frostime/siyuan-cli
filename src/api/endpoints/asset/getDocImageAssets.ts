import type { EndpointSchema } from '@/shared/schema.js';

export const schema: EndpointSchema<string[] | null> = {
    endpoint: '/api/asset/getDocImageAssets',
    summary: 'List image assets referenced by a document',
    description: 'Returns image destinations in document order, including duplicates and remote URLs. Returns null if there are no images.',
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

    classification: {
        action: 'read',
        domain: 'storage',
        cardinality: 'single'
    },
    cli: {
        primary: 'id',
        examples: [
            {
                command:
                    'siyuan-cli api asset.getDocImageAssets 20240922152051-7dpjfpv'
            }
        ]
    },
    guard: {
        payloadTargets: [{ path: 'id', kind: 'id', access: 'read' }]
    },
    formatStrategy: 'direct'
};

/**
 * Response data type for getDocImageAssets
 */
export interface GetDocImageAssetsResponse {
    code: number;
    msg: string;
    data: string[] | null;
}
