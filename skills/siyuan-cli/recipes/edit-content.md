---
title: Edit content
summary: Choose the right edit path by intent, inspect only what is needed, apply changes safely, and verify the result.
---

# Goal

Make the smallest change that preserves existing block IDs and attributes. Confirm the workspace with `siyuan-cli current which`. Resolve titles, keywords, and human paths to stable IDs first (`recipes/find-target.md`), and ask before ambiguous or unconfirmed destructive writes. `--yes` is not a safety check.

Gather only the context your edit is missing. Creating a document or appending to a known parent needs no prior read. To replace a unique phrase inside a confirmed document, omit the block ID on `@@ text` in `tool patch` and verify the preview. Check `tool get-block-info <id>` when you need document structure or special-block IDs; run a bounded `tool get-block-content <id> --edit true` when you need block IDs, physical nesting (`i` list items vs `p` paragraphs), advisory `ref`/`custom-attr` hints, or exact per-block editable source.

# Choose a write path

Choose by **user intent**, not edit count. Use `<command> --help` for full flags and `INPUT SOURCES`.

| Intent | Command | Notes |
|---|---|---|
| Local edit inside an existing leaf | `tool patch` (`@@ text`) | Exact literal substring edit; preserves untouched content and block attributes |
| Rewrite a contiguous sibling section (or split one block) | `tool patch` (`@@ replace`) | Recreates IDs in the replaced range; split around blocks whose IDs must survive |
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

Prefer `--patch @stdin` or `--patch @file:./changes.patch` (quote `'@stdin'` / `'@file:./changes.patch'` in PowerShell so `@` is not parsed as splatting); an inline `--patch` string needs `@@@` on its first header because the CLI collapses a leading `@@` to `@`.

## Patch verbs

- `@@ text [block-id] [textmark]` uses the `<<<` / `===` / `>>>` delimiters shown above; lengthen all three equally when the content contains them.
- `@@ set <leaf-id> [textmark]` (`p`, `h`, `c`, `m` only) and `@@ set-container <container-id> [textmark]` take the complete new body on the following lines. `set-container` reassigns child IDs by position; never use it to move blocks.
- `@@ replace <start-id>..<end-id>` rewrites a contiguous range of direct physical siblings under one parent (including `<id>..<id>` to split or change type of one block) into new Markdown or mixed Markdown+TextMark blocks. It recreates all block IDs in that range, rejects ranges containing inbound refs, protected block-level attributes (`custom-*`, `bookmark`, `name`, `alias`, `memo`, `style`, database/flashcard bindings), or opaque/table/tabs blocks, and warns when fold state is reset. To preserve a specific middle block's ID (e.g. one tagged `ref` or `custom-attr`), split around it: `@@ replace P1..P4` + `@@ set P5` + `@@ replace P6..P7`.
- `@@ before <id>`, `@@ after <id>`, `@@ prepend <container-id>`, and `@@ append <container-id>` take new Markdown (multiple blocks allowed).
- `@@ delete <block-id>` takes no body.

## Match the editable source

`@@ text` searches one leaf block's editable source, not just visible text. The old string must occur exactly once in the specified block, or in the document if you omit the block ID. It can span lines inside one block (such as multiline code) but never across blocks. If you need a heading only to disambiguate a paragraph, read `--edit true` (or check `AMBIGUOUS_MATCH` candidates) and target that paragraph's ID—do not include the heading in `@@ text` and never fall back to `brute-edit` because a cross-block match failed.

Default `get-block-content --edit true` and default `@@ text` select the same per-block source automatically (`md` for ordinary blocks, `textmark` for blocks tagged `textmark` such as `inline-memo`). You do not need to re-read with `--format textmark` or pass `textmark` on `@@ text` unless you intentionally force TextMark on an ordinary block. For `@@ set`, still specify `textmark` explicitly on `textmark` blocks. In lists, edit text on the paragraph (`p`) and insert a sibling list item after the item (`i`).

URLs, references, inline code, math, and span attributes are editable. The trailing block IAL and outer code or math fences are not. Paragraphs and headings reject standalone `{: ...}` lines.

Use `anchor-only` blocks as `before` or `after` anchors; edit their contents in SiYuan. If `@@ after` rejects a folded heading, unfold it or choose a sibling at the intended position.

## Execution flow, high-risk confirmation, and failures

1. **Prepare and inspect (omit `--dry-run` when you plan to confirm).** Default `tool patch` validates the batch and saves a 15-minute single-use plan (`PLAN READY: ep_...`) without modifying SiYuan. Review the preview (including `near <heading>` context, insertion slot, or range block count) to confirm you targeted the intended block, then run `siyuan-cli tool patch --confirm <plan-id>` without re-submitting the patch. Use `--dry-run` only for a throwaway check without saving a plan, or `--apply` to run low-risk plans directly (`delete`, `set-container`, and `replace` always stop at `PLAN READY`).
2. **Create a checkpoint for high-risk plans.** Before confirming a plan with `delete`, `set-container`, or `replace`, run `siyuan-cli tool checkpoint-doc <doc-id> --print json` once per edit group (`tool patch` never creates a checkpoint implicitly). Confirm `data.localRecovery.status` is `"created"`; kernel history (`data.kernelHistory.status`) is requested when supported and can succeed or fail independently.
3. **Confirm the plan.** Run `siyuan-cli tool patch --confirm <plan-id>`. Confirming a plan ID authorizes the staged edits only; permission policy and broker approval are evaluated separately (`cli-usage/permission.md`), and live freshness is re-checked afterward. Concurrent edits or document moves fail as `PLAN_STALE` with zero writes—re-read live state and prepare a fresh plan instead of presenting a new plan as the earlier one.

Multi-step patches are not atomic. Plans that combine updates or inserts with deletes (including `@@ replace`) verify preceding writes—and for `@@ replace`, exact BlockDOM receipt IDs and live gap placement—before calling `deleteBlock`. On `PATCH_PARTIAL_FAILURE` or `PATCH_VERIFICATION_FAILED` (including `state: "inserted_not_deleted"` when old and new blocks coexist after a halted replace), writes have already occurred and the plan is consumed—never replay it. Re-read live state with `tool get-block-content <doc-id> --edit true` before preparing a new patch.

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
