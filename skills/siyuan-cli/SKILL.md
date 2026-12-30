---
name: siyuan-cli
description: "Manage SiYuan Note with siyuan-cli. Use for SiYuan workspaces, notebooks, documents, blocks, daily notes and assets, including search, reading, editing, CLI configuration and extensions."
metadata:
  version: "{{VERSION}}"
---

# SiYuan CLI

## Start

Use the installed `siyuan-cli`, not `siyuan` (SiYuan's own CLI). If missing: `npm install -g @frostime/siyuan-cli`. Run `siyuan-cli --help`; on a skill version mismatch, run `siyuan-cli skill install` and re-read the bundled skill with `siyuan-cli skill read`.

Before content work, run `siyuan-cli current which`. Never silently switch workspaces for a write. Ask if the workspace is wrong, credentials or URL are missing, or a write would rely on an unnamed global default (`source: global-current`).

Browse `siyuan-cli tool --help` for workflows or `siyuan-cli api --help` for kernel endpoints. Use `list` for structured metadata (e.g. `api list --group block`). For a known command, go straight to `siyuan-cli tool <id> --help` or `siyuan-cli api <id> --help` for parameters and examples. Check **INPUT SOURCES** before using `@stdin` or `@file:./path` for multiline or shell-sensitive values; in PowerShell, quote `'@stdin'` / `'@file:./path'` so `@` is not parsed as splatting. On Git Bash/MSYS, set `MSYS_NO_PATHCONV=1` for leading `/` paths.

For `siyuan-cli api` and `siyuan-cli tool`, use the default compact output for routine calls. Use `--print json` only for scripts or other programs that need to parse values from JSON.

## Operating rules

- Resolve titles, keywords and human paths to stable IDs before writing. Ask if multiple targets fit, the daily-note notebook is unknown, or a destructive action lacks confirmation.
- `CONTENT_FILTERED` and truncated reads are incomplete. Report the limitation; do not infer absence.
- Inspect only what the task needs: use `tool get-block-info` for structure/special-block summaries, or a bounded `tool get-block-content --edit true` for block IDs, physical nesting, `ref`/`custom-attr` hints, and editable source (`recipes/read-content.md`).
- For edits beyond simple appends, read `recipes/edit-content.md`. Default to `tool patch` (local edits, staged replacements, contiguous range rewrites, anchored inserts, deletions). Use `tool update-block` for direct whole-block updates (leaves or clean ordinary containers); avoid calling raw `block.updateBlock` or `block.batchUpdateBlock` on blocks whose attributes must survive.
- Use `--yes` only after verifying the target and intended action. Read every `APPROVAL_PENDING` event on stderr; browser opens may be suppressed. After writes, wait 1–2 seconds before index-dependent checks (SQL, refs, frontmatter).
- SQL: `SELECT` only, always with an explicit `LIMIT`. Narrow by `root_id`, `box` or `type` before fuzzy matches. Reserve `api raw` for one-off unregistered endpoints: it bypasses schema checks, resource guards and response filtering. Avoid permanent `rawApi.allow: ["*"]`.
- Never modify, move, rename, or delete `*.sy` files under a SiYuan workspace `data/` directory with shell / scripts. All note should be operated through SiYuan kernel. If a kernel operation fails and reports with warning/error, stop and feedback to user instead of working around it on disk.

## Common operations

Commands below follow `siyuan-cli`.

| Task | Start with |
|---|---|
| Find documents or browse a tree | `api filetree.searchDocs` or `tool list-doc-tree` |
| Find text in blocks | `tool locate-block --pattern "%phrase%"` (SQL LIKE) |
| Read a document | `tool get-block-content <id> --range children` (bounded; `--limit=-1` for all) |
| Edit an existing document | `tool patch` (workflow → `recipes/edit-content.md`) |
| Outgoing refs / backlinks | `tool get-block-info <doc-id>` / `tool search-backlinks <id>` |
| Append to today's daily note | `api block.appendDailyNoteBlock --notebook <id> --data ...` |
| Insert / fetch assets | `tool insert-asset` / `tool get-asset --assetPath assets/...`; `api file.getFile` for workspace paths (`data/...`) |

For binary assets, `tool get-asset` writes to a temporary file and prints its path unless you pass `--outFile`. Do not redirect stdout to save the asset. Use `--outFile ./scan.pdf` to save to a specific path; omit `--yes` to prevent overwriting an existing file.

Append to a confirmed parent:

```bash
siyuan-cli api block.appendBlock --parentID <id> --data @stdin <<'EOF'
Content here.
EOF
```

## Resources

Run `siyuan-cli skill read <path>` for the matching resource. Without a path it returns the entry and manifest.

| When | Read |
|---|---|
| Workspace missing, unreachable or needs selection | `recipes/workspace.md` |
| Before process binding (bind and confirm in separate tool calls) | `cli-usage/process-binding.md` |
| User names a target rather than supplying an ID | `recipes/find-target.md` first |
| Read ranges, paging, edit views, editable source, or references | `recipes/read-content.md` |
| Before creating, editing beyond append, moving or deleting | `recipes/edit-content.md` |
| Daily notes by notebook or date | `siyuan-guide/dailynote-model.md` |
| Block hierarchy, attributes, SQL tables or joins | `siyuan-guide/data-model.md` |
| Write block refs, tags, inline markup, callouts, tabs, superblocks, custom blocks, IALs or embeds; choose MD or TextMark | `siyuan-guide/markdown.md` |
| CLI flags, streams, input sources or errors | `cli-usage/cli-overview.md` |
| Configuration, precedence or project files | `cli-usage/workspace-config.md` |
| Configure, migrate or explain policy with the user | `recipes/configure-policy.md` |
| Permissions, approval or raw API boundaries | `cli-usage/permission.md` |
| Reusable missing endpoint or multi-call workflow | `cli-usage/extension.md` (use a downstream skill for policy or templates) |

## Troubleshooting

Read stderr on failure. Recheck `current which` for config or permission issues; ask the user to start SiYuan if offline. If help, the relevant resource and `--debug` leave a specific runtime question unresolved, follow `cli-usage/read-source.md`. Do not inspect repository code for normal note work or edit installed files.
