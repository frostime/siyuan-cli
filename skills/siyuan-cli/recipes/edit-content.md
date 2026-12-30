---
title: Edit content
summary: Choose the right edit path by intent and ID preservation, apply batched changes via tool patch, verify results, and recover cleanly on failures.
---

# Goal

Preserve existing block IDs and block-level attributes unless the task intentionally recreates or removes blocks. Confirm the workspace (`siyuan-cli current which`), stabilize targets to IDs first (`recipes/find-target.md`), and ask before ambiguous or unconfirmed destructive writes (`--yes` is not a safety check).

Read only what the edit is missing:
- Creating a document or appending to a known parent needs no prior read.
- Replacing a unique phrase inside a confirmed document can omit the block ID on `@@ text` in `tool patch` and verify the preview.
- Use `tool get-block-info <id>` for document structure or special-block summaries, and a bounded `tool get-block-content <id> --edit true` when you need block IDs, physical nesting (`i` vs `p`), `ref`/`custom-attr` hints, or exact per-block editable source.

# Choose a write path

Choose by **user intent and whether old block IDs must survive**, not edit count. Run `<command> --help` for full flags, DSL syntax, and `INPUT SOURCES`.

| Intent | Keep old IDs? | Command / Verb | Notes |
|---|---|---|---|
| Local edit inside one leaf | Yes | `tool patch` (`@@ text`) | Exact literal substring edit; preserves untouched content and block attrs |
| Replace one leaf completely (`p`/`h`/`c`/`m`) | Yes | `tool patch` (`@@ set <id>`) or `tool update-block` | Use `@@ set` inside a staged patch; `update-block` for direct/cross-doc writes (allows single-block type change by default) |
| Move a block or document | Yes | `api block.moveBlock` / `api filetree.moveDocsByID` | For `moveBlock`, omit `--previousID` for first child and pass current last child (`block.getTailChildBlocks`) for last position, never `""` |
| Change attributes only | Yes | `api attr.setBlockAttrs` / `batchSetBlockAttrs` | Updates block metadata without touching body text |
| Insert new blocks at an anchor or tail | N/A | `tool patch` (`@@ before`/`after`/`prepend`/`append`) or `api block.appendBlock` / `appendDailyNoteBlock` | Relative anchored inserts default to `tool patch`; use `appendBlock` for simple tail appends (for non-today daily notes see `siyuan-guide/dailynote-model.md`) |
| Rewrite a contiguous same-parent sibling range (or split/change type of 1 block with `<id>..<id>`) | No (range recreated) | `tool patch` (`@@ replace <start>..<end>`) | Recreates IDs in the range; split around any block whose ID must survive |
| Rewrite an entire container in place | Parent only | `tool update-block` (clean `l`/`b`/`s`/`callout`, single-child `i`) or `tool patch` (`@@ set-container <id>`) | Re-pins child IDs by position and resets child attrs; never use it to move blocks. Rejects containers with inbound refs, non-fold child block attrs, or unsupported descendants |
| Remove block(s) or a document | No | `tool patch` (`@@ delete <id>`) / `api filetree.removeDocByID` | Prefer `removeDocByID` over deleting the document root block |
| Rebuild a clean plain-block draft end-to-end | No (all child IDs recreated) | `tool brute-edit --overwrite` | Last resort; only after `--check true` passes |

Never call raw `block.updateBlock` or `block.insertBlock` to bypass tool guards. Use `@stdin` or `@file:./path` for multiline patches (quote `'@stdin'` / `'@file:./path'` in PowerShell so `@` is not parsed as splatting).

# Batched document edits (`tool patch`)

## Two core patterns

**1. Rewrite a multi-block section while preserving a referenced or attributed middle block.** Split `@@ replace` around any block tagged `ref` or `custom-attr`, updating that block in place with `@@ set` (or `@@ text`) so its ID and backlinks survive:

```bash
siyuan-cli tool patch 20241016135347-zlrn2cz --patch @stdin <<'EOF'
@@ replace 20241016135348-p000001..20241016135348-p000004
Schedule: integration Thursday, release Friday.

@@ set 20241016135348-p000005
Owner: Lin handles sign-off and rollback decisions.

@@ replace 20241016135348-p000006..20241016135348-p000007
Pre-release checklist:

- Add regression tests
- Verify rollout checklist
EOF
```

**2. Local phrase fix + anchored insert.** Only `@@ text` uses `<<<` / `===` / `>>>` delimiters (lengthen all three equally if content contains them); all other verbs take raw content directly on the following lines:

```bash
siyuan-cli tool patch 20241016135347-zlrn2cz --patch @stdin <<'EOF'
@@ text
<<<
Draft status
===
Final status
>>>

@@ after 20241016135350-i000001
- Follow-up list item after list item i000001
EOF
```

## Source format and boundary rules

- **`@@ text`**: searches one leaf block's editable source, never across blocks. Default `get-block-content --edit true` and default `@@ text` auto-select the exact same `md` or `textmark` source per block—no `--format textmark` re-read or `textmark` flag is needed unless intentionally forcing TextMark on an ordinary block. If a heading is needed only to disambiguate a paragraph, check `AMBIGUOUS_MATCH` candidates or `--edit true` and target that paragraph's ID; never fall back to `brute-edit` because a cross-block `@@ text` failed. URLs, references, inline code, math, and span attributes are editable; trailing block IALs, outer code/math fences, and standalone `{: ...}` lines in paragraphs/headings are not.
- **`@@ set` / `@@ set-container`**: specify `textmark` explicitly when replacing a `textmark` block (`@@ set <id> textmark`).
- **`@@ replace <start-id>..<end-id>`**: covers contiguous direct physical siblings under one parent (headings are siblings, not containers; `<id>..<id>` splits or changes type of a single block). Accepts mixed Markdown and TextMark directly with no `textmark` modifier. Hard-rejects ranges containing inbound `refs`, protected block-level attributes (`custom-*`, `bookmark`, `name`, `alias`, `memo`, `style`, database/flashcard bindings), or opaque/table/tabs blocks; fold attributes (`fold`, `heading-fold`) only warn.
- **Lists, anchors, and folded headings**: in lists, edit text on the paragraph (`p`) and insert sibling items after the item (`i`). Use `anchor-only` blocks only as `before`/`after` anchors. If `@@ after` rejects a self-folded heading, anchor with `@@ before <next-sibling>` or unfold first.

## Plan, checkpoint, confirm, and failure recovery

1. **Prepare (omit `--dry-run` when you plan to confirm).** Default `tool patch` validates the batch and saves a 15-minute single-use plan (`PLAN READY: ep_...`) without modifying SiYuan. Review the preview (`near <heading>`, insertion slot, range block count, and warnings), then confirm with `siyuan-cli tool patch --confirm <plan-id>` without re-submitting the patch. Use `--dry-run` only for a throwaway preview without saving, or `--apply` to run low-risk plans directly (including clean ordinary `set-container`; `delete`, `replace`, and nested-item/`tabs` `set-container` always stop at `PLAN READY`).
2. **Checkpoint before high-risk plans.** Before confirming a high-risk plan (`delete`, `replace`, or nested-item/`tabs` `set-container`), run `siyuan-cli tool checkpoint-doc <doc-id> --print json` once per edit group (`tool patch` never creates a checkpoint implicitly) and verify `data.localRecovery.status` is `"created"` (`data.kernelHistory.status` can succeed or fail independently).
3. **Confirm.** Run `siyuan-cli tool patch --confirm <plan-id>`. Confirming authorizes the staged edits only; permission policy and broker approval run separately (`cli-usage/permission.md`), and live freshness is re-checked after approval.

Multi-step patches are not atomic. Plans combining updates or inserts with deletes (including `@@ replace`) verify preceding writes—and for `@@ replace`, exact BlockDOM receipt IDs and live gap placement—before calling `deleteBlock`.

| Failure | Writes occurred? | Recovery action |
|---|---|---|
| `PATCH_REJECTED` / `PLAN_STALE` | No | Fix reported issues or re-read live state (`--edit true`) and prepare a fresh plan. Never present a new plan as the stale one. |
| `PATCH_PARTIAL_FAILURE` / `PATCH_VERIFICATION_FAILED` (including `state: "inserted_not_deleted"` where old & new blocks coexist after a halted `replace`) | **Yes** (plan consumed) | **Never replay the plan.** Re-read live state (`tool get-block-content <doc-id> --edit true`) first, then remove duplicate blocks or submit a fresh patch. |

# Specialized write tools

- **Direct whole-block replacement (`tool update-block`)**: pass a JSON array of `{id, data, lockType?}` items via `--blocks @stdin` (one call can span documents; preview with `--dry-run`). Accepts ordinary leaves (`p`/`h`/`c`/`m`) and clean ordinary containers (`l`/`b`/`s`/`callout`, non-nested single-child `i`), replaces the entire body including inline markup/memos, restores the target block's supported attributes, and allows single-block type changes by default (reporting actual `from -> to` type changes; pass `"lockType": true` to lock the existing type). Rejects document roots, tables, thematic breaks, native/opaque blocks (`tabs`, `mindmap`, `av`, `custom`, `html`, embeds), nested list items, containers with protected descendants (inbound refs or non-fold child block attrs), and multi-block inputs (use `tool patch @@ replace <id>..<id>` to split one block into multiple blocks).
- **Whole-document draft overwrite (`tool brute-edit`)**: reserve `--overwrite` for clean plain-block drafts where regenerating all child IDs is acceptable. First run `siyuan-cli tool brute-edit <doc-id> --check true --print json` and require `data.safeForBruteEdit === true` (a checkpoint never makes an unsafe overwrite safe). Run `checkpoint-doc`, preview with `--overwrite @file:<path> --dry-run`, and never overwrite from truncated, `CONTENT_FILTERED`, or `--showId`/`--edit` annotated output (`--bodyOnly` removes only the metadata header). Remove only temporary files you created.

# Verification

`tool patch` verifies updated, inserted, replaced, and deleted blocks against the live memory tree automatically.

`update-block`, `brute-edit`, and direct `api block.*` writes do not verify automatically: verify a leaf or newly returned ID via `tool get-block-content <block-id> --range self --edit true`, or paginate `children` to the tail (`--limit=-1` for full read; `--range self` on a document returns only its title). Wait 1–2 seconds after any write before SQL, backlink, or export queries.

For `ENDPOINT_DENIED`, `CONTENT_DENIED`, or approval requirements, see `cli-usage/permission.md`.
