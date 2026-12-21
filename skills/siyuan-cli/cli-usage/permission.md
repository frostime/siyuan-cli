---
title: Permission and Guard
slug: permission
summary: Permission rule syntax, evaluation order, explicit approval, two-phase checking, and debugging.
---

# Permission and Guard

The CLI enforces two layers:

1. **Config rules** (this resource) — allow/deny/approve operations by endpoint, tool, action, notebook, and path.
2. **Schema guards** — endpoint/tool schemas declare `classification` and `guard.payloadTargets`; extension authors define what rules can control (`extension.md` §Permission schema coupling).

Config rules are optional. Without them the default effect is `allow`; approval requires an explicit `effect: approval` rule. Rule shape: `permission: { default, rules: [...] }` with the fields below.

## Rule structure

| Field | Type | Match method | Omitted means |
|-------|------|--------------|---------------|
| `endpoint` | string | glob (micromatch) | any endpoint |
| `tool` | string | glob (micromatch); requires a tool caller | any caller |
| `action` | `read` \| `write` \| `invoke` | exact | any action |
| `notebook` | string | exact notebook id | any notebook |
| `path` | string | glob (micromatch) on raw `blocks.path` (document paths end in `.sy`) | any path |
| `root_id` | string | exact document block id; normalized to `path: "**/<id>.sy"` | any document |
| `effect` | `allow` \| `deny` \| `approval` | — | **required** |
| `note` | string | — | human annotation, ignored by engine |

`confirm` is accepted as a config alias for `approval`. Unknown rule fields are hard config errors.

### `path` and `root_id`

`path` matches the kernel's raw `blocks.path` value, not a human-readable path.

- Match one document: `path: "**/<docId>.sy"`; `path: "**/<docId>"` does not match it.
- `path: "/<docId>/**"` matches descendants in that document's id directory, not the document file itself.
- Without wildcards (`*`, `**`, `?`, `[]`, `{}`), matching is exact string equality.

`root_id` is an alias for `path: "**/<docId>.sy"` matching any block owned by that document anywhere in the tree. If both are set, `root_id` wins and `path` is ignored.

## Evaluation order

Within a check, the first matching rule wins, not the most specific rule. Omitted conditions are wildcards; no match uses `default`. Put a resource exception before a broader rule at the same level:

```yaml
rules:
  - notebook: "A"
    path: "/20250101120000-abcdefg/**"
    effect: deny
  - notebook: "A"
    effect: allow
```

1. **Caller gate:** the CLI first checks the endpoint or tool ID without a resolved resource or action. An `action` condition does not narrow this initial check. The first matching rule without resource conditions can deny immediately (`ENDPOINT_DENIED`), even if a resource exception appears earlier. If only resource-qualified rules match the caller, the decision is deferred.
2. **Payload guard:** for each declared `guard.payloadTargets` resource, evaluate the caller, action and resolved notebook/path. A deny raises `CONTENT_DENIED`; an approval match flags the request for approval. Notebook/path rules cannot constrain undeclared payload targets.

### Response filtering and effect asymmetry

Response filtering applies only `deny`; items matched by `approval` or `allow` remain. Approval is a pre-execution gate, so it has no meaning after the kernel has responded.

When filtering removes data, the CLI emits `CONTENT_FILTERED` (stderr warning, or `extra.warnings` under `--print json`) with removed count and reasons. Treat the result as valid but incomplete; do not infer that missing content does not exist.

## Permission cascade

```text
rules   = project.rules ++ workspace.rules ++ defaults.rules
default = project.default ?? workspace.default ?? defaults.default ?? "allow"
```

Rules evaluate in that order. A project `.siyuan-cli.yaml` does not replace lower layers: its rules prepend and shadow lower rules only where they full-match; lower rules stay active elsewhere, and the project default wins when set. Project permission stays active when `--workspace`/`$SIYUAN_CLI_WORKSPACE` selects the name; `--baseUrl` skips project overlays.

## Explicit approval

Approval is triggered only by an explicit permission rule: a pure-caller `approval` rule, or a resource-qualified `approval` rule hit in Phase 2. Severity alone never triggers approval. `--yes`/`-y` bypasses approval only when effective `behavior.allowYes` is true; otherwise it is ignored with a `YES_BYPASSED` notice naming the config source. For write-like or transport endpoints, `--dry-run` reports `wouldRequestApproval` without submitting the operation. Guard lookups can still read data.

### Approval flow and events

1. The CLI lazily starts/connects to the local approval broker, which is loopback-only on a dynamic `127.0.0.1` port and not a daemon (it may exit after its queue becomes idle).
2. It creates a pending request (summary, payload preview/digest, resources, trigger) and emits one JSON event on stderr:

```json
{"event":"APPROVAL_PENDING","requestId":"...","url":"http://127.0.0.1:<port>/approval?token=...","summary":"...","expiresAt":"..."}
```

In `--print json`, the event is also recorded in `extra.approvals` but still written to stderr. Parse every `APPROVAL_PENDING` event for URL and id; do not wait for browser opens (`autoOpen` may be false, opens are debounced by `openDebounceMs`, and a failed launch only emits `APPROVAL_AUTO_OPEN_FAILED`, leaving the request valid).
3. A human approves/rejects in the browser Center or CLI: `approval list`, `show <id>`, `approve <id>`, `reject <id> [--reason <text>]`. `approval open` opens the Center, `status` reports broker state, `start` ensures it runs, `stop` shuts it down (cancelling pending requests).
4. Approval lets the kernel call proceed; rejection, timeout, or cancellation fails before the kernel call, so that particular call did not execute. Earlier steps in a workflow may already have run.

### Approval failures

Approval failures exit `1`. For rejected, timed-out or cancelled requests, `details` carries `requestId` and `url`, plus a rejection `note` if supplied.

| `error` | Meaning and agent action |
|---------|--------------------------|
| `APPROVAL_REJECTED` | A human rejected the request. Surface the decision; retry only if a new action is intended. |
| `APPROVAL_TIMEOUT` | No decision within `behavior.approval.timeout`. Retry only if still intended and safe. |
| `APPROVAL_CANCELLED` | Request was cancelled or broker shut down mid-wait. Do not assume the write happened. |
| `APPROVAL_UNAVAILABLE` | Approval required but no resolved workspace can be used for the broker. Pass `--workspace`, set `$SIYUAN_CLI_WORKSPACE`, add a project file, or use `--yes` only when allowed. |
| `APPROVAL_BROKER_UNAVAILABLE` | Broker could not start or respond. Inspect `siyuan-cli approval status`; retry or restart the broker. |

## Raw API boundary

`siyuan-cli api raw <endpoint-or-/api/path> -j '<json>'` bypasses the registered endpoint pipeline: no payload validation, no permission rules (notebook/path and approval rules cannot apply), no approval gate, no response filtering/formatting, and no dry-run/debug handling. Access is controlled only by `behavior.rawApi`:

```yaml
behavior:
  rawApi:
    enabled: true
    allow:
      - "attr.batch*"
      - "block.getDocInfo"
```

`allow` holds glob patterns matched against endpoint ids; `["*"]` permits everything but must be explicit. Fields/defaults/precedence → `workspace-config.md` §Behavior. Success prints the unwrapped kernel `data` JSON on stdout (ignoring `--print`) and `RAW_API_NO_SCHEMA_GUARD` on stderr.

Failures: disabled → `RAW_API_DISABLED` (5); enabled with empty `allow` → `RAW_API_ALLOW_REQUIRED` (2); id not matched by `allow` → `RAW_API_ENDPOINT_DENIED` (5); invalid id/path → `RAW_API_INVALID_ENDPOINT` (1).

Use raw only as a one-off escape hatch for an unwrapped kernel API. Prefer a registered endpoint; for repeated use or resource-scoped protection, write an API extension (`extension.md`) with schema guards.

## Debugging permissions

1. `siyuan-cli current which` — confirm workspace, resolution `source`, and project config path; inspect effective `permission` blocks in global config and `.siyuan-cli.yaml`.
2. For `ENDPOINT_DENIED`, check the caller rule index or default. For `CONTENT_DENIED`, check the resolved resource against notebook/path rules. Do not relax policy to complete a blocked operation.
3. For a write preview, combine `--debug` with `--dry-run` on a registered write endpoint. `--debug` alone executes the command.

Load-time smoke warnings (non-fatal): `LIKELY_HPATH_NOT_ID` (notebook/root_id not a kernel id), `LIKELY_HPATH_NOT_ID_IN_PATH` (`path` has no id segment), `LIKELY_PATH_MISSING_SY_SUFFIX` (`path` ends on an id without `.sy`). Schema contracts for extension authors → `extension.md` §Permission schema coupling.
