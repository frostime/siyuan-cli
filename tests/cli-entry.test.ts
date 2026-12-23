import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const repoRoot = process.cwd();
const configRoot = mkdtempSync(join(tmpdir(), 'siyuan-cli-entry-'));

function runCli(...args: string[]) {
    return spawnSync(
        process.execPath,
        ['--import', import.meta.resolve('tsx'), join(repoRoot, 'src', 'cli.ts'), ...args],
        {
            cwd: configRoot,
            encoding: 'utf-8',
            env: {
                ...process.env,
                SIYUAN_CLI_CONFIG: configRoot,
                TSX_TSCONFIG_PATH: join(repoRoot, 'tsconfig.json')
            }
        }
    );
}

test.after(() => {
    rmSync(configRoot, { recursive: true, force: true });
});

test('package publishes canonical and compatibility bin names through the same launcher', () => {
    const pkg = JSON.parse(
        readFileSync(join(repoRoot, 'package.json'), 'utf-8')
    );
    assert.deepEqual(pkg.bin, {
        'siyuan-cli': './bin/siyuan.mjs',
        siyuan: './bin/siyuan.mjs'
    });
});

test('root help identifies the canonical command', () => {
    const result = runCli('--help');
    assert.equal(result.status, 0, result.stderr);
    assert.match(
        result.stdout,
        /siyuan-cli current\|workspace\|config\|api\|tool\|skill\|approval\|extension/
    );
    assert.doesNotMatch(result.stdout, /\bsiyuan workspace\|api/);
});

test('history endpoint minimum kernel version appears in help and API list', () => {
    const endpointHelp = runCli(
        'api',
        'history.createDocHistory',
        '--help'
    );
    assert.equal(endpointHelp.status, 0, endpointHelp.stderr);
    assert.match(endpointHelp.stdout, /Requires SiYuan kernel >=3\.7\.0/);

    const groupedHelp = runCli('api', '-h');
    assert.equal(groupedHelp.status, 0, groupedHelp.stderr);
    assert.match(
        groupedHelp.stdout,
        /history\.createDocHistory.*requires kernel >=3\.7\.0/
    );

    const list = runCli('api', 'list');
    assert.equal(list.status, 0, list.stderr);
    const history = (
        JSON.parse(list.stdout) as Array<{
            id: string;
            minKernelVersion?: string;
        }>
    ).find((entry) => entry.id === 'history.createDocHistory');
    assert.equal(history?.minKernelVersion, '3.7.0');
});

test('custom API, tool, extension, endpoint, and tool help use the canonical command', () => {
    const cases = [
        {
            args: ['api', '-h'],
            expected: /siyuan-cli api <command> \[OPTIONS\]/
        },
        {
            args: ['tool', '-h'],
            expected: /siyuan-cli tool <command> \[OPTIONS\]/
        },
        {
            args: ['extension', '-h'],
            expected: /siyuan-cli extension <command>/
        },
        {
            args: ['api', 'query.sql', '--help'],
            expected: /siyuan-cli api query\.sql/
        },
        {
            args: ['tool', 'get-block-content', '--help'],
            expected: /siyuan-cli tool get-block-content/
        }
    ];

    for (const { args, expected } of cases) {
        const result = runCli(...args);
        assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
        assert.match(result.stdout, expected);
    }
});

test('skill install rejects bad agent ids, removed flags, and conflicting scopes', () => {
    const failures: [string[], RegExp][] = [
        [['skill', 'install', '--agent', 'bogus'], /SKILL_AGENT_UNKNOWN/],
        [['skill', 'install', '--target', 'claude'], /SKILL_FLAG_REMOVED/],
        [['skill', 'install', '--global', '--project'], /SKILL_SCOPE_CONFLICT/]
    ];

    for (const [args, expected] of failures) {
        const result = runCli(...args);
        const output = `${result.stdout}${result.stderr}`;
        assert.notEqual(result.status, 0, `${args.join(' ')}: ${output}`);
        assert.match(output, expected);
    }

    // Nothing was installed, so no install registry was created.
    assert.ok(!existsSync(join(configRoot, 'skill-installs.json')));
});

test('options misplaced before a command cannot fall back to the default workspace or execute', () => {
    const cases = [
        { args: ['--workspace', 'local', 'api', 'notebook.lsNotebooks'], option: '--workspace' },
        { args: ['api', '--workspace=local', 'notebook.lsNotebooks'], option: '--workspace' },
        { args: ['tool', '-w', 'local', 'get-block-info', 'block-id'], option: '-w' },
        { args: ['api', '--dry-run', 'notebook.createNotebook', '--name', 'never-create'], option: '--dry-run' },
        { args: ['api', '--', 'list', '--group', 'notebook'], option: '--' }
    ];
    for (const { args, option } of cases) {
        const result = runCli(...args);
        assert.equal(result.status, 1, result.stderr);
        assert.equal(result.stdout, '');
        const error = JSON.parse(result.stderr);
        assert.equal(error.error, 'OPTION_MISPLACED', result.stderr);
        assert.ok(error.message.includes(option));
        assert.match(error.hint, /after/i);
    }
});

test('unsupported or mistyped options fail before the selected command runs', () => {
    const cases = [
        { args: ['current', 'which', '--workspace', 'local'], option: '--workspace' },
        { args: ['api', 'list', '--workspace=local'], option: '--workspace' },
        { args: ['api', 'notebook.createNotebook', '--name', 'never-create', '--dry-rnu'], option: '--dry-rnu' },
        { args: ['api', 'notebook.createNotebook', '--name', 'never-create', '--dryRun'], option: '--dryRun' },
        { args: ['api', 'raw', 'system.version', '--dry-run'], option: '--dry-run' }
    ];
    for (const { args, option } of cases) {
        const result = runCli(...args);
        assert.equal(result.status, 1, result.stderr);
        assert.equal(result.stdout, '');
        const error = JSON.parse(result.stderr);
        assert.equal(error.error, 'UNKNOWN_OPTION', result.stderr);
        assert.ok(error.message.includes(option));
        assert.match(error.hint, /--help|--workspace/);
    }
});

test('a workspace lookup error requires a workspace name, not just the presence of the flag', () => {
    const command = ['api', 'notebook.lsNotebooks'];
    for (const args of [['--workspace'], ['--workspace='], ['-w', '--print', 'json', 'not-a-value']]) {
        const result = runCli(...command, ...args);
        assert.equal(result.status, 1, result.stderr);
        assert.equal(result.stdout, '');
        const error = JSON.parse(result.stderr);
        assert.equal(error.error, 'OPTION_VALUE_REQUIRED', result.stderr);
        assert.match(error.hint, /--workspace\s+<name>/);
    }
    for (const args of [['--workspace=not-configured'], ['-w', 'not-configured']]) {
        const result = runCli(...command, ...args);
        assert.equal(result.status, 2, result.stderr);
        const error = JSON.parse(result.stderr);
        assert.equal(error.error, 'WORKSPACE_NOT_FOUND', result.stderr);
        assert.match(error.message, /not-configured/);
    }
});

test('an empty option cannot select default migration targets', () => {
    const result = runCli('config', 'migrate', '--file=', '--dry-run');
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    const error = JSON.parse(result.stderr);
    assert.equal(error.error, 'OPTION_VALUE_REQUIRED');
    assert.match(error.message, /--file/);
});

test('a later boolean negation is honored rather than treated as truthy', () => {
    const result = runCli('skill', 'install', '--global', '--no-global', '--project', '--dry-run', '--agent', 'pi');
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.dryRun, true);
    assert.equal(output.targets[0].scope, 'project');
});

test('an empty shell variable cannot enable a boolean option', () => {
    const result = runCli('api', 'notebook.createNotebook', '--name', 'never-create', '--dry-run', '--yes', '');
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    const error = JSON.parse(result.stderr);
    assert.equal(error.error, 'OPTION_VALUE_INVALID');
    assert.match(error.message, /--yes/);
});
