import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// An isolated HTTP fixture is essential: never test a write-tool dry-run on live notes.
test('tool --dry-run reaches the tool and prevents every write endpoint call', async () => {
    const id = '20241220120000-abcdefg';
    const writes: string[] = [];
    const server = createServer(async (req, res) => {
        for await (const _chunk of req) { /* drain the request */ }
        let data: unknown;
        if (req.url === '/api/query/sql') data = [{ id, type: 'p', box: 'notebook', path: `/${id}.sy` }];
        else if (req.url === '/api/attr/batchGetBlockAttrs') data = { [id]: {} };
        else if (req.url === '/api/block/getBlockKramdowns') data = { [id]: `plain text\n{: id="${id}"}` };
        else {
            writes.push(req.url!);
            data = null;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ code: 0, msg: '', data }));
    });
    const dir = await mkdtemp(join(tmpdir(), 'siyuan-cli-tool-dry-run-'));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    try {
        await writeFile(join(dir, 'config.yaml'), 'schemaVersion: 1\nworkspaces: {}\n');
        const run = (flags: string[]) => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
            const child = spawn(process.execPath, [
                '--import', import.meta.resolve('tsx'), join(process.cwd(), 'src', 'cli.ts'),
                'tool', 'update-block', '--blocks', JSON.stringify([{ id, data: 'fixture-only replacement' }]),
                ...flags, '--baseUrl', baseUrl, '--print', 'json'
            ], {
                env: { ...process.env, SIYUAN_CLI_CONFIG: dir },
                timeout: 15000
            });
            let stdout = '';
            let stderr = '';
            child.stdout.on('data', chunk => { stdout += chunk; });
            child.stderr.on('data', chunk => { stderr += chunk; });
            child.on('error', reject);
            child.on('close', code => resolve({ code, stdout, stderr }));
        });
        const result = await run(['--dry-run']);
        assert.equal(result.code, 0, result.stderr);
        assert.deepEqual(writes, [], 'dry-run must not send any write to the kernel');
        const output = JSON.parse(result.stdout);
        assert.equal(output.data.dryRun, true);
        assert.deepEqual(output.data.blocks, [{ id, exists: true, customAttrs: [], contentFormat: 'md' }]);

        const normal = await run([]);
        assert.equal(normal.code, 0, normal.stderr);
        assert.deepEqual(writes, ['/api/block/batchUpdateBlock']);
        assert.deepEqual(JSON.parse(normal.stdout).data.updated, [{ id, attrsPreserved: 0 }]);
    } finally {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        await rm(dir, { recursive: true, force: true });
    }
});
