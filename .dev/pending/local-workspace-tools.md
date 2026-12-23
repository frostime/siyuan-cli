# Local-workspace-only tools (filesystem & native CLI fallback)

Status: pending (reconsider later)

## Background

Comparing `@frostime/siyuan-cli` (v0.18.0) with SiYuan's native kernel CLI (`v3.9.0`, `kernel/cli/cmd/*.go`):

- 107 / 120 leaf commands (~89%) are 1:1 wrappers over existing HTTP APIs in `kernel/api/router.go`.
- 6 / 120 (~5%) are convenience compositions over existing HTTP APIs (`inbox convert`, `notebook random-icon`, `repo list`, `template get/create`, `system fonts`).
- Only 7 / 120 (~6%) have no equivalent HTTP endpoint: `serve`, `workspace wait-exit`, `file grep`, `file find`, `file stat`, `sync push`, `sync pull`.

`file grep` / `file find` / `file stat` offer a useful pattern for Agents: exploring the whole workspace as a filesystem (plugins, themes, widgets, templates, `data/storage/`, raw `.sy` files) instead of recursively calling `file.readDir` + `file.getFile`.

## Idea

Expose selected HTTP-missing capabilities as `siyuan-cli` tools that:

- run **only** when the resolved workspace is explicitly local (`workspaceDir` configured and verified on disk);
- fail fast with a clear error (e.g. `LOCAL_WORKSPACE_REQUIRED`) on remote / URL-only workspaces.

## Implementation split (important)

1. **Pure filesystem tools (`file grep`, `file find`, `file stat`)**
   - Implement directly in Node.js (or call system `rg`) against `workspaceDir`.
   - Do **not** shell out to native `siyuan`: native CLI initializes `conf` + 3 SQLite DBs (`siyuan.db`, `history.db`, `asset_content.db`) in `PersistentPreRunE` and runs `FlushTxQueue` / `sql.FlushQueue` on exit, which adds unnecessary cold-start cost and SQLite concurrency risk.
2. **True kernel-only actions (e.g. one-way `sync push` / `sync pull`)**
   - Only shell out to the native `siyuan` binary when HTTP `/api/sync/performSync` genuinely cannot satisfy the need.
   - Check concurrency safety when a SiYuan kernel is already running on the same workspace.

## Constraints / risks to resolve before implementing

- **Local workspace detection**: Do not treat `baseUrl: http://127.0.0.1:...` as local (may be Docker/SSH forwarding), and do not rely on `/api/system/getWorkspaceInfo` (returns kernel host path, not CLI host path). Require explicit `workspaceDir`.
- **Permission boundary**: Native `siyuan file grep/find` checks `absPath()` only on the root directory and does **not** filter encrypted or `permission`-denied notebook subdirectories beneath `data/`. Any `siyuan-cli` tool must enforce workspace permission rules and emit `CONTENT_FILTERED` rather than becoming a bypass.
- **Binary discovery**: Never invoke bare `siyuan` from `PATH` (it may resolve to `@frostime/siyuan-cli`'s own compatibility shim and recurse). Explicitly locate the real `SiYuan-Kernel` / `siyuan.exe` binary (or allow user config) and verify version >= 3.7.0.
- **Scope check**: Weigh whether low-frequency filesystem exploration belongs in core built-ins or first as an official example `extension`, since many Coding Agents already have local `rg`/`glob`/`read` tools once they know `workspaceDir`.
