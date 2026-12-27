---
title: Edit content
summary: Safely inspect, choose an edit strategy, update SiYuan content, and verify the result.
---

# Goal

Use the smallest change that preserves existing IDs and attributes. Confirm the workspace with `siyuan-cli current which`. Resolve named targets first (`recipes/find-target.md`); ask about ambiguous targets or unconfirmed destructive actions. `--yes` is not a safety check.

For non-append writes, inspect the existing target with `tool get-block-info <id>` and a bounded `tool get-block-content <id> --edit true` (physical tree with real block IDs and edit-capability markers; use `--format textmark` when inspecting rich inline or tabs blocks). For a phrase in a long document, locate the exact block first with `tool locate-block --id <doc-id> --pattern "%phrase%"`.

# Strategy selector

Flags and INPUT SOURCES: `<command> --help`.

| Goal | Command | Notes |
|---|---|---|
| Multiple edits in one document | `tool patch` | Preferred for multi-point text edits, leaf replacements, insertions, and deletions in one doc. Default call saves a local plan (`PLAN READY: ep_...`) with 0 writes; execute via `--confirm <plan-id>`, validate without saving via `--dry-run`, or run low-risk plans directly via `--apply` |
| Append to known doc/block | `api block.appendBlock` | markdown by default |
| Append to today's daily note | `api block.appendDailyNoteBlock` | `--notebook` required; today only |
| Replace known ordinary leaf blocks | `tool update-block` | Leaf blocks with editable bodies only (`p`, `h`, `c`, `m`); preserves `custom-*` and built-in attrs (`bookmark`/`name`/`alias`/`memo`/`style`/`fold`/`heading-fold`); sends `lockType=true` per item by default (empty paragraphs exempt); rejects document roots, containers, tables, and native/opaque blocks |
| Insert before/after; prepend | `api block.insertBlock` / `api block.prependBlock` | `--nextID` inserts before, `--previousID` after |
| Clean plain-block document rewrite | `tool brute-edit` | `--check` SAFE → checkpoint once → `--dry-run` → `--yes`; plain-block whitelist only (`p`, `h`, `l`, `i`, `b`, `c`, `m`, `tb`); regenerates all child IDs |
| Create document | `api filetree.createDocWithMd` | Notebook ID and new human path |
| Move block | `api block.moveBlock` | Omit `--previousID` for first child; for last position, pass the current last child (`block.getTailChildBlocks`). Never pass an empty string. |
| Move document | `api filetree.moveDocsByID` | `--toID` is a parent document or notebook root. IDs survive; paths can change. |
| Delete document | `api filetree.removeDocByID` | Prefer over deleting the document block |

For multiline Markdown use `@stdin` or `@file:path` where supported. Preview an append with `--dry-run` if the parent ID was just resolved. For other dates see `siyuan-guide/dailynote-model.md`.

## Batched document edits (`tool patch`)

Inspect the document with `tool get-block-content <doc-id> --edit true`. The physical edit view distinguishes list items (`i`) from child paragraphs (`p`), marks `[textmark-required]` blocks, and flags `[anchor-only]` blocks (tables, databases, custom blocks, mindmaps, embeds). Reading Markdown is for inspection and targeting, not a lossless backup.

Submit one declarative Patch DSL against the original document state (`--patch @stdin` or `@file:<path>`; if passed inline on the CLI, prefix the first header with `@@@` because the CLI escapes a leading `@@`):

```text
@@ text [block-id] [textmark]
<<<
exact old text
===
new text
>>>

@@ set <leaf-block-id> [textmark]
Single-block replacement content.

@@ set-container <container-block-id> [textmark]
Explicit high-risk container replacement (never document root).

@@ before|after|prepend|append <block-id>
New Markdown content (multi-block allowed).

@@ delete <block-id>
```

Rules and safety boundaries:
- **Plan workflow**: default `tool patch <doc-id> --patch @stdin` validates and saves a short-lived local plan (`PLAN READY: ep_...`) without modifying SiYuan. Review the preview, then run `siyuan-cli tool patch --confirm <plan-id>`. Pass `--dry-run` to validate without saving a plan file. Pass `--apply` only for low-risk plans (plans containing `delete` or `set-container` always stop at `PLAN READY`). Before confirming a high-risk plan, call `tool checkpoint-doc <doc-id>` explicitly once per edit group (`tool patch` never creates a checkpoint implicitly).
- **Text & leaf safety**: `@@ text` matches visible text uniquely without modifying link URLs, block-ref IDs, IALs, or code fences; use longer delimiters (`<<<<`/`====`/`>>>>`) if content contains `===` or `>>>`. `@@ set` only accepts safe single leaf blocks (`p`, `h`, `c`, `m`) and rejects multi-block or single-newline block-splitting inputs.
- **Rich & unsupported structures**: blocks with inline span IALs or styled marks require `textmark` mode (errors inline the current textmark source for small blocks). Unsupported blocks (rich/layout tables, databases, mindmaps, custom/HTML/embed blocks) are rejected for content edits but still work as `before`/`after` anchors; edit their contents directly in SiYuan instead of bypassing checks.
- **Permissions, staleness & partial failures**: `--confirm` re-checks current permission policy and verifies live block fingerprints **after** any human approval completes. Concurrent changes reject as `PLAN_STALE` with 0 writes. Plans are single-use and process-locked. Requires SiYuan >= 3.8.0 for updates and >= 3.8.8 for structural inserts/deletes. Multi-step patches are not atomic; on `PATCH_PARTIAL_FAILURE`, never replay the plan — inspect the live document first.

## Replace blocks

Use `tool update-block` even if another command suggests `block.updateBlock` or `block.batchUpdateBlock`: those endpoints erase custom and built-in block attributes. The tool only updates safe leaf blocks (`p`, `h`, `c`, `m`), saves and restores `custom-*`, `bookmark`, `name`, `alias`, `memo`, `style`, `fold`, and `heading-fold`, and sends `lockType=true` per item by default (SiYuan >= 3.8.0; empty paragraphs remain exempt). Preview the target IDs and preserved attribute names with `--dry-run`. Pass per-item `"lockType": false` only when you intentionally convert a leaf block's type.

Thematic breaks (`tb`) have no editable body. Use `before` or `after` to insert content next to one. `tool update-block` refuses document root IDs (`type=d`), containers (`l`, `i`, `b`, `s`, `callout`, `tabs`, `tab`, `mindmap`, `mindmap_item`), tables (`t`), and opaque/media/embed blocks (`av`, `custom`, `html`, `query_embed`, `audio`, `video`, `iframe`, `widget`). For containers, target individual leaf child blocks instead; for unsupported structures (such as rich tables, mindmaps, databases, or custom blocks), stop and edit directly in SiYuan rather than bypassing safety checks with raw DOM overwrites.

```bash
siyuan-cli tool update-block --blocks @stdin --yes <<'EOF'
[{"id":"<block-id>","data":"Replacement content."}]
EOF
```

## Broad document rewrite (brute-edit)

Use only when block-level edits are fragile or inefficient (for example, whole-document `--overwrite` or cross-block `--replacements` on a clean draft). Rewriting regenerates all child block IDs. First run `siyuan-cli tool brute-edit <doc-id> --check true --print json`.

`--check` enforces a strict plain-block whitelist (`p`, `h`, `l`, `i`, `b`, `c`, `m`, `tb`) and blocks documents with any non-system `blocks.ial` attributes, indexed block/span attributes (including `custom-avs` and `custom-riff-decks`), inline `spans.ial`, or inbound `refs`. Tables, tabs, mindmaps, callouts, superblocks, databases, custom blocks, HTML, and embeds are rejected. SQL-backed checks can lag briefly after recent edits and cannot detect external `siyuan://blocks/<id>` links.

**UNSAFE:** use block-level edits on safe leaf blocks (`tool update-block`), or edit unsupported structures directly in SiYuan. A checkpoint does not make a rewrite safe.

**SAFE:** checkpoint once, then preview:

```bash
siyuan-cli tool checkpoint-doc <doc-id> --print json
siyuan-cli tool brute-edit <doc-id> --replacements @file:./replacements.json --dry-run
```

Before applying the rewrite, confirm the checkpoint JSON reports `data.localRecovery.status: created`; `data.kernelHistory.status: accepted` alone is not enough. The local package includes `content.kramdown.md`, supplemental `content.textmark.md` (not a lossless AST or repository snapshot), and `recovery.json`. Review the preview. Only execute the same edit without `--dry-run` if it matches the intended change. Use `--yes` only when authorized.

`replacements.json`: `[{"search":"old","replace":"new"}]`; each search must match exactly once (missing, multiple, or overlapping matches reject). Call `checkpoint-doc` explicitly once per high-risk group, not every edit; `brute-edit` never creates one.

For an overwrite, use the same safety gate. Export to a fresh path chosen for this task with `siyuan-cli tool get-block-content <doc-id> --range children --limit=-1 --bodyOnly true > ./doc.md`. Never overwrite from filtered, truncated or `--showId true` output. Edit locally and use `--overwrite @file:./doc.md` instead of `--replacements` for preview and execution. Remove the temporary file afterward. Avoid relying on `$TMPDIR`, which can be unset.

# Verification and recovery

The search index updates asynchronously; after a write, SQL, refs, and export frontmatter may be stale. Wait 1–2s (`sleep 1`), then `tool get-block-content <id> --range context --limit 7 --showId true` (or inspect live tree output with `api block.getBlockKramdown --id <id> --mode textmark`). Confirm target changed, neighbors unchanged, follow-up ids known, workspace/notebook correct.

- **Wrong target**: re-run `current which`, `get-block-info`, bounded read; narrow to a stable id before retry.
- **Denied (`ENDPOINT_DENIED`/`CONTENT_DENIED`)**: inspect permission rules in `config.yaml`/`.siyuan-cli.yaml`; `current which` only confirms workspace and project config path. For approval failures, see `cli-usage/permission.md`.
- **Approval required**: inspect with `approval list` or `approval show <id>` and direct the user to the Approval Center. See `cli-usage/permission.md`.
