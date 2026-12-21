import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePayload } from '../src/shared/argv.ts';
import { schema as single } from '../src/api/endpoints/attr/setBlockAttrs.ts';
import { schema as batch } from '../src/api/endpoints/attr/batchSetBlockAttrs.ts';
import { schema as move } from '../src/api/endpoints/block/moveBlock.ts';
import { EndpointRegistry } from '../src/api/registry.ts';
import { executeEndpoint } from '../src/api/guard.ts';
import { PermissionEngine } from '../src/shared/permission.ts';

const id = '20241220120000-abcdefg';
const previousID = '20241220120001-abcdefg';

test('attribute setters accept string/null values and reject unsupported values', () => {
    for (const attrs of [{ alias: 'name', memo: null }, { alias: 4 }, { alias: false }, { alias: {} }, { alias: [] }]) {
        for (const [schema, payload] of [[single, { id, attrs }], [batch, { blockAttrs: [{ id, attrs }] }]] as const) {
            const parse = () => parsePayload({ schema, args: { json: JSON.stringify(payload) } });
            if (attrs.alias === 'name') assert.deepEqual(parse(), payload);
            else assert.throws(parse, { errorType: 'PAYLOAD_INVALID' });
        }
    }
});

test('moveBlock permits previous-only targeting but still checks its destination permission', async () => {
    assert.deepEqual(parsePayload({ schema: move, args: { id, previousID } }), { id, previousID });
    assert.throws(() => parsePayload({ schema: move, args: { id } }), { errorType: 'PAYLOAD_INVALID' });
    let writes = 0;
    const client = { call: async (endpoint: string) => {
        if (endpoint === '/api/query/sql') return [{ id, box: 'nb', path: '/source.sy' }, { id: previousID, box: 'nb', path: '/denied/target.sy' }];
        writes++;
        return null;
    } } as any;
    const registry = new EndpointRegistry(); registry.register(move);
    await assert.rejects(() => executeEndpoint({
        entry: registry.get('block.moveBlock')!, payload: { id, previousID }, client,
        engine: new PermissionEngine([{ action: 'write', path: '/denied/**', effect: 'deny' }], 'allow', client),
        config: { schemaVersion: 1, workspaces: {} } as any
    }), { errorType: 'CONTENT_DENIED' });
    assert.equal(writes, 0);
});
