---
title: Read content
summary: Read located documents or blocks with the right range, physical structure, and source format.
---

# Reading rule

Target must be a stable ID; otherwise start with `recipes/find-target.md`. Confirm the workspace with `siyuan-cli current which` on direct entry. Choose the smallest read that answers the task. Check `tool get-block-info <id>` when block type, document scope, or format requirements are unconfirmed: single blocks report advisory `content format` (`md`, `textmark`, or `anchor-only`), and documents summarize indexed `special structures` and `textmark recommended` block IDs.

| Range | Use when | Default |
|---|---|---|
| `self` | Only the anchor block (required to read a heading block itself) | leaf default |
| `children` | Children of document, heading section, or container | limit 30 |
| `context` | Sibling window including anchor | limit 7 |
| `before` / `after` | Siblings before or after anchor | limit 30 |

Default range is `self` for leaf blocks and `children` for documents, headings, and containers. Outside edit view, sibling ranges follow document order among blocks with the same indexed `parent_id`, which can include adjacent headings. A negative `--limit` means unlimited within the selected range; prefer `--limit=-1` so shells do not parse `-1` as a flag.

## Choose a view

- Default `tool get-block-content <id>` returns compact Markdown for comprehension (`--- BEGIN BLOCK CONTENT ---`). It is not lossless for structures such as `tabs` or inline metadata.
- Pass `--showId true` for lightweight ID annotations in citations or search-hit context outside edit view. Never write annotated output back.
- Use `--edit true` when you need the physical block tree or editable source. It distinguishes list items (`i`) from their paragraphs (`p`) and marks `[textmark-required]` and `[anchor-only]` blocks. Read in `md` by default. Use `--format textmark` for a `[textmark-required]` block or when matching `@@ text <id> textmark`.
- Pass `--bodyOnly true` only to strip the metadata header and BEGIN marker. It does not remove `--showId` or `--edit` annotations and does not guarantee lossless or unfiltered output.

## Get the source for a patch

Compact `--edit true` output injects `@@<id>@@<type>` markers and 2-space nesting indentation, and shows header summaries rather than full markup for containers outside `--range self`. Never write compact edit output back directly.

To inspect exact unindented body text (without trailing block IAL) for a leaf block or a non-document `--range self` target, use JSON output:

```bash
siyuan-cli tool get-block-content 20241016135350-a1b2c3d --range self --edit true --print json
```

Read `data.blocks[].body`, and compare `data.format` (the view format returned) with `data.blocks[].editMode` (the block's recommended capability). If `editMode` is `"textmark"` while `data.format` is `"md"`, re-read with `--format textmark` before taking `body`.

Raw kernel reads via `api block.getBlockKramdown` or `api block.getBlockKramdowns` (adding `--mode textmark` when needed) include a trailing `{: id="..." updated="..."}` block IAL line; exclude that trailing block IAL before passing source into `patch`. Use `api block.getBlockDOM --id <id>` for read-only native DOM inspection.

## Continue an incomplete read

When an edit view is truncated (`truncated: true`), follow `next:` or pass JSON `nextCursor` as `--cursor <id>` with the **original anchor and range**. `children` and `after` advance; `before` moves backward. Do not reuse a nested cursor ID as a new sibling anchor, and restart the read if the tree changed. For `context`, increase `--limit` instead.

If `CONTENT_FILTERED` appears, permission rules hid some items. Report the partial view and never infer absence.

# Reference navigation

- Outgoing refs: `tool get-block-info <doc-id>` lists `FROM <block in doc> -> TO <referenced block>`.
- Backlinks: `tool search-backlinks <target-id>` redirects first-paragraph backlinks to the owning document, heading, or container; pass `--noRedirect true` for the exact referencing block.

# Recovery

- Block not found: confirm workspace, re-resolve via `recipes/find-target.md`, or check whether the ID belongs to another workspace.
- Too large: reduce `--limit`, read a narrower `context`/`before`/`after` window, or inspect by section.
- Filtered: report the partial view; ask for a narrower target or permission adjustment only if the task cannot finish from visible content.

# Related docs

- `recipes/find-target.md`, `recipes/edit-content.md`, `siyuan-guide/markdown.md`, `siyuan-guide/data-model.md`, `cli-usage/permission.md`
