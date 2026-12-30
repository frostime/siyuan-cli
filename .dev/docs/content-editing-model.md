---
name: content-editing-model
description: "Cross-module design model for reading, inspecting, and editing SiYuan content: block layers, write boundaries, source fidelity, execution guarantees, and review criteria for future changes."
updated: 2026-12-30
scope:
  - /src/shared/block-safety.ts
  - /src/tool/container-safety.ts
  - /src/tool/edit-tree.ts
  - /src/tool/edit-view.ts
  - /src/tool/patch/**
  - /src/tool/builtins/get-block-info.ts
  - /src/tool/builtins/get-block-content.ts
  - /src/tool/builtins/patch.ts
  - /src/tool/builtins/update-block.ts
  - /src/tool/builtins/brute-edit.ts
  - /src/tool/builtins/checkpoint-doc.ts
deprecated: false
replacement: ""
---

# Content Editing Model

Read this document before changing content read/write tools, format classification, pre-write guards, or post-write verification in `src/tool/**` and `src/shared/block-safety.ts`. Permission evaluation lives in `.dev/docs/permission-model.md`, error codes in `.dev/docs/error-model.md`, and agent workflows in `skills/siyuan-cli/`.

## Design goals

The editing layer lets an agent make a specified change with the minimum information, tool calls, and repeated text needed for accuracy.

Consider a document that contains a Tabs container:

- Fixing one word inside a Tab paragraph needs only that small diff. The CLI leaves the rest of the paragraph, the Tab item, and the Tabs container untouched.
- Replacing that whole paragraph means the agent supplies the complete new body. The CLI preserves the block ID and block-level attributes, without guessing how old inline markup should map onto the new text.
- Moving that paragraph relocates the existing block instead of rewriting a container and regenerating child IDs.
- Rewriting the Tabs container itself requires a format that preserves tab structure rather than flattening it into plain paragraphs.

Pre-write inspection should match the scope of the task. Creating a document or appending to a known parent needs no prior read, and replacing a unique phrase in a confirmed document does not require listing every block ID. The CLI locates targets, executes specified writes faithfully, guards content outside the requested edit, enforces permissions and structural boundaries, and reports failures accurately. The agent chooses intent, scope, and content, and judges whether the change makes sense. Optimize the agent's decisions, restated text, and round trips, not the number of kernel calls the CLI makes internally. When a target is unsupported, the CLI explains why and names a supported next step.

## What constitutes a block

An editable SiYuan block has three layers with separate retention rules:

- **Identity and physical structure:** block ID, block type, physical parent and children, and sibling order.
- **Block-level attributes:** `custom-*`, `bookmark`, `name`, `alias`, `memo`, `style`, `fold`, `heading-fold`, and other block-level Inline Attribute List (IAL, Kramdown `{: key="value" ...}`) keys.
- **Body content:** plain text, Markdown inline syntax, links, block references, inline math, inline memos, styled spans, and span or image IALs attached directly to inline elements.

SiYuan's Markdown update endpoints (`block.updateBlock`, `block.batchUpdateBlock`) erase block-level attributes unless they are restored. When `patch` and `update-block` replace a leaf or supported container body, they save and restore supported block-level attributes on the target block itself and reject targets carrying unrestorable block IAL keys (`src/shared/block-safety.ts` -> `findUnrestorableBlockAttrs()`). Whole-container rewrites also wipe descendant block attributes in the kernel (even on same-length edits), so both `update-block` and `patch @@ set-container` share `src/tool/container-safety.ts` (`inspectContainerDescendants()`) to reject containers with protected descendants. Inline elements, inline memos, and span IALs belong to body content. Whole-body replacement drops omitted inline markup by contract, whereas local substring edits (`patch @@ text`) must leave untouched inline elements intact.

Physical tree structure differs from SQL's indexed hierarchy. In SiYuan's AST, a heading is a **physical sibling** of the paragraphs that follow it, not their parent. SQL `blocks.parent_id` and `block.getChildBlocks(headingId)` group a heading's logical section underneath it instead. Structural edits, sibling anchors, and physical edit views therefore rely on `src/tool/edit-tree.ts` (`readEditTree()`), which builds physical links from `block.getBlockTreeInfos`.

## Reading for different purposes

| Purpose | Primary entry | Authority |
|---|---|---|
| Comprehension | `tool get-block-content` (default) | SQL `blocks` / `block.getChildBlocks` |
| Discovery & overview | `tool locate-block`, `tool get-block-info`, search/filetree APIs | SQL index (+ live single-block check in `get-block-info`) |
| Preparing edits | `tool get-block-content --edit true` (default `auto`; optional `--format md\|textmark`) | SQL root lookup, live tree (`getDocBlocksOrders`, `getBlockTreeInfos`, `getBlockKramdowns`, `batchGetBlockAttrs`), plus bounded permission-filtered `refs` hints; heading `children` uses `getChildBlocks` |
| Verifying writes | `src/tool/patch/verify.ts`, `getBlockKramdowns`, `getBlockDOM` | Live memory tree |

SiYuan updates its SQLite index asynchronously after writes. SQL is appropriate for search, discovery, document summaries, and bounded auxiliary checks such as inbound-ref queries that fail closed on truncation. It cannot serve alone as a freshness proof or post-write verification source.

`tool get-block-info` (`src/tool/builtins/get-block-info.ts`) provides optional hints rather than a mandatory write step or permission gate. For single blocks, it checks live TextMark source to report `contentFormat` (`md`, `textmark`, or `anchor-only`), noting for containers that the check covers only the container itself. For documents, it summarizes indexed `special structures` and `textmark recommended` buckets with deduplicated, permission-filtered sample block IDs. Missing, filtered, or failed index queries never imply that a document is safe for plain Markdown.

Plain reading views and edit views serve different purposes. Default `get-block-content` output is intentionally compact and need not be editable or lossless: `blocks.markdown` and `getChildBlocks` flatten `tabs` and drop layout metadata. In `get-block-content --edit true`, compact text renders indented `[type ID ...]` block headers (`src/tool/edit-view.ts`) to distinguish list items (`i`) from child paragraphs (`p`), while multiline leaf bodies start verbatim at column 0 without tree indentation. Containers outside `--range self` show only their own syntax markers (such as `- [x]`, `>`, `{{{col`, `::: tabs`), and document roots show only titles. Advisory `ref` and `custom-attr` header tags signal known visible inbound refs and own `custom-*` attributes (degrading gracefully on SQL denial or truncation; absence never implies safe deletion).

To read a heading or container block itself instead of its children, callers pass `--range self`. Under `--edit true --print json`, `data.format` reports the view selection policy (`"auto"` by default, or explicit `"md"` / `"textmark"`), `data.blocks[].format` reports the actual format returned for each full body (`"md"`, `"textmark"`, or `null` for summaries/titles), and `data.blocks[].editMode` reports block capability. Unindented verbatim body text without trailing block IAL is available in `data.blocks[].body` for leaf blocks or a non-document `--range self` target (a document `--range self` read returns only the title). Default `auto` mode uses the exact same `resolveTextWriteMode` rule as `tool patch @@ text`, so default edit-view bodies match `@@ text` without a second read.

## Choosing the write boundary

Write paths follow **user intent**, not edit count:

| Intent | Boundary | Mechanism |
|---|---|---|
| Create a document | Notebook ID and human path | `api filetree.createDocWithMd` |
| Tail append | Real parent block or today's daily note | `api block.appendBlock`, `api block.appendDailyNoteBlock` (`patch @@ append` when batching in one plan) |
| Anchored insert | Physical sibling or container slot | `tool patch` (`@@ before`/`after`/`prepend`/`append`) |
| Local leaf edit | Diff only; CLI preserves untouched content and block attrs | `tool patch` (`@@ text`) |
| Whole-block leaf replacement | Complete new body; CLI preserves ID and target block attrs (`@@ set` locks type; `update-block` allows single-block type changes by default and reports them) | `tool update-block` (direct) or `tool patch` (`@@ set`, planned) |
| Move, delete, range rewrite, or container rewrite | Affects identity, order, descendants, or inbound refs | `api block.moveBlock`, `api filetree.moveDocsByID`, `tool update-block` (clean `l`/`b`/`s`/`callout`, single-child `i`), `tool patch` (`@@ delete`, `@@ replace`, `@@ set-container`) |
| Attribute-only update | Metadata without rewriting body | `api attr.setBlockAttrs`, `api attr.batchSetBlockAttrs` |
| Whole-document rebuild | Must explicitly accept regenerating all child block IDs on a clean plain draft | `tool brute-edit --overwrite` (kept separate from `patch`) |

Within body edits, the deciding split is **who supplies the complete new body**. The CLI builds the new body for `patch @@ text`, whereas the agent supplies the complete body for `update-block`, `patch @@ set`, `patch @@ replace`, and `brute-edit --overwrite`. `@@ replace <start>..<end>` operates on a contiguous same-parent physical sibling range (including `<id>..<id>`), accepts mixed Markdown and TextMark directly (since inline memos and span IALs belong to body content), rejects ranges containing inbound refs, non-fold protected block attributes, or opaque/table/tabs blocks, and warns on fold reset and ID recreation; blocks whose IDs must survive are kept outside the range (e.g. `@@ replace P1..P4` + `@@ set P5` + `@@ replace P6..P7`).

Relative insertions default to `tool patch` rather than raw `block.insertBlock`. When SiYuan inserts with `previousID` after a self-folded heading (`fold == "1"` and `heading-fold != "1"`), the kernel redirects the insert to the end of that heading's section, which breaks physical adjacency. Moving a block or document preserves existing IDs, whereas `set-container` re-pins child IDs by position and is not a move. Metadata-only edits go through `attr.*` endpoints directly.

## Source representation and fidelity

**Readable**, **expressible**, and **safely writable** are independent properties. Exporting a Tabs block with `mode=md` flattens it into plain paragraphs and drops tab boundaries. Exporting it with `mode=textmark` retains `::: tabs`, `@tab`, and tab attributes, yet rewriting an entire Tabs container still faces child-ID re-pinning and attribute constraints. Similarly, rich tables, Attribute Views, and mindmaps can be read or used as sibling anchors, but neither Markdown nor TextMark makes their internals safely editable as plain text. Measured SiYuan behavior for these formats is collected in [siyuan-markdown-fidelity.md](siyuan-markdown-fidelity.md).

`mode=textmark` is a read serialization (`block.getBlockKramdowns`). Kernel write calls still pass `dataType: "markdown"`, which parses both standard Markdown and TextMark spans. One shared classifier, `src/shared/block-safety.ts` (`classifyBlockEditCapability()`), produces the recommended format for the **minimum scope being read or rewritten**; read tools expose that recommendation rather than silently switching formats behind the caller's back:

- Ordinary leaf blocks (`p`, `h`, `c`, `m`) default to `md`, including links, inline code, single-line inline math, ordinary block references, and `<sup>`/`<sub>`. Callouts and superblocks are containers whose own syntax survives `mode=md`, though rewriting a container depends on its descendants. Editing a plain paragraph inside a Tab uses `md`; only reading or rewriting Tabs or an enclosing container requires `textmark`.
- `textmark` is recommended when `mode=md` drops or distorts content on the target scope. Concrete examples include `inline-memo` (which `mode=md` turns into a `<sup>` superscript), span IALs on links or block references (which drop into literal body text on write-back), styled text spans, multiline inline math (whose newlines flatten to spaces), static block references containing inner double quotes, and `tabs` structure. A span IAL does not break `mode=md` in every case, but the classifier stays conservative where round-trip fidelity is uncertain.

In `@@ text` (`src/tool/patch/guards.ts` -> `matchSafeTextEdit()`, `src/tool/patch/planner.ts`), replacement is a unique, exact, literal substring edit on the leaf's editable source, excluding the trailing block-level IAL. A match may span lines within one block. Because the agent owns edit intent, `@@ text` places no implicit fences on URLs, block references, inline code, inline math, inline markup, or same-line span IALs. If the search string appears in both an attribute and visible text, that counts as two real source matches and fails as ambiguous.

When a patch omits the block ID on `@@ text`, `planner.ts` searches every supported leaf block in the target document using the exact source format (`resolveTextWriteMode`) that execution will edit, with no cross-mode fallback. Addressed `@@ text` uses the same selector, and mixing `md` and `textmark` `@@ text` operations on one block is rejected. In paragraphs and headings, `patch` rejects standalone block attribute lines but accepts same-line span attributes. In code and math blocks, `@@ text` can edit literal `{: ...}` lines inside the block, but not the outer fences.

## Execution and failure semantics

Guarantees belong to each write path individually:

| Path | Structure check | Block attrs | Saved patch plan | Freshness | Auto verify |
|---|---|---|---|---|---|
| `tool patch` | Live tree, capability, snapshot conflicts | Restored; rejects unrestorable | Yes (default prepare; skipped on `--dry-run` / low-risk `--apply`) | Post-approval fingerprints, `docBox`/`docPath`, refs | Yes (live tree; pre-delete gate) |
| `tool update-block` | SQL type + live tree for containers, protected descendant & single-block closure checks | Restored on target; rejects unrestorable | None | None | None (reports receipt type changes) |
| `tool brute-edit` | SQL whitelist, block/span IAL, lossy spans, refs, live top-level check | N/A (regenerates child IDs) | None | None | None |
| Direct `api block.*` | Schema and permission guard | Erased on raw updates | None | None | None |

`tool patch` separates staging, permission approval, and recovery. Default prepare writes only a local plan file and makes zero SiYuan writes, while `--dry-run` writes nothing and `--apply` executes low-risk plans directly without saving (including verified clean ordinary `@@ set-container` targets; `delete`, `replace`, and nested-item/`tabs` `set-container` remain high-risk and stop at `PLAN READY`). Preparing a plan preflights every real planned endpoint through `src/api/guard.ts` (`preflightEndpointBatch()`). Confirming a single-use, process-locked plan ID authorizes the staged batch only; it never substitutes for permission policy or human approval (`approveEndpointBatch()`), after which `verifyPlanFreshness()` re-checks live fingerprints and document `box`/`path`. `tool checkpoint-doc` is always explicit: it requests kernel history when supported and writes a local recovery package. Either layer can fail independently, so callers inspect `localRecovery.status`.

Two kernel behaviors shape `patch` execution. First, single-block Markdown updates (`updateBlock`, `batchUpdateBlock`) keep only `firstContentBlock` and silently discard any second top-level block while returning success. Pre-write checks in `src/tool/patch/guards.ts` therefore block common multi-block inputs up front. Second, mixed patches invoke sequential block endpoints with no rollback. When a plan combines updates or inserts with deletes—including `@@ replace`, which inserts new blocks via `insertBlock(nextID: startId)` before deleting `[startId..endId]`—`src/tool/patch/executor.ts` and `src/tool/patch/verify.ts` verify updates and inserts while original siblings still exist before calling `deleteBlock`. For `@@ replace`, `src/tool/patch/dom-receipt.ts` extracts top-level (`depth === 0`) BlockDOM IDs from kernel receipts, and the pre-delete gate requires exact match against the live `(leftBound, startId)` gap plus head/tail content presence; any failure halts all deletions (`state: "inserted_not_deleted"`, old and new blocks coexist). Mixed inserts that return no verifiable block IDs halt before deletion, while pure inserts without returned IDs fall back to gap counting with an explicit limited-verification warning.

Post-write verification checks live block existence, type, preserved block attributes, expected source text, head and tail lines, and insert positions; it does not judge semantic correctness or guarantee lossless restoration. When a non-code/non-math `@@ text` edit is legitimately re-serialized across `md` and `textmark` by the kernel (such as `**bold**` written into a `textmark` block), `verify.ts` checks the replacement against an on-demand alternate-mode read-back and checks the line's surrounding unedited segments against live read-back, keeping head and tail line checks intact for same-source edits.

Failure outcomes stay distinct. Pre-write rejections (`PATCH_REJECTED`, `PLAN_STALE`, permission denials) guarantee zero SiYuan writes. Execution failures (`PATCH_PARTIAL_FAILURE`, `PATCH_EXECUTION_FAILED`) report completed, failed, and skipped steps and consume the plan. Verification or read-back failures (`PATCH_VERIFICATION_FAILED`) mean writes have already occurred (and pre-delete failures also report completed steps and skipped deletions); consumed plans must never be replayed.

## Design constraints for future changes

When reviewing a proposed editing feature, bug fix, or guard tightening, check six questions:

1. **Is format cost kept to the scope actually rewritten?** Avoid designs that switch an entire document or unaffected children inside a container to TextMark just because one descendant uses Tabs or an inline memo.
2. **Does the guard prevent a real `unknown unknown` silent data-loss trap rather than policing agent intent?** Reserve pre-write hard blocks for traps where the kernel silently drops or corrupts data (`firstContentBlock` truncation, wiping hidden descendant block attributes or breaking external `refs`, silently amputating a nested list item's subtree) and for specific non-Markdown structural types (`d`, `av`, `tabs`, `mindmap`, rich tables, media/embeds). Do not impose blanket bans on ordinary Markdown intent (such as defaulting `lockType: true` on ordinary blocks, rejecting all containers, or adding implicit inline syntax bans in `@@ text`) when transparent reads or receipt reporting (e.g. `update-block` reporting `from -> to` type changes) already surface the outcome. Never add self-service `--force` or challenge-token bypass flags to hidden-asset container guards: agents treat error-hint bypass flags as routine retry steps and can use `edit` permission to silently bypass `delete` approval.
3. **Do tool boundaries stay clean?** Keep whole-document rebuilds out of `tool patch`, keep relative anchored inserts routed through `patch` rather than raw `block.insertBlock`, and keep `get-block-info`'s SQL summary advisory rather than turning it into a write gate. Support for rich table cells, mindmaps, or Tabs layout edits belongs in dedicated interfaces instead of stretched Markdown heuristics.
4. **Does it avoid building a local parser or semantic comparator?** Do not bundle Lute, chase rare CommonMark parser quirks with endless regex additions, or turn `verify.ts` into a rich-text semantic diff engine. Pre-write guards need only cover frequent obvious misuses; post-write verification is the backstop for rare parser combinations. Verification cannot recover content the kernel silently discarded, so keep cheap high-frequency guards.
5. **Does it preserve verification strength and adjacent tool contracts?** Any accommodation for kernel re-serialization must rely on live kernel read-back without relaxing same-source head and tail line checks or allowing deletions after unverified writes, and tightening `patch` leaf guards must not silently alter `update-block`'s whole-block replacement contract.
6. **Do read and write share single sources of truth?** Read views used for editing and write tools must share the same format-selection rule (`resolveTextWriteMode()`); an explicit view format is for inspection, not a write guarantee. Container descendant safety rules (`src/tool/container-safety.ts`) must likewise stay shared across `update-block` and `patch @@ set-container`.
