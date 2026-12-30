---
name: error-model
description: "Process-level error contract for structured stderr output, exit categories, agent handling, and framework warnings."
updated: 2026-12-30
scope:
  - /src/shared/errors.ts
  - /src/shared/permission.ts
  - /src/workspace/**
  - /src/api/guard.ts
  - /src/api/command.ts
  - /src/cli.ts
  - /src/approval/broker.ts
  - /src/tool/**
  - /src/approval/errors.ts
deprecated: false
replacement: ""
---

# Error Model

## Process contract

A failed CLI invocation writes one structured JSON object to stderr and exits non-zero. Normal results stay on stdout.

```json
{"error":"ENDPOINT_DENIED","message":"...","hint":"..."}
```

`error` is the machine-readable category, `message` is human-readable, `hint` is optional recovery guidance, and `details` carries structured context when the caller needs it. `CliError` in `src/shared/errors.ts` is the construction boundary; callers must not infer meaning from the human message.

Approval and warning events may also be emitted as JSON lines on stderr during an otherwise valid invocation. They do not replace the final result or final error.

## Output-mode contract

`--print json` promises JSON on stdout or a failure; it never degrades to text.

- Registered API endpoints, workflow tools, `current *`, and `config explain`/`migrate` implement both modes. The CLI reads `--print json` and `--print=json` before or after the command name; tokens after `--` stay positional. An unknown mode or missing value fails as `PRINT_MODE_INVALID` with empty stdout.
- Fixed-JSON commands (`api list`/`describe`/`raw`, `tool list`/`describe`, `workspace *`, public `approval` commands, and `skill install`/`uninstall`) accept `--print` without changing their output shapes.
- `skill list`/`read`/`targets`, `extension *`, and `--help` reject `--print` with `PRINT_MODE_UNSUPPORTED`.

## Command option errors

The CLI checks options against the selected command's argument definitions before it runs the command. An invalid option fails with empty stdout and an actionable stderr error; it must not silently default to a different workspace or skip a requested operation mode. `src/cli.ts` owns command selection, and `src/shared/cli-options.ts` owns option validation. Workspace resolution and payload validation remain separate.

Option names and explicitly declared aliases are case-sensitive and matched exactly; no camelCase, hyphen, or underscore variants are inferred. Boolean options retain the explicit `--no-<name>` syntax, using the exact declared name or alias. Undeclared spellings fail with `UNKNOWN_OPTION` before citty parses values.

## Exit mechanics

The CLI main process terminates only by event-loop drain: code that needs a specific exit status sets `process.exitCode` and returns. `process.exit()` is restricted to standalone helper processes that must terminate immediately regardless of open connections (currently the approval broker); every such call must carry a comment justifying the forced exit.

Rationale: on Windows, a forced exit while a pooled keep-alive socket is closing aborts the process with a libuv assertion before the exit code and buffered output are delivered.

## Exit categories

| Code | Category | Agent interpretation |
|---:|---|---|
| `0` | OK | Consume stdout. |
| `1` | GENERAL | The command or Kernel operation failed; inspect `error`. |
| `2` | CONFIG | Workspace, project-file, or local configuration must be corrected. |
| `3` | NETWORK | The target or verification request could not be reached. |
| `4` | AUTH | The Kernel rejected authentication. |
| `5` | PERMISSION | Policy denied the endpoint, tool, or resource. |

Exit codes are intentionally coarse. Stable distinctions belong in `error` and `details`, not in additional process exit codes.

## Stable code families

The complete set of codes is owned by their source call sites; this document records the cross-module families and recovery semantics rather than duplicating every literal.

| Family | Representative codes | Recovery meaning |
|---|---|---|
| Command options | `OPTION_MISPLACED`, `UNKNOWN_OPTION`, `OPTION_VALUE_REQUIRED`, `OPTION_VALUE_INVALID` | Fix placement, spelling, command choice, or the value before retrying. |
| Input and transport | `INVALID_JSON`, `PAYLOAD_INVALID`, `STDIN_CONFLICT`, `STDIN_IS_TTY`, `ENV_NOT_SET`, `FILE_READ_ERROR`, `PRINT_MODE_INVALID`, `PRINT_MODE_UNSUPPORTED` | Fix invocation input before retrying. |
| Workspace/config | `NO_WORKSPACE`, `WORKSPACE_NOT_FOUND`, `WORKSPACE_MISSING_CONNECTION`, `CONF_JSON_UNREADABLE`, `PORT_NOT_FOUND`, `WORKSPACE_VERIFY_FAILED`, `PROJECT_CONFIG_*`, `TOKEN_MODE_CONFLICT`, `VERIFY_MODE_CONFLICT`, `CURRENT_SELECTION_CONFLICT` | Correct local configuration or make the target explicit. |
| Process binding | `PROCESS_TREE_UNSUPPORTED`, `PROCESS_TREE_UNAVAILABLE`, `PROCESS_BINDING_NONCE_INVALID`, `PROCESS_BINDING_PENDING_*`, `PROCESS_BINDING_SAME_CALL`, `PROCESS_BINDING_NO_COMMON_ANCESTOR`, `PROCESS_BINDING_OBSERVATION_*`, `PROCESS_BINDING_STATE_UNAVAILABLE`, `PROCESS_BINDING_PERSISTENCE_FAILED` | Follow the structured retry/cancel details when pending state survives. Use a project file or explicit `--workspace` when implicit caller scope cannot be established; do not treat unknown state as absent. |
| Endpoint/compatibility | `ENDPOINT_NOT_FOUND`, `UNSUPPORTED_KERNEL_VERSION`, `KERNEL_VERSION_UNRECOGNIZED`, `RAW_API_*` | Use a registered/allowed endpoint or a compatible Kernel. |
| Permission | `ENDPOINT_DENIED`, `CONTENT_DENIED`, `CONFIRMATION_REQUIRED`, `BLOCK_NOT_FOUND` | Follow the configured policy, re-run with `--yes` when `approval.mode: exit` allows it, or choose an allowed target. |
| Approval | `APPROVAL_UNAVAILABLE`, `APPROVAL_BROKER_UNAVAILABLE`, `APPROVAL_REJECTED`, `APPROVAL_TIMEOUT`, `APPROVAL_CANCELLED` | Inspect the broker, retry, or surface the human decision. |
| Workflow | `TOOL_NOT_FOUND`, `TOOL_MISSING_CLASSIFICATION`, `DOC_NOT_FOUND`, `DOC_AMBIGUOUS`, `ENTRY_NOT_FOUND`, `SKILL_TARGET_INVALID`, `SKILL_TARGET_MISSING`, `CHECKPOINT_*` | Correct the selected workflow target or preserve the reported partial result. |

When adding a new user-visible code, assign it to the appropriate exit category, preserve the JSON shape, and update tests at the owning module. Do not make this document a second source of truth for a code's exact message.

## Agent handling rules

| Result | Required handling |
|---|---|
| exit `0` | Use stdout as the command result; parse stderr events only when relevant. |
| exit `2`, `3`, or `4` | Surface the environment/configuration problem and its hint. |
| exit `5` | Surface the permission reason and hint; do not silently retry. |
| exit `1` + `APPROVAL_REJECTED` | Surface that a human rejected the request. |
| exit `1` + `APPROVAL_TIMEOUT` | Retry only when the operation is still safe and intended. |
| exit `1` + `APPROVAL_CANCELLED` | Treat the approval flow as interrupted; do not assume the Kernel write happened. |
| exit `1` + `CHECKPOINT_PARTIAL_FAILURE` | Preserve the successful layer reported in `details`; inspect before retrying. |
| exit `1` + `PAYLOAD_INVALID` | Fix the payload; retrying unchanged input is not useful. |
| exit `1` + `KERNEL_ERROR` | Surface the Kernel message as a data-level failure. |
| Process-binding error with `pendingRetained: true` and `canRetry: true` | Use the exact `retryCommand` before the original expiry, or the exact `cancelCommand`; do not start parallel retries with invented nonces. |
| `PROCESS_BINDING_OBSERVATION_INSUFFICIENT` with `bindingExists: true` | Do not delete the retained record or assume it belongs to another caller. Use explicit `--workspace` for the intended call. |
| Process-binding error with `requestSent: false` | Treat the target request as not sent; resolve the binding/configuration problem before deciding whether to retry. |

## Kernel error details

`KERNEL_ERROR` keeps its existing category and exit code. JSON API errors expose `details.kernelCode` and `details.kernelMessage`. Arbitrary inner `data` is not printed. Selected document endpoints attach `details.data` only after the endpoint-owned whitelist and read-permission filter; ambiguity candidates may be reduced, with `candidatesFiltered: true`. Success `data` shapes do not change.

## Framework warnings

Warnings and notices are JSON objects on stderr and do not change the exit code.

- `SQL_TRUNCATED`: the kernel confirmed a SQL result was truncated. JSON `extra.notices` includes `SQL_LIMIT` with the supplied `limit` and `truncated`; no flag is invented on older kernels.
- `UNSUPPORTED_KERNEL`: an existing version probe found SiYuan below 3.8.0; results may be unreliable and upgrading is recommended. This does not block otherwise supported calls.
- `CONTENT_FILTERED`: response items were removed by permission filtering.
- `IMPLICIT_WORKSPACE`: a non-read operation used `config.current` without an explicit target.
- `YES_BYPASSED`: `--yes` was supplied while `approval.allowBypass` (legacy `behavior.allowYes`) is `false`.
- `LIKELY_HPATH_NOT_ID`, `LIKELY_HPATH_NOT_ID_IN_PATH`, `LIKELY_PATH_MISSING_SY_SUFFIX`: a permission value looks inconsistent with ID-based path semantics.
- `CONFIG_SCHEMA_LEGACY`: a `schemaVersion: 1` config file was migrated in memory to v2; run `siyuan-cli config migrate` to rewrite it on disk.
- `UNKNOWN_PROJECT_CONFIG_KEY`, `UNKNOWN_PROJECT_BEHAVIOR_KEY`, `UNKNOWN_BEHAVIOR_KEY`: legacy v1 config key ignored for forward compatibility (v2 configs reject unknown keys as `CONFIG_PARSE_ERROR` / `PROJECT_CONFIG_PARSE_ERROR`).
- `CONFIG_MIGRATED`: a legacy config location was migrated; this is a notice, not a failure.

`ROOT_ID_OVERRIDES_PATH` is not currently emitted; normalization still gives `root_id` precedence. Documentation must not present that disabled diagnostic as an active warning.

## Change constraints

Keep the following stable for agent callers:

- errors are machine-readable JSON on stderr;
- stdout is not contaminated by failure output;
- exit categories retain their current meaning;
- `details` contains recovery-relevant state for partial operations and approval flows;
- a new code does not silently reuse a misleading existing category.

Source authority: `src/shared/errors.ts` and the `CliError` call site in the owning module. Permission-specific semantics are defined in `permission-model.md`; approval lifecycle errors are defined in `src/approval/approval-broker.SPEC.md`.
