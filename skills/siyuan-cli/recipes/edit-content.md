---
title: Edit content
summary: Safely inspect, choose an edit strategy, update SiYuan content, and verify the result.
---

# Goal

Use the smallest change that preserves existing IDs and attributes. Confirm the workspace with `siyuan-cli current which`. Resolve named targets first (`recipes/find-target.md`); ask about ambiguous targets or unconfirmed destructive actions. `--yes` is not a safety check.

For non-append writes, inspect the existing target with `tool get-block-info <id>` and a bounded `tool get-block-content <id> --showId true`. Use `--range context --limit 7` for siblings or `--range children` for document content. For a phrase in a long document, locate the exact block first with `tool locate-block --id <doc-id> --pattern "%phrase%"`.

# Strategy selector

Flags and INPUT SOURCES: `<command> --help`.

| Goal | Command | Notes |
|---|---|---|
| Append to known doc/block | `api block.appendBlock` | markdown by default |
| Append to today's daily note | `api block.appendDailyNoteBlock` | `--notebook` required; today only |
| Replace known blocks | `tool update-block` | `custom-*` attrs preserved |
| Insert before/after; prepend | `api block.insertBlock` / `api block.prependBlock` | `--nextID` inserts before, `--previousID` after |
| Document rewrite or overwrite | `tool brute-edit` | `--check` SAFE → checkpoint once → `--dry-run` → `--yes`; regenerates child ids |
| Create document | `api filetree.createDocWithMd` | Notebook ID and new human path |
| Move block | `api block.moveBlock` | Omit `--previousID` for first child; for last position, pass the current last child (`block.getTailChildBlocks`). Never pass an empty string. |
| Move document | `api filetree.moveDocsByID` | `--toID` is a parent document or notebook root. IDs survive; paths can change. |
| Delete document | `api filetree.removeDocByID` | Prefer over deleting the document block |

For multiline Markdown use `@stdin` or `@file:path` where supported. Preview an append with `--dry-run` if the parent ID was just resolved. For other dates see `siyuan-guide/dailynote-model.md`.

## Replace blocks

Use `tool update-block` even if another command suggests `block.updateBlock` or `block.batchUpdateBlock`: those endpoints erase custom attributes. The tool saves and restores them. Preview the target IDs and preserved attribute names with `--dry-run`. Ordinary edits generally retain the block ID but can change its type. Never use a document ID for a local edit: updating it replaces the whole child tree.

```bash
siyuan-cli tool update-block --blocks @stdin --yes <<'EOF'
[{"id":"<block-id>","data":"Replacement content."}]
EOF
```

## Broad document rewrite (brute-edit)

Use only when block-level edits are fragile or inefficient. Rewriting regenerates child IDs. First run `siyuan-cli tool brute-edit <doc-id> --check true --print json`. Rewrites are blocked when child blocks have custom attributes, bookmarks, names, aliases, memos, styles or inbound references. There is no byte-size limit; review the reported byte lengths and preview before applying.

**UNSAFE:** use block-level edits. A checkpoint does not make a rewrite safe.

**SAFE:** checkpoint once, then preview:

```bash
siyuan-cli tool checkpoint-doc <doc-id>
siyuan-cli tool brute-edit <doc-id> --replacements @file:./replacements.json --dry-run
```

Review the preview. Only execute the same edit without `--dry-run` if it matches the intended change. Use `--yes` only when authorized.

`replacements.json`: `[{"search":"old","replace":"new"}]`; each search must match exactly once (missing, multiple, or overlapping matches reject). Call `checkpoint-doc` explicitly once per high-risk group, not every edit; `brute-edit` never creates one. On SiYuan ≥3.7.0, checkpoint requests kernel history and writes a separate local recovery package. Kernel history status `accepted` does not verify that it was saved to disk; check the local package status independently. Older kernels create only the local package and warn.

For an overwrite, use the same safety gate. Export to a fresh path chosen for this task with `siyuan-cli tool get-block-content <doc-id> --range children --limit=-1 --bodyOnly true > ./doc.md`. Never overwrite from filtered, truncated or `--showId true` output. Edit locally and use `--overwrite @file:./doc.md` instead of `--replacements` for preview and execution. Remove the temporary file afterward. Avoid relying on `$TMPDIR`, which can be unset.

# Verification and recovery

The search index updates asynchronously; after a write, SQL, refs, and export frontmatter may be stale. Wait 1–2s (`sleep 1`), then `tool get-block-content <id> --range context --limit 7 --showId true`. Confirm target changed, neighbors unchanged, follow-up ids known, workspace/notebook correct.

- **Wrong target**: re-run `current which`, `get-block-info`, bounded read; narrow to a stable id before retry.
- **Denied (`ENDPOINT_DENIED`/`CONTENT_DENIED`)**: inspect permission rules in `config.yaml`/`.siyuan-cli.yaml`; `current which` only confirms workspace and project config path. For approval failures, see `cli-usage/permission.md`.
- **Approval required**: inspect with `approval list` or `approval show <id>` and direct the user to the Approval Center. See `cli-usage/permission.md`.
