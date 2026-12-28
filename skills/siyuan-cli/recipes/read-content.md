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

Edit-view markers (`@@<id>@@<type>`), nesting indentation, and the header summaries shown for containers outside `--range self` are not source. Never write compact edit output back.

Headings default to reading the section rather than the heading itself. To get the exact body of a heading or another non-document block, use `--range self` with JSON output:

```bash
siyuan-cli tool get-block-content 20241016135350-a1b2c3d --range self --edit true --print json
```

Take `data.blocks[].body` (unindented, without the trailing block IAL). `data.format` is the format actually returned; `data.blocks[].editMode` is the block's recommended format. If `editMode` is `"textmark"` while `data.format` is `"md"`, re-read with `--format textmark` before using `body`.

Raw `api block.getBlockKramdown` / `api block.getBlockKramdowns` reads (add `--mode textmark` when needed) end with a `{: id="..." updated="..."}` block IAL line; drop it before passing source to `patch`. Use `api block.getBlockDOM --id <id>` only for read-only DOM inspection.

## Continue an incomplete read

When an edit view is truncated, rerun it with the original anchor, range, and flags plus `--cursor <nextCursor>` (from `next:` or JSON `nextCursor`; it is not a new anchor). For `context`, increase `--limit` instead. Restart if the tree changes.

# Reference navigation

- Outgoing refs: `tool get-block-info <doc-id>` lists `FROM <block in doc> -> TO <referenced block>`.
- Backlinks: `tool search-backlinks <target-id>` redirects first-paragraph backlinks to the owning document, heading, or container; pass `--noRedirect true` for the exact referencing block.

# Recovery

- Block not found: confirm workspace, re-resolve via `recipes/find-target.md`, or check whether the ID belongs to another workspace.
- Too large: reduce `--limit`, read a narrower `context`/`before`/`after` window, or inspect by section.
- Filtered (`CONTENT_FILTERED`): permission rules hid some items. Report the partial view and never infer absence; ask for a narrower target or permission adjustment only if the task cannot finish from visible content.

# Related docs

- `recipes/find-target.md`, `recipes/edit-content.md`, `siyuan-guide/markdown.md`, `siyuan-guide/data-model.md`, `cli-usage/permission.md`
