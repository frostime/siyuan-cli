---
title: SiYuan Data Model and SQL
slug: data-model
summary: Block hierarchy vs document paths, type codes, SQL fields and joins for refs, attributes, assets and inline spans.
---

# SiYuan Data Model and SQL

Use `siyuan-cli api query.sql` for structured filters and joins. Keep the CLI default `mode: readonly` and use `SELECT` with an explicit `LIMIT`. Non-readonly modes are not recommended: native empty-string mode permits a single write statement, and `multiple` permits unchecked multi-statement execution. They use write permission rules, and response filtering cannot confine database changes to a notebook or document. Scope fuzzy searches by notebook, document or block type. The SQLite index can lag writes by 1–2 seconds.

## Block identity and hierarchy

| `blocks` field | Meaning |
|---|---|
| `id` | Stable block ID; use it to target edits |
| `parent_id` | Immediate parent in the indexed hierarchy within one document |
| `root_id` | Owning document ID, including the document row itself |
| `box` | Notebook ID |
| `path`, `hpath` | Document path by IDs and by titles, shared by all its blocks |
| `type`, `subtype` | Block kind and variant |
| `content`, `markdown` | Searchable text vs formatted source; use `api block.getBlockKramdown` for exact markup |
| `tag`, `ial` | Tag text and inline attribute list |
| `created`, `updated` | Timestamps |
| `sort` | Type weight, not sibling position; SQLite `rowid` also changes on reindexing and is not document order |

`parent_id` follows one level at a time: list → list item → paragraph. A paragraph in a heading section can point to the heading even though the heading is a leaf in the editor. `api block.getDocBlocksOrders --id <doc-id>` returns body IDs in document tree order, including nested blocks. Filter that sequence by the desired parent group for ordered siblings. To search the entire document body, use `root_id = '<doc-id>' AND type <> 'd'`, not `parent_id`.

Even a nested document has `type='d'`, `root_id=id` and `parent_id=''`. Document ancestry appears in `path` (`/parent-id/doc-id.sy`, relative to the notebook) and `hpath` (`/Parent/Title`). Moving a document can change both; renaming changes `hpath`, which need not be unique.

Resolve with `filetree.getIDsByHPath` (notebook + human path), `filetree.getHPathByID` or `filetree.getPathByID`. Browse descendants with `tool list-doc-tree`.

### Common type codes

- Containers: `d` document, `l` list (subtype `o` ordered, `u` unordered, `t` task), `i` list item, `b` blockquote, `s` super block.
- `h` heading (`h1`–`h6`), `p` paragraph, `c` code, `m` math, `t` table, `tb` thematic break.
- `query_embed` embedded query, `av` attribute view, `html`, `iframe`, `widget`, `audio`, `video`. For embed encoding see `siyuan-guide/markdown.md`.

## References

`refs.block_id` is the exact source block and `refs.root_id` its document. `def_block_id` is the target and `def_block_root_id` its document. `content` is the anchor text; `markdown` contains the reference markup.

For outgoing refs use `tool get-block-info <doc-id>`. For backlinks use `tool search-backlinks <target-id>`; add `--noRedirect true` to keep first-paragraph hits instead of their navigation anchors. To find source blocks in D that reference any block in E:

```sql
SELECT DISTINCT block_id FROM refs
WHERE root_id = 'D' AND def_block_root_id = 'E'
LIMIT 64
```

`transferBlockRef` triggers a full kernel reindex. Run it only as a standalone action.

## Attributes, assets and inline spans

Join `block_id` to `blocks.id`; `root_id` scopes each table to a document.

- `attributes`: `box`, `name`, `value`. Custom names require `custom-`. Markers include `custom-hidden` (doc tree), `custom-sy-readonly`, `custom-sy-fullwidth` and `custom-avs` (linked attribute views). For `custom-dailynote-YYYYMMDD` see `siyuan-guide/dailynote-model.md`. Read or write via `attr.getBlockAttrs` / `attr.setBlockAttrs` or their batch variants.
- `assets`: `box`, `docpath` (document), `path` (asset), `name`, `title`. The owning block references the file.
- `spans`: `content`, `markdown`, `type`, `ial` describe inline elements. Match whole tokens: `textmark a code` is a link too. For tags use `'% tag %'` in place of `'% a %'`.

```sql
SELECT block_id, content, markdown FROM spans
WHERE root_id = '<doc-id>' AND (' ' || type || ' ') LIKE '% a %'
LIMIT 64
```
