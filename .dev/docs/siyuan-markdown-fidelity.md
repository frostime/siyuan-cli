---
name: siyuan-markdown-fidelity
description: "Measured SiYuan 3.8.10 behavior for Markdown/TextMark read formats, IAL, tabs, rich tables, Attribute Views, and write APIs. Read before changing format classification or structural editing."
updated: 2026-12-30
scope:
  - /src/shared/block-safety.ts
  - /src/tool/**
---

# SiYuan Markdown / block fidelity reference

Measured on SiYuan 3.8.10 (Lute `18fb7e8f8a9f`) with real-kernel experiments unless marked "source read". Re-verify when the target SiYuan version changes.

## Read formats

- `mode=md` (`block.getBlockKramdown(s)`): standard Markdown; flattens tabs; turns `inline-memo` into `<sup>`; drops span IALs on links/refs in some cases; flattens multiline inline math.
- `mode=textmark`: keeps tabs (`::: tabs` / `@tab`), span IALs, styled spans, `inline-memo`, and rich-table encoding (`table-cell-rich` IAL + projection). This is a read serialization only.
- `blocks.markdown` / `getChildBlocks`: exported with different options than both above; flattens tabs and may emit structural HTML for rich tables. Not a lossless backup.
- DOM / `.sy`: authoritative structure; use for read-only inspection or `dataType=dom` writes.

## Write API behavior

Kernel writes take `dataType: "markdown"` but parse both standard Markdown and TextMark spans (`<span data-type=...>` and trailing `{: ...}` span IAL).

- `updateBlock` / `batchUpdateBlock` replace the block IAL; omitted attributes are erased unless restored. Callers must read and restore `custom-*` and named attrs.
- Single-block Markdown updates keep only the first top-level block (`firstContentBlock`) and silently discard the rest while returning success.
- Updating a document via TextMark keeps child IDs when child `id`/`updated` IALs are present; removing them regenerates child IDs. Rewriting a list/container pins child IDs by position — re-pinning, not moving blocks.
- `block.insertBlock` accepts multi-block Markdown. `doOperations[0].data` is BlockDOM containing all inserted top-level IDs (`depth === 0`); `op.id` is only the first block. `nextID` placement matched the live gap across `d`, `s`, `callout`, `l`, `i`, and `tab`; with a self-folded heading, `previousID` redirects to the end of its section while `nextID` does not.
- Writes accept mixed Markdown + TextMark. Inserting a list under a list parent unwraps the outer list into sibling items.
- The SQL index updates asynchronously after writes; use live reads for verification.

## Format support boundaries

- Block IAL works on headings, paragraphs, lists/items, code/math blocks, tables, callouts, superblocks, custom blocks, tabs/tab, HTML blocks (needs `id`), and AV references. Update APIs require the 22-character SiYuan block ID pattern.
- Span IAL works on strong/em/del/mark/code/tag/kbd/inline-math/image and HTML spans for link/block-ref/sub/sup. It does not work on native `[link](url)`, `((ref))`, `x^2^`/`H~2~`, or table cells (the `{: ...}` stays literal text).
- Tabs use `::: tabs` with a matching fence; nested tabs need a longer outer fence. `mode=md` cannot round-trip tabs.
- Attribute Views: Markdown can only reference an existing AV via `<div data-type="NodeAttributeView" data-av-id="..." data-av-type="..."></div>`. `data-av-id` is an AttributeViewID, not a block ID; Markdown cannot create or mutate AV data.
- Rich table cells (`custom-sy-table-rich=1`, `table-cell-rich` IAL) support paragraphs, headings, lists, blockquotes, plain code, and math. Nested tables, callouts, superblocks, AV, custom blocks, query embeds, HTML blocks, and media are rejected or unusable; tabs render empty. Standard Markdown cannot carry `caption`, `colgroup`, `row-style`, or cell style.
- Mindmaps have no Markdown syntax (export as lists); native mindmap needs DOM/JSON.
- Custom blocks (`;;;info ... ;;;`) and superblocks (`{{{col|row ... }}}`) survive in both md and textmark.

## Open questions

- `blocks.markdown` and `mode=md` differ for some real rich tables (structural HTML vs flattened projection); cause unconfirmed.
- Behavior on kernels other than 3.8.10 and on broader attribute/exception combinations is unverified.
