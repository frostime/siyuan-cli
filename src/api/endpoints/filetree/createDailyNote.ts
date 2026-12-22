import type { EndpointSchema } from '@/shared/schema.js';
import { filterDocumentError } from '@/api/document-errors.js';

export const schema: EndpointSchema = {
    endpoint: '/api/filetree/createDailyNote',
    summary: 'Create or get a daily note for a notebook',
    description: 'Omit date to use the kernel local today and template-path reuse. An explicit date (SiYuan >=3.8.7) reuses a matching daily-note date attribute, including moved or renamed documents. Existing notes are returned without reapplying the template. selection (>=3.8.10) retries a path ambiguity using the returned revision and candidate IDs.',
    payload: {
        type: 'object',
        required: ['notebook'],
        additionalProperties: false,
        properties: {
            notebook: {
                type: 'string',
                description: 'Notebook ID',
                pattern: '^\\d{14}-[0-9a-z]{7}$'
            },
            app: { type: 'string', description: 'Optional app id' },
            date: { type: 'string', format: 'date', description: 'Calendar date YYYY-MM-DD (requires SiYuan >=3.8.7). Omit for kernel local today.' },
            selection: {
                type: 'object',
                description: 'Retry a path ambiguity using confirmed candidate IDs and revisions (requires SiYuan >=3.8.10). See EXAMPLES for the object format.',
                required: ['time', 'targetRevision', 'ancestorChoices'],
                additionalProperties: false,
                properties: {
                    time: { type: 'string' },
                    targetRevision: { type: 'string' },
                    ancestorChoices: { type: 'array', items: {
                        type: 'object', required: ['index', 'id', 'revision'], additionalProperties: false,
                        properties: { index: { type: 'integer' }, id: { type: 'string', pattern: '^\\d{14}-[0-9a-z]{7}$' }, revision: { type: 'string' } }
                    } }
                }
            }
        }
    },
    requiredKernelVersion: payload => {
        const request = payload as { date?: string; selection?: unknown };
        return request.selection !== undefined ? '3.8.10' : request.date !== undefined ? '3.8.7' : undefined;
    },
    filterError: filterDocumentError,
    cli: {
        guideline: `If the error returns details.data.ambiguity, confirm the intended candidate before retrying with --selection. Keep the original notebook and date.
Copy time and targetRevision from the ambiguity. Each ancestorChoices entry uses its index and the chosen candidate's id and revision; retain prior choices if another ambiguity is returned.`,
        examples: [
            {
                command: 'siyuan-cli api filetree.createDailyNote --notebook <notebook-id> --date 2026-02-03'
            },
            {
                command: 'siyuan-cli api filetree.createDailyNote --notebook <notebook-id> --date 2026-02-03 --selection \'{"time":"<ambiguity.time>","targetRevision":"<ambiguity.targetRevision>","ancestorChoices":[{"index":0,"id":"<candidate.id>","revision":"<candidate.revision>"}]}\'',
                description: 'Replace index=0 with ambiguity.index and the placeholders with the values from the error. Retain any previous ancestorChoices entries.'
            }
        ]
    },    operation: 'add',

    classification: {
        action: 'write',
        domain: 'content',
        cardinality: 'single',
    },
    guard: {
        payloadTargets: [
            { path: 'notebook', kind: 'notebook', access: 'write' },
            { path: 'selection.ancestorChoices[*].id', kind: 'id', access: 'read' }
        ]
    },
    formatStrategy: 'object'
};

/**
 * Response data type for createDailyNote
 */
export interface CreateDailyNoteResponse {
    code: number;
    msg: string;
    data: {
        id: string;
    };
}
