/**
 * Process-level contract for `--print`:
 *
 * - `--print json` never yields text on stdout, and failures never yield
 *   anything on stdout;
 * - typo'd print modes fail instead of silently downgrading to compact;
 * - fixed JSON commands keep their output, and commands that do not accept
 *   `--print` reject it rather than falling back to a different format.
 *
 * All cases here are kernel-free: they fail at argument parsing or print-mode
 * validation, before any Kernel request.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const repoRoot = process.cwd();
const configRoot = mkdtempSync(join(tmpdir(), 'siyuan-cli-print-mode-'));

function runCli(...args: string[]) {
    return spawnSync(
        process.execPath,
        ['--import', 'tsx', join(repoRoot, 'src', 'cli.ts'), ...args],
        {
            cwd: repoRoot,
            encoding: 'utf-8',
            env: { ...process.env, SIYUAN_CLI_CONFIG: configRoot }
        }
    );
}

function stderrError(result: { stderr: string }): Record<string, unknown> {
    return JSON.parse(result.stderr.trim()) as Record<string, unknown>;
}

test.after(() => {
    rmSync(configRoot, { recursive: true, force: true });
});

test('failure keeps stdout empty and reports one JSON object on stderr', () => {
    const cases: [string[], string][] = [
        [['api', 'no.such.endpoint', '--print', 'json'], 'Unknown command'],
        [['no.such.command', '--print', 'json'], 'Unknown command'],
        [['api', 'query.sql', '--print', 'xml'], 'Unknown print mode'],
        [['api', 'query.sql', '--print', 'JSON'], 'Unknown print mode'],
        [['api', 'query.sql', '--print'], 'Missing value'],
        [['api', '--print=xml', 'query.sql'], 'Unknown print mode']
    ];

    for (const [args, expectedMessage] of cases) {
        const result = runCli(...args);
        const error = stderrError(result);
        assert.notEqual(result.status, 0, args.join(' '));
        assert.equal(result.stdout, '', `${args.join(' ')}: stdout must stay empty`);
        assert.match(String(error.message), new RegExp(expectedMessage));
        assert.ok(error.hint, `${args.join(' ')}: error must carry a hint`);
    }
});

test('print-mode errors are machine-readable', () => {
    const invalid = stderrError(runCli('api', 'query.sql', '--print', 'xml'));
    assert.equal(invalid.error, 'PRINT_MODE_INVALID');

    const unsupported = stderrError(runCli('skill', 'list', '--print', 'json'));
    assert.equal(unsupported.error, 'PRINT_MODE_UNSUPPORTED');
});

test('commands with fixed output reject --print instead of ignoring it', () => {
    const cases: Array<[string[], string[]]> = [
        [['skill', 'list'], ['--print', 'json']],
        [['skill', 'targets'], ['--print', 'json']],
        [['extension', 'list'], ['--print', 'json']],
        [['extension', 'cache'], ['--print', 'json']],
        [['extension', 'init'], ['--print', 'json']],
        [['api', 'list', '--help'], ['--print', 'json']],
        // citty drops options that precede the leaf command; the invocation-level
        // guard must still see them.
        [['skill', '--print=json', 'list'], []],
        [['--print=json', 'skill', 'list'], []],
    ];

    for (const [args, printArgs] of cases) {
        const result = runCli(...args, ...printArgs);
        assert.notEqual(result.status, 0, args.join(' '));
        assert.equal(result.stdout, '', `${args.join(' ')}: stdout must stay empty`);
        assert.equal(stderrError(result).error, 'PRINT_MODE_UNSUPPORTED');
    }
});

test('fixed JSON commands keep their output with either print mode', () => {
    const command = ['api', 'list', '--group', 'notebook'];
    const defaultOutput = runCli(...command);
    assert.equal(defaultOutput.status, 0, defaultOutput.stderr);
    const parsed = JSON.parse(defaultOutput.stdout) as unknown;
    assert.ok(Array.isArray(parsed));
    assert.ok((parsed as unknown[]).length > 0);
    for (const [placement, args] of [
        ['root', ['--print', 'json', ...command]],
        ['group', ['api', '--print', 'json', ...command.slice(1)]],
        ['command', [...command, '--print', 'compact']]
    ] as const) {
        const result = runCli(...args);
        assert.equal(result.status, 0, `${placement}: ${result.stderr}`);
        assert.equal(result.stdout, defaultOutput.stdout);
    }
});

test('--print placement does not change a dual-mode command result', () => {
    // A write endpoint with --dry-run short-circuits before any Kernel request,
    // so this stays kernel-free.
    const envelope = runCli(
        'api', '--print=json',
        'notebook.createNotebook',
        '--name', 'contract-test',
        '--dry-run',
        '--baseUrl', 'http://127.0.0.1:1'
    );
    assert.equal(envelope.status, 0, envelope.stderr);
    const parsed = JSON.parse(envelope.stdout) as {
        ok: boolean;
        data: { dryRun: boolean };
    };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.data.dryRun, true);

    const compact = runCli(
        'api',
        'notebook.createNotebook',
        '--name', 'contract-test',
        '--dry-run',
        '--baseUrl', 'http://127.0.0.1:1'
    );
    assert.equal(compact.status, 0, compact.stderr);
    assert.throws(() => JSON.parse(compact.stdout));
});

test('tokens after -- are positional and never read as --print', () => {
    for (const literal of ['--print=json', '--help']) {
        const result = runCli('skill', 'read', '--', literal);
        assert.equal(stderrError(result).error, 'SKILL_RESOURCE_NOT_FOUND');
    }
});

test('same command without --print still writes its text output', () => {
    const result = runCli('skill', 'list');
    assert.equal(result.status, 0, result.stderr);
    assert.notEqual(result.stdout, '');
    assert.throws(() => JSON.parse(result.stdout), /Unexpected|JSON/);
});
