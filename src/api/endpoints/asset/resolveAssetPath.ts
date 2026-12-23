import type { EndpointSchema } from '@/shared/schema.js';

export const schema: EndpointSchema<string> = {
    endpoint: '/api/asset/resolveAssetPath',
    summary: 'Resolve an asset path to an absolute file path',
    description: 'Resolves global, notebook-local and encrypted assets. Cloud placeholders are downloaded first, which can delay the call.',
    payload: {
        type: 'object',
        required: ['path'],
        additionalProperties: false,
        properties: {
            path: {
                type: 'string',
                description: 'Start with assets/ (no leading slash), e.g. assets/foo.png. Append ?box=<notebook-id> for an encrypted notebook.'
            }
        }
    },    operation: 'read',

    classification: {
        action: 'read',
        domain: 'storage',
        cardinality: 'single'
    },
    cli: {
        primary: 'path',
        examples: [
            {
                command:
                    'siyuan-cli api asset.resolveAssetPath assets/image-20240922152051-7dpjfpv.png'
            }
        ]
    },
    guard: {
        payloadTargets: [
            { path: 'path', kind: 'workspace-path', access: 'read' }
        ]
    },
    formatStrategy: 'direct'
};

/**
 * Response data type for resolveAssetPath
 */
export interface ResolveAssetPathResponse {
    code: number;
    msg: string;
    data: string;
}
