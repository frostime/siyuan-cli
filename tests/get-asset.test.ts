import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeAssetPath, assetWorkspacePath, tool } from '../src/tool/builtins/get-asset.ts';

test('accepts plain and doc-form asset paths', () => {
    assert.equal(normalizeAssetPath('assets/foo.png'), 'assets/foo.png');
    assert.equal(normalizeAssetPath('assets/papers/a.pdf'), 'assets/papers/a.pdf');
    assert.equal(
        normalizeAssetPath('assets/foo-20240922152051-7dpjfpv.png?box=20231224140619-bpyuay4'),
        'assets/foo-20240922152051-7dpjfpv.png?box=20231224140619-bpyuay4'
    );
    assert.equal(normalizeAssetPath('/assets/foo.png'), 'assets/foo.png');
    assert.equal(normalizeAssetPath(' assets/foo.png '), 'assets/foo.png');
});

test('kernel-host paths resolve ordinary assets without opening remote paths locally', async () => {
    const box = '20231224140619-bpyuay4';
    assert.equal(assetWorkspacePath('/srv/notes', `/srv/notes/data/${box}/doc/assets/a.png`), `data/${box}/doc/assets/a.png`);
    assert.equal(assetWorkspacePath('C:/Notes', 'C:/Notes/data/assets/a.png'), 'data/assets/a.png');
    assert.throws(() => assetWorkspacePath('/srv/notes', '/other/assets/a.png'));
    const calls: unknown[] = [];
    const result = await tool.run({
        args: { dryRun: true },
        callEndpoint: async (endpoint: string, payload: unknown) => {
            calls.push([endpoint, payload]);
            if (endpoint === 'asset.resolveAssetPath') return `/srv/notes/data/${box}/assets/a.png`;
            if (endpoint === 'system.getWorkspaceInfo') return { workspaceDir: '/srv/notes' };
            return { dryRun: true };
        }
    } as any, { assetPath: `assets/a.png?box=${box}` });
    assert.deepEqual(calls[0], ['asset.resolveAssetPath', { path: `assets/a.png?box=${box}` }]);
    assert.deepEqual(calls[2], ['file.getFile', { path: `data/${box}/assets/a.png` }]);
    assert.equal((result.details as any).dryRun, true);
});

test('rejects paths outside the assets root', () => {
    assert.equal(normalizeAssetPath('foo.png'), null);
    assert.equal(normalizeAssetPath('20231224140619-bpyuay4/assets/foo.png'), null);
    assert.equal(normalizeAssetPath('assets/../conf/conf.json'), null);
    assert.equal(normalizeAssetPath('assets/./foo.png'), null);
    assert.equal(normalizeAssetPath('C:/assets/foo.png'), null);
    assert.equal(normalizeAssetPath('data/assets/foo.png'), null);
    assert.equal(normalizeAssetPath('assets'), null);
    assert.equal(normalizeAssetPath(''), null);
    assert.equal(normalizeAssetPath('assets/foo.png?'), 'assets/foo.png');
});
