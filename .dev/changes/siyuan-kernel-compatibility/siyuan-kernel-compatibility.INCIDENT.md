# Dev workspace write incident — 2026-12-21

## Disposition: user declined recovery; CLI defect fixed

At about `2026-12-21T21:59:00+08:00`, the Agent's `tmp/compat-main/verify-fast-pass.mjs` verification invoked `tool update-block --dry-run` using 80 existing paragraph IDs. The test payload replaced their Markdown with `dry-run only`. The CLI returned actual update results instead of a dry-run preview. A read-only SQL check confirmed **80 paragraph blocks across 16 documents** with that exact content and update timestamp `20261221215900` in the local `dev` workspace (SiYuan `3.8.10`).

The Agent caused these writes by testing an unverified write-tool dry-run against existing content. The user explicitly said the dev content is unimportant and recovery is unnecessary, and asked instead for the root cause and quality of the fix. **Do not investigate history/backups or restore content for this incident.** No restoration has been attempted. The code fix and its verification, not data recovery, are the remaining concern.

## Exact cause

citty `parseArgs` returns a Proxy. Its real property is `dry-run`, while a Proxy getter also lets `args.dryRun` read that value. In commit `7128600`, tool command execution changed from passing this Proxy directly to `createToolContext` to passing `{ ...args, print }`. Object spread copies own enumerable properties; it does not preserve Proxy getters. Consequently the new plain object has `dry-run: true`, but no `dryRun`. Both the tool's own preview branch and the endpoint pipeline inspect `ctx.args.dryRun`, saw `undefined`, and executed normally.

A direct reproduction with installed citty confirmed: `parsed.dryRun === true`, `Object.keys(parsed)` contains `dry-run`, but `{ ...parsed }.dryRun === undefined`. The defect was introduced by the object-spread boundary in `7128600`, not the kernel and not a tool-specific failure.

## Fix and verification

`src/tool/command.ts` now constructs an explicit canonical `GlobalArgs` object before creating the context. It maps `args['dry-run']` to `dryRun`, reads the other known global options explicitly, and uses `satisfies GlobalArgs`. It passes the same canonical object to result rendering. This follows the existing API command boundary and removes the spread plus `as any` at the context call; there is no per-tool fallback or added generic adapter.

`tests/tool-dry-run.test.ts` runs the real source CLI against an isolated HTTP fixture, not SiYuan. Before the fix it observed `/api/block/batchUpdateBlock` despite `--dry-run`; after the fix it observes no write request and receives the dry-run result. It also verifies that omitting the flag still executes one normal fixture update. An additional one-off boundary check confirmed `--no-dry-run` retains normal execution. These test the CLI parser, command normalization, tool branch and guarded endpoint path together; only the external kernel is replaced.

After the explicit normalization cleanup, 34 related tests, typecheck and build passed. The separate boundary probe produced 0 writes for `--dry-run`, 1 for omission and 1 for `--no-dry-run`, all against the isolated server. No real workspace write was repeated for this verification.

## Scratch evidence

The offending script is disabled at entry; do not reactivate it or use existing content as dummy edit targets. Ignored `tmp/compat-main/affected-blocks.json` contains the affected IDs and timestamps, not original content. `tmp/compat-main/dry-run-boundary-probe.mjs` and `dry-run-review-tests.log` record the isolated follow-up checks. Recovery work is closed by user choice; preserve this causal record so later sessions do not repeat the unsafe verification or misdiagnose the Proxy behavior.
