import type { EndpointSchema } from '@/shared/schema.js';

export const schema: EndpointSchema = {
    endpoint: '/api/notebook/createNotebook',
    summary: 'Create a new notebook',
    payload: {
        type: 'object',
        required: ['name'],
        additionalProperties: false,
        properties: {
            name: { type: 'string', description: 'Notebook name' }
        }
    },    operation: 'add',

    classification: {
        action: 'write',
        domain: 'content',
        cardinality: 'single',
    },
    cli: {
        primary: 'name',
        allowSource: { name: ['literal'] }
    },
    formatStrategy: 'object'
};

/**
 * Response data type for createNotebook
 */
export interface CreateNotebookResponse {
    code: number;
    msg: string;
    data: {
        notebook: {
            id: string;
            name: string;
            icon: string;
            sort: number;
            sortMode: number;
            closed: boolean;
            newFlashcardCount: number;
            dueFlashcardCount: number;
            flashcardCount: number;
        };
    };
}
