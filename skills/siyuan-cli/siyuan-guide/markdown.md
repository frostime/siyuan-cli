---
title: SiYuan Markdown
slug: markdown
summary: Block links vs references, tags, inline attributes and single-line SQL or JavaScript embeds.
---

# SiYuan Markdown

| Intent | Source |
|---|---|
| Link to a block | `[display text](siyuan://blocks/<id>)` |
| Block reference with fixed anchor text | `((<id> "anchor text"))` |
| Block reference with dynamic anchor text | `((<id> 'anchor text'))` |
| Tag | `#tag#` |
| Inline attribute list (IAL) | `{: custom-status="draft"}` |

For exact markup, read `api block.getBlockKramdown`. To change attributes alone use `api attr.setBlockAttrs`; see `siyuan-guide/data-model.md` for names and storage.

## Embedded queries

Write `{{...}}` on **one physical line**. Encode every internal line break as the literal `_esc_newline_`, including breaks between SQL clauses. A real newline turns the embed into a paragraph (`p`) instead of `query_embed`. Preserve these tokens when editing existing Markdown.

```md
{{SELECT * FROM blocks_esc_newline_WHERE type='d'_esc_newline_LIMIT 5}}
```

JavaScript embeds start with `//!js` and return an array of block IDs. Only the editor supplies `protyle` and `Query`; the CLI can write the embed but cannot test its execution.

```md
{{//!js_esc_newline_const search = async () => ['20260512171313-c5johcu'];_esc_newline_return search()}}
```
