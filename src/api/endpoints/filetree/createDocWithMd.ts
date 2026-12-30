import type { EndpointSchema } from '@/shared/schema.js';
import { filterDocumentError } from '@/api/document-errors.js';
import { CliError, ExitCode } from '@/shared/errors.js';

export const schema: EndpointSchema = {
    endpoint: '/api/filetree/createDocWithMd',
    summary: 'Create Markdown document',
    payload: {
        type: 'object',
        required: ['notebook', 'path', 'markdown'],
        additionalProperties: false,
        properties: {
            notebook: {
                type: 'string',
                description: 'Notebook ID',
                pattern: '^\\d{14}-[0-9a-z]{7}$'
            },
            path: { type: 'string', description: 'Human-readable document path, e.g. /Projects/Notes; not a local filesystem path' },
            markdown: { type: 'string', description: 'Markdown content' }
        }
    },    operation: 'add',

    classification: {
        action: 'write',
        domain: 'content',
        cardinality: 'single',
    },
    prepareRequest: (payload) => {
        const { path } = payload as { path: string };
        // Reject drive, UNC and file-URL paths that the kernel would treat as document titles.
        if (/^(?:[a-z]:|\/[a-z]:[\\/]|\\\\|\/\/|file:\/\/)/i.test(path)) {
            throw new CliError(
                ExitCode.GENERAL,
                'PAYLOAD_INVALID',
                'path must be a SiYuan document path, not a local filesystem path.',
                'Use a path such as /Projects/Notes. In Git Bash/MSYS, set MSYS_NO_PATHCONV=1.'
            );
        }
        return { payload, action: 'write' };
    },
    cli: {
        guideline: 'Use a human-readable document path such as /Projects/Notes. In Git Bash/MSYS, set MSYS_NO_PATHCONV=1 to prevent shell path conversion.',
        allowSource: { markdown: ['literal', 'file', 'stdin'] }
    },
    guard: {
        payloadTargets: [
            { path: 'notebook', kind: 'notebook', access: 'write' },
            { path: 'path', kind: 'path', access: 'write' }
        ]
    },
    filterError: filterDocumentError,
    formatStrategy: 'direct'
};

/**
 * Response data type for createDocWithMd
 */
export interface CreateDocWithMdResponse {
    code: number;
    msg: string;
    data: string;
}
