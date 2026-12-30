---
title: Read content
summary: Read located documents or blocks with the right range, physical structure, and source format.
---

# Reading rule

Target must be a stable ID; otherwise start with `recipes/find-target.md`. Confirm the workspace with `siyuan-cli current which` on direct entry. Choose the smallest read that answers the task. Use `tool get-block-info <id>` when block type, document scope, or special structures are uncertain: single blocks report advisory `content format` (`md`, `textmark`, or `anchor-only`), and documents summarize indexed `special structures` and `textmark recommended` block IDs.

| Range | Use when | Default |
|---|---|---|
| `self` | Only the anchor block (required to read a heading or container itself) | leaf default |
| `children` | Children of document, heading section, or container | limit 30 |
| `context` | Sibling window including anchor | limit 7 |
| `before` / `after` | Siblings before or after anchor | limit 30 |

Default range is `self` for leaves and `children` for documents, headings, and containers. Outside edit view, sibling ranges follow document order among blocks with the same indexed `parent_id`, which can include adjacent headings. A negative `--limit` means unlimited within the selected range; prefer `--limit=-1` so shells do not parse `-1` as a flag.

## Choose a view

- **Comprehension (default)**: `tool get-block-content <id>` returns compact reading Markdown (`--- BEGIN BLOCK CONTENT ---`). It is not lossless for structures such as `tabs` or inline metadata.
- **Edit prep (`--edit true`)**: renders the physical block tree with indented `[type ID ...]` headers, container syntax markers (`- [x]`, `>`, `{{{col`, `::: tabs` — not editable leaf source), and unindented verbatim leaf bodies starting at column 0. Default `auto` mode selects `md` or `textmark` per block to match `tool patch @@ text`; pass `--format md` or `--format textmark` only to override auto selection.
- Non-edit flags: `--showId true` injects lightweight `@@id@@type` annotations for citations (never write annotated output back); `--bodyOnly true` strips only the metadata header and does not remove `--showId`/`--edit` markers or prove the read is unfiltered.

## Interpret edit-view tags and exact source

- **Header tags**: `ref` flags a known incoming block reference; `custom-attr` flags own `custom-*` block attributes (not inline formatting); `textmark` notes that the block is already shown in TextMark source; `anchor-only` blocks cannot be content-edited as Markdown. Missing `ref`/`custom-attr` flags never guarantee safe deletion.
- **Lists**: edit text on the child paragraph (`p`), and insert a sibling list item after the item (`i`).
- **Programmatic fields or reading a heading/container itself**: pass `--range self --edit true --print json` and read `data.blocks[].body` (verbatim without trailing block IAL). `data.format` is `"auto"` by default, `data.blocks[].format` is `"md"`, `"textmark"`, or `null` (for summaries/titles), and `data.blocks[].editMode` reports capability.
- **Raw kernel reads**: `api block.getBlockKramdown` / `getBlockKramdowns` (pass `--mode textmark` when needed) end with a `{: id="..." updated="..."}` block IAL line; drop it before passing source to `patch`. Use `api block.getBlockDOM --id <id>` only for read-only DOM inspection.

## Continue an incomplete read

When an edit view is truncated, rerun it with the original anchor, range, and flags plus `--cursor <nextCursor>` (from `next:` or JSON `nextCursor`; not a new anchor). If a page starts inside a container (such as a list paragraph), check the header's `ancestors:` line (or JSON `data.ancestors`) for the enclosing `i`/`l` IDs. For `context`, increase `--limit` instead. Restart if the tree changes.

# Reference navigation

- Outgoing refs: `tool get-block-info <doc-id>` lists `FROM <block in doc> -> TO <referenced block>`.
- Backlinks: `tool search-backlinks <target-id>` redirects first-paragraph backlinks to the owning document, heading, or container; pass `--noRedirect true` for the exact referencing block.

# Recovery

- Block not found: confirm workspace, re-resolve via `recipes/find-target.md`, or check whether the ID belongs to another workspace.
- Too large: reduce `--limit`, read a narrower `context`/`before`/`after` window, or inspect by section.
- Filtered (`CONTENT_FILTERED`): permission rules hid some items. Report the partial view and never infer absence; ask for a narrower target or permission adjustment only if the task cannot finish from visible content.

# Related docs

- `recipes/find-target.md`, `recipes/edit-content.md`, `siyuan-guide/markdown.md`, `siyuan-guide/data-model.md`, `cli-usage/permission.md`
