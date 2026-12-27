/**
 * Workspace-bound ephemeral plan store with atomic cross-process claim locking.
 *
 * - Never stores credentials or tokens (workspace binding uses SHA-256 of name + baseUrl).
 * - Uses `open(lockPath, 'wx')` (`O_CREAT | O_EXCL`) so concurrent `--confirm` invocations
 *   across separate CLI processes cannot both execute the same plan.
 * - Rejects expired, wrong-workspace, already-claimed, or terminal plans.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
    mkdirSync,
    openSync,
    closeSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync
} from 'node:fs';
import { join } from 'pathe';
import { getEditPlanDir } from '@/workspace/paths.js';
import { CliError, ExitCode } from '@/shared/errors.js';
import type { PlanStatus, StoredEditPlan } from './types.js';

export const DEFAULT_PLAN_TTL_MS = 15 * 60 * 1000;
const PLAN_ID_RE = /^ep_[0-9a-f]{12}$/;

export function generatePlanId(): string {
    return `ep_${randomBytes(6).toString('hex')}`;
}

export function computeWorkspaceFingerprint(workspaceName: string, baseUrl: string): string {
    return createHash('sha256')
        .update(`${workspaceName}\n${baseUrl.replace(/\/+$/, '')}`)
        .digest('hex')
        .slice(0, 24);
}

export function validatePlanId(planId: string): void {
    if (!PLAN_ID_RE.test(planId)) {
        throw new CliError(
            ExitCode.GENERAL,
            'INVALID_PLAN_ID',
            `Invalid plan ID "${planId}".`,
            'Pass a plan ID returned by `siyuan-cli tool patch` (format: ep_<12 hex chars>).'
        );
    }
}

function resolvePlanDir(configDir?: string): string {
    return getEditPlanDir(configDir);
}

function planJsonPath(dir: string, planId: string): string {
    return join(dir, `${planId}.json`);
}

function planLockPath(dir: string, planId: string): string {
    return join(dir, `${planId}.lock`);
}

function pruneExpiredPlans(dir: string, nowMs: number): void {
    let entries: string[];
    try {
        entries = readdirSync(dir);
    } catch {
        return;
    }
    for (const name of entries) {
        if (!name.endsWith('.json')) continue;
        const full = join(dir, name);
        try {
            const parsed = JSON.parse(readFileSync(full, 'utf8')) as Partial<StoredEditPlan>;
            const expiresMs = parsed.expiresAt ? Date.parse(parsed.expiresAt) : 0;
            // Remove plans expired more than 5 minutes ago (and not actively executing)
            if (parsed.status !== 'executing' && expiresMs > 0 && nowMs - expiresMs > 5 * 60 * 1000) {
                rmSync(full, { force: true });
                const lock = full.replace(/\.json$/, '.lock');
                rmSync(lock, { force: true });
            }
        } catch {
            // Ignore unreadable/corrupt temp entries during opportunistic cleanup
        }
    }
}

export function saveEditPlan(
    plan: StoredEditPlan,
    opts?: { configDir?: string; nowMs?: number }
): string {
    validatePlanId(plan.planId);
    const dir = resolvePlanDir(opts?.configDir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    pruneExpiredPlans(dir, opts?.nowMs ?? Date.now());
    const filePath = planJsonPath(dir, plan.planId);
    writeFileSync(filePath, JSON.stringify(plan, null, 2) + '\n', {
        encoding: 'utf8',
        mode: 0o600
    });
    return filePath;
}

export function loadEditPlan(
    planId: string,
    opts?: { configDir?: string }
): StoredEditPlan {
    validatePlanId(planId);
    const dir = resolvePlanDir(opts?.configDir);
    const filePath = planJsonPath(dir, planId);
    let raw: string;
    try {
        raw = readFileSync(filePath, 'utf8');
    } catch {
        throw new CliError(
            ExitCode.GENERAL,
            'PLAN_NOT_FOUND',
            `Edit plan "${planId}" was not found.`,
            'Prepare a new patch with `siyuan-cli tool patch <doc-id> --patch ...`.'
        );
    }
    try {
        return JSON.parse(raw) as StoredEditPlan;
    } catch {
        throw new CliError(
            ExitCode.GENERAL,
            'PLAN_CORRUPTED',
            `Edit plan "${planId}" is unreadable or corrupted.`,
            'Prepare a new patch.'
        );
    }
}

export interface ClaimedPlanHandle {
    plan: StoredEditPlan;
    markStatus: (status: PlanStatus) => void;
    releaseLock: () => void;
}

/**
 * Atomically claim a stored edit plan for single execution across processes.
 *
 * Guarantees:
 * - Only one process can create `<planId>.lock` via `O_CREAT | O_EXCL` (`wx`).
 * - Verifies workspace binding, expiry, and `status === 'ready'` before transitioning to `executing`.
 * - Terminal states (`applied`, `failed`, `stale`, `rejected`) are never re-executable.
 */
export function claimEditPlan(opts: {
    planId: string;
    workspaceName: string;
    workspaceFingerprint: string;
    configDir?: string;
    nowMs?: number;
}): ClaimedPlanHandle {
    const { planId, workspaceName, workspaceFingerprint, configDir } = opts;
    validatePlanId(planId);
    const dir = resolvePlanDir(configDir);
    const filePath = planJsonPath(dir, planId);
    const lockPath = planLockPath(dir, planId);

    // Ensure plan exists before attempting lock so missing plans report PLAN_NOT_FOUND
    const existing = loadEditPlan(planId, { configDir });

    if (
        existing.workspaceName !== workspaceName ||
        existing.workspaceFingerprint !== workspaceFingerprint
    ) {
        throw new CliError(
            ExitCode.PERMISSION,
            'PLAN_WORKSPACE_MISMATCH',
            `Edit plan "${planId}" belongs to workspace "${existing.workspaceName}", not "${workspaceName}".`,
            'Switch to the original workspace or prepare a new patch in the current workspace.'
        );
    }

    if (existing.status === 'executing') {
        throw new CliError(
            ExitCode.GENERAL,
            'PLAN_ALREADY_CLAIMED',
            `Edit plan "${planId}" is already claimed and executing in another process.`,
            'Do not retry blindly. Wait and re-read the live document to inspect what was applied.'
        );
    }

    if (existing.status !== 'ready') {
        throw new CliError(
            ExitCode.GENERAL,
            'PLAN_ALREADY_USED',
            `Edit plan "${planId}" cannot be executed (current status: "${existing.status}").`,
            'Plans are single-use. Re-read the document and prepare a new patch if changes are still needed.'
        );
    }

    const nowMs = opts.nowMs ?? Date.now();
    if (Date.parse(existing.expiresAt) <= nowMs) {
        existing.status = 'stale';
        try {
            writeFileSync(filePath, JSON.stringify(existing, null, 2) + '\n', {
                encoding: 'utf8',
                mode: 0o600
            });
        } catch {
            // Best-effort status update
        }
        throw new CliError(
            ExitCode.GENERAL,
            'PLAN_EXPIRED',
            `Edit plan "${planId}" has expired (expired at ${existing.expiresAt}).`,
            'Re-read the document and prepare a new patch.'
        );
    }

    // Atomic cross-process exclusive lock creation
    let fd: number;
    try {
        fd = openSync(lockPath, 'wx', 0o600);
    } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'EEXIST') {
            throw new CliError(
                ExitCode.GENERAL,
                'PLAN_ALREADY_CLAIMED',
                `Edit plan "${planId}" is already claimed by another process.`,
                'Do not retry blindly. Wait and re-read the live document to check what was applied.'
            );
        }
        throw err;
    }
    try {
        writeFileSync(
            fd,
            JSON.stringify({ pid: process.pid, claimedAt: new Date(nowMs).toISOString() }) + '\n',
            'utf8'
        );
    } finally {
        closeSync(fd);
    }

    // Re-read inside lock to defend against TOCTOU between initial read and lock creation
    const plan = loadEditPlan(planId, { configDir });
    if (plan.status !== 'ready') {
        rmSync(lockPath, { force: true });
        throw new CliError(
            ExitCode.GENERAL,
            'PLAN_ALREADY_USED',
            `Edit plan "${planId}" was already consumed (status: "${plan.status}").`,
            'Re-read the live document and prepare a new patch if needed.'
        );
    }

    plan.status = 'executing';
    writeFileSync(filePath, JSON.stringify(plan, null, 2) + '\n', {
        encoding: 'utf8',
        mode: 0o600
    });

    let released = false;
    return {
        plan,
        markStatus(status: PlanStatus) {
            plan.status = status;
            writeFileSync(filePath, JSON.stringify(plan, null, 2) + '\n', {
                encoding: 'utf8',
                mode: 0o600
            });
        },
        releaseLock() {
            if (released) return;
            released = true;
            rmSync(lockPath, { force: true });
        }
    };
}
