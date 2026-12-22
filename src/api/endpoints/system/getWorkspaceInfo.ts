import type { EndpointSchema } from '@/shared/schema.js';

/** Contract checked in SiYuan v3.8.0 and v3.9.0. */
export const schema: EndpointSchema<{ workspaceDir: string; siyuanVer: string }> = {
    endpoint: '/api/system/getWorkspaceInfo',
    summary: 'Get the kernel workspace directory and SiYuan version',
    description: 'Returns paths on the kernel host, not the CLI host. The kernel requires an authenticated administrator and a writable workspace.',
    payload: { type: 'object', additionalProperties: false, properties: {} },    operation: 'read',

    classification: { action: 'read', domain: 'meta', cardinality: 'single' },
    formatStrategy: 'object'
};
