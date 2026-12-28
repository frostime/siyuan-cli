---
title: Edit content
summary: Safely inspect, choose an edit strategy, update SiYuan content, and verify the result.
---

# Goal

Use the smallest change that preserves existing IDs and attributes. Confirm the workspace with `siyuan-cli current which`. Resolve named targets first (`recipes/find-target.md`); ask about ambiguous targets or unconfirmed destructive actions. `--yes` is not a safety check.

For non-append writes, inspect the existing target with `tool get-block-info <id>` (shows advisory `content format` for single blocks, or indexed `special structures` and `textmark recommended` block IDs for documents) and a bounded `tool get-block-content <id> --edit true` (physical tree with real block IDs and edit-capability markers; add `--format textmark` only for blocks marked `[textmark-required]`). For a phrase in a long document, locate the exact block first with `tool locate-block --id <doc-id> --pattern "%phrase%"`.

# Strategy selector

Choose by **edit intent** (who supplies the complete new body), not just edit count. Flags and INPUT SOURCES: `<command> --help`.

| Goal | Command | Notes |
|---|---|---|
| Local wording or inline source edit (preserve untouched parts of block) | `tool patch` (`@@ text`) | Preferred even for a single edit. Exact literal substring replacement on the target block's editable source (`md` by default, `textmark` for `[textmark-required]` blocks); allows editing URLs, refs, code, math, inline markup, and span attrs while preserving block identity and block-level attrs. Default call saves a 15-minute plan (`PLAN READY: ep_...`); confirm via `--confirm <plan-id>`, preview via `--dry-run`, or run low-risk plans directly via `--apply` |
| Combined edits, insertions, or deletions in one document | `tool patch` | Batches `text`, `set`, `set-container`, `before`/`after`/`prepend`/`append`, and `delete` against one snapshot with conflict checks and pre-delete verification |
| Intentionally replace the complete body of known leaf block(s) | `tool update-block` (or `tool patch @@ set`) | Leaf blocks (`p`, `h`, `c`, `m`) only. Preserves **block-level** attrs (`custom-*`, `bookmark`, `name`, `alias`, `memo`, `style`, `fold`, `heading-fold`) and defaults `lockType=true`. Inline markup/memos/span attrs are part of block content — pass TextMark data (read with `--edit true --format textmark`) if you want to keep them |
| Append to known doc/block | `api block.appendBlock` | markdown by default |
| Append to today's daily note | `api block.appendDailyNoteBlock` | `--notebook` required; today only |
| Insert before/after; prepend | `api block.insertBlock` / `api block.prependBlock` | `--nextID` inserts before, `--previousID` after |
| Full-document Markdown overwrite of a clean plain-block draft | `tool brute-edit --overwrite` | `--check true` SAFE → `checkpoint-doc` once → `--dry-run` → `--yes`; regenerates all child IDs; rejects complex blocks, attrs, refs, and `inline-memo`. Prefer `tool patch` over legacy `--replacements` |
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
- **Text & leaf safety**: `@@ text` performs exact, unique literal substring replacement on the target leaf block's editable source (trailing block-level IAL excluded; can span lines within one block). It allows editing URLs, block refs, inline code, inline math, inline markup, and inline span IALs, while enforcing single-block boundaries, outer code/math fence integrity, and rejecting standalone block-level `{: ...}` lines. Use longer delimiters (`<<<<`/`====`/`>>>>`) if content contains `===` or `>>>`. `@@ set` only accepts safe single leaf blocks (`p`, `h`, `c`, `m`) and rejects multi-block or single-newline block-splitting inputs (including `{{...}}` query embeds) and standalone block-level IAL lines. `@@ after` rejects self-folded headings (`fold="1"` without `heading-fold="1"`): unfold the heading or anchor after a surviving physical block instead.
- **Markdown-first, TextMark-on-demand**: Ordinary Markdown works for plain links, inline code, single-line `$math$`, ordinary `((id 'anchor'))` refs, `<sup>`/`<sub>`, callouts, superblocks, and plain paragraphs inside a tab item. Use `textmark` mode only when the edited scope contains `inline-memo`, span/image IALs, styled text spans, multiline inline math, static block-refs with double quotes in anchor text, `file-annotation-ref`, or `tabs` container structure. Match against the exact source shown by `--edit true` (or `--edit true --format textmark` for `[textmark-required]` blocks; missing matches on `[textmark-required]` blocks inline the current textmark source when <= 2KB). Do not mix `md` and `textmark` `@@ text` operations on the same block. Unsupported blocks (rich/layout tables, databases, mindmaps, custom/HTML/embed blocks) are rejected for content edits but still work as `before`/`after` anchors; edit their contents directly in SiYuan instead of bypassing checks.
- **Permissions, staleness & partial failures**: `--confirm` re-checks current permission policy and verifies live block fingerprints and document `box`/`path` **after** any human approval completes. Concurrent edits or document moves reject as `PLAN_STALE` with 0 writes. Plans containing deletes verify preceding updates and insertions before executing any `deleteBlock`. Plans are single-use and process-locked (15-minute execution TTL; expired plans are erased immediately if claimed after expiry, and batch-pruned after 30 minutes on subsequent plan saves). Requires SiYuan >= 3.8.0 for updates and >= 3.8.8 for structural inserts/deletes. Multi-step patches are not atomic; on `PATCH_PARTIAL_FAILURE` or `PATCH_VERIFICATION_FAILED`, never replay the plan — inspect the live document first.

## Replace blocks (`tool update-block`)

Use `tool update-block` when you intentionally supply the **complete new body** of known leaf blocks (`p`, `h`, `c`, `m`), instead of calling raw `block.updateBlock` / `block.batchUpdateBlock` (which erase block-level attributes). For small wording fixes where untouched links, styles, memos, or span attrs must survive, prefer `tool patch @@ text`.

`tool update-block` saves and restores **block-level** `custom-*`, `bookmark`, `name`, `alias`, `memo`, `style`, `fold`, and `heading-fold`, and sends `lockType=true` per item by default (SiYuan >= 3.8.0; empty paragraphs remain exempt; pass per-item `"lockType": false` only for intentional leaf type changes). Inline styles, memos, and span attributes belong to block content: `--dry-run` warns if a target contains rich inline content, and `data` accepts either plain Markdown or TextMark (read via `tool get-block-content <id> --edit true --format textmark`).

Thematic breaks (`tb`) have no editable body; use `before` or `after` to insert next to one. `tool update-block` refuses document root IDs (`type=d`), containers (`l`, `i`, `b`, `s`, `callout`, `tabs`, `tab`, `mindmap`, `mindmap_item`), tables (`t`), and opaque/media/embed blocks (`av`, `custom`, `html`, `query_embed`, `audio`, `video`, `iframe`, `widget`).

```bash
siyuan-cli tool update-block --blocks @stdin --yes <<'EOF'
[{"id":"<block-id>","data":"Replacement content."}]
EOF
```

## Full-document draft overwrite (`tool brute-edit`)

Reserve `tool brute-edit --overwrite` for clean plain-block drafts where regenerating all child block IDs is acceptable (for example, pushing a locally rewritten or generated Markdown draft back into an existing `docId`). For routine local or multi-point edits, prefer `tool patch` over legacy `--replacements`. First run `siyuan-cli tool brute-edit <doc-id> --check true --print json`.

`--check` enforces a strict plain-block whitelist (`p`, `h`, `l`, `i`, `b`, `c`, `m`, `tb`) and blocks documents with any non-system `blocks.ial` attributes, indexed block/span attributes (including `custom-avs` and `custom-riff-decks`), inline `spans.ial`, Markdown-lossy inline spans (`inline-memo`, styled `text`), or inbound `refs`. Tables, tabs, mindmaps, callouts, superblocks, databases, custom blocks, HTML, and embeds are rejected. SQL-backed checks can lag briefly after recent edits and cannot detect external `siyuan://blocks/<id>` links.

**UNSAFE:** use `tool patch` on safe leaf blocks, or edit unsupported structures directly in SiYuan. A checkpoint does not make a rewrite safe.

**SAFE:** checkpoint once, export cleanly, edit locally, then preview and overwrite:

```bash
siyuan-cli tool checkpoint-doc <doc-id> --print json
siyuan-cli tool get-block-content <doc-id> --range children --limit=-1 --bodyOnly true > ./doc.md
siyuan-cli tool brute-edit <doc-id> --overwrite @file:./doc.md --dry-run
```

Before applying the rewrite, confirm the checkpoint JSON reports `data.localRecovery.status: created`; `data.kernelHistory.status: accepted` alone is not enough. The local package includes `content.kramdown.md`, supplemental `content.textmark.md` (not a lossless AST or repository snapshot), and `recovery.json`. Review the preview, execute without `--dry-run` only if it matches the intended change (use `--yes` only when authorized), and remove the temporary file afterward. Never overwrite from filtered, truncated, or `--showId true` / `--edit true` output. Legacy `--replacements` remains available only for cross-block text matches on SAFE plain drafts (`[{"search":"old","replace":"new"}]`).

# Verification and recovery

The search index updates asynchronously; after a write, SQL, refs, and export frontmatter may be stale. Wait 1–2s (`sleep 1`), then `tool get-block-content <id> --range context --limit 7 --showId true` (or inspect live tree output with `api block.getBlockKramdown --id <id> --mode textmark`). Confirm target changed, neighbors unchanged, follow-up ids known, workspace/notebook correct.

- **Wrong target**: re-run `current which`, `get-block-info`, bounded read; narrow to a stable id before retry.
- **Denied (`ENDPOINT_DENIED`/`CONTENT_DENIED`)**: inspect permission rules in `config.yaml`/`.siyuan-cli.yaml`; `current which` only confirms workspace and project config path. For approval failures, see `cli-usage/permission.md`.
- **Approval required**: inspect with `approval list` or `approval show <id>` and direct the user to the Approval Center. See `cli-usage/permission.md`.
