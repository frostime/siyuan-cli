---
title: Workspace Configuration
slug: workspace-config
summary: Config file location, workspace connections, token sources, CLI behavior, and project-level anchoring.
---

# Workspace Configuration

Config location, connection fields, token sources, behavior defaults/precedence, and project anchoring. Permission rule syntax, approval flow, and raw API risk → `permission.md`. Selection playbook → `recipes/workspace.md`.

## Config file location

Resolution order:

1. `$SIYUAN_CLI_CONFIG` — config directory or `.yaml` file path
2. `$XDG_CONFIG_HOME/siyuan-cli/config.yaml`
3. `~/.config/siyuan-cli/config.yaml` (all platforms, including Windows)

`--config <path>` overrides it per `api`/`tool` invocation. `workspace add` creates the file; POSIX saves use mode `0600`.

## Workspace connections

| Method | Field | Scope |
|--------|-------|-------|
| Direct URL | `baseUrl` | Local or remote kernel |
| Directory discovery | `workspaceDir` | Local only; reads `<workspaceDir>/conf/conf.json`, finds a `127.0.0.1` port, then verifies the runtime workspace path through the kernel |

Each workspace needs at least one; if both exist, `baseUrl` wins. `workspaceDir` never starts SiYuan; unreadable config, missing port, unreachable kernel, or workspace mismatch fails resolution. Existing connection/version probes warn if the kernel is below the maintained minimum 3.8.0; the warning does not block calls or add a probe to every request.

```bash
siyuan-cli workspace add dev --workspace-dir /path/to/SiYuanDevSpace --token <token>
```

`workspace add` verifies connectivity unless `--skip-verify`, accepts only one token mode (`--token`, `--token-env`, `--token-file`, `--token-command`), and installs recommended `write`/`invoke` approval rules.

## Config structure

```yaml
schemaVersion: 1
current: home                          # machine-global default workspace

workspaces:
  home:
    baseUrl: http://127.0.0.1:6806
    token: <literal-token>             # use one token source per workspace
    # workspaceDir: /abs/path/to/siyuan # alternative: local port discovery
    # tokenSource:                     # alternative: external token source
    #   type: env
    #   value: SIYUAN_TOKEN
    behavior:                          # optional workspace overrides
      allowYes: false
      approval:
        timeout: 30
        openDebounceMs: 1000
    permission:                        # installed by `workspace add`; rules: permission.md
      default: allow
      rules:
        - action: write
          effect: approval
          note: "Confirm write operations"
        - action: invoke
          effect: approval
          note: "Confirm invoke operations"

  dev:
    workspaceDir: /path/to/SiYuanDevSpace
    tokenSource:
      type: command
      value: "security find-generic-password -a siyuan -w"

defaults:
  behavior:                            # default behavior for all workspaces
    allowYes: true
    approval:
      timeout: 60
      autoOpen: true
      openDebounceMs: 1000
  # permission: ...                    # optional global permission defaults
```

Invalid field types and unknown rule fields fail with `CONFIG_PARSE_ERROR`; unknown behavior keys warn. Unsupported `schemaVersion` fails with `CONFIG_VERSION_UNSUPPORTED`.

## Token sources

Runtime priority, highest first:

1. `--token <value>`
2. `$SIYUAN_CLI_TOKEN`
3. Resolved `tokenSource`
4. Literal `token`

| Method | Config |
|--------|--------|
| Literal | `token: "<value>"` |
| Environment | `tokenSource: { type: env, value: SIYUAN_TOKEN }` |
| File | `tokenSource: { type: file, value: /path/to/tokenfile }` (first line) |
| Command | `tokenSource: { type: command, value: "cmd args" }` (trimmed stdout) |

Credentials belong only to global config; project files cannot carry them.

## Behavior

Optional `behavior` controls approval-gated writes and raw API access. All fields are optional; omitted fields inherit down the cascade or built-in defaults.

| Field | Type | Default | Effect |
|-------|------|---------|--------|
| `allowYes` | boolean | `true` | When `false`, `--yes` is ignored and the approval flow is enforced; a `YES_BYPASSED` notice is emitted |
| `approval.timeout` | positive integer (seconds) | `60` | How long the CLI waits for a human decision |
| `approval.autoOpen` | boolean | `true` | Auto-open the Approval Center in a browser |
| `approval.openDebounceMs` | non-negative integer (ms) | `1000` | Coalesce repeated browser opens; `0` disables debounce |
| `rawApi.enabled` | boolean | `false` | Enable `siyuan-cli api raw` |
| `rawApi.allow` | string[] | `[]` | Endpoint-id glob patterns allowed for raw calls; `["*"]` must be explicit |

Merge precedence: **Project > Workspace > Defaults > Built-in**.

- `allowYes` and every `approval.*` field merge field-by-field.
- `rawApi` resolves as one whole object from the highest level that declares it; lower-level `rawApi` objects are not merged in. Unspecified members of the winning object use built-in defaults.

Approval lifecycle, events, failure handling, and raw API enforcement → `permission.md`. `approval.openDebounceMs` affects only browser auto-open; every approval request still emits its `APPROVAL_PENDING` event.

## Project config (`.siyuan-cli.yaml`)

Place at a project root to pin a workspace and add directory-scoped behavior/permission defaults.

```yaml
schemaVersion: 1
workspace: prod              # optional; must exist in global config
behavior:                    # optional; merges with workspace/defaults behavior
  allowYes: false
  approval:
    timeout: 30
  # rawApi:                  # optional; replaces lower rawApi object for this project
  #   enabled: true
  #   allow: ["block.getDocInfo"]
# permission:                # optional; project rules prepend to workspace/defaults
#   default: allow
#   rules:
#     - endpoint: "block.delete*"
#       effect: deny
```

Properties:

- **Committable**: `schemaVersion` must be `1`; allowed top-level keys are `workspace`, `permission`, `behavior`. `token`, `baseUrl`, `tokenSource`, and `defaults` are hard-rejected. Unknown keys warn.
- **Discovery**: walk upward from cwd for the first `.siyuan-cli.yaml`; stop before `$HOME`, at filesystem root, or after 32 levels. Files are not merged.
- **Independent overlay**: project `permission` and `behavior` still apply when `--workspace` or `$SIYUAN_CLI_WORKSPACE` selects the workspace name. Project permission rules prepend to workspace and defaults rules and its default wins (details: `permission.md` §Permission cascade).
- **Ad-hoc bypass**: `--baseUrl` skips project discovery, binding, and project overlays.

### Workspace resolution chain

```text
--baseUrl
  > --workspace > $SIYUAN_CLI_WORKSPACE
  > project binding + .siyuan-cli.yaml workspace (must agree if both select)
  > config.current
```

`--workspace` and `$SIYUAN_CLI_WORKSPACE` override the project file without an agreement check. If both a process binding and the project file select a workspace and disagree, resolution fails with `CURRENT_SELECTION_CONFLICT` (exit 2). Binding protocol → `process-binding.md`.

## Inspect and verify

```bash
siyuan-cli workspace list                    # configured workspaces and current
siyuan-cli workspace show <name>             # connection fields; --reveal-token shows raw token
siyuan-cli current which                     # selected workspace/source; no network
siyuan-cli current verify                    # verify effective selection (cwd/binding aware)
siyuan-cli workspace verify <name>|--all     # verify named catalog entries
```

`current which` reports workspace, `source` (`flag`, `env`, `project-file`, `process-binding`, `global-current`, or `ad-hoc`), connection fields, `projectConfigPath`, and binding diagnostics. It does not contact the kernel or resolve permission rules. `current verify` uses the same effective selection for this call; a failed check reports `VERIFY_FAILED` with exit 3.
