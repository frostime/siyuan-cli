import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resolveWorkspaceDirToBaseUrl, workspacePathsMatch } from '../src/workspace/resolver.ts';
import { CliError } from '../src/shared/errors.ts';

async function startServer(workspaceDir: string, reply?: { status?: number; body: unknown; hang?: boolean }) {
    const requests: Array<{ path: string; authorization?: string }> = [];
    const server = createServer((req, res) => {
        requests.push({
            path: req.url ?? '',
            authorization: req.headers.authorization
        });
        if (
            req.method !== 'POST' ||
            req.url !== '/api/system/getWorkspaceInfo'
        ) {
            res.statusCode = 404;
            res.end();
            return;
        }
        if (reply?.hang) return;
        res.statusCode = reply?.status ?? 200;
        res.setHeader('Content-Type', 'application/json');
        const body = reply ? reply.body : {
            code: 0,
            msg: '',
            data: { workspaceDir, siyuanVer: '3.7.3' }
        };
        res.end(typeof body === 'string' ? body : JSON.stringify(body));
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    return {
        port: address.port,
        requests,
        close: () =>
            new Promise<void>((resolve, reject) => {
                server.close((error) => (error ? reject(error) : resolve()));
            })
    };
}

function writeWorkspaceConfig(workspaceDir: string, port: number): void {
    mkdirSync(join(workspaceDir, 'conf'), { recursive: true });
    writeFileSync(
        join(workspaceDir, 'conf', 'conf.json'),
        JSON.stringify({ serverAddrs: [`http://127.0.0.1:${port}`] }),
        'utf8'
    );
}

test('workspaceDir resolver reads the port from conf.json and verifies it with getWorkspaceInfo', async () => {
    const workspaceDir = mkdtempSync(join(tmpdir(), 'siyuan-resolver-'));
    const server = await startServer(workspaceDir);
    writeWorkspaceConfig(workspaceDir, server.port);

    try {
        const result = await resolveWorkspaceDirToBaseUrl(workspaceDir, {
            token: 'test-token'
        });
        assert.equal(result.baseUrl, `http://127.0.0.1:${server.port}`);
        assert.equal(result.workspaceDir, workspaceDir);
        assert.deepEqual(server.requests, [
            {
                path: '/api/system/getWorkspaceInfo',
                authorization: 'Token test-token'
            }
        ]);
    } finally {
        await server.close();
        rmSync(workspaceDir, { recursive: true, force: true });
    }
});

test('workspaceDir resolver rejects a port whose runtime workspace does not match', async () => {
    const workspaceDir = mkdtempSync(join(tmpdir(), 'siyuan-resolver-'));
    const otherWorkspaceDir = mkdtempSync(
        join(tmpdir(), 'siyuan-resolver-other-')
    );
    const server = await startServer(otherWorkspaceDir);
    writeWorkspaceConfig(workspaceDir, server.port);

    try {
        await assert.rejects(
            () => resolveWorkspaceDirToBaseUrl(workspaceDir),
            (error: unknown) => {
                assert.ok(error instanceof CliError);
                assert.equal(error.errorType, 'WORKSPACE_VERIFY_FAILED');
                assert.equal((error.details as { reason: string }).reason, 'workspace-mismatch');
                return true;
            }
        );
    } finally {
        await server.close();
        rmSync(workspaceDir, { recursive: true, force: true });
        rmSync(otherWorkspaceDir, { recursive: true, force: true });
    }
});

test('workspace verification keeps authentication, access, kernel and response failures distinct', async () => {
    const cases = [
        { status: 401, body: '', reason: 'authentication', detail: 'httpStatus', value: 401 },
        { status: 403, body: '', reason: 'access-denied', detail: 'httpStatus', value: 403 },
        { status: 200, body: { code: -1, msg: 'kernel is read-only', data: null }, reason: 'kernel-error', detail: 'kernelCode', value: -1 },
        { status: 200, body: { code: 0, msg: '', data: {} }, reason: 'invalid-response' },
        { status: 200, body: '<html>not a kernel response</html>', reason: 'invalid-response' }
    ];
    for (const scenario of cases) {
        const workspaceDir = mkdtempSync(join(tmpdir(), 'siyuan-resolver-'));
        const server = await startServer(workspaceDir, scenario);
        writeWorkspaceConfig(workspaceDir, server.port);
        try {
            await assert.rejects(
                () => resolveWorkspaceDirToBaseUrl(workspaceDir),
                (error: unknown) => {
                    assert.ok(error instanceof CliError);
                    assert.equal(error.errorType, 'WORKSPACE_VERIFY_FAILED');
                    const details = error.details as Record<string, unknown>;
                    assert.equal(details.reason, scenario.reason);
                    if (scenario.detail) assert.equal(details[scenario.detail], scenario.value);
                    if (scenario.reason === 'kernel-error') assert.match(error.message, /kernel is read-only/);
                    assert.doesNotMatch(error.message, /does not match workspace/);
                    return true;
                }
            );
        } finally {
            await server.close();
            rmSync(workspaceDir, { recursive: true, force: true });
        }
    }
});

test('workspace verification reports an unreachable kernel, not a path mismatch', async () => {
    const workspaceDir = mkdtempSync(join(tmpdir(), 'siyuan-resolver-'));
    const server = await startServer(workspaceDir);
    writeWorkspaceConfig(workspaceDir, server.port);
    await server.close();
    try {
        await assert.rejects(
            () => resolveWorkspaceDirToBaseUrl(workspaceDir),
            (error: unknown) => {
                assert.ok(error instanceof CliError);
                assert.equal((error.details as { reason: string }).reason, 'connection');
                return true;
            }
        );
    } finally {
        rmSync(workspaceDir, { recursive: true, force: true });
    }
});

test('workspace verification reports a timeout without guessing a path mismatch', async () => {
    const workspaceDir = mkdtempSync(join(tmpdir(), 'siyuan-resolver-'));
    const server = await startServer(workspaceDir, { body: null, hang: true });
    writeWorkspaceConfig(workspaceDir, server.port);
    try {
        await assert.rejects(
            () => resolveWorkspaceDirToBaseUrl(workspaceDir, { timeoutMs: 50 }),
            (error: unknown) => {
                assert.ok(error instanceof CliError);
                assert.equal((error.details as { reason: string }).reason, 'timeout');
                return true;
            }
        );
    } finally {
        await server.close();
        rmSync(workspaceDir, { recursive: true, force: true });
    }
});

test('workspace path comparison folds Windows paths only', () => {
    assert.equal(workspacePathsMatch('C:/Notes/Dev/', 'c:\\notes\\dev'), true);
    assert.equal(workspacePathsMatch('\\\\SERVER\\Share\\Notes', '//server/share/notes/'), true);
    assert.equal(workspacePathsMatch('/home/user/Notes/', '/home/user/Notes'), true);
    assert.equal(workspacePathsMatch('/home/user/Notes', '/home/user/notes'), false);
});
