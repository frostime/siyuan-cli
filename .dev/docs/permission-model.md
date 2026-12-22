---
name: permission-model
description: "Cross-module permission contract for Config Schema v2: evaluation ladder, builtin-default rules, workspace-path matching, tool boundaries, and allowRawApi."
updated: 2026-12-22
scope:
  - /src/shared/permission.ts
  - /src/shared/default-rules.ts
  - /src/api/guard.ts
  - /src/shared/schema.ts
  - /src/tool/command.ts
  - /src/tool/registry.ts
  - /src/workspace/config.ts
  - /src/workspace/project-config.ts
  - /src/workspace/migrate.ts
  - /src/workspace/resolve.ts
deprecated: false
replacement: ""
---

# Permission Model (schemaVersion 2)

## Core contract

Every permission decision produces one of three effects: **`allow`**, **`confirm`**, or **`deny`**.

Content operations are categorized explicitly via `operation` (`read | add | edit | delete`). The evaluation ladder runs **from broadest (lowest precedence) to most specific (highest precedence)**:

```text
1. baseActions[operation]     (default: read/add/edit = allow, delete = confirm)
2. builtin-default            (8 explicit high-impact / sensitive rules in src/shared/default-rules.ts)
3. readonly                   (notebooks / docs / paths; non-read -> deny)
4. deny                       (notebooks / docs / paths / endpoints -> deny)
5. overrides                  (defaults -> workspace -> project.patch; latter wins)
```

Every decision carries its `source` (`baseActions`, `builtin-default`, `readonly`, `deny`, `overrides`, `raw-api`, `default`) and optional `ruleId`.

## Cross-layer merge (`project.patch` > `workspaces.<name>` > `defaults`)

`defaults`, `workspaces.<name>`, and project `.siyuan-cli.yaml`'s `patch` share the exact same `PolicyConfig` shape.

- **`baseActions.*`, `approval.*`, `allowRawApi`**: field-level override; project `patch` is allowed to relax global values (`config explain` tags them `[relaxed]`).
- **`readonly.*`, `deny.*`**: unioned across layers so a project file does not accidentally wipe global notebook/doc protections. To explicitly relax a specific global restriction, add an entry in `patch.overrides` with `effect: allow` (also tagged `[relaxed]`).
- **`overrides`**: concatenated in order `defaults -> workspace -> project.patch`; later entries win.

## Built-in default rules (`src/shared/default-rules.ts`)

A small, centralized source module covers non-content / special-risk endpoints without polluting migrated YAML files:

| Rule ID | Match | Default effect |
|---|---|---|
| `default:system-exit` | `endpoint: "system.exit"` | `deny` |
| `default:system-logout` | `endpoint: "system.logoutAuth"` | `confirm` |
| `default:system-get-conf` | `endpoint: "system.getConf"` | `confirm` |
| `default:network-proxy` | `endpoint: "network.forwardProxy"` | `confirm` |
| `default:close-notebook` | `endpoint: "notebook.closeNotebook"` | `confirm` |
| `default:flush-tx` | `endpoint: "sqlite.flushTransaction"` | `confirm` |
| `default:transfer-block-ref` | `endpoint: "block.transferBlockRef"` | `confirm` |
| `default:sql-non-readonly` | `endpoint: "query.sql"` with `sqlWrite: true` | `deny` |

Changing `baseActions` does **not** disable `builtin-default`. Override any individual entry explicitly via `overrides`.

`history.createDocHistory` (`add`), harmless `system.*` reads (`version`, `currentTime`, `bootProgress`, `getWorkspaceInfo`), and `notification.push*` are intentionally **not** in `builtin-default`.

## Document & `workspace-path` matching

- **`docs`** (`readonly.docs` / `deny.docs` / `overrides[].when.doc`): matches the document file (`**/<docId>.sy`) **and** all descendant paths (`/<docId>/**`), so users no longer have to write two `blocks.path` globs.
- **`workspace-path`** (`readonly.paths` / `deny.paths` / `overrides[].when.workspacePath`): matches normalized workspace-relative paths with `/` separators. When a path falls under `data/<notebookId>/...`, the engine automatically extracts `notebook` so `readonly.notebooks` and `deny.notebooks` also block file-level bypasses (`file.getFile`, `file.readDir`, `file.putFile`, `file.removeFile`, `file.renameFile`).
- **SQL short-circuit**: when no `readonly.{notebooks,docs,paths}`, `deny.{notebooks,docs,paths}`, or resource-scoped `overrides` are configured, `resolveContentId` skips the `SELECT id, box, path FROM blocks` query.

## Response filtering

Global read endpoints (`globalRead: true` or `cardinality: 'global'`) declare `guard.response` or `guard.filterResponse`. Filtering removes only items whose final decision is `deny` and emits `CONTENT_FILTERED`.

## `allowRawApi` contract

`allowRawApi` is a standalone string-glob allowlist for `siyuan-cli api raw`:

1. Empty or unmatched → `RAW_API_DISABLED` / `RAW_API_ENDPOINT_DENIED`.
2. Matched by `deny.endpoints` → `ENDPOINT_DENIED`.
3. Matched by caller-level `overrides` → honor `allow | confirm | deny`.
4. Otherwise → allow directly (no implicit `baseActions` / exact-vs-glob interaction).

## Tool permission boundary

- `runTool` evaluates tool `operation` + `guard.payloadTargets` and triggers confirmation/approval **before** `run()` executes (no longer discarding `needsApproval`).
- Once upfront approval is granted for a tool invocation, `args.yes` prevents duplicate broker prompts on inner `callEndpoint()` calls.
- `update-block` uses controlled `attr.batchGetBlockAttrs` / `attr.batchSetBlockAttrs` endpoints (with `bypassPermission: true` after authoritative tool-level checks) instead of `callEndpointRaw`.
- `insert-asset` passes explicit `operation: 'add'` into `checkContentRef`.

## Approval mechanism

`approval` controls **how** confirmations are handled, independently of **whether** confirmation is needed:

- `approval.mode`: `broker` (default, local loopback WebUI broker), `exit` (return exit 5 + `CONFIRMATION_REQUIRED` with details, no broker spawned), or `off`.
- `approval.allowBypass`: whether `--yes` skips confirmation (default `true`; renamed from v1 `behavior.allowYes`).

## Legacy v1 compatibility

`loadConfig()` and `loadProjectConfig()` accept `schemaVersion: 1` by migrating in memory via `src/workspace/migrate.ts` without modifying disk files, emitting a one-shot `CONFIG_SCHEMA_LEGACY` notice. Run `siyuan-cli config migrate` to rewrite files with a `.v1.bak` backup.
