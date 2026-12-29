---
title: CLI Overview
slug: cli-overview
summary: Command structure, flags, input sources, and error handling for siyuan-cli.
---

# CLI Overview

Invocation, output, and error mechanics shared by all commands. Configuration → `workspace-config.md`; permission, approval, and raw API risk → `permission.md`; extension authoring → `extension.md`.

## Endpoints and tools

Endpoint id `<group>.<name>` derives from kernel path `/api/<group>/<name>`.

```bash
siyuan-cli api query.sql "SELECT id, hpath FROM blocks WHERE type='d' LIMIT 5"
siyuan-cli api block.getBlockKramdown --id <block-id>
siyuan-cli api list [--group block]          # then: api describe <id> · api <id> --help
siyuan-cli tool list                          # then: tool describe <id> · tool <id> --help
siyuan-cli tool get-block-content <id> --range context --limit 7 --showId true
```

`-j <json>` seeds a payload; `-f <file>` replaces it (`-f -` reads stdin). Positional and `--field` values then override fields before schema defaults and validation (`PAYLOAD_INVALID`). Discovery commands list classification/severity (endpoint metadata, not approval policy).

`siyuan-cli api raw <endpoint> -j '<json>'` calls an endpoint outside the registry. The standalone `allowRawApi` allowlist gates it; enforcement, risks, and failure codes are in `permission.md` §`allowRawApi` boundary. Raw prints the unwrapped kernel `data` as JSON on stdout and ignores `--print` mode.

## Output modes

Use `--print json` to automate calls to registered API endpoints and workflow tools, or `--print compact` for readable text. The discovery commands `api list`, `api describe`, `tool list`, and `tool describe`, along with `api raw`, already return JSON. They keep their own response shapes and do not wrap the result in `{ ok, data, extra }`, even with `--print json`.

| Commands | stdout | `--print` |
|----------|--------|-----------|
| `api <endpoint>`, `tool <id>`, `current *`, `config explain`, `config migrate` | compact text by default | `compact` or `json`; `json` prints `{ ok, data, extra }` |
| `api list`/`describe`, `api raw`, `tool list`/`describe`, `workspace *`, public `approval` commands, `skill install`/`uninstall` | fixed JSON | accepted; does not change stdout |
| `skill list`/`read`/`targets`, `extension init`/`list`/`cache`, any `--help` | fixed output (`extension init` prints JSON) | rejected with `PRINT_MODE_UNSUPPORTED` |

`--print json` is a promise: stdout is JSON or the command fails with empty stdout. Unknown or valueless `--print` fails with `PRINT_MODE_INVALID`; it never falls back to text. `--print` is invocation-scoped: `--print json` and `--print=json` work before or after the command name. The last occurrence wins. Put `--` after the complete command name and its options to pass literal positional values.

## Endpoint and tool options

Place command options after the full command name, as in `siyuan-cli api notebook.lsNotebooks --workspace local`. Use the exact, case-sensitive option names and explicitly listed aliases from `--help`; do not convert between camelCase, hyphens, or underscores. For example, use `--baseUrl`, not `--base-url`. Boolean options also accept `--no-<name>` to disable them, with the name or alias spelled exactly as declared.

Registered `api <endpoint>` and `tool <id>` accept:

| Flag | Short | Meaning |
|------|-------|---------|
| `--workspace` | `-w` | Override active workspace name |
| `--baseUrl` | | Ad-hoc kernel URL; skips workspace selection, project overlay, and binding |
| `--token` | | Override authentication token |
| `--config` | | Override config file path |
| `--dry-run` | | For write-like or transport endpoints, return `{ dryRun, endpoint, payload, wouldRequestApproval }` without sending the operation; guard lookups and ordinary reads can still contact the kernel. Workflow tools may read or plan locally. |
| `--yes` | `-y` | Bypass approval when resolved `approval.allowBypass` is true; otherwise ignored (`YES_BYPASSED`) |
| `--debug` | | Emit endpoint, payload, and curl-equivalent preview |
| `--json` | `-j` | Whole payload/input as inline JSON |
| `--file` | `-f` | Whole payload/input from JSON file; `-` reads stdin |

`api raw` accepts `--workspace`, `--baseUrl`, `--token`, `--config`, `-j`, and `-f`, but has no approval, dry-run, debug, or formatting controls.

## Input sources

Per-field value syntax is available only where `<command> --help` lists the source in `INPUT SOURCES`. Without that declaration, use a literal value or whole-payload `-j`/`-f`.

| Syntax | Meaning |
|--------|---------|
| `plain text` | Literal value |
| `@file:./path` | Read file content, resolved from cwd |
| `@stdin` or `-` | Read stdin once per invocation |
| `@env:VAR_NAME` | Read environment variable |
| `@@file:...` | Escape: pass `@file:...` literally |

Constraints: stdin is single-use across `@stdin` fields and `-f -` (`STDIN_CONFLICT`); `@stdin` with a terminal fails `STDIN_IS_TTY`; an unset `@env` target fails `ENV_NOT_SET`; unreadable files fail `FILE_READ_ERROR`. In PowerShell (`pwsh`), quote `'@stdin'`, `'@file:./path'`, and `'@env:VAR'` (unquoted `@name` is parsed as PowerShell splatting and fails with `OPTION_VALUE_REQUIRED`).

```bash
# Heredoc (bash) / here-string (PowerShell @'...'@): preferred multiline input
siyuan-cli api query.sql --stmt @stdin <<'EOF'
SELECT id, content
FROM blocks
WHERE type = 'd' AND content LIKE '%keyword%'
LIMIT 10
EOF

# Multiple large inputs: one file per parameter
siyuan-cli tool update-block --blocks @file:./updates.json --yes
```

## Git Bash / MSYS paths

Git Bash/MSYS may rewrite arguments starting with `/` into Windows paths before the CLI sees them. This breaks SiYuan virtual paths such as `--path "/TestDoc"`. Disable conversion for the command, or double the leading slash:

```bash
MSYS_NO_PATHCONV=1 siyuan-cli api filetree.getIDsByHPath --notebook <id> --path "/TestDoc"
siyuan-cli api filetree.getIDsByHPath --notebook <id> --path //TestDoc
```

## Errors and diagnostics

On failure, stdout stays empty. Look for the JSON error on stderr alongside any earlier diagnostics:

```json
{"error":"WORKSPACE_NOT_FOUND","message":"...","hint":"Run `siyuan-cli workspace list`..."}
```

`error` and `message` are present; `hint` and `details` are optional. Exit codes are coarse categories; branch on the `error` field for stable distinctions.

| Exit | Category | Typical cause |
|------|----------|---------------|
| 0 | Success | — |
| 1 | General | Kernel error, invalid input, approval failure, block not found |
| 2 | Config | Missing/invalid config or workspace, project-file error |
| 3 | Network | Connection refused, timeout, verification failed |
| 4 | Auth | Kernel rejected the token (401) |
| 5 | Permission | Endpoint, content, or raw endpoint denied by policy |

| `error` | Exit | Action |
|---------|------|--------|
| `OPTION_MISPLACED`, `UNKNOWN_OPTION`, `OPTION_VALUE_REQUIRED`, `OPTION_VALUE_INVALID` | 1 | Fix the option before retrying: move it after the specific command, use that command's supported options, or supply a valid value |
| `INVALID_JSON`, `PAYLOAD_INVALID`, `FILE_READ_ERROR`, `STDIN_CONFLICT`, `STDIN_IS_TTY`, `ENV_NOT_SET` | 1 | Fix invocation input before retrying |
| `PRINT_MODE_INVALID`, `PRINT_MODE_UNSUPPORTED` | 1 | Use a supported mode, or drop `--print` |
| `APPROVAL_*` | 1 | See `permission.md` §Approval failures |
| `KERNEL_ERROR` | 1 | Surface the kernel message; likely a data-level problem |
| `BLOCK_NOT_FOUND` | 1 | Verify the block id exists |
| `NO_WORKSPACE`, `WORKSPACE_NOT_FOUND`, `PROJECT_CONFIG_*` | 2 | Fix config/workspace selection |
| `ECONNREFUSED`, `ETIMEDOUT`, `VERIFY_FAILED` | 3 | Start/reach the kernel or check its URL |
| `UNAUTHORIZED` | 4 | Check the token |
| `ENDPOINT_DENIED`, `CONTENT_DENIED` | 5 | Review `permission.md`; inspect rules and target scope |

Successful commands may also emit JSON-line diagnostics on stderr. Under `--print json`, captured warnings, notices, debug records, and approval events appear in `extra` (`warnings`, `notices`, `debug`, `approvals`); `APPROVAL_PENDING` events are still written to stderr.

| `warning` field | Meaning | Agent action |
|-----------------|---------|--------------|
| `CONTENT_FILTERED` | Permission filtering removed response items or fields | Treat stdout as valid but incomplete; do not infer absence |
| `IMPLICIT_WORKSPACE` | Non-read or high-severity call used `config.current`, not an explicit anchor | Confirm target workspace before proceeding |

```bash
siyuan-cli api <id> --debug        # logs the payload; does NOT prevent execution
siyuan-cli api <id> ... --dry-run  # preview write intent without sending
siyuan-cli current which           # workspace selection; see workspace-config.md
```

`siyuan-cli skill read` prints the resource manifest; address resources by exact manifest paths (e.g. `recipes/find-target.md`). Unmatched paths fail with `SKILL_RESOURCE_NOT_FOUND`.
