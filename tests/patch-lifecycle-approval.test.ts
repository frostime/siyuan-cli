import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { ensureApprovalStateDirs, writeBrokerState } from '../src/approval/broker-paths.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { tool as patchTool } from '../src/tool/builtins/patch.ts';
import { claimEditPlan, computeWorkspaceFingerprint } from '../src/tool/patch/plan-store.ts';
import { registry as endpointRegistry } from '../src/api/registry.ts';
import '../src/api/endpoints/index.ts';
import {
    approveEndpointBatch,
    executeEndpoint,
    preflightEndpointBatch
} from '../src/api/guard.ts';
import { PermissionEngine } from '../src/shared/permission.ts';
import { resolveEffectivePolicy } from '../src/workspace/migrate.ts';
import type { AppConfig, ResolvedWorkspace } from '../src/workspace/config.ts';
import { CliError, ExitCode } from '../src/shared/errors.ts';
import type { ToolContext } from '../src/shared/schema.ts';

const DOC = '20260101000000-doc0001';
const P1 = '20260101000001-par0001';
const P2 = '20260101000002-par0002';

interface HarnessOptions {
    configDir: string;
    workspaceName?: string;
    baseUrl?: string;
    policyPatch?: AppConfig['defaults'];
    yes?: boolean;
    dryRun?: boolean;
    onBeforeApproval?: () => void;
    mutateAfterApproval?: () => void;
}

function makeGuardHarness(opts: HarnessOptions) {
    const wsName = opts.workspaceName ?? 'dev';
    const baseUrl = opts.baseUrl ?? 'http://127.0.0.1:6806';
    const state = {
        p1Body: 'Original paragraph one',
        p2Body: 'Original paragraph two',
        deleted: new Set<string>(),
        writes: [] as Array<{ endpoint: string; payload: unknown }>
    };

    const config: AppConfig = {
        schemaVersion: 2,
        current: wsName,
        defaults: opts.policyPatch ?? {
            baseActions: { read: 'allow', add: 'allow', edit: 'allow', delete: 'confirm' },
            approval: { mode: 'exit', allowBypass: true, timeout: 5, autoOpen: false, openDebounceMs: 0 }
        },
        workspaces: {
            [wsName]: { baseUrl, token: 'fake-token' }
        }
    };

    const workspace: ResolvedWorkspace = {
        name: wsName,
        baseUrl,
        token: 'fake-token',
        source: 'flag'
    };

    const fakeClient = {
        async call(endpointPath: string, payload: Record<string, unknown>) {
            if (endpointPath === '/api/system/version') return '3.8.10';
            if (endpointPath === '/api/block/getBlockInfo') {
                return { rootID: DOC, rootTitle: 'Harness Doc', box: 'nb1', path: `/${DOC}.sy` };
            }
            if (endpointPath === '/api/block/getDocBlocksOrders') {
                return [P1, P2].filter((id) => !state.deleted.has(id));
            }
            if (endpointPath === '/api/block/getBlockTreeInfos') {
                const ids = payload.ids as string[];
                // Real SiYuan rejects a lookup containing even one deleted ID.
                if (ids.some(id => state.deleted.has(id))) throw new Error('block not found');
                const out: Record<string, unknown> = {};
                for (const id of ids) {
                    if (id === DOC) out[id] = { id: DOC, type: 'NodeDocument' };
                    else if (id === P1 && !state.deleted.has(P1)) {
                        out[id] = { id: P1, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument', nextID: state.deleted.has(P2) ? '' : P2 };
                    } else if (id === P2 && !state.deleted.has(P2)) {
                        out[id] = { id: P2, type: 'NodeParagraph', parentID: DOC, parentType: 'NodeDocument', previousID: P1 };
                    }
                }
                return out;
            }
            if (endpointPath === '/api/block/getBlockKramdowns') {
                const ids = payload.ids as string[];
                const out: Record<string, string> = {};
                for (const id of ids) {
                    if (id === P1) out[id] = `${state.p1Body}\n{: id="${P1}"}`;
                    if (id === P2) out[id] = `${state.p2Body}\n{: id="${P2}"}`;
                }
                return out;
            }
            if (endpointPath === '/api/attr/batchGetBlockAttrs') {
                const ids = payload.ids as string[];
                const out: Record<string, Record<string, string>> = {};
                for (const id of ids) out[id] = {};
                return out;
            }
            if (endpointPath === '/api/query/sql') {
                const stmt = String(payload.stmt);
                if (stmt.includes('SELECT id, box, path FROM blocks')) {
                    return [
                        { id: DOC, box: 'nb1', path: `/${DOC}.sy` },
                        { id: P1, box: 'nb1', path: `/${DOC}.sy` },
                        { id: P2, box: 'nb1', path: `/${DOC}.sy` }
                    ];
                }
                return [];
            }

            // Write endpoints
            state.writes.push({ endpoint: endpointPath, payload });
            if (endpointPath === '/api/block/batchUpdateBlock') {
                for (const b of payload.blocks as Array<{ id: string; data: string }>) {
                    if (b.id === P1) state.p1Body = b.data;
                    if (b.id === P2) state.p2Body = b.data;
                }
                return [{ timestamp: 1, doOperations: [] }];
            }
            if (endpointPath === '/api/block/deleteBlock') {
                state.deleted.add(String(payload.id));
                return null;
            }
            return null;
        }
    } as any;

    const policy = resolveEffectivePolicy(config.defaults, undefined, undefined);
    const engine = PermissionEngine.fromPolicy(policy, fakeClient);

    const ctx: ToolContext = {
        workspaceIdentity: { name: wsName, baseUrl, configPath: join(opts.configDir, 'config.yaml') },
        client: fakeClient,
        registry: endpointRegistry,
        permission: engine,
        logger: console,
        args: { dryRun: opts.dryRun, yes: opts.yes },
        async callEndpoint(id, payload, callOpts) {
            const entry = endpointRegistry.get(id);
            if (!entry) throw new Error(`Endpoint not found: ${id}`);
            return (await executeEndpoint({
                entry,
                payload,
                client: fakeClient,
                engine,
                config,
                workspace,
                callerTool: 'patch',
                dryRun: opts.dryRun,
                yes: opts.yes,
                approvalReceipt: callOpts?.approvalReceipt
            })) as any;
        },
        async callEndpointRaw(endpoint, payload) {
            return await fakeClient.call(endpoint, payload);
        },
        async preflightEndpoints(calls) {
            return await preflightEndpointBatch({
                calls,
                resolveEndpoint: (id) => endpointRegistry.get(id),
                engine,
                callerTool: 'patch'
            });
        },
        async approveEndpoints(preflight, summary) {
            opts.onBeforeApproval?.();
            const receipt = await approveEndpointBatch({
                preflight,
                summary,
                config,
                workspace,
                callerTool: 'patch',
                yes: opts.yes
            });
            opts.mutateAfterApproval?.();
            return receipt;
        }
    };

    return { ctx, state, wsName, baseUrl };
}

test('default prepare saves plan, --dry-run does not save, --apply runs low-risk only, and repeat --confirm is blocked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'siyuan-patch-lifecycle-'));
    try {
        const lowRiskDsl = `@@ text ${P1}\n<<<\nOriginal paragraph one\n===\nEdited paragraph one\n>>>`;

        // 1. --dry-run validates without writing any plan file or calling SiYuan write endpoints
        const dryH = makeGuardHarness({ configDir: dir, dryRun: true });
        const dryRes = await patchTool.run(dryH.ctx, { id: DOC, patch: lowRiskDsl });
        assert.equal((dryRes.details as any).dryRun, true);
        assert.equal((dryRes.details as any).saved, false);
        assert.deepEqual(dryH.state.writes, []);
        assert.deepEqual(readdirSync(dir), []);

        // 2. Default prepare saves plan with 0 writes
        const prepH = makeGuardHarness({ configDir: dir });
        const prepRes = await patchTool.run(prepH.ctx, { id: DOC, patch: lowRiskDsl });
        const planId = (prepRes.details as any).planId as string;
        assert.match(planId, /^ep_[0-9a-f]+$/);
        assert.deepEqual(prepH.state.writes, []);

        // 3. --confirm applies once
        const confRes = await patchTool.run(prepH.ctx, { confirm: planId });
        assert.equal((confRes.details as any).applied, true);
        assert.equal(prepH.state.p1Body, 'Edited paragraph one');
        assert.equal(prepH.state.writes.length, 1);

        // 4. Repeat --confirm is rejected with 0 duplicate writes
        await assert.rejects(
            () => patchTool.run(prepH.ctx, { confirm: planId }),
            (err: unknown) => err instanceof CliError && err.errorType === 'PLAN_ALREADY_USED'
        );
        assert.equal(prepH.state.writes.length, 1);

        // 5. --apply on low-risk executes directly; --apply on high-risk (delete) stops at PLAN READY
        const applyH = makeGuardHarness({ configDir: dir });
        const directRes = await patchTool.run(applyH.ctx, { id: DOC, patch: lowRiskDsl, apply: true });
        assert.equal((directRes.details as any).directApply, true);
        assert.equal(applyH.state.writes.length, 1);

        const highRiskRes = await patchTool.run(applyH.ctx, {
            id: DOC,
            patch: `@@ delete ${P2}`,
            apply: true
        });
        assert.equal((highRiskRes.details as any).planReady, true);
        assert.equal((highRiskRes.details as any).highRiskBlockedApply, true);
        assert.equal(applyH.state.writes.length, 1);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('a modified plan cannot execute even with --yes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'siyuan-patch-integrity-'));
    try {
        const h = makeGuardHarness({ configDir: dir, yes: true });
        const result = await patchTool.run(h.ctx, { id: DOC, patch: `@@ set ${P1}\nCorrected` });
        const { planId, planPath } = result.details as { planId: string; planPath: string };
        appendFileSync(planPath, ' ');
        await assert.rejects(() => patchTool.run(h.ctx, { confirm: planId }),
            (e: unknown) => e instanceof CliError && e.errorType === 'PLAN_CORRUPTED');
        assert.deepEqual(h.state.writes, []);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('one broker approval covers the previewed delete and detects an edit during review', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'siyuan-patch-broker-'));
    const prior = process.env.SIYUAN_CLI_CONFIG;
    process.env.SIYUAN_CLI_CONFIG = dir;
    const h = makeGuardHarness({ configDir: dir, policyPatch: {
        baseActions: { read: 'allow', add: 'allow', edit: 'allow', delete: 'confirm' },
        approval: { mode: 'broker', autoOpen: false, timeout: 5, allowBypass: false }
    }});
    const requests: any[] = [];
    const server = createServer(async (req, res) => {
        res.setHeader('content-type', 'application/json');
        if (req.url === '/api/approval/status') return res.end('{"running":true}');
        if (req.url === '/api/approval/requests' && req.method === 'POST') {
            let body = '';
            for await (const chunk of req) body += chunk;
            requests.push(JSON.parse(body));
            return res.end(JSON.stringify({ requestId: 'apr_patch', status: 'pending',
                url: 'http://127.0.0.1/approval', expiresAt: new Date(Date.now() + 5000).toISOString() }));
        }
        if (req.url?.startsWith('/api/approval/requests/apr_patch/wait')) {
            h.state.p2Body = 'Edited while approval was pending';
            return res.end(JSON.stringify({ status: 'approved', actor: 'human-cli', decidedAt: new Date().toISOString() }));
        }
        res.writeHead(404).end();
    });
    try {
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        assert.ok(address && typeof address !== 'string');
        ensureApprovalStateDirs();
        writeBrokerState(process.pid, address.port, 'local-test');
        const result = await patchTool.run(h.ctx, { id: DOC, patch: `@@ delete ${P2}` });
        assert.equal(requests.length, 0);
        await assert.rejects(() => patchTool.run(h.ctx, { confirm: (result.details as any).planId }),
            (e: unknown) => e instanceof CliError && e.errorType === 'PLAN_STALE');
        assert.equal(requests.length, 1);
        assert.equal(requests[0].endpointId, 'tool.patch');
        assert.equal(requests[0].payloadPreview.actions[0].id, P2);
        assert.deepEqual(h.state.writes, []);
    } finally {
        server.close();
        if (prior === undefined) delete process.env.SIYUAN_CLI_CONFIG;
        else process.env.SIYUAN_CLI_CONFIG = prior;
        rmSync(dir, { recursive: true, force: true });
    }
});

test('concurrent claim lock prevents two processes from executing the same plan', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'siyuan-patch-lock-'));
    try {
        const h = makeGuardHarness({ configDir: dir });
        const prep = await patchTool.run(h.ctx, {
            id: DOC,
            patch: `@@ set ${P1}\nUpdated`
        });
        const planId = (prep.details as any).planId as string;
        const fp = computeWorkspaceFingerprint(h.wsName, h.baseUrl);

        const claim1 = claimEditPlan({
            planId,
            workspaceName: h.wsName,
            workspaceFingerprint: fp,
            configDir: dir
        });
        try {
            assert.throws(
                () =>
                    claimEditPlan({
                        planId,
                        workspaceName: h.wsName,
                        workspaceFingerprint: fp,
                        configDir: dir
                    }),
                (err: unknown) => err instanceof CliError && err.errorType === 'PLAN_ALREADY_CLAIMED'
            );
        } finally {
            claim1.markStatus('applied');
            claim1.releaseLock();
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('permission re-auth on confirm, approval mode exit, and post-approval staleness detection protect writes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'siyuan-patch-perm-'));
    try {
        // 1. readonly doc blocks even Prepare (never saves a denied plan)
        const roH = makeGuardHarness({
            configDir: dir,
            policyPatch: {
                baseActions: { read: 'allow', add: 'allow', edit: 'allow', delete: 'confirm' },
                readonly: { docs: [DOC] },
                approval: { mode: 'exit', allowBypass: true, timeout: 5, autoOpen: false, openDebounceMs: 0 }
            }
        });
        await assert.rejects(
            () => patchTool.run(roH.ctx, { id: DOC, patch: `@@ set ${P1}\nBlocked` }),
            (err: unknown) => err instanceof CliError && err.code === ExitCode.PERMISSION
        );
        assert.deepEqual(roH.state.writes, []);

        // 2. Delete plan prepares cleanly, then --confirm without --yes hits CONFIRMATION_REQUIRED (0 writes)
        const delH = makeGuardHarness({ configDir: dir, yes: false });
        const delPrep = await patchTool.run(delH.ctx, { id: DOC, patch: `@@ delete ${P2}` });
        const delPlanId = (delPrep.details as any).planId as string;
        assert.equal((delPrep.details as any).approvalRequired, true);

        await assert.rejects(
            () => patchTool.run(delH.ctx, { confirm: delPlanId }),
            (err: unknown) => err instanceof CliError && err.errorType === 'CONFIRMATION_REQUIRED'
        );
        assert.deepEqual(delH.state.writes, []);

        const authorized = makeGuardHarness({
            configDir: dir,
            yes: true,
            policyPatch: {
                // Pure delete must not require `add` permission (no implicit history.createDocHistory)
                baseActions: { read: 'allow', add: 'deny', edit: 'allow', delete: 'confirm' },
                approval: { mode: 'exit', allowBypass: true, timeout: 5, autoOpen: false, openDebounceMs: 0 }
            }
        });
        await patchTool.run(authorized.ctx, { confirm: delPlanId });
        assert.deepEqual(authorized.state.writes.map(w => w.endpoint), ['/api/block/deleteBlock']);

        // 3. Post-approval staleness: doc mutates during approval window -> PLAN_STALE and 0 writes!
        const stalePrepH = makeGuardHarness({ configDir: dir, yes: true });
        const stalePrep = await patchTool.run(stalePrepH.ctx, { id: DOC, patch: `@@ delete ${P2}` });
        const stalePlanId = (stalePrep.details as any).planId as string;

        const staleConfirmH = makeGuardHarness({
            configDir: dir,
            yes: true,
            mutateAfterApproval() {
                staleConfirmH.state.p2Body = 'User modified P2 during approval!';
            }
        });
        await assert.rejects(
            () => patchTool.run(staleConfirmH.ctx, { confirm: stalePlanId }),
            (err: unknown) => err instanceof CliError && err.errorType === 'PLAN_STALE'
        );
        assert.deepEqual(staleConfirmH.state.writes, []);

        // Stale plan cannot be replayed
        await assert.rejects(
            () => patchTool.run(staleConfirmH.ctx, { confirm: stalePlanId }),
            (err: unknown) => err instanceof CliError && err.errorType === 'PLAN_ALREADY_USED'
        );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('confirm re-authorizes tightened policy, enforces allowBypass=false, and blocks workspace mismatch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'siyuan-patch-reauth-'));
    try {
        // Prepare when allowed
        const prepH = makeGuardHarness({ configDir: dir });
        const prep = await patchTool.run(prepH.ctx, { id: DOC, patch: `@@ set ${P1}\nUpdated` });
        const planId = (prep.details as any).planId as string;

        // Wrong workspace rejected before execution
        const wrongWsH = makeGuardHarness({ configDir: dir, workspaceName: 'other-ws' });
        await assert.rejects(
            () => patchTool.run(wrongWsH.ctx, { confirm: planId }),
            (err: unknown) => err instanceof CliError && err.errorType === 'PLAN_WORKSPACE_MISMATCH'
        );

        // Policy tightened to readonly before confirm -> denied with 0 writes
        const tightenedH = makeGuardHarness({
            configDir: dir,
            policyPatch: {
                baseActions: { read: 'allow', add: 'allow', edit: 'allow', delete: 'confirm' },
                readonly: { docs: [DOC] },
                approval: { mode: 'exit', allowBypass: true, timeout: 5, autoOpen: false, openDebounceMs: 0 }
            }
        });
        await assert.rejects(
            () => patchTool.run(tightenedH.ctx, { confirm: planId }),
            (err: unknown) => err instanceof CliError && err.code === ExitCode.PERMISSION
        );
        assert.deepEqual(tightenedH.state.writes, []);

        // allowBypass=false ignores --yes on delete confirm
        const delPrep = await patchTool.run(prepH.ctx, { id: DOC, patch: `@@ delete ${P2}` });
        const delPlanId = (delPrep.details as any).planId as string;
        const strictApprovalH = makeGuardHarness({
            configDir: dir,
            yes: true,
            policyPatch: {
                baseActions: { read: 'allow', add: 'allow', edit: 'allow', delete: 'confirm' },
                approval: { mode: 'exit', allowBypass: false, timeout: 5, autoOpen: false, openDebounceMs: 0 }
            }
        });
        await assert.rejects(
            () => patchTool.run(strictApprovalH.ctx, { confirm: delPlanId }),
            (err: unknown) => err instanceof CliError && err.errorType === 'CONFIRMATION_REQUIRED'
        );
        assert.deepEqual(strictApprovalH.state.writes, []);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('broker cancellation consumes the plan as rejected so it cannot be replayed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'siyuan-patch-broker-cancel-'));
    const prior = process.env.SIYUAN_CLI_CONFIG;
    process.env.SIYUAN_CLI_CONFIG = dir;
    const h = makeGuardHarness({
        configDir: dir,
        policyPatch: {
            baseActions: { read: 'allow', add: 'allow', edit: 'allow', delete: 'confirm' },
            approval: { mode: 'broker', autoOpen: false, timeout: 5, allowBypass: false }
        }
    });
    const server = createServer(async (req, res) => {
        res.setHeader('content-type', 'application/json');
        if (req.url === '/api/approval/status') return res.end('{"running":true}');
        if (req.url === '/api/approval/requests' && req.method === 'POST') {
            for await (const _chunk of req) { /* drain */ }
            return res.end(JSON.stringify({
                requestId: 'apr_cancel',
                status: 'pending',
                url: 'http://127.0.0.1/approval',
                expiresAt: new Date(Date.now() + 5000).toISOString()
            }));
        }
        if (req.url?.startsWith('/api/approval/requests/apr_cancel/wait')) {
            return res.end(JSON.stringify({ status: 'cancelled', actor: 'human-cli', decidedAt: new Date().toISOString() }));
        }
        res.writeHead(404).end();
    });
    try {
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        assert.ok(address && typeof address !== 'string');
        ensureApprovalStateDirs();
        writeBrokerState(process.pid, address.port, 'local-test');
        const prep = await patchTool.run(h.ctx, { id: DOC, patch: `@@ delete ${P2}` });
        const planId = (prep.details as any).planId as string;

        await assert.rejects(
            () => patchTool.run(h.ctx, { confirm: planId }),
            (e: unknown) => e instanceof CliError && e.errorType === 'APPROVAL_CANCELLED'
        );
        await assert.rejects(
            () => patchTool.run(h.ctx, { confirm: planId }),
            (e: unknown) => e instanceof CliError && e.errorType === 'PLAN_ALREADY_USED'
        );
        assert.deepEqual(h.state.writes, []);
    } finally {
        server.close();
        if (prior === undefined) delete process.env.SIYUAN_CLI_CONFIG;
        else process.env.SIYUAN_CLI_CONFIG = prior;
        rmSync(dir, { recursive: true, force: true });
    }
});

test('R2 lifecycle: .yml configPath, slim JSON preview, expired plan content erasure, and post-approval doc move rejection', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'siyuan-patch-r2-lifecycle-'));
    try {
        // 1. Non-.yaml config file path (./custom.yml) works cleanly and JSON preview omits internal arrays/bodies
        const h = makeGuardHarness({ configDir: dir });
        h.ctx.workspaceIdentity = {
            name: h.wsName,
            baseUrl: h.baseUrl,
            configPath: join(dir, 'custom.yml')
        };

        const prep = await patchTool.run(h.ctx, {
            id: DOC,
            patch: `@@ text ${P1}\n<<<\nOriginal\n===\nUpdated\n>>>\n\n@@ after ${P2}\nNew paragraph`
        });
        const details = prep.details as any;
        assert.equal(details.planReady, true);
        assert.match(String(details.planPath), /edit-plans/);
        // Slim JSON preview keeps verb/targetId/preview but drops internal preInsertParentChildren/oldBody/newData
        assert.equal(details.actions[0].verb, 'text');
        assert.equal(details.actions[0].oldBody, undefined);
        assert.equal(details.actions[0].newData, undefined);
        assert.equal(details.actions[1].verb, 'after');
        assert.equal(details.actions[1].preInsertParentChildren, undefined);

        // 2. Expired plan claim erases stored note contents on disk before throwing PLAN_EXPIRED
        const planPath = details.planPath as string;
        const planId = details.planId as string;
        const raw = JSON.parse(readFileSync(planPath, 'utf8'));
        raw.expiresAt = new Date(Date.now() - 60_000).toISOString();
        const expiredJson = JSON.stringify(raw);
        // Re-save under its content-addressed handle so integrity check passes before expiry check
        const expiredPlanDir = join(dir, 'edit-plans');
        const { createHash } = await import('node:crypto');
        const expiredId = `ep_${createHash('sha256').update(expiredJson).digest('hex').slice(0, 24)}`;
        const expiredPath = join(expiredPlanDir, `${expiredId}.json`);
        writeFileSync(expiredPath, expiredJson);

        await assert.rejects(
            () => patchTool.run(h.ctx, { confirm: expiredId }),
            (err: unknown) => err instanceof CliError && err.errorType === 'PLAN_EXPIRED'
        );
        assert.equal(readFileSync(expiredPath, 'utf8'), 'used:stale');

        // 3. Document moved to another notebook before confirm triggers PLAN_STALE even with cached permission IDs
        const origCall = h.ctx.callEndpoint;
        h.ctx.callEndpoint = async (endpoint: string, payload: unknown, opts?: any) => {
            if (endpoint === 'block.getBlockInfo') {
                return { rootID: DOC, rootTitle: 'Harness Doc', box: 'nb-readonly', path: `/${DOC}.sy` } as any;
            }
            return origCall(endpoint, payload, opts);
        };
        await assert.rejects(
            () => patchTool.run(h.ctx, { confirm: planId }),
            (err: unknown) => err instanceof CliError && err.errorType === 'PLAN_STALE'
        );
        assert.deepEqual(h.state.writes, []);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
