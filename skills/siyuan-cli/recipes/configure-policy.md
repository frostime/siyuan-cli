---
title: Configure Policy and Config v2
slug: configure-policy
summary: Safely help a user configure, migrate, or inspect siyuan-cli config.yaml and .siyuan-cli.yaml without exposing credentials or relaxing rules silently.
---

# Configure Policy (`schemaVersion: 2`)

Use this recipe when the user asks you to create, update, tighten, relax, or migrate `config.yaml` or `.siyuan-cli.yaml`.

## Safety rules

1. **Never read, print, or edit `auth.json` or literal tokens.** Tell the user to store literal tokens via `siyuan-cli workspace add <name> --token <token>` (which writes sibling `auth.json`) or reference secrets with `@env:VAR` / `@file:PATH` / `@cmd:CMD`.
2. **Never relax permissions to make a blocked task pass.** Confirm intent with the user before adding `overrides: allow`, setting `approval.allowBypass: true`, changing `approval.mode` to `off`, widening `allowRawApi`, or loosening `deny` / `readonly`.
3. **Never rewrite v1 files without previewing first.** Run `siyuan-cli config migrate --dry-run` and share any `[semantic-note]` or `[manual-review]` items before running the real migration.

## Workflow

1. **Inspect current state** (read-only):
   - `siyuan-cli current which`
   - `siyuan-cli config explain` (shows effective policy, `builtin-default` status, and `[relaxed]` entries)
2. **Align intent in plain language** before editing:
   - Which notebooks, docs (auto-include descendants), or workspace-relative paths (`conf/**`, `data/assets/**`) should be `readonly` vs `deny`?
   - For `read` / `add` / `edit` / `delete`, which should `allow`, `confirm`, or `deny`?
   - Should any of the 8 `builtin-default` entries (e.g. `system.getConf`, `block.transferBlockRef`, non-readonly `query.sql`) be overridden?
   - Does this change belong in global `defaults`, one `workspaces.<name>`, or project `.siyuan-cli.yaml` (`patch:`)?
3. **Edit cleanly using v2 structure** (order from broadest to most specific):

```text
baseActions  <  builtin-default  <  readonly  <  deny  <  overrides
```

   - Refer to `cli-usage/workspace-config.md` for keys and token syntax, and `cli-usage/permission.md` for `builtin-default`, `workspace-path`, `approval.mode`, and `allowRawApi`.
   - Use `config.schema.json` (shipped with the package) as the structural authority; unknown keys and invalid enums fail hard with `CONFIG_PARSE_ERROR`.
   - Put project-specific tweaks under `patch:` in `.siyuan-cli.yaml`; never put connection or credential fields there.
4. **Verify immediately after editing**:
   - Run `siyuan-cli config explain` and confirm the effective `baseActions`, `builtin-default` override status, `readonly`/`deny`, `allowRawApi`, `approval`, and any `[relaxed]` lines match what the user asked for.
   - Do not leave temporary config backups or scratch files inside the repository.

## Migrating a v1 config

```bash
siyuan-cli config migrate --dry-run           # review report + preview YAML
siyuan-cli config migrate --global            # or --project / --file <path>; creates *.v1.bak (mode 0600)
siyuan-cli config explain                     # confirm final effective policy
```

Remind the user that unmigrated `schemaVersion: 1` configs still work in memory (with a one-shot `CONFIG_SCHEMA_LEGACY` notice) until they choose to migrate.
