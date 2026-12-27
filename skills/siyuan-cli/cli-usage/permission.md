---
title: Permission and Guard
slug: permission
summary: Config Schema v2 permission ladder, builtin-default rules, workspace-path matching, approval modes, and allowRawApi.
---

# Permission and Guard

## Evaluation ladder (lowest → highest precedence)

Every check produces `allow`, `confirm`, or `deny`, carrying its `source` and optional `ruleId`:

```text
1. baseActions[operation]     (default: read/add/edit = allow, delete = confirm)
2. builtin-default            (8 explicit high-impact / sensitive rules in source)
3. readonly                   (notebooks / docs / paths; non-read -> deny)
4. deny                       (notebooks / docs / paths / endpoints -> deny)
5. overrides                  (defaults -> workspace -> project.patch; latter wins)
```

Operation categories (`read`, `add`, `edit`, `delete`) are mutually exclusive and explicitly authored on endpoints and tools.

## Built-in default rules

These 8 special rules live in `src/shared/default-rules.ts` (never injected into migrated YAML). Changing `baseActions` does **not** disable them; override any individual rule via `overrides`:

| Rule ID | Match | Default |
|---|---|---|
| `default:system-exit` | `endpoint: "system.exit"` | `deny` |
| `default:system-logout` | `endpoint: "system.logoutAuth"` | `confirm` |
| `default:system-get-conf` | `endpoint: "system.getConf"` | `confirm` |
| `default:network-proxy` | `endpoint: "network.forwardProxy"` | `confirm` |
| `default:close-notebook` | `endpoint: "notebook.closeNotebook"` | `confirm` |
| `default:flush-tx` | `endpoint: "sqlite.flushTransaction"` | `confirm` |
| `default:transfer-block-ref` | `endpoint: "block.transferBlockRef"` | `confirm` |
| `default:sql-non-readonly` | `endpoint: "query.sql"` with `sqlWrite: true` | `deny` |

Run `siyuan-cli config explain` to inspect every active `builtin-default` rule and whether an override replaced it.

## Document, `workspace-path`, and response filtering

- **`docs`** (`readonly.docs` / `deny.docs` / `overrides[].when.doc`): matches the document file (`**/<docId>.sy`) **and** all descendant paths (`/<docId>/**`).
- **`workspace-path`** (`readonly.paths` / `deny.paths` / `overrides[].when.workspacePath`): matches normalized workspace-relative paths (`/` separators). Paths under `data/<notebookId>/...` automatically resolve `notebook`, so `readonly.notebooks` / `deny.notebooks` also block `file.*` bypasses.
- **Response filtering**: removes only items whose final decision is `deny` and emits `CONTENT_FILTERED`. Treat filtered results as valid but incomplete.

## `overrides` shape

```yaml
overrides:
  - when:
      endpoint: "system.getConf"   # optional: endpoint | tool | operation | notebook | doc | path | workspacePath | sqlWrite
    effect: allow                  # allow | confirm | deny
    note: "optional explanation"
```

Project `patch.overrides` run after global overrides and can relax global or built-in restrictions; `config explain` marks them `[relaxed]`.

## Approval modes

- `approval.mode: broker` (default): lazily starts the local loopback approval broker and WebUI, emits `APPROVAL_PENDING` on stderr, and waits for human decision (`approval list|show|approve|reject|open|status|start|stop`).
- `approval.mode: exit`: spawns no broker; returns exit `5` with `CONFIRMATION_REQUIRED` and structured details so the caller/host can confirm and re-run with `--yes`.
- `approval.mode: off`: skips confirmation prompts.
- `approval.allowBypass`: whether `--yes` bypasses confirmation (default `true`; when `false`, `--yes` emits `YES_BYPASSED`).

For write tools (`update-block`, `brute-edit`, `insert-asset`, `checkpoint-doc`), confirmation runs **upfront** before `run()` executes. For `tool patch`, default prepare mode is read-only (preflights write/delete policy without triggering approval); `--confirm` and `--apply` preflight every real planned endpoint call (`batchUpdateBlock`, `insertBlock`, `prependBlock`, `appendBlock`, `deleteBlock`, `batchSetBlockAttrs`), resolve one aggregated approval before any write, and re-verify live block freshness after approval completes.

## `allowRawApi` boundary

`siyuan-cli api raw <endpoint-or-/api/path> -j '<json>'` bypasses payload validation, resource guards, and response filtering. Configure it with the standalone glob allowlist:

```yaml
allowRawApi:
  - "lute.copyStdMarkdown"
```

1. Empty or unmatched → `RAW_API_DISABLED` / `RAW_API_ENDPOINT_DENIED`.
2. Matched by `deny.endpoints` → `ENDPOINT_DENIED`.
3. Matched by caller-level `overrides` → honor `allow | confirm | deny`.
4. Otherwise → allow directly (emits `RAW_API_NO_SCHEMA_GUARD` on stderr).

## Debugging permissions

1. `siyuan-cli current which` — confirm workspace, resolution `source`, and project config path.
2. `siyuan-cli config explain` — inspect effective `baseActions`, `builtin-default` status, `readonly`/`deny`, `overrides`, `allowRawApi`, and `[relaxed]` entries.
3. Combine `--debug` with `--dry-run` on write endpoints to preview `wouldRequestApproval`, `decisionSource`, and `decisionRuleId`.
