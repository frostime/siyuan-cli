import type { EndpointSchema } from '@/shared/schema.js';

export const schema: EndpointSchema<AssetStat> = {
    endpoint: '/api/asset/statAsset',
    summary: 'Stat a single asset file',
    description: 'Returns file size and timestamps without fetching cloud placeholders. For a placeholder, returns sync metadata with downloaded: false.',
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
                    'siyuan-cli api asset.statAsset assets/image-20240922152051-7dpjfpv.png'
            }
        ]
    },
    guard: {
        payloadTargets: [
            { path: 'path', kind: 'workspace-path', access: 'read' }
        ]
    },
    formatStrategy: 'object'
};

/**
 * Asset file statistics. `created`/`updated` are Unix milliseconds.
 */
export interface AssetStat {
    size: number;
    hSize: string;
    created: number;
    hCreated: string;
    updated: number;
    hUpdated: string;
    /** Only present for cloud-deferred assets that are not downloaded locally. */
    downloaded?: boolean;
}

/**
 * Response data type for statAsset
 */
export interface StatAssetResponse {
    code: number;
    msg: string;
    data: AssetStat;
}
