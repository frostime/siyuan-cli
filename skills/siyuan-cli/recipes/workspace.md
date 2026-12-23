---
title: Workspace
summary: Establish a SiYuan connection and prove the next command will use the intended workspace.
---

# Goal

Make this task's commands reach the intended workspace and prove it. Management (`workspace add|list|show|verify|remove`) uses the catalog, ignoring cwd; connection resolves per call and is directory-sensitive.

# Stop and ask when

- no workspace is configured and base URL, workspace directory, or token is unknown;
- the resolved workspace is not the one the user meant;
- a write would land in a workspace the user never named;
- SiYuan is not running and a local directory cannot be verified.

Never silently switch workspaces for a write. Do not search unrelated files for tokens.

# Inspect and connect

```bash
siyuan-cli current which    # no network; workspace + source
siyuan-cli workspace list   # catalog entries
```

`source`: `flag`/`env` (`--workspace` or `$SIYUAN_CLI_WORKSPACE`), `project-file` (`.siyuan-cli.yaml` above cwd), `process-binding` (confirmed binding for this caller), or `global-current` (machine-wide fallback, weakest). It cannot preview another command's `--workspace` and prints no permission rules.

```bash
siyuan-cli workspace add main --url http://127.0.0.1:6806 --token <token>
siyuan-cli workspace add dev --workspace-dir /path/to/SiYuanDevSpace --token <token>  # unknown port: read workspace metadata
siyuan-cli workspace verify main
```

`workspace add` registers but does not select unless given `--set-current`.

# Choose scope and verify

| Situation | Use | Note |
|---|---|---|
| One/few calls | Put `--workspace <name>` after the endpoint or tool name: `siyuan-cli api notebook.lsNotebooks --workspace local` | Beats project file/binding; no agreement check |
| Repeated work in a project | `schemaVersion: 1` and `workspace: <name>` in `.siyuan-cli.yaml` | Committable; rejects tokens/URLs |
| Long-lived caller, no project file | process binding | Experimental → `cli-usage/process-binding.md` |
| Change machine default | `siyuan-cli current global <name>` | Shared state, not isolation |

Resolution order: `--baseUrl → --workspace → $SIYUAN_CLI_WORKSPACE → project file / process binding → config.current`. `--baseUrl` bypasses named selection, project discovery, binding, and permission overlays. Project file + binding coexist only if they name the same workspace; disagreement → `CURRENT_SELECTION_CONFLICT` (neither wins): pass `--workspace` for one call or reconcile. Fallback to `global-current` when the user never named it → ask before writing; write-like calls warn `IMPLICIT_WORKSPACE`.

```bash
siyuan-cli current verify                  # effective selection; takes no name
siyuan-cli workspace verify <name|--all>   # named catalog entries
siyuan-cli api notebook.lsNotebooks        # real read before any write
```

Wrong verify form → `VERIFY_MODE_CONFLICT`. Success: `current which` names the intended workspace with explicit `source` (or the command carries `--workspace`), verify matches expected URL/directory, and a read returns data.

# Recovery

| Symptom | Action |
|---|---|
| Verification fails | Confirm SiYuan is running and the workspace is open; recheck URL/token or `--workspace-dir` |
| Auth rejected | Ask for the current token; `tokenSource: env` resolves at call time, so the shell must set it |
| Wrong workspace | Read `source` from `current which`, fix the winning layer; do not add a competing one |
| Multiple agents | Prefer a project file per checkout over shared `current global` |

Config fields, token sources, behavior, merge precedence → `cli-usage/workspace-config.md`.
