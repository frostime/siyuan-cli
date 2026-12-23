/*
 * @Author       : frostime
 * Copyright (c) 2026 by frostime. All Rights Reserved.
 * @Date         : 2026-04-17 22:13:50
 * @Description  :
 * @FilePath     : /src/api/endpoints/block/moveBlock.ts
 * @LastEditTime : 2026-04-17 22:15:54
 */
import type { EndpointSchema } from '@/shared/schema.js';

export const schema: EndpointSchema = {
    endpoint: '/api/block/moveBlock',
    summary: 'Move a block',
    payload: {
        type: 'object',
        required: ['id'],
        anyOf: [{ required: ['parentID'] }, { required: ['previousID'] }],
        additionalProperties: false,
        properties: {
            id: {
                type: 'string',
                description: 'Block ID to move',
                pattern: '^\\d{14}-[0-9a-z]{7}$'
            },
            previousID: {
                type: 'string',
                description:
                    'Insert after this sibling; its parent is used when parentID is omitted. Omit to move to the first position under parentID. Empty strings are rejected.',
                pattern: '^\\d{14}-[0-9a-z]{7}$'
            },
            parentID: {
                type: 'string',
                description:
                    'Destination parent block ID. Required unless previousID supplies the destination.',
                pattern: '^\\d{14}-[0-9a-z]{7}$'
            }
        }
    },    operation: 'edit',

    classification: {
        action: 'write',
        domain: 'content',
        cardinality: 'single',
    },
    cli: {
        guideline: 'To move to the end, use siyuan-cli api block.getTailChildBlocks to find the destination parent’s last child and pass its ID as --previousID.'
    },
    guard: {
        payloadTargets: [
            { path: 'id', kind: 'id', access: 'write' },
            { path: 'parentID', kind: 'id', access: 'write' },
            { path: 'previousID', kind: 'id', access: 'write', skipEmpty: true }
        ]
    },
    formatStrategy: 'transaction'
};

/** The kernel returns null on success, not a transaction list. */
export interface MoveBlockResponse {
    code: number;
    msg: string;
    data: null;
}
