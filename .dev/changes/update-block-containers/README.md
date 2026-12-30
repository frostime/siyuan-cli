# Change: `update-block-containers`

> **Incoming Agent:** Load the `change-based-development` skill before resuming or reviewing this change. Read `update-block-containers.TARGET-SPEC.md` first for binding goals and acceptance criteria, then `update-block-containers.METHOD.md` for technical design and SiYuan 3.8.10 spike evidence.

- **Status:** `ongoing`
- **Created:** 2026-12-30
- **Updated:** 2026-12-30
- **Starting Baseline:** `main @ ace6304` (working tree clean before branching `feat/update-block-containers`)
- **Branch:** `feat/update-block-containers`
- **Upstream Issue:** GitHub [#7](https://github.com/frostime/siyuan-cli/issues/7) (related: [#4](https://github.com/frostime/siyuan-cli/issues/4) tables, [#5](https://github.com/frostime/siyuan-cli/issues/5) range-replace relaxation)

## Summary

Lift the 0.19.0 leaf-only and default-`lockType` restrictions on `tool update-block` where they act as blanket prohibitions on safe ordinary Markdown edits, replacing them with targeted protection against genuine `unknown unknown` and silent data-loss hazards (hidden descendant attributes/refs/opaque blocks, nested list-item subtree amputation, and `firstContentBlock` multi-block silent truncation), shared with `tool patch @@ set-container`.

## Documents

- [update-block-containers.TARGET-SPEC.md](update-block-containers.TARGET-SPEC.md) — Goals, behavioral contracts, redlines, architecture constraints, and acceptance criteria for independent review.
- [update-block-containers.METHOD.md](update-block-containers.METHOD.md) — Technical route, dev SiYuan 3.8.10 spike evidence, module design, and deferred questions.

## Session History

- 2026-12-30 — antigravity-cli `2b7d07f6-1b6c-47e9-b3f8-5f0fd7937f0b` — Root-cause audit of 0.19.0 `update-block` leaf restriction (commits `9409933`/`4d01be2`/`bde4b95`, sessions `01a2b319`/`01a2b862`/`01a2c297`/`c1238cbf`) → aligned on first-principles boundary → ran dev SiYuan 3.8.10 spike → updated Issue #7 → branched `feat/update-block-containers` from `main @ ace6304` → implemented shared container safety gate, unlocked default `lockType` with receipt type-change reporting, allowed `--apply` on clean ordinary `tool patch @@ set-container` (keeping nested `i` and `tabs` high-risk), updated help/skill/editing-model/tests → verified `typecheck`, `test`, `build`, and dev 3.8.10 E2E. Ready for independent review against `TARGET-SPEC`.
