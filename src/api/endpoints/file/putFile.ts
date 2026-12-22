import type { EndpointSchema } from '@/shared/schema.js';

export const schema: EndpointSchema = {
    endpoint: '/api/file/putFile',
    summary: 'Upload a local file or create a directory in the workspace',
    payload: {
        type: 'object',
        required: ['path'],
        additionalProperties: false,
        properties: {
            path: { type: 'string', pattern: '\\S', description: 'Destination path relative to the workspace root' },
            file: {
                type: 'string',
                pattern: '.+',
                description: 'Local file path, required unless isDir is true. Pass it as a positional argument or as file in the JSON payload.'
            },
            isDir: {
                type: 'boolean',
                description: 'Create a directory instead of uploading a file'
            },
            modTime: {
                type: 'integer',
                description: 'Modification time in milliseconds since the Unix epoch (kernel defaults to the current time)'
            }
        },
        // An omitted isDir also selects the kernel's default file-upload mode.
        if: { properties: { isDir: { enum: [false] } } },
        then: { required: ['file'] }
    },
    multipart: { fileFields: ['file'] },    operation: 'edit',

    classification: {
        action: 'write',
        domain: 'storage',
        concerns: ['filesystem'],
        cardinality: 'single'
    },
    cli: {
        // --file loads a JSON payload; the source file is positional instead.
        primary: 'file',
        skipFields: ['file'],
        examples: [
            { command: 'siyuan-cli api file.putFile ./notes.md --path data/assets/notes.md' },
            { command: 'siyuan-cli api file.putFile --path data/assets/new-folder --isDir true' }
        ]
    },
    guard: {
        payloadTargets: [
            { path: 'path', kind: 'workspace-path', access: 'write' }
        ]
    },
    formatStrategy: 'transaction'
};

/**
 * Response data type for putFile
 */
export interface PutFileResponse {
    code: number;
    msg: string;
    data: null;
}
