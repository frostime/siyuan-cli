import test from 'node:test';
import assert from 'node:assert/strict';
import { EndpointRegistry } from '../src/api/registry.ts';
import { deriveEndpointId } from '../src/shared/schema.ts';
import { parsePayload } from '../src/shared/argv.ts';
import {
    PermissionEngine,
    ContentDeniedError,
    EndpointDeniedError,
    cascadePermission
} from '../src/shared/permission.ts';
import { executeEndpoint } from '../src/api/guard.ts';
import { createJsonPrintExtra } from '../src/shared/output.ts';
import type { AppConfig, PermissionConfig } from '../src/workspace/config.ts';
import { schema as moveBlock } from '../src/api/endpoints/block/moveBlock.ts';
import { schema as getBlockKramdown } from '../src/api/endpoints/block/getBlockKramdown.ts';
import { schema as querySql } from '../src/api/endpoints/query/sql.ts';
import { schema as fileGetFile } from '../src/api/endpoints/file/getFile.ts';
import { schema as filePutFile } from '../src/api/endpoints/file/putFile.ts';
import { schema as networkForwardProxy } from '../src/api/endpoints/network/forwardProxy.ts';
import { schema as templateRender } from '../src/api/endpoints/template/render.ts';
import { schema as systemExit } from '../src/api/endpoints/system/exit.ts';
import { schema as notificationPushMsg } from '../src/api/endpoints/notification/pushMsg.ts';
import { schema as importImportStdMd } from '../src/api/endpoints/import/importStdMd.ts';
import { schema as attrBatchGetBlockAttrs } from '../src/api/endpoints/attr/batchGetBlockAttrs.ts';
import { schema as blockGetBlockKramdowns } from '../src/api/endpoints/block/getBlockKramdowns.ts';
import { schema as blockGetDocInfo } from '../src/api/endpoints/block/getDocInfo.ts';
import { schema as blockGetDocBlocksOrders } from '../src/api/endpoints/block/getDocBlocksOrders.ts';
import { schema as blockGetDocsInfo } from '../src/api/endpoints/block/getDocsInfo.ts';
import { schema as blockGetTailChildBlocks } from '../src/api/endpoints/block/getTailChildBlocks.ts';
import { schema as blockGetBlockSiblingID } from '../src/api/endpoints/block/getBlockSiblingID.ts';
import { schema as filetreeDuplicateDoc } from '../src/api/endpoints/filetree/duplicateDoc.ts';
import { schema as filetreeMoveDocsByID } from '../src/api/endpoints/filetree/moveDocsByID.ts';
import { schema as assetStatAsset } from '../src/api/endpoints/asset/statAsset.ts';
import { schema as assetResolveAssetPath } from '../src/api/endpoints/asset/resolveAssetPath.ts';
import { schema as assetGetDocAssets } from '../src/api/endpoints/asset/getDocAssets.ts';
import { schema as assetGetDocImageAssets } from '../src/api/endpoints/asset/getDocImageAssets.ts';

function makeConfig(permission?: PermissionConfig): AppConfig {
    return {
        schemaVersion: 1,
        current: 'local',
        workspaces: {
            local: {
                baseUrl: 'http://127.0.0.1:6806',
                ...(permission ? { permission } : {})
            }
        }
    };
}

function registerOne(schema: any) {
    const registry = new EndpointRegistry();
    registry.register(schema);
    const { id } = deriveEndpointId(schema.endpoint);
    return registry.get(id)!;
}

function makeEngine(client: any, permission?: PermissionConfig) {
    const config = makeConfig(permission);
    const { rules, defaultEffect } = cascadePermission(config, 'local');
    const engine = new PermissionEngine(rules, defaultEffect, client);
    return { config, engine };
}

test('getDocBlocksOrders rejects denied documents before fetching their order', async () => {
    let orderCalls = 0;
    const client = {
        call: async (endpoint: string) => {
            if (endpoint === '/api/query/sql') return [{ id: '20241016135347-zlrn2cz', box: 'nb', path: '/denied/doc.sy' }];
            orderCalls++;
            return [];
        }
    } as any;
    const { config, engine } = makeEngine(client, {
        rules: [{ action: 'read', path: '/denied/**', effect: 'deny' }]
    });
    await assert.rejects(() => executeEndpoint({
        entry: registerOne(blockGetDocBlocksOrders),
        payload: { id: '20241016135347-zlrn2cz' }, client, engine, config
    }), ContentDeniedError);
    assert.equal(orderCalls, 0);
});

test('moveBlock is normalized as content write move with three write targets', () => {
    const entry = registerOne(moveBlock);
    assert.deepEqual(entry.meta.classification, {
        action: 'write',
        domain: 'content',
        cardinality: 'single'
    });
    assert.equal(entry.meta.severity, 'medium');
    assert.deepEqual(moveBlock.guard?.payloadTargets, [
        { path: 'id', kind: 'id', access: 'write' },
        { path: 'parentID', kind: 'id', access: 'write' },
        { path: 'previousID', kind: 'id', access: 'write', skipEmpty: true }
    ]);
});

test('getBlockKramdown is normalized as content read inspect with read target', () => {
    const entry = registerOne(getBlockKramdown);
    assert.deepEqual(entry.meta.classification, {
        action: 'read',
        domain: 'content',
        cardinality: 'single'
    });
    assert.equal(entry.meta.severity, 'medium');
    assert.deepEqual(getBlockKramdown.guard?.payloadTargets, [
        { path: 'id', kind: 'id', access: 'read' }
    ]);
});

test('getBlockKramdowns payload keeps kernel mode field', () => {
    const modeField = (
        blockGetBlockKramdowns.payload.properties as Record<string, unknown>
    )['mode'] as Record<string, unknown> | undefined;
    assert.ok(modeField);
    assert.deepEqual(modeField?.['enum'], ['md', 'textmark']);
    assert.equal(modeField?.['default'], 'md');
});

test('query.sql remains global read query with declarative root-array response guard', () => {
    const entry = registerOne(querySql);
    assert.deepEqual(entry.meta.classification, {
        action: 'read',
        domain: 'content',
        cardinality: 'global'
    });
    assert.equal(entry.meta.severity, 'medium');
    assert.deepEqual(querySql.guard?.response, {
        itemsAt: '[*]',
        fieldMap: { id: 'id', path: 'path', notebook: 'box' }
    });
});

test('file.getFile and file.putFile use workspace-path targets', () => {
    const readEntry = registerOne(fileGetFile);
    const writeEntry = registerOne(filePutFile);

    assert.equal(readEntry.meta.classification.domain, 'storage');
    assert.equal(readEntry.meta.classification.action, 'read');
    assert.deepEqual(fileGetFile.guard?.payloadTargets, [
        { path: 'path', kind: 'workspace-path', access: 'read' }
    ]);

    assert.equal(writeEntry.meta.classification.domain, 'storage');
    assert.equal(writeEntry.meta.classification.action, 'write');
    assert.equal(writeEntry.meta.severity, 'high');
    assert.deepEqual(filePutFile.guard?.payloadTargets, [
        { path: 'path', kind: 'workspace-path', access: 'write' }
    ]);
});

test('system.exit and pushMsg demonstrate invoke severity extremes', () => {
    const exitEntry = registerOne(systemExit);
    const msgEntry = registerOne(notificationPushMsg);

    assert.equal(exitEntry.meta.classification.action, 'invoke');
    assert.equal(exitEntry.meta.classification.domain, 'runtime');
    assert.equal(exitEntry.meta.severity, 'high');

    assert.equal(msgEntry.meta.classification.action, 'invoke');
    assert.equal(msgEntry.meta.classification.domain, 'ui');
    assert.equal(msgEntry.meta.severity, 'low');
});

test('moveBlock denies when parentID resolves into denied content.write path', async () => {
    let actualCalls = 0;
    const client = {
        call: async (endpoint: string, payload: { stmt?: string }) => {
            if (endpoint === '/api/query/sql') {
                return [
                    { id: 'blk-ok', box: 'nb', path: '/allowed/doc.sy' },
                    { id: 'parent-denied', box: 'nb', path: '/denied/doc.sy' },
                    { id: 'prev-ok', box: 'nb', path: '/allowed/doc.sy' }
                ];
            }
            actualCalls++;
            return { ok: true };
        },
        upload: async () => ({ ok: true })
    } as any;
    const { config, engine } = makeEngine(client, {
        rules: [{ action: 'write', path: '/denied/**', effect: 'deny' }]
    });
    const entry = registerOne(moveBlock);

    await assert.rejects(
        () =>
            executeEndpoint({
                entry,
                payload: {
                    id: 'blk-ok',
                    parentID: 'parent-denied',
                    previousID: 'prev-ok'
                },
                client,
                engine,
                config
            }),
        ContentDeniedError
    );
    assert.equal(actualCalls, 0);
});

test('getBlockKramdown denies when resolved id hits content.read deny', async () => {
    let actualCalls = 0;
    const client = {
        call: async (endpoint: string) => {
            if (endpoint === '/api/query/sql') {
                return [{ id: 'blk-1', box: 'nb', path: '/denied/read.sy' }];
            }
            actualCalls++;
            return { kramdown: 'content' };
        },
        upload: async () => ({ ok: true })
    } as any;
    const { config, engine } = makeEngine(client, {
        rules: [{ action: 'read', path: '/denied/**', effect: 'deny' }]
    });
    const entry = registerOne(getBlockKramdown);

    await assert.rejects(
        () =>
            executeEndpoint({
                entry,
                payload: { id: 'blk-1' },
                client,
                engine,
                config
            }),
        ContentDeniedError
    );
    assert.equal(actualCalls, 0);
});

test('query.sql filters denied rows from response', async () => {
    const client = {
        call: async (endpoint: string) => {
            assert.equal(endpoint, '/api/query/sql');
            return [
                { id: 'a', box: 'nb', path: '/allowed/a.sy' },
                { id: 'b', box: 'nb', path: '/denied/b.sy' }
            ];
        },
        upload: async () => ({ ok: true })
    } as any;
    const { config, engine } = makeEngine(client, {
        rules: [{ action: 'read', path: '/denied/**', effect: 'deny' }]
    });
    const entry = registerOne(querySql);

    const result = (await executeEndpoint({
        entry,
        payload: { stmt: 'SELECT * FROM blocks' },
        client,
        engine,
        config
    })) as any[];
    assert.deepEqual(result, [{ id: 'a', box: 'nb', path: '/allowed/a.sy' }]);
});

test('file.getFile uses workspace.read and ignores content deny', async () => {
    let actualCalls = 0;
    const client = {
        call: async () => {
            actualCalls++;
            return 'content';
        },
        upload: async () => ({ ok: true }),
        download: async () => {
            actualCalls++;
            return {
                contentType: 'text/plain',
                body: null,
                arrayBuffer: async () => new TextEncoder().encode('content')
            };
        }
    } as any;
    const entry = registerOne(fileGetFile);

    const { config: denyConfig, engine: denyEngine } = makeEngine(client, {
        rules: [{ endpoint: 'file.getFile', action: 'read', effect: 'deny' }]
    });
    await assert.rejects(
        () =>
            executeEndpoint({
                entry,
                payload: { path: '/workspace/a.txt' },
                client,
                engine: denyEngine,
                config: denyConfig
            }),
        EndpointDeniedError
    );
    assert.equal(actualCalls, 0);

    const { config: allowConfig, engine: allowEngine } = makeEngine(client, {
        rules: [{ action: 'read', path: '**', effect: 'deny' }]
    });
    const res = await executeEndpoint({
        entry,
        payload: { path: '/workspace/a.txt' },
        client,
        engine: allowEngine,
        config: allowConfig
    });
    assert.equal(
        new TextDecoder().decode(await (res as { arrayBuffer(): Promise<Uint8Array> }).arrayBuffer()),
        'content'
    );
    assert.equal(actualCalls, 1);
});

test('file.putFile uses workspace.write and dry-run runs guard before preview', async () => {
    let uploadCalls = 0;
    const client = {
        call: async () => [],
        upload: async () => {
            uploadCalls++;
            return { ok: true };
        }
    } as any;
    const entry = registerOne(filePutFile);

    const { config: denyConfig, engine: denyEngine } = makeEngine(client, {
        rules: [{ endpoint: 'file.putFile', action: 'write', effect: 'deny' }]
    });
    await assert.rejects(
        () =>
            executeEndpoint({
                entry,
                payload: { path: '/blocked/file.txt', file: 'abc' },
                client,
                engine: denyEngine,
                config: denyConfig,
                dryRun: true
            }),
        EndpointDeniedError
    );

    const { config: allowConfig, engine: allowEngine } = makeEngine(client, {
        rules: [{ action: 'write', path: '**', effect: 'deny' }]
    });
    const preview = (await executeEndpoint({
        entry,
        payload: { path: '/allowed/file.txt', file: 'abc' },
        client,
        engine: allowEngine,
        config: allowConfig,
        dryRun: true
    })) as any;
    assert.deepEqual(preview, {
        dryRun: true,
        endpoint: '/api/file/putFile',
        payload: { path: '/allowed/file.txt', file: 'abc' },
        wouldRequestApproval: false,
        decisionSource: 'default'
    });
    assert.equal(uploadCalls, 0);
});

test('file.putFile requires a local file for writes but not for directory creation', () => {
    const path = '/data/assets/target';
    assert.throws(
        () => parsePayload({ schema: filePutFile, args: { path } }),
        { errorType: 'PAYLOAD_INVALID' }
    );
    assert.deepEqual(
        parsePayload({ schema: filePutFile, args: { path, isDir: 'true' }, positional: './local.txt' }),
        { path, isDir: true, file: './local.txt' }
    );
    assert.deepEqual(
        parsePayload({ schema: filePutFile, args: { path, isDir: 'true' } }),
        { path, isDir: true }
    );
});

test('file.putFile dispatches a multipart upload, with no file part for directories', async () => {
    const uploaded: unknown[] = [];
    const client = {
        call: async () => assert.fail('putFile must not send JSON'),
        upload: async (endpoint: string, files: unknown, fields: unknown) => {
            uploaded.push({ endpoint, files, fields });
            return null;
        }
    } as any;
    const { config, engine } = makeEngine(client);
    const entry = registerOne(filePutFile);
    const path = '/data/assets/target';
    for (const payload of [
        parsePayload({ schema: filePutFile, args: { path, modTime: '1700000000000' }, positional: './local.txt' }),
        parsePayload({ schema: filePutFile, args: { path, isDir: 'true' } })
    ]) {
        await executeEndpoint({ entry, payload, client, engine, config });
    }
    assert.deepEqual(uploaded, [
        {
            endpoint: '/api/file/putFile',
            files: [{ field: 'file', path: './local.txt' }],
            fields: { path, modTime: '1700000000000' }
        },
        {
            endpoint: '/api/file/putFile',
            files: [],
            fields: { path, isDir: 'true' }
        }
    ]);
});

test('network.forwardProxy leaves kernel defaults unset and respects approval rules', async () => {
    const url = 'https://example.com/';
    const entry = registerOne(networkForwardProxy);
    const payload = parsePayload({ schema: networkForwardProxy, args: { url } });
    const client = { call: async () => assert.fail('request sent before approval') } as any;
    const { config, engine } = makeEngine(client, {
        rules: [{ endpoint: 'network.forwardProxy', action: 'invoke', effect: 'approval' }]
    });
    const preview = await executeEndpoint({ entry, payload, client, engine, config, dryRun: true });
    assert.deepEqual(preview, {
        dryRun: true,
        endpoint: '/api/network/forwardProxy',
        payload: { url },
        wouldRequestApproval: true,
        decisionSource: 'overrides',
        decisionRuleId: 'rule #0'
    });
    await assert.rejects(
        () => executeEndpoint({ entry, payload, client, engine, config }),
        { errorType: 'APPROVAL_UNAVAILABLE' }
    );
});

test('template.render requires document context and preserves the requested preview mode', async () => {
    const id = '20241220120000-abcdefg';
    const path = '/workspace/data/templates/example.md';
    assert.throws(
        () => parsePayload({ schema: templateRender, args: { path } }),
        { errorType: 'PAYLOAD_INVALID' }
    );
    const entry = registerOne(templateRender);
    for (const mode of [{}, { preview: false }, { preview: true }]) {
        const expected = { id, path, ...mode };
        const client = {
            call: async (endpoint: string, payload: unknown) => {
                if (endpoint === '/api/query/sql') {
                    return [{ id, box: 'nb', path: '/allowed/doc.sy' }];
                }
                assert.equal(endpoint, '/api/template/render');
                assert.deepEqual(payload, expected);
                return { path, content: '<p>rendered</p>' };
            }
        } as any;
        const { config, engine } = makeEngine(client);
        const payload = parsePayload({ schema: templateRender, args: { json: JSON.stringify(expected) } });
        const result = await executeEndpoint({ entry, payload, client, engine, config });
        assert.deepEqual(result, { path, content: '<p>rendered</p>' });
    }
});

test('template.render applies write permissions to the context document even in preview mode', async () => {
    const id = '20241220120000-abcdefg';
    const entry = registerOne(templateRender);
    const client = {
        call: async (endpoint: string) => {
            assert.equal(endpoint, '/api/query/sql', 'denied rendering must not reach the template endpoint');
            return [{ id, box: 'nb', path: '/denied/doc.sy' }];
        }
    } as any;
    const { config, engine } = makeEngine(client, {
        rules: [{ action: 'write', path: '/denied/**', effect: 'deny' }]
    });
    for (const mode of [{}, { preview: true }]) {
        await assert.rejects(
            () => executeEndpoint({
                entry,
                payload: { id, path: '/workspace/data/templates/example.md', ...mode },
                client, engine, config, dryRun: true
            }),
            ContentDeniedError
        );
    }
});

test('template.render dry-run never renders and reports required write approval', async () => {
    const id = '20241220120000-abcdefg';
    const entry = registerOne(templateRender);
    const client = {
        call: async (endpoint: string) => {
            assert.equal(endpoint, '/api/query/sql', 'dry-run must not render the template');
            return [{ id, box: 'nb', path: '/allowed/doc.sy' }];
        }
    } as any;
    const { config, engine } = makeEngine(client, {
        rules: [{ endpoint: 'template.render', action: 'write', effect: 'approval' }]
    });
    const payload = { id, path: '/workspace/data/templates/example.md', preview: true };
    assert.deepEqual(
        await executeEndpoint({ entry, payload, client, engine, config, dryRun: true }),
        { dryRun: true, endpoint: '/api/template/render', payload, wouldRequestApproval: true }
    );
    await assert.rejects(
        () => executeEndpoint({ entry, payload, client, engine, config }),
        { errorType: 'APPROVAL_UNAVAILABLE' }
    );
});

test('importStdMd is write/content/single/create with notebook payload target', () => {
    const entry = registerOne(importImportStdMd);
    assert.deepEqual(entry.meta.classification, {
        action: 'write',
        domain: 'content',
        cardinality: 'single'
    });
    assert.equal(entry.meta.severity, 'medium');
    assert.deepEqual(importImportStdMd.guard?.payloadTargets, [
        { path: 'notebook', kind: 'notebook', access: 'write' }
    ]);
});

test('new map response endpoints filter denied content entries', async () => {
    const client = {
        call: async (endpoint: string) => {
            if (endpoint === '/api/query/sql') {
                return [
                    { id: 'ok-id', box: 'nb', path: '/allowed/doc.sy' },
                    { id: 'deny-id', box: 'nb', path: '/denied/doc.sy' }
                ];
            }
            return {
                'ok-id': endpoint.endsWith('/getBlockKramdowns') ? 'ok' : { id: 'ok-id' },
                'deny-id': endpoint.endsWith('/getBlockKramdowns') ? 'deny' : { id: 'deny-id' }
            };
        },
        upload: async () => ({ ok: true })
    } as any;
    const { config, engine } = makeEngine(client, {
        rules: [{ action: 'read', path: '/denied/**', effect: 'deny' }]
    });

    const attrsExtra = createJsonPrintExtra();
    const attrs = await executeEndpoint({
        entry: registerOne(attrBatchGetBlockAttrs),
        payload: { ids: ['ok-id'] },
        client,
        engine,
        config,
        jsonExtra: attrsExtra
    });
    assert.deepEqual(attrs, { 'ok-id': { id: 'ok-id' } });
    assert.deepEqual(attrsExtra.warnings, [
        { warning: 'CONTENT_FILTERED', removed: 1, reasons: '1x: rule #0' }
    ]);

    const kramdownsExtra = createJsonPrintExtra();
    const kramdowns = await executeEndpoint({
        entry: registerOne(blockGetBlockKramdowns),
        payload: { ids: ['ok-id'] },
        client,
        engine,
        config,
        jsonExtra: kramdownsExtra
    });
    assert.deepEqual(kramdowns, { 'ok-id': 'ok' });
    assert.deepEqual(kramdownsExtra.warnings, [
        { warning: 'CONTENT_FILTERED', removed: 1, reasons: '1x: rule #0' }
    ]);
});

test('new array response endpoints use declarative response filtering', async () => {
    const client = {
        call: async (endpoint: string) => {
            if (endpoint === '/api/query/sql') {
                return [
                    { id: 'ok-id', box: 'nb', path: '/allowed/doc.sy' },
                    { id: 'root-id', box: 'nb', path: '/allowed/root.sy' },
                    { id: 'deny-id', box: 'nb', path: '/denied/doc.sy' }
                ];
            }
            return [
                { id: 'ok-id', name: 'ok' },
                { id: 'deny-id', name: 'deny' }
            ];
        },
        upload: async () => ({ ok: true })
    } as any;
    const { config, engine } = makeEngine(client, {
        rules: [{ action: 'read', path: '/denied/**', effect: 'deny' }]
    });

    for (const schema of [blockGetDocsInfo, blockGetTailChildBlocks]) {
        const result = await executeEndpoint({
            entry: registerOne(schema),
            payload: schema === blockGetDocsInfo ? { ids: ['ok-id'] } : { id: 'root-id' },
            client,
            engine,
            config
        });
        assert.deepEqual(result, [{ id: 'ok-id', name: 'ok' }]);
    }
});

test('new single-object and sibling response filters hide denied IDs', async () => {
    const client = {
        call: async (endpoint: string) => {
            if (endpoint === '/api/query/sql') {
                return [
                    { id: 'ok-id', box: 'nb', path: '/allowed/doc.sy' },
                    { id: 'deny-id', box: 'nb', path: '/denied/doc.sy' }
                ];
            }
            if (endpoint.endsWith('/getBlockSiblingID')) {
                return { parent: 'ok-id', previous: 'deny-id', next: '' };
            }
            return { id: 'deny-id', name: 'hidden' };
        },
        upload: async () => ({ ok: true })
    } as any;
    const { config, engine } = makeEngine(client, {
        rules: [{ action: 'read', path: '/denied/**', effect: 'deny' }]
    });

    const docInfoExtra = createJsonPrintExtra();
    const docInfo = await executeEndpoint({
        entry: registerOne(blockGetDocInfo),
        payload: { id: 'ok-id' },
        client,
        engine,
        config,
        jsonExtra: docInfoExtra
    });
    assert.equal(docInfo, null);
    assert.deepEqual(docInfoExtra.warnings, [
        { warning: 'CONTENT_FILTERED', removed: 1, reasons: '1x: rule #0' }
    ]);

    const duplicateExtra = createJsonPrintExtra();
    const duplicate = await executeEndpoint({
        entry: registerOne(filetreeDuplicateDoc),
        payload: { id: 'ok-id' },
        client,
        engine,
        config,
        yes: true,
        jsonExtra: duplicateExtra
    });
    assert.equal(duplicate, null);
    assert.deepEqual(duplicateExtra.warnings, [
        { warning: 'CONTENT_FILTERED', removed: 1, reasons: '1x: rule #0' }
    ]);

    const siblingsExtra = createJsonPrintExtra();
    const siblings = await executeEndpoint({
        entry: registerOne(blockGetBlockSiblingID),
        payload: { id: 'ok-id' },
        client,
        engine,
        config,
        jsonExtra: siblingsExtra
    });
    assert.deepEqual(siblings, { parent: 'ok-id', previous: '', next: '' });
    assert.deepEqual(siblingsExtra.warnings, [
        { warning: 'CONTENT_FILTERED', removed: 1, reasons: '1x: rule #0' }
    ]);
});

test('asset read endpoints guard document ids and workspace asset paths', () => {
    for (const schema of [
        assetStatAsset,
        assetResolveAssetPath,
        assetGetDocAssets,
        assetGetDocImageAssets
    ]) {
        const entry = registerOne(schema);
        assert.equal(entry.group, 'asset');
        assert.deepEqual(entry.meta.classification, {
            action: 'read',
            domain: 'storage',
            cardinality: 'single'
        });
    }

    assert.deepEqual(assetGetDocAssets.guard?.payloadTargets, [
        { path: 'id', kind: 'id', access: 'read' }
    ]);
    assert.deepEqual(assetGetDocImageAssets.guard?.payloadTargets, [
        { path: 'id', kind: 'id', access: 'read' }
    ]);
    assert.deepEqual(assetStatAsset.guard?.payloadTargets, [
        { path: 'path', kind: 'workspace-path', access: 'read' }
    ]);
    assert.deepEqual(assetResolveAssetPath.guard?.payloadTargets, [
        { path: 'path', kind: 'workspace-path', access: 'read' }
    ]);

    // The kernel keeps query strings — which carry the encrypted-box hint — unless asked otherwise.
    assert.equal(
        assetGetDocAssets.payload.properties.retainQueryStr.default,
        true
    );
    assert.equal(
        assetGetDocImageAssets.payload.properties.retainQueryStr,
        undefined
    );
});

test('filetree.moveDocsByID accepts notebook IDs as toID and enforces notebook write denials', async () => {
    const docId = '20241220120000-abcdefg';
    const targetNb = '20241220120001-abcdefg';
    const deniedNb = '20241220120002-abcdefg';
    let moveCalls = 0;
    const client = {
        call: async (endpoint: string, payload: { stmt?: string }) => {
            if (endpoint === '/api/query/sql') {
                return payload.stmt?.includes(`'${docId}'`)
                    ? [{ id: docId, box: 'source-nb', path: '/doc.sy' }]
                    : [];
            }
            moveCalls++;
            return null;
        }
    } as any;
    const entry = registerOne(filetreeMoveDocsByID);
    const { config, engine } = makeEngine(client, {
        rules: [{ action: 'write', notebook: deniedNb, effect: 'deny' }]
    });

    await executeEndpoint({
        entry,
        payload: { fromIDs: [docId], toID: targetNb },
        client,
        engine,
        config,
        yes: true
    });
    assert.equal(moveCalls, 1);

    await assert.rejects(
        () =>
            executeEndpoint({
                entry,
                payload: { fromIDs: [docId], toID: deniedNb },
                client,
                engine,
                config,
                yes: true
            }),
        ContentDeniedError
    );
    assert.equal(moveCalls, 1);
});

test('filetree.duplicateDoc filters response using returned notebook/path without querying unindexed SQL IDs', async () => {
    const srcId = '20241220120000-abcdefg';
    const dupId = '20241220120009-abcdefg';
    let sqlCalls = 0;
    const client = {
        call: async (endpoint: string, payload: { stmt?: string }) => {
            if (endpoint === '/api/query/sql') {
                sqlCalls++;
                return payload.stmt?.includes(`'${srcId}'`)
                    ? [{ id: srcId, box: 'nb-1', path: '/allowed/src.sy' }]
                    : [];
            }
            return {
                id: dupId,
                notebook: 'nb-1',
                path: '/allowed/dup.sy',
                hPath: '/Allowed/Src (copy)'
            };
        }
    } as any;
    const entry = registerOne(filetreeDuplicateDoc);
    const { config, engine } = makeEngine(client, {
        rules: [{ action: 'read', path: '/denied/**', effect: 'deny' }]
    });

    const result = await executeEndpoint({
        entry,
        payload: { id: srcId },
        client,
        engine,
        config,
        yes: true
    });
    assert.deepEqual(result, {
        id: dupId,
        notebook: 'nb-1',
        path: '/allowed/dup.sy',
        hPath: '/Allowed/Src (copy)'
    });
    // Only the pre-execution payload guard queried SQL for srcId; response guard did not query dupId.
    assert.equal(sqlCalls, 1);

    // Pre-resolved path is still subject to read deny rules.
    const { config: denyConfig, engine: denyEngine } = makeEngine(client, {
        rules: [{ action: 'read', path: '/allowed/dup.sy', effect: 'deny' }]
    });
    const extra = createJsonPrintExtra();
    const denied = await executeEndpoint({
        entry,
        payload: { id: srcId },
        client,
        engine: denyEngine,
        config: denyConfig,
        yes: true,
        jsonExtra: extra
    });
    assert.equal(denied, null);
    assert.equal(extra.warnings.length, 1);
});
