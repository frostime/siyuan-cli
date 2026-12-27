import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'pathe';
import { getEditPlanDir } from '@/workspace/paths.js';
import { CliError, ExitCode } from '@/shared/errors.js';
import type { PlanStatus, StoredEditPlan } from './types.js';

export const DEFAULT_PLAN_TTL_MS = 15 * 60 * 1000;
const PLAN_ID_RE = /^ep_[0-9a-f]{24}$/;

export function generatePlanId(): string {
    return `ep_${randomBytes(12).toString('hex')}`;
}

export function computeWorkspaceFingerprint(workspaceName: string, baseUrl: string): string {
    return createHash('sha256').update(`${workspaceName}\n${baseUrl.replace(/\/+$/, '')}`).digest('hex');
}

// The draft's random ID salts the digest. The public handle identifies *exactly*
// the previewed calls, not a mutable list of endpoints read from disk on confirm.
function handleFor(raw: string): string {
    return `ep_${createHash('sha256').update(raw).digest('hex').slice(0, 24)}`;
}

function pruneExpiredPlans(dir: string): void {
    // A crashed process can leave a lock. Never unlock a still-valid plan:
    // discard both expired artifacts, without trying to resume uncertain writes.
    const cutoff = Date.now() - 2 * DEFAULT_PLAN_TTL_MS;
    for (const name of readdirSync(dir)) {
        if (!/^ep_[0-9a-f]{24}\.(json|lock)$/.test(name)) continue;
        const path = join(dir, name);
        try {
            if (statSync(path).mtimeMs < cutoff) rmSync(path, { force: true });
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        }
    }
}

export function saveEditPlan(draft: StoredEditPlan, configDir?: string) {
    const dir = getEditPlanDir(configDir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    pruneExpiredPlans(dir);
    const raw = JSON.stringify(draft);
    const planId = handleFor(raw);
    const planPath = join(dir, `${planId}.json`);
    writeFileSync(planPath, raw, { flag: 'wx', mode: 0o600 });
    return { plan: { ...draft, planId }, planPath };
}

export function checkPlanExpiry(plan: StoredEditPlan): void {
    if (!(Date.parse(plan.expiresAt) > Date.now())) {
        throw new CliError(ExitCode.GENERAL, 'PLAN_EXPIRED', `Plan ${plan.planId} has expired.`,
            'Re-read the target and prepare a new patch.');
    }
}

export function claimEditPlan(opts: {
    planId: string;
    workspaceName: string;
    workspaceFingerprint: string;
    configDir?: string;
}) {
    const { planId, workspaceName, workspaceFingerprint, configDir } = opts;
    if (!PLAN_ID_RE.test(planId)) {
        throw new CliError(ExitCode.GENERAL, 'INVALID_PLAN_ID', 'Expected a plan ID returned by tool patch.');
    }
    const dir = getEditPlanDir(configDir);
    const file = join(dir, `${planId}.json`);
    const lock = join(dir, `${planId}.lock`);
    try {
        writeFileSync(lock, '', { flag: 'wx', mode: 0o600 });
    } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'EEXIST') {
            throw new CliError(ExitCode.GENERAL, 'PLAN_ALREADY_CLAIMED', `Plan ${planId} is already claimed.`,
                'Do not replay it. Inspect the live document if another process was interrupted.');
        }
        if (code === 'ENOENT') throw new CliError(ExitCode.GENERAL, 'PLAN_NOT_FOUND', `Plan ${planId} was not found.`);
        throw err;
    }

    const releaseLock = () => rmSync(lock, { force: true });
    try {
        const raw = readFileSync(file, 'utf8');
        if (raw.startsWith('used:')) {
            throw new CliError(ExitCode.GENERAL, 'PLAN_ALREADY_USED', `Plan ${planId} was consumed (${raw.slice(5)}).`,
                'Re-read the document before preparing another patch.');
        }
        if (handleFor(raw) !== planId) {
            throw new CliError(ExitCode.GENERAL, 'PLAN_CORRUPTED', 'Stored plan differs from its preview. Prepare a new patch.');
        }
        const plan = JSON.parse(raw) as StoredEditPlan;
        if (plan.schemaVersion !== 1 || plan.status !== 'ready') {
            throw new CliError(ExitCode.GENERAL, 'PLAN_INVALID', 'Unsupported or invalid plan. Prepare a new patch.');
        }
        if (plan.workspaceName !== workspaceName || plan.workspaceFingerprint !== workspaceFingerprint) {
            throw new CliError(ExitCode.PERMISSION, 'PLAN_WORKSPACE_MISMATCH',
                `Plan ${planId} does not belong to the current workspace.`);
        }
        plan.planId = planId;
        if (!(Date.parse(plan.expiresAt) > Date.now())) {
            // Erase expired note contents immediately while keeping replay detection,
            // and opportunistically prune other expired artifacts.
            writeFileSync(file, 'used:stale', { mode: 0o600 });
            try {
                pruneExpiredPlans(dir);
            } catch {
                // best-effort cleanup
            }
            checkPlanExpiry(plan);
        }
        plan.status = 'executing';
        return {
            plan,
            markStatus(status: Exclude<PlanStatus, 'executing'>) {
                // A pre-write confirmation prompt may leave the original file retryable.
                // For all terminal outcomes, forget note contents but retain replay detection.
                if (status !== 'ready') writeFileSync(file, `used:${status}`, { mode: 0o600 });
                plan.status = status;
            },
            releaseLock
        };
    } catch (err) {
        releaseLock();
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            throw new CliError(ExitCode.GENERAL, 'PLAN_NOT_FOUND', `Plan ${planId} was not found.`);
        }
        throw err;
    }
}
