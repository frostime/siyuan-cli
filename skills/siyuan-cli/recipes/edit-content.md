---
title: Edit content
summary: Choose the right edit path by intent, inspect only what is needed, apply changes safely, and verify the result.
---

# Goal

Make the smallest change that preserves existing block IDs and attributes. Confirm the workspace with `siyuan-cli current which`. Resolve titles, keywords, and human paths to stable IDs first (`recipes/find-target.md`), and ask before ambiguous or unconfirmed destructive writes. `--yes` is not a safety check.

Gather only the context your edit is missing. Creating a document or appending to a known parent needs no prior read. To replace a unique phrase inside a confirmed document, omit the block ID on `@@ text` in `tool patch`. Check `tool get-block-info <id>` when you need document structure or special-block IDs; run a bounded `tool get-block-content <id> --edit true` when you need leaf block IDs, physical nesting (`i` list items vs `p` paragraphs), capability markers (`[textmark-required]`, `[anchor-only]`), or editable source.

# Choose a write path

Choose by **user intent**, not edit count. Use `<command> --help` for full flags and `INPUT SOURCES`.

| Intent | Command | Notes |
|---|---|---|
| Local edit inside an existing leaf | `tool patch` (`@@ text`) | Exact literal substring edit; preserves untouched content and block attributes |
| Anchored inserts, deletes, or combined edits | `tool patch` | Evaluates the whole batch against one snapshot before writing |
| Direct whole-block replacement of known leaves | `tool update-block` | For `p`, `h`, `c`, `m` when supplying the complete new body; use `tool patch @@ set` when staging in a plan |
| Tail append to a known parent or today's daily note | `api block.appendBlock` / `api block.appendDailyNoteBlock` | No prior read needed; use `patch @@ append` when batching with other edits |
| Create a document | `api filetree.createDocWithMd` | Needs notebook ID and new human path |
| Move a block or document | `api block.moveBlock` / `api filetree.moveDocsByID` | Preserves IDs; for `moveBlock`, omit `--previousID` for first child and pass current last child (`block.getTailChildBlocks`) for last position, never `""` |
| Change attributes only | `api attr.setBlockAttrs` / `api attr.batchSetBlockAttrs` | Updates block attributes without touching body text |
| Rebuild a clean plain-block draft | `tool brute-edit --overwrite` | Regenerates all child IDs; only after `--check true` passes |
| Delete a document | `api filetree.removeDocByID` | Prefer over deleting the document block |

Use `@stdin` or `@file:./path` for multiline input. Relative anchored inserts default to `tool patch` so folded headings and container rules are checked; never use raw `block.updateBlock` or `block.insertBlock` to bypass a rejected edit. For non-today daily notes, see `siyuan-guide/dailynote-model.md`.

# Batched document edits (`tool patch`)

Submit a declarative patch against the original document state. Replace the sample IDs below with real IDs from your document:

```bash
siyuan-cli tool patch 20241016135347-zlrn2cz --patch @stdin <<'EOF'
@@ text
<<<
Draft status
===
Final status
>>>

@@ after 20241016135350-a1b2c3d
Follow-up paragraph added after the anchor block.
EOF
```

Prefer `--patch @stdin` or `--patch @file:./changes.patch`; an inline `--patch` string needs `@@@` on its first header because the CLI collapses a leading `@@` to `@`.

## Patch verbs

- `@@ text [block-id] [textmark]` uses the `<<<` / `===` / `>>>` delimiters shown above; lengthen all three equally when the content contains them.
- `@@ set <leaf-id> [textmark]` (`p`, `h`, `c`, `m` only) and `@@ set-container <container-id> [textmark]` take the complete new body on the following lines. `set-container` reassigns child IDs by position; never use it to move blocks.
- `@@ before <id>`, `@@ after <id>`, `@@ prepend <container-id>`, and `@@ append <container-id>` take new Markdown (multiple blocks allowed).
- `@@ delete <block-id>` takes no body.

## Match the editable source

`@@ text` searches the block's source, not just visible text. The old string must occur exactly once in the specified block, or in the document if you omit the block ID. It can span lines but not blocks. If a word occurs in both a link label and its URL, include enough surrounding source to distinguish them.

`@@ text` uses Markdown by default and switches to TextMark for `[textmark-required]` blocks. Add `textmark` to force that format on an ordinary block. Use one format per block. For `@@ set`, specify `textmark` explicitly on `[textmark-required]` blocks. See `recipes/read-content.md` for exact source and `siyuan-guide/markdown.md` for syntax.

URLs, references, inline code, math, and span attributes are editable. The trailing block IAL and outer code or math fences are not. Paragraphs and headings reject standalone `{: ...}` lines.

Use `[anchor-only]` blocks as `before` or `after` anchors; edit their contents in SiYuan. If `@@ after` rejects a folded heading, unfold it or choose a sibling at the intended position.

## Execution flow, high-risk confirmation, and failures

1. **Prepare and inspect.** Default `tool patch` validates the batch and saves a 15-minute single-use plan (`PLAN READY: ep_...`) without modifying SiYuan. Review the preview to confirm which blocks matched and what will change. Pass `--dry-run` to preview without saving, or `--apply` to run low-risk plans directly (`delete` and `set-container` always stop at `PLAN READY`).
2. **Create a checkpoint for high-risk plans.** Before confirming a plan with `delete` or `set-container`, run `siyuan-cli tool checkpoint-doc <doc-id> --print json` once per edit group (`tool patch` never creates a checkpoint implicitly). Confirm `data.localRecovery.status` is `"created"`; kernel history (`data.kernelHistory.status`) is requested when supported and can succeed or fail independently.
3. **Confirm the plan.** Run `siyuan-cli tool patch --confirm <plan-id>`. Confirming a plan ID authorizes the staged edits only; permission policy and broker approval are evaluated separately (`cli-usage/permission.md`), and live freshness is re-checked afterward. Concurrent edits or document moves fail as `PLAN_STALE` with zero writes.

Multi-step patches are not atomic. Plans that combine updates or inserts with deletes verify preceding writes before calling `deleteBlock`. On `PATCH_PARTIAL_FAILURE` or `PATCH_VERIFICATION_FAILED`, writes may already have occurred and the plan is consumed—never replay it. Re-read live state with `tool get-block-content <doc-id> --edit true` before preparing a new patch.

# Whole-block leaf replacement (`tool update-block`)

Pass a JSON array of `{id, data}` items to `tool update-block --blocks @stdin`. One call can span documents. Preview with `--dry-run`.

`data` replaces the entire body, including inline markup and inline memos. The tool restores supported block attributes and locks the block type by default (`lockType: true`).

# Whole-document draft overwrite (`tool brute-edit`)

Reserve `tool brute-edit --overwrite` for clean plain-block drafts where regenerating all child block IDs is acceptable. First run `siyuan-cli tool brute-edit <doc-id> --check true --print json` and check that `data.safeForBruteEdit` is `true`. If `false`, use `tool patch` or edit unsupported structures in SiYuan; a checkpoint does not make a rewrite safe.

Before overwriting, run `checkpoint-doc` once and verify `data.localRecovery.status` is `"created"`. Prefer an existing local Markdown draft when you already have one. If you export the document first, write a complete, unfiltered, unannotated copy to a new temporary file (`--range children --limit=-1 --bodyOnly true`); `--bodyOnly` removes only the header and does not strip `--showId`/`--edit` markers or prove the read was unfiltered. Never overwrite from truncated, `CONTENT_FILTERED`, or annotated output. Preview with `--overwrite @file:<path> --dry-run` before applying, and remove only temporary files you created.

# Verification

`tool patch` verifies updated, inserted, and deleted blocks against the live tree automatically.

`update-block`, `brute-edit`, and direct `api block.*` writes do not verify automatically. For a known leaf block or a newly returned block ID after an append, verify with `tool get-block-content <block-id> --range self --edit true`. When verifying an append or rewrite via the parent or document ID without a new block ID, remember `--range self` on a document returns only its title and `--range children` reads only the first 30 blocks by default—paginate to the tail or pass `--limit=-1` to observe appended content.

After any write, wait 1–2 seconds before SQL, backlink, or export queries.

For `ENDPOINT_DENIED`, `CONTENT_DENIED`, or approval requirements, see `cli-usage/permission.md`.
