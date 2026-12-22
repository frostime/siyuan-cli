/**
 * Workspace directory → port/baseUrl resolver.
 *
 * Algorithm (3-step):
 *   1. Read <workspaceDir>/conf/conf.json → extract serverAddrs → pick localhost port.
 *   2. POST <port>/api/system/getWorkspaceInfo → ask the kernel which workspace it runs.
 *   3. Compare the runtime workspace path with the requested directory.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'pathe';
import { posix, resolve as resolveFsPath, win32 } from 'node:path';
import { CliError, ExitCode } from '../shared/errors.js';
import { kernelCompatibilityWarnings } from '../shared/kernel-version.js';

export interface ResolvedPort {
    baseUrl: string;
    port: number;
    workspaceDir: string;
    verified: boolean;
}

const DEFAULT_TIMEOUT_MS = 15_000;

function buildUrl(host: string, port: number): string {
    return `http://${host}:${port}`;
}

async function postJson<T = unknown>(
    url: string,
    payload: unknown,
    timeoutMs: number,
    token?: string
): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const headers: Record<string, string> = {
            'Content-Type': 'application/json'
        };
        if (token) headers.Authorization = `Token ${token}`;
        let res: Response;
        try {
            res = await fetch(url, {
                method: 'POST',
                headers,
                body: JSON.stringify(payload),
                signal: controller.signal
            });
        } catch (error) {
            const timedOut = controller.signal.aborted;
            throw new CliError(
                ExitCode.CONFIG,
                'WORKSPACE_VERIFY_FAILED',
                timedOut
                    ? `Workspace verification at ${url} timed out after ${timeoutMs}ms.`
                    : `Cannot reach the workspace kernel at ${url}: ${error instanceof Error ? error.message : String(error)}`,
                'Ensure SiYuan is running for this workspace and its configured port is reachable.',
                { reason: timedOut ? 'timeout' : 'connection', url }
            );
        }
        if (!res.ok) {
            const reason = res.status === 401 ? 'authentication'
                : res.status === 403 ? 'access-denied' : 'http-error';
            const hint = res.status === 401 ? 'Check the workspace API token.'
                : res.status === 403 ? 'Workspace verification requires an administrator account and a writable kernel.'
                : 'Check the kernel service at the configured port.';
            throw new CliError(
                ExitCode.CONFIG,
                'WORKSPACE_VERIFY_FAILED',
                `Workspace verification at ${url} failed: HTTP ${res.status} ${res.statusText}.`,
                hint,
                { reason, url, httpStatus: res.status }
            );
        }
        try {
            return (await res.json()) as T;
        } catch (error) {
            const timedOut = controller.signal.aborted;
            throw new CliError(
                ExitCode.CONFIG,
                'WORKSPACE_VERIFY_FAILED',
                timedOut
                    ? `Workspace verification at ${url} timed out while reading the response.`
                    : `Workspace verification at ${url} did not return valid JSON: ${error instanceof Error ? error.message : String(error)}`,
                'Check that the configured port belongs to a running SiYuan kernel.',
                { reason: timedOut ? 'timeout' : 'invalid-response', url }
            );
        }
    } finally {
        clearTimeout(timer);
    }
}

interface GetWorkspaceInfoResponse {
    code: number;
    msg: string;
    data?: {
        workspaceDir?: string;
        siyuanVer?: string;
    };
}

function normalizeWorkspacePath(input: string): string {
    if (/^[A-Za-z]:[\\/]/.test(input) || /^(\\\\|\/\/)/.test(input)) {
        const normalized = win32.normalize(input).toLowerCase();
        return normalized.length > win32.parse(normalized).root.length
            ? normalized.replace(/\\+$/, '') : normalized;
    }
    const normalized = input.startsWith('/') ? posix.normalize(input) : resolveFsPath(input);
    return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
}

/** Compare Windows paths without case sensitivity; preserve case for POSIX paths. */
export function workspacePathsMatch(expectedDir: string, runtimeDir: string): boolean {
    return normalizeWorkspacePath(expectedDir) === normalizeWorkspacePath(runtimeDir);
}

function parseLocalhostPort(addrs: string[] | undefined): number | undefined {
    if (!addrs) return undefined;
    for (const addr of addrs) {
        const m = addr.match(/127\.0\.0\.1:(\d+)/);
        if (m) {
            const p = Number(m[1]);
            if (!Number.isNaN(p)) return p;
        }
    }
    return undefined;
}

async function verifyPortMatchesWorkspace(
    port: number,
    expectedDir: string,
    timeoutMs: number,
    token?: string
): Promise<void> {
    const data = await postJson<GetWorkspaceInfoResponse>(
        `${buildUrl('127.0.0.1', port)}/api/system/getWorkspaceInfo`,
        {},
        timeoutMs,
        token
    );
    if (!data || typeof data.code !== 'number') {
        throw new CliError(
            ExitCode.CONFIG,
            'WORKSPACE_VERIFY_FAILED',
            `Port ${port} did not return a SiYuan workspace response.`,
            'Check that the configured port belongs to a running SiYuan kernel.',
            { reason: 'invalid-response', port }
        );
    }
    if (data.code !== 0) {
        throw new CliError(
            ExitCode.CONFIG,
            'WORKSPACE_VERIFY_FAILED',
            `Kernel rejected workspace verification at port ${port} (code ${data.code}): ${data.msg}`,
            'Check the token permissions and whether the kernel is in read-only mode.',
            { reason: 'kernel-error', port, kernelCode: data.code }
        );
    }
    const runtimeDir = data.data?.workspaceDir;
    if (typeof runtimeDir !== 'string' || !runtimeDir.trim()) {
        throw new CliError(
            ExitCode.CONFIG,
            'WORKSPACE_VERIFY_FAILED',
            `Kernel at port ${port} returned no workspaceDir.`,
            'The kernel response must include its runtime workspace directory.',
            { reason: 'invalid-response', port }
        );
    }
    if (typeof data.data?.siyuanVer === 'string') {
        for (const message of kernelCompatibilityWarnings(data.data.siyuanVer)) {
            process.stderr.write(JSON.stringify({ warning: 'UNSUPPORTED_KERNEL', message }) + '\n');
        }
    }
    if (!workspacePathsMatch(expectedDir, runtimeDir)) {
        throw new CliError(
            ExitCode.CONFIG,
            'WORKSPACE_VERIFY_FAILED',
            `Port ${port} does not match workspace "${expectedDir}"; runtime workspace is "${runtimeDir}".`,
            'Ensure SiYuan is running for the selected workspace; the configured port may be stale.',
            { reason: 'workspace-mismatch', port, expectedDir, runtimeDir }
        );
    }
}

/**
 * Resolve a workspace directory to its live baseUrl/port.
 *
 * @throws CliError on any unresolvable state.
 */
export async function resolveWorkspaceDirToBaseUrl(
    workspaceDir: string,
    opts?: { timeoutMs?: number; token?: string }
): Promise<ResolvedPort> {
    const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    // —— Step 1: read conf.json → serverAddrs ——
    let confJson: { serverAddrs?: string[] };
    try {
        const raw = readFileSync(
            resolve(workspaceDir, 'conf', 'conf.json'),
            'utf-8'
        );
        confJson = JSON.parse(raw) as typeof confJson;
    } catch (e) {
        throw new CliError(
            ExitCode.CONFIG,
            'CONF_JSON_UNREADABLE',
            `Cannot read conf.json for workspace "${workspaceDir}": ${e instanceof Error ? e.message : String(e)}`,
            'Ensure the workspace directory is accessible and SiYuan has written its configuration.'
        );
    }

    const port = parseLocalhostPort(confJson.serverAddrs);
    if (port === undefined) {
        throw new CliError(
            ExitCode.CONFIG,
            'PORT_NOT_FOUND',
            `No localhost address found in serverAddrs for workspace "${workspaceDir}".`,
            'SiYuan may not have finished initializing its network server.'
        );
    }

    // —— Step 2-3: ask the target kernel and compare its workspace path ——
    await verifyPortMatchesWorkspace(port, workspaceDir, timeoutMs, opts?.token);

    return {
        baseUrl: buildUrl('127.0.0.1', port),
        port,
        workspaceDir,
        verified: true
    };
}
