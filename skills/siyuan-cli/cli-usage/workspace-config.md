---
title: Workspace Configuration
slug: workspace-config
summary: Config Schema v2 location, connections, unified token syntax, patch overrides, migration, and inspection.
---

# Workspace Configuration

Config location, connection fields, unified token references, v2 policy structure (`schemaVersion: 2`), project `patch:`, and migration. Permission evaluation ladder and `allowRawApi` → `permission.md`. Selection playbook → `recipes/workspace.md`.

## Config file location

Resolution order:

1. `$SIYUAN_CLI_CONFIG` — config directory or `.yaml` file path
2. `$XDG_CONFIG_HOME/siyuan-cli/config.yaml`
3. `~/.config/siyuan-cli/config.yaml` (all platforms, including Windows)

`--config <path>` overrides it per `api`/`tool` invocation. `workspace add` creates the file; POSIX saves use mode `0600`.

## Config structure (`schemaVersion: 2`)

`defaults`, `workspaces.<name>`, and project `.siyuan-cli.yaml`'s `patch` share the exact same policy keys. Keys are ordered from broadest (lowest precedence) to most specific (highest precedence):

```yaml
# yaml-language-server: $schema=./config.schema.json
schemaVersion: 2
current: home

defaults:
  baseActions:
    read: allow          # allow | confirm | deny
    add: allow
    edit: allow
    delete: confirm
  readonly:
    notebooks: []
    docs: []             # document IDs auto-include descendants
    paths: []            # workspace-relative globs, e.g. data/assets/**
  deny:
    notebooks: []
    docs: []
    paths: []
    endpoints: []
  overrides: []
    # - when: { endpoint: "system.getConf" }
    #   effect: allow
  allowRawApi: []        # standalone allowlist for `api raw`
  approval:
    mode: broker         # broker | exit | off
    allowBypass: true    # whether --yes skips confirmation
    timeout: 60
    autoOpen: true
    openDebounceMs: 1000

workspaces:
  home:
    baseUrl: http://127.0.0.1:6806
    token: "@env:SIYUAN_TOKEN"   # literal | @env:VAR | @file:PATH | @cmd:CMD
    deny:
      notebooks: ["20220305173526-4yjl33h"]
  dev:
    workspaceDir: /path/to/SiYuanDevSpace
    token: "@cmd:security find-generic-password -a siyuan -w"
```

Unknown keys and invalid enums fail hard with `CONFIG_PARSE_ERROR`.

## Workspace connections & tokens

| Method | Field | Scope |
|--------|-------|-------|
| Direct URL | `baseUrl` | Local or remote kernel |
| Directory discovery | `workspaceDir` | Local only; reads `<workspaceDir>/conf/conf.json`, finds a `127.0.0.1` port, verifies runtime workspace path via kernel |

Runtime token priority (highest first):

1. `--token <value>`
2. `$SIYUAN_CLI_TOKEN`
3. Legacy `tokenSource` (if present in a v1 config)
4. Workspace `token` in `config.yaml` (plain literal, `@env:VAR`, `@file:PATH`, `@cmd:CMD`; prefix `@@` escapes a literal `@`)
5. Sibling `auth.json` next to `config.yaml` (`{ "<workspaceName>": "<token>" }`, mode `0600` on POSIX)

`siyuan-cli workspace add <name> --token <token>` stores literal tokens in `auth.json` so `config.yaml` stays credential-free (safe to share or let Agents edit). Never read or print `auth.json`. Credentials belong only to global config; project files hard-reject them.

## Project config (`.siyuan-cli.yaml`)

```yaml
schemaVersion: 2
workspace: prod

patch:
  baseActions:
    add: deny
    edit: deny
    delete: deny
  deny:
    docs: ["20260201000000-xyz9876"]
  allowRawApi: ["lute.copyStdMarkdown"]
  approval:
    allowBypass: false
```

- **Committable**: allowed top-level keys are `$schema`, `schemaVersion`, `workspace`, and `patch`. `token`, `baseUrl`, `workspaceDir`, `tokenSource`, `defaults`, and `current` are hard-rejected.
- **Discovery**: walk upward from cwd for the first `.siyuan-cli.yaml`; stop before `$HOME`, at filesystem root, or after 32 levels. Files are not merged.
- **Merge semantics**: `baseActions.*`, `approval.*`, and `allowRawApi` override field-by-field (and may relax global settings; `config explain` marks them `[relaxed]`). `readonly.*` and `deny.*` union across layers. `overrides` concatenate in order `defaults -> workspace -> project.patch` (later entries win).
- **Ad-hoc bypass**: `--baseUrl` skips project discovery, binding, and `patch`.

## Legacy v1 compatibility & migration

`schemaVersion: 1` files are migrated in memory without modifying disk files (emitting a one-shot `CONFIG_SCHEMA_LEGACY` notice). Upgrade explicitly with:

```bash
siyuan-cli config migrate --dry-run
siyuan-cli config migrate               # backs up *.v1.bak (mode 0600) and validates output
siyuan-cli config migrate --global      # or --project / --file <path>
```

## Inspect and verify

```bash
siyuan-cli config explain                    # effective policy, builtin-default rules, [relaxed] items
siyuan-cli workspace list                    # configured workspaces and current
siyuan-cli workspace show <name>             # connection fields; --reveal-token shows raw token
siyuan-cli current which                     # selected workspace/source; no network
siyuan-cli current verify                    # verify effective selection
siyuan-cli workspace verify <name>|--all     # verify named catalog entries
```

### Workspace resolution chain

```text
--baseUrl
  > --workspace > $SIYUAN_CLI_WORKSPACE
  > process binding + .siyuan-cli.yaml workspace (must agree if both select)
  > config.current
```
