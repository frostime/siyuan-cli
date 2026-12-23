import type { EndpointSchema } from '@/shared/schema.js';

export const schema: EndpointSchema = {
    endpoint: '/api/network/forwardProxy',
    summary: 'Forward proxy request',
    payload: {
        type: 'object',
        required: ['url'],
        additionalProperties: false,
        properties: {
            url: { type: 'string', description: 'Target URL' },
            method: {
                type: 'string',
                description: 'HTTP method; kernel defaults to POST when omitted and uppercases supplied values'
            },
            headers: {
                type: 'array',
                description: 'Request headers as an array of objects, each mapping header names to values',
                items: {
                    type: 'object',
                    description: 'Header name-value pairs',
                    additionalProperties: true
                }
            },
            payload: {
                description: 'Request body: a JSON object or string; objects are JSON-encoded and strings are sent as-is. Use --json or --file to pass an object'
            },
            timeout: {
                type: 'number',
                description: 'Request timeout in milliseconds; kernel default is 7000 when omitted or less than 1'
            }
        }
    },
    classification: {
        action: 'invoke',
        domain: 'network',
        concerns: ['network-request'],
        cardinality: 'single'
    },
    formatStrategy: 'object'
};

/**
 * Response headers
 */
export interface ResponseHeaders {
    [key: string]: string[];
}

/**
 * Response data type for forwardProxy
 */
export interface ForwardProxyResponse {
    code: number;
    msg: string;
    data: {
        url: string;
        status: number;
        elapsed: number;
        contentType: string;
        headers: ResponseHeaders;
        body: string;
        bodyEncoding: string;
    };
}
