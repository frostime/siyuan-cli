import type { EndpointSchema } from '@/shared/schema.js';
import { filterDocumentError } from '@/api/document-errors.js';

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
            path: { type: 'string', description: 'Target SiYuan path' },
            markdown: { type: 'string', description: 'Markdown content' }
        }
    },    operation: 'add',

    classification: {
        action: 'write',
        domain: 'content',
        cardinality: 'single',
    },
    cli: {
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
