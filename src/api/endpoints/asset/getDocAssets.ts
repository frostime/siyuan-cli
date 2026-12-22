import type { EndpointSchema } from '@/shared/schema.js';

export const schema: EndpointSchema<string[] | null> = {
    endpoint: '/api/asset/getDocAssets',
    summary: 'List assets referenced by a document',
    description: 'Returns local assets/ paths in document order, including repeated references. Excludes remote URLs. Returns null if none are found.',
    payload: {
        type: 'object',
        required: ['id'],
        additionalProperties: false,
        properties: {
            id: {
                type: 'string',
                description: 'Document ID',
                pattern: '^\\d{14}-[0-9a-z]{7}$'
            },
            retainQueryStr: {
                type: 'boolean',
                default: true,
                description:
                    'Keep the query string on each asset path; `?box=<notebook-id>` identifies encrypted notebooks'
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
                    'siyuan-cli api asset.getDocAssets 20240922152051-7dpjfpv'
            }
        ]
    },
    guard: {
        payloadTargets: [{ path: 'id', kind: 'id', access: 'read' }]
    },
    formatStrategy: 'direct'
};

/**
 * Response data type for getDocAssets
 */
export interface GetDocAssetsResponse {
    code: number;
    msg: string;
    data: string[] | null;
}
