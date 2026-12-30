---
title: Find target
summary: Resolve a user-mentioned document or block into a stable SiYuan id before reading or writing.
---

# Target rule

Never write to a target found only by title, keyword, or hpath. Resolve candidates, inspect, then stabilize to an id. Direct entry: confirm workspace first with `siyuan-cli current which`.

| User gives | First move |
|---|---|
| Block/document id | `tool get-block-info` |
| Notebook name/id | `api notebook.lsNotebooks`; scope with `tool list-doc-tree --entry <id> --depth 2` |
| hpath `/A/B` | `api filetree.getIDsByHPath --notebook <id> --path "/..."`, else SQL `WHERE type='d' AND hpath='/...' LIMIT 10`; convert to id before writes |
| Document title | `api filetree.searchDocs --k "..."` |
| Content phrase | `api search.fullTextSearchBlock "..."` or `tool locate-block` |
| Date/daily note | `tool list-dailynote --atDate yyyy-MM-dd [--notebookId <id>]` (or date range); model → `siyuan-guide/dailynote-model.md` |

# Search and inspect

- `searchDocs` searches globally; narrow by notebook via `list-doc-tree`, SQL `box`, or post-filtering returned `box`. Results are candidates, not targets.
- `tool locate-block --id <doc-id> --pattern "%phrase%"` (or `--box <notebook-id>`, `--all true` for AND). Pattern is SQLite `LIKE`, not regex: wrap substrings in `%...%`; `_` matches one char; `|` separates patterns. Returns matching block ids with breadcrumb/sibling context for long docs.
- SQL: `api query.sql "SELECT id, hpath, box FROM blocks WHERE type='d' AND content LIKE '%keyword%' LIMIT 10"`. Always `LIMIT`; narrow by `box`, `root_id`, `type` before fuzzy `LIKE`.
- Inspect only what is still uncertain before writing. Use `tool get-block-info <id>` when you need document metadata, TOC, or special-structure hints, and use a bounded `tool get-block-content <id>` when you need context (`--range context --limit 7 --showId true`) or editable structure (`--edit true`).
- Once a document ID is confirmed, you can omit the block ID on `@@ text` in `tool patch` for a unique phrase edit without running `locate-block` first.

# Navigation and recovery

- **Child block found**: `root_id` from `get-block-info` is the owning document.
- **Refs/backlinks**: see `recipes/read-content.md`.
- **Multiple matches**: ask for notebook, parent path, date, or distinguishing phrase; inspect 2–3 candidates.
- **No matches**: confirm workspace, broaden keyword, try both searches, or browse a bounded tree.

# Related docs

- `recipes/read-content.md`, `recipes/edit-content.md`, `siyuan-guide/data-model.md`
