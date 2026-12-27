---
title: Read content
summary: Read located documents or blocks safely, with structure inspection, stable ids, and bounded output.
---

# Reading rule

Target must be a stable id; otherwise use `recipes/find-target.md`. Direct entry: confirm workspace (`siyuan-cli current which`). Choose the smallest read that satisfies the task; start with `tool get-block-info <id>` if type, scope, or format requirements are unconfirmed (for single blocks it reports advisory `content format: md|textmark|anchor-only`; for documents it reports indexed `special structures` and `textmark recommended` block IDs).

`tool get-block-content <id> [--range self|children|context|before|after] [--limit N|--limit=-1] [--showId true] [--edit true] [--cursor <id>] [--format md|textmark] [--bodyOnly true]`

| Range | Use when | Default |
|---|---|---|
| `self` | Only the anchor block | leaf default |
| `children` | Children of document/heading/container | limit 30 |
| `context` | Sibling window including anchor | limit 7 |
| `before` / `after` | Siblings before / after anchor | limit 30 |

Default range: `self` for leaf blocks, `children` for document/heading/container. Outside edit view, sibling ranges follow document order among blocks with the same indexed parent (`parent_id`); this can include adjacent headings. A negative `--limit` means unlimited within the selected range; prefer `--limit=-1` so shells do not parse `-1` as a flag.

```bash
siyuan-cli tool get-block-content <id> --range context --limit 7 --showId true
siyuan-cli tool get-block-content <id> --range children --limit=-1 --bodyOnly true > ./doc.md
```

# Flags and output

- `--showId true` injects `@@id@@type` markers for edit targeting: use for edits, structure citations/comparisons, or search-hit context. Markers are not source text; never use annotated output as brute-edit search/overwrite content.
- `--edit true` renders a physical block-tree edit view (using `getBlockTreeInfos` parent-child hierarchy without duplicating heading sections), distinguishes list items (`i`) from child paragraphs (`p`), and annotates `[textmark-required]` or `[anchor-only]` blocks. Keep the default `--format md` for ordinary content (including normal links, code, single-line math, and ordinary block-refs); pass `--format textmark` on the specific block(s) marked `[textmark-required]` (such as `inline-memo`, span/image IALs, styled spans, multiline inline math, quoted static block-refs, or tabs structures). Reading output is not a lossless backup.
- For a truncated edit view, follow `next:` or pass the JSON `nextCursor` as `--cursor <id>` with the **original anchor and range**. `children` and `after` advance; `before` returns earlier pages. Do not use a nested cursor ID as a new sibling anchor. If the tree changed, restart the read. For `context`, increase `--limit` instead.
- `--bodyOnly true` omits header and BEGIN marker for clean Markdown round-trip files; not for partiality diagnostics.
- `truncated: true` = bounded result; follow its `next:` hint or raise `--limit` only if needed. `limit: unlimited` = intentional full read. `CONTENT_FILTERED` = partial view under permission rules: report partiality, never infer absence.
- `--- BEGIN BLOCK CONTENT ---` = raw Markdown; `--- BEGIN ANNOTATED BLOCK CONTENT ---` = annotated for targeting only.
- Exact source markup, refs, or attrs: `api block.getBlockKramdown --id <id>` or batch `api block.getBlockKramdowns --ids '["<id1>","<id2>"]'`. Pass `--mode textmark` to retain tabs syntax, inline span IALs, and rich-table cell metadata (note: mindmaps still render as lists in textmark mode).
- Native DOM inspection (read-only structure inspection): `api block.getBlockDOM --id <id>`.

# Reference navigation

- **Outgoing refs**: `tool get-block-info <doc-id>` lists `FROM <block in doc> -> TO <referenced block>`; read `TO` for content, `FROM` context for why referenced.
- **Backlinks**: `tool search-backlinks <target-id>` redirects first-paragraph backlinks to the owning document/heading/container; `--noRedirect true` shows the exact referencing block.

# Recovery

- **Block not found**: confirm workspace, re-resolve via `recipes/find-target.md`, check for another workspace's id.
- **Too large**: reduce `--limit`, read `context`/`before`/`after` around a known block, or ask for the section.
- **Lacks structure for editing**: re-read with `--showId true`, use `api block.getBlockKramdown --mode textmark`, or inspect with `api block.getBlockDOM`.
- **Filtered**: report the partial view; ask for a narrower target or permission change only if the task cannot complete from visible content.

# Related docs

- `recipes/find-target.md`, `recipes/edit-content.md`, `siyuan-guide/data-model.md`, `cli-usage/permission.md`
