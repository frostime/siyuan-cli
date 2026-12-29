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
- Pass `--showId true` for lightweight `@@id@@type` annotations in citations or search-hit context outside edit view. Never write annotated output back.
- Use `--edit true` when you need the physical block tree or editable source. It renders indented `[type ID]` block headers, container markers (`- [x]`, `>`, `{{{col`, `::: tabs`), and verbatim leaf bodies auto-selected per block (`md` for ordinary blocks, `textmark` for rich inline/tabs — matching `tool patch @@ text`). Pass `--format md` or `--format textmark` only when you explicitly want to override auto selection.
- Pass `--bodyOnly true` only to strip the metadata header. It does not remove `--showId` or `--edit` markers and does not guarantee lossless or unfiltered output.

## Read the edit view and get exact source

Only `[type ID]` headers are indented; multiline leaf bodies (such as code blocks) start verbatim on the next line at column 0 without added indentation. Container lines show only their own syntax marker and are not editable leaf source.

````text
[p 20261229153005-kcw0s9d ref custom-attr] 小林负责验收。
[l 20261229153006-nrs28az]
  [i 20261229153007-5zyfwr1] - [x]
    [p 20261229153008-p7v1g3c] 联调
[s 20261229153014-rjh3hwd] {{{col
  [b 20261229153015-me37qla] >
    [c 20261229153017-4ad7b19]
```python
def positive(xs):
    return [x for x in xs if x > 0]
```
````

- For a list, edit text in the paragraph (`p`) and insert a sibling list item after the item (`i`).
- `ref` flags a known incoming block reference. `custom-attr` flags custom attributes on this block, not inline formatting. Missing flags do not mean deletion is safe.
- `textmark` notes that the block uses TextMark source (already shown in default `--edit true`); `anchor-only` blocks cannot be content-edited as Markdown.

Headings default to reading the section rather than the heading itself. To read a heading or container itself, or to get exact programmatic fields, use `--range self --edit true --print json`:

```bash
siyuan-cli tool get-block-content 20241016135350-a1b2c3d --range self --edit true --print json
```

Take `data.blocks[].body` (verbatim without trailing block IAL). `data.format` is `"auto"` by default (or explicit `"md"` / `"textmark"`), `data.blocks[].format` reports the actual format of each full body (`null` for summaries/titles), and `data.blocks[].editMode` reports block capability.

Raw `api block.getBlockKramdown` / `api block.getBlockKramdowns` reads (add `--mode textmark` when needed) end with a `{: id="..." updated="..."}` block IAL line; drop it before passing source to `patch`. Use `api block.getBlockDOM --id <id>` only for read-only DOM inspection.

## Continue an incomplete read

When an edit view is truncated, rerun it with the original anchor, range, and flags plus `--cursor <nextCursor>` (from `next:` or JSON `nextCursor`; it is not a new anchor). If a page starts inside a container (such as a list paragraph), check the header's `ancestors:` line (or JSON `data.ancestors`) for the enclosing `i`/`l` IDs. For `context`, increase `--limit` instead. Restart if the tree changes.

# Reference navigation

- Outgoing refs: `tool get-block-info <doc-id>` lists `FROM <block in doc> -> TO <referenced block>`.
- Backlinks: `tool search-backlinks <target-id>` redirects first-paragraph backlinks to the owning document, heading, or container; pass `--noRedirect true` for the exact referencing block.

# Recovery

- Block not found: confirm workspace, re-resolve via `recipes/find-target.md`, or check whether the ID belongs to another workspace.
- Too large: reduce `--limit`, read a narrower `context`/`before`/`after` window, or inspect by section.
- Filtered (`CONTENT_FILTERED`): permission rules hid some items. Report the partial view and never infer absence; ask for a narrower target or permission adjustment only if the task cannot finish from visible content.

# Related docs

- `recipes/find-target.md`, `recipes/edit-content.md`, `siyuan-guide/markdown.md`, `siyuan-guide/data-model.md`, `cli-usage/permission.md`
