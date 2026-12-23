import test from 'node:test';
import assert from 'node:assert/strict';
import { runCommand } from 'citty';
import { validateCommandOptions } from '../src/shared/cli-options.js';
import { CliError } from '../src/shared/errors.js';

test('option names do not acquire undeclared spelling variants', () => {
    const cases = [
        { name: 'due_date', rejected: ['due-date', 'dueDate', 'Due_date'] },
        { name: 'dueDate', rejected: ['due-date', 'due_date', 'DueDate'] },
        { name: 'due-date', rejected: ['dueDate', 'due_date', 'Due-date'] }
    ];
    for (const { name, rejected } of cases) {
        for (const spelling of rejected) {
            assert.throws(
                () => validateCommandOptions('test', [`--${spelling}=tomorrow`], {
                    [name]: { type: 'string' }
                }),
                (error: unknown) => error instanceof CliError && error.errorType === 'UNKNOWN_OPTION',
                `${name} must not accept --${spelling}`
            );
        }
    }
});

test('exact names and explicitly declared aliases reach the value parser unchanged', async () => {
    for (const flag of ['--due_date', '--due-date', '-d']) {
        const definitions = {
            due_date: { type: 'string' as const, alias: ['due-date', 'd'] },
            startDate: { type: 'string' as const },
            'end-date': { type: 'string' as const }
        };
        let received: Record<string, unknown> | undefined;
        await runCommand({
            args: definitions,
            run: ({ args }) => { received = args; }
        }, {
            rawArgs: validateCommandOptions('test', [
                flag, 'Tomorrow_Morning', '--startDate=Monday', '--end-date=Friday'
            ], definitions)
        });
        assert.equal(received?.due_date, 'Tomorrow_Morning');
        assert.equal(received?.startDate, 'Monday');
        assert.equal(received?.['end-date'], 'Friday');
    }
});
