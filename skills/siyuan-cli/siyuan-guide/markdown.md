---
title: SiYuan Markdown
slug: markdown
summary: SiYuan-specific block and inline syntax, md vs textmark fidelity, IAL placement, and single-line embeds.
---

# SiYuan Markdown

Kernel write endpoints (`dataType: "markdown"`) accept both standard Markdown and SiYuan TextMark spans (`<span data-type="...">...</span>`).

## Inline syntax

| Intent | Source |
|---|---|
| Link to a block | `[display text](siyuan://blocks/<id>)` |
| Static block reference | `((<id> "anchor text"))` |
| Dynamic block reference | `((<id> 'anchor text'))` |
| Tag | `#tag#` |
| Styled text span | `<span data-type="text" style="color: red;">text</span>` |
| Inline memo | `<span data-type="inline-memo" data-inline-memo-content="note">text</span>` |
| Inline span IAL | `**bold**{: custom-k="v"}` or `<span data-type="a" data-href="https://example.com">link</span>{: custom-k="v"}` |

## SiYuan block extensions

| Structure | Syntax and key rules |
|---|---|
| Callout | `> [!TYPE] [title]` followed by at least one `> ` body line; a header line with no body degrades into a plain blockquote. |
| Tabs | `::: tabs` with `@tab <title>` or `@tab:active <title>`, closed by matching `:::`. Nested tabs require a strictly longer outer fence (for example `:::: tabs`). |
| Superblock | `{{{col` or `{{{row` (or `{{{`), closed by `}}}`. |
| Custom block | `;;;info` closed by `;;;`; body is stored verbatim and cannot contain a standalone `;;;` line. |
| Attribute View reference | `<div data-type="NodeAttributeView" data-av-id="<av-id>" data-av-type="table"></div>` references an existing AV only; `data-av-id` is the AttributeView ID, not a block ID, and Markdown cannot create AV data. |

## `md` vs `textmark` and IAL rules

- **Block-level IALs (`{: ...}`):** Placed on their own line immediately after the block. To change block-level attributes alone, use `api attr.setBlockAttrs` (see `siyuan-guide/data-model.md`); it edits block attributes, not inline span attributes. `tool patch` rejects standalone block-level IAL lines inside paragraph or heading body edits.
- **Span and image IALs:** Must follow the target with **no space** (a space or newline turns it into plain text or a block IAL). Attaching `{: ...}` to native Markdown `[link](url){: ...}` or `((id "anchor")){: ...}` does **not** bind attributes—it turns `{: ...}` into literal body text. Use TextMark `<span data-type="a" ...>` or `<span data-type="block-ref" ...>` followed immediately by `{: ...}` instead.
- **When `textmark` is needed:** Default `tool get-block-content --edit true` already selects `md` or `textmark` per block automatically—matching `tool patch @@ text` and letting you carry TextMark spans directly into mixed Markdown+TextMark `@@ replace` bodies. When calling raw `api block.getBlockKramdown` / `getBlockKramdowns`, default to `mode=md` for ordinary content (standard links, inline code, single-line `$math$`, ordinary block refs, `<sup>`/`<sub>`, callouts, superblocks) and pass `--mode textmark` when `mode=md` loses structure or inline metadata: `tabs` (flattened to paragraphs in `md`), `inline-memo` (degrades to `<sup>` in `md`), attributed links or block refs, styled text spans, multiline inline math (newlines flatten to spaces), and static block refs whose anchor text contains double quotes.
- **Readable does not mean safely rewritable:** `mode=textmark` is a read format. Even when read as TextMark, rewriting a Tabs container re-pins child IDs and faces attribute constraints, and rich tables or mindmaps stay unsupported for text rewriting. Edit unsupported structures in SiYuan instead of bypassing tool guards with raw overwrites.

## Embedded queries

Write `{{...}}` on **one physical line**. Encode every internal line break as the literal `_esc_newline_`, including breaks between SQL clauses. A real newline turns the embed into a paragraph (`p`) instead of `query_embed`. Preserve these tokens when editing existing Markdown.

```md
{{SELECT * FROM blocks_esc_newline_WHERE type='d'_esc_newline_LIMIT 5}}
```

JavaScript embeds start with `//!js` and return an array of block IDs. Only the editor supplies `protyle` and `Query`; the CLI can write the embed but cannot test its execution.

```md
{{//!js_esc_newline_const search = async () => ['20260512171313-c5johcu'];_esc_newline_return search()}}
```
