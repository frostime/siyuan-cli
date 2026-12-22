import type { EndpointSchema } from '@/shared/schema.js';

/** Minimal shape of the HTTP client this transport strategy relies on. */
interface SiyuanClientLike {
    download(endpoint: string, payload: unknown): Promise<unknown>;
}

export const schema: EndpointSchema = {
    endpoint: '/api/file/getFile',
    summary: 'Get file under workspace directory',
    description: 'Cloud placeholders are downloaded before reading. Files in encrypted notebooks are not accessible through this endpoint.',
    payload: {
        type: 'object',
        required: ['path'],
        additionalProperties: false,
        properties: {
            path: {
                type: 'string',
                description: 'File path relative to workspace root, e.g. data/assets/foo.png'
            }
        }
    },    operation: 'read',

    classification: {
        action: 'read',
        domain: 'storage',
        cardinality: 'single',
    },
    // Raw file bytes on success (HTTP 200), standard JSON error envelope on
    // failure (HTTP 202). Output routing (temp file / --outFile / stdout)
    // lives in the command layer (download-output).
    transport: ({ client, payload }) =>
        (client as SiyuanClientLike).download('/api/file/getFile', payload),
    cli: {
        guideline: 'For an assets/... path copied from a note, use siyuan-cli tool get-asset --assetPath assets/... directly.',
        primary: 'path',
        examples: [
            {
                command: 'siyuan-cli api file.getFile data/assets/foo-20240922152051-7dpjfpv.png'
            },
            {
                command:
                    'siyuan-cli api file.getFile data/assets/foo-20240922152051-7dpjfpv.png --outFile ./foo.png',
                description: 'Save binary content to a local file (overwrite requires --yes)'
            }
        ]
    },
    guard: {
        payloadTargets: [
            { path: 'path', kind: 'workspace-path', access: 'read' }
        ]
    }
};
