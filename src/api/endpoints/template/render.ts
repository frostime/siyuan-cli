import type { EndpointSchema } from '@/shared/schema.js';

export const schema: EndpointSchema = {
    endpoint: '/api/template/render',
    summary: 'Render a template in a document context',
    description: 'Returns rendered content without inserting it into the document. Normal rendering may save copies of databases included in the template. This command requires write permission even when preview is true.',
    payload: {
        type: 'object',
        required: ['id', 'path'],
        additionalProperties: false,
        properties: {
            id: {
                type: 'string',
                description: 'Document ID used as the template context',
                pattern: '^\\d{14}-[0-9a-z]{7}$'
            },
            path: {
                type: 'string',
                description: 'Absolute template file path inside the workspace data/templates directory'
            },
            preview: {
                type: 'boolean',
                description: 'true: preview without saving database copies; false or omitted: normal rendering, which may save database copies (kernel default: false)'
            }
        }
    },
    // Normal rendering can persist database copies; preview uses the same permission policy.    operation: 'add',

    classification: {
        action: 'write',
        domain: 'storage',
        cardinality: 'single',
    },
    guard: {
        payloadTargets: [
            { path: 'id', kind: 'id', access: 'read' },
            { path: 'path', kind: 'workspace-path', access: 'read' }
        ]
    },
    cli: {
        examples: [
            {
                command: 'siyuan-cli api template.render --id 20241220120000-abcdefg --path /path/to/workspace/data/templates/example.md --preview true',
                description: 'Preview in the specified document context without saving database copies'
            }
        ]
    },
    formatStrategy: 'object'
};

/**
 * Response data type for render
 */
export interface RenderTemplateResponse {
    code: number;
    msg: string;
    data: {
        path: string;
        content: string;
    };
}
