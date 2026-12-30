# Changelog

All notable changes to `@frostime/siyuan-cli` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/2.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.19.2] - 2026-12-31

### Added

- Common container blocks such as lists, blockquotes, callouts, and superblocks can now be rewritten with `tool update-block`.
- `tool patch --apply` can now run safe container rewrites directly; higher-risk edits still require confirmation.

### Changed

- `tool update-block` now allows block type changes by default and reports the resulting type.
- `tool update-block` now warns when only part of the submitted content is written, helping avoid unnoticed text loss.
- Container rewrites now accept folded blocks and rich inline content with a warning while still blocking changes that could lose references, metadata, or unsupported content.

### Fixed

- `tool patch` now checks a list item's own attributes instead of its last child's, preventing missed risks and false rejections.

## [0.19.1] - 2026-12-30

### Changed

- Bundled skill recommends compact output for routine `api`/`tool` calls and JSON for scripts or programs that parse response values.

### Fixed

- `tool list-doc-tree` returned successful empty trees for nonexistent entries and used notebook IDs instead of notebook names.
- Successful SQL reads emitted redundant `SQL_LIMIT` notices even when results were not truncated; actual truncation warnings remain available.
- `api filetree.createDocWithMd` accepted local filesystem paths as document hierarchies instead of rejecting them before writing.
- Bundled skill's asset-fetch example omitted the required `--assetPath` flag.

## [0.19.0] - 2026-12-30

### Added

- `tool patch` for planning, previewing, confirming, and applying batched document edits: exact text replacement, block replacement, inserts, deletes, and contiguous sibling range rewrites.
- `@@ replace <start>..<end>` range replacement in `tool patch`, rejecting ranges with inbound references, protected attributes, tables, tabs, or opaque blocks.
- `--edit` view for `tool get-block-content`: real block IDs, physical nesting, container markers, auto-selected editable source, `ref`/`custom-attr` hints, and cursor pagination.
- Format and special-structure hints in `tool get-block-info`: per-block `contentFormat` plus document-level tabs, tables, databases, and TextMark-recommended block IDs.

### Changed

- **Breaking:** `tool update-block` now accepts only leaf blocks (`p`, `h`, `c`, `m`); document roots, containers, tables, and opaque blocks are rejected. Update leaf children individually or use `tool patch` for structural edits.
- `tool update-block` now locks block types by default (per-item `lockType` override) and preserves `fold` and `heading-fold` attributes.
- `tool brute-edit` is now limited to clean plain-block draft overwrites and fails closed when safety checks are truncated.
- Bundled skill guidance now covers the patch workflow, edit views, and PowerShell `@stdin` quoting; direct edits to SiYuan workspace `data/` files are prohibited.

### Fixed

- Boolean options no longer override `--file` or `--json` payload fields with a default value.
- Approval prompts for built-in tools now display the tool id instead of a derived kernel endpoint path.

## [0.18.1] - 2026-12-23

### Changed

- Command options now require exact, case-sensitive names or explicitly declared aliases; camelCase, hyphen, and underscore variants are no longer inferred.

### Fixed

- Misplaced, unsupported, and valueless command options now fail before execution instead of silently selecting defaults or dropping requested operation modes.
- Space-separated `--print json` now works before or after the command path, while fixed-JSON commands retain their existing output shapes.
- Repeated boolean options now honor the last value, including negation, instead of treating accumulated values as enabled.

## [0.18.0] - 2026-12-22

### Added

- `api system.getWorkspaceInfo` and `api block.getDocBlocksOrders` endpoints for runtime workspace metadata and kernel document-tree block ordering.
- `api filetree.createDailyNote` `--date` (SiYuan >=3.8.7) and ambiguity `--selection` (>=3.8.10) options, with pre-write kernel version gating.
- `api block.getBlockKramdown` `--mode md|textmark` option, matching the batch endpoint.
- `api filetree.listDocsByPath` `--showHidden` and `--ignoreMaxListHint` options.
- `api query.sql` JSON notices for kernel `limit`/`truncated` metadata, with `SQL_TRUNCATED` warnings when results are capped.
- Filtered structured error details on document endpoints (`reason`, `cleanIDs`, `unsupportedIDs`, `ambiguity`), read-filtered before display without masking kernel errors.
- Compatibility warnings when connected to SiYuan kernels older than `3.8.0`.
- `cli.guideline` schema field for custom endpoints and tools to surface workflow advice in `--help`.
- Config Schema v2 (`schemaVersion: 2`) with symmetric `baseActions < builtin-default < readonly < deny < overrides` precedence across global `defaults`, `workspaces.<name>`, and project `.siyuan-cli.yaml` (`patch`).
- `siyuan-cli config migrate` (`--global`, `--project`, `--file`, `--dry-run`) to upgrade v1 configs with `.v1.bak` backups, folding reports, and post-write validation.
- `siyuan-cli config explain` to inspect effective policy, `builtin-default` entries and override status, decision sources, and project `[relaxed]` overrides.
- Shipped `config.schema.json` for editor validation and autocomplete.
- Optional sibling `auth.json` (`{ "<workspace>": "<token>" }`) next to `config.yaml`; `workspace add --token` stores literal tokens there so `config.yaml` stays credential-free.
- Unified `token` reference syntax (`@env:VAR`, `@file:PATH`, `@cmd:CMD`, `@@` escape) in global `config.yaml`.
- `workspacePath` / `readonly.paths` / `deny.paths` glob matching for workspace-relative paths on `file.*` endpoints, with automatic notebook extraction under `data/<notebookId>/...`.
- `approval.mode` (`broker`, `exit`, `off`), returning `CONFIRMATION_REQUIRED` in `exit` mode without spawning the broker.
- Bundled `recipes/configure-policy.md` guiding agents to configure, migrate, and verify v2 policies without reading or printing credentials.

### Changed

- **Breaking:** `api query.sql` now defaults to `readonly` mode. Explicit `""` or `multiple` modes require write permissions and support `--dry-run`.
- **Breaking:** `tool checkpoint-doc` now reports accepted kernel history requests as `kernelHistory.status: "accepted"` (previously `"created"`), keeping local recovery status independent.
- **Breaking:** `api template.render` now requires a document `id` and write permissions even with `--preview true`.
- **Breaking:** `api network.forwardProxy` now uses kernel method and timeout defaults, `--payload` instead of `--body`, header object arrays, and millisecond timeouts.
- **Breaking:** Config Schema v2 replaces `permission` and `behavior` with flat `baseActions`, `readonly`, `deny`, `overrides`, `allowRawApi`, and `approval`, rejecting unknown keys and invalid enums with `CONFIG_PARSE_ERROR`. Existing `schemaVersion: 1` configs continue working via in-memory migration (emitting a one-shot `CONFIG_SCHEMA_LEGACY` notice) until upgraded with `siyuan-cli config migrate`.
- **Breaking:** `allowRawApi` replaces `behavior.rawApi`, removing `RAW_API_ALLOW_REQUIRED` in favor of `RAW_API_DISABLED` while honoring `deny.endpoints` and `overrides`.
- **Breaking:** `approval.allowBypass` replaces `behavior.allowYes`, and default `baseActions` sets `read`/`add`/`edit` to `allow` and `delete` to `confirm` (previously `workspace add` generated `write`/`invoke` approval rules).
- **Breaking:** Eight sensitive/high-impact operations (`system.exit`, `system.logoutAuth`, `system.getConf`, `network.forwardProxy`, `notebook.closeNotebook`, `sqlite.flushTransaction`, `block.transferBlockRef`, and non-readonly `query.sql`) are enforced by built-in defaults regardless of `baseActions` unless explicitly overridden.
- `readonly.docs` and `deny.docs` now match both a document and its descendants from a single document ID.
- `IMPLICIT_WORKSPACE` warnings now trigger for non-read operations resolved from `config.current` instead of relying on severity labels.
- Extensions may declare `operation` (`read | add | edit | delete`) and `globalRead` instead of `classification`; legacy `classification` remains optional for compatibility and display.
- `tool brute-edit` now blocks rewrites when child blocks have `bookmark`, `name`, `alias`, `memo`, or `style` attributes and lists all blocking reasons in compact output.
- `tool update-block` now preserves built-in block attributes (`bookmark`, `name`, `alias`, `memo`, `style`) alongside `custom-*` attributes.
- API and tool `--help` now places the summary, description, and workflow guidelines ahead of `USAGE` and parameters.
- Workspace verification now reports structured failure reasons (`connection`, `timeout`, `authentication`, `access-denied`, `http-error`, `kernel-error`, `invalid-response`, `workspace-mismatch`) in single-workspace checks and `workspace verify --all`.
- Bundled agent skill streamlined around task routing and safety rules, delegating parameter syntax to `--help`.

### Removed

- **Breaking:** `tool brute-edit --maxSize` and its 50 KiB document cap; byte lengths remain informational.
- **Breaking:** `siyuan-guide/siyuan-block.md` and `siyuan-guide/sql-query-guide.md` from `skill read`; use `siyuan-guide/data-model.md` and `siyuan-guide/markdown.md` instead.

### Fixed

- Write tools ignored `--dry-run` and executed real writes instead of returning a preview.
- `api filetree.moveDocsByID` rejected notebook IDs in `--toID` with `BLOCK_NOT_FOUND`.
- `api filetree.duplicateDoc` failed with `BLOCK_NOT_FOUND` on newly created documents before SQL indexing caught up.
- `tool get-block-info` dropped deeply nested outline headings, leaked HTML tags and zero-width editor markers in TOC text, and fell back to `rowid` ordering capped at 64 rows.
- `tool list-doc-tree` ignored `--includeMeta true`, split document titles containing `/`, and inherited the default SQL row cap.
- `tool get-block-content` and `tool locate-block` used SQL index order instead of document order, returned extra siblings for `--range context --limit 1`, and capped unlimited sibling reads.
- `tool get-asset` failed on non-global assets or attempted local filesystem reads for remote workspaces.
- `tool insert-asset` embedded audio and video files with Markdown image syntax instead of media HTML.
- `tool list-dailynote` shifted explicit calendar dates in western time zones and accepted invalid dates.
- Batch block lookups and `tool update-block` existence checks misreported IDs past the default SQL row cap as missing.
- `api block.moveBlock` rejected moves specified by `previousID` alone, and `api block.insertBlock` allowed missing `data`.
- `api attr.setBlockAttrs` and `api attr.batchSetBlockAttrs` forwarded non-string/non-null attribute values to the kernel.
- `api file.putFile` failed to upload positional/`file` inputs and required a file for `--isDir true`.
- `api filetree.getPathByID` printed `[object Object]` in compact output instead of the notebook and storage path.
- Workspace verification misclassified POSIX path casing, plain kernel version strings, and unreachable ports.
- Approval evaluation missed resource-scoped allow rules, and tool entry checks discarded pending confirmation requirements (`insert-asset` silently skipped approval on internal bypasses).
- `tool update-block` restored block attributes via raw calls instead of controlled `attr.*` endpoints.
- `workspace-path` targets ignored `readonly` and `deny` rules for `file.*` endpoints.
- Invalid `permission.default`, `effect`, or `action` values and misspelled workspace keys (such as `url`) failed open or were silently dropped.

## [0.17.1] - 2026-11-08

### Fixed

- `--print json` is now JSON-only: a failing invocation writes one JSON object to stderr with a `hint` and leaves stdout empty, instead of dumping usage help to stdout. A command that honours JSON never falls back to compact text.
- Unknown `--print` values (`--print xml`, `--print JSON`) and a missing value fail with `PRINT_MODE_INVALID` instead of silently printing compact text.
- Commands whose stdout is text (`skill list|read|targets`, `extension init|list|cache`, `--help`) reject `--print` with `PRINT_MODE_UNSUPPORTED` instead of ignoring it.
- `--print` placed before the command name (`siyuan-cli api --print=json <id>`) is honoured; it was silently dropped, so the command printed compact text.
- `--print json` envelopes for download endpoints (`api file.getFile`, `tool get-asset`) now carry the collected `extra.warnings|notices|approvals|debug`; they were dropped, so `--debug` produced an empty `extra`.
- Tool logs (`ctx.logger`) go to stderr, so a tool cannot corrupt the JSON document on stdout.

## [0.17.0] - 2026-09-12

### Added

- Experimental caller-process workspace binding: `current bind <workspace>` plus a separate `current confirm <nonce>` selects the nearest reliable common process scope. Pending confirmation can be retried without extending its expiry or removed with `current cancel <nonce>`; `current unbind` releases confirmed bindings only. Windows native, MSYS2, and Git Bash observation preserves uncertainty and fails before a request rather than silently choosing another workspace. A conflicting project workspace remains an error.
- `siyuan-cli skill install` records its global install locations, so a bare `skill install` refreshes every install on the machine after a CLI upgrade. Project-scope installs (`--project`) are not recorded.
- `siyuan-cli skill targets` lists each known agent, where it loads skills from in project and global scope, and what is installed there.
- Asset endpoints: `asset.statAsset` (size and timestamps), `asset.resolveAssetPath` (`assets/...` → absolute path), `asset.getDocAssets` (every asset a document references) and `asset.getDocImageAssets` (image destinations only). They run through the normal payload validation and permission guard path, so asset work no longer needs `api raw`.
- `tool insert-asset`: upload a local file to assets and insert it after a block. Image/audio/video files become embedded media blocks, other files a paragraph link; `--asIframe` forces an inline iframe block. `assetsDirPath` is constrained to subdirectories of `data/assets`.
- `tool get-asset`: download a workspace asset to a local file, accepting asset paths as they appear in documents (incl. a `?box=` suffix). Same output behavior as `file.getFile`.

### Changed

- **Breaking:** workspace selection moved out of `workspace` into a new top-level `current` command (`bind` / `confirm` / `unbind` / `global` / `which` / `verify`). `workspace` now covers only the catalog, and `workspace use` / `workspace which` remain as deprecated aliases.
- **Breaking:** `workspace verify` now verifies named catalog entries (`workspace verify <name>` / `--all`). Checking the workspace a call actually resolves to is `current verify`.
- **Breaking:** `siyuan-cli skill install` / `skill uninstall` choose a location with `--agent <id>` plus `--global` / `--project` instead of `--target <dir-name>` plus `--local`. Agent ids come from a fixed table matching the mapping used by the `skills` installer, so an unknown name is rejected instead of creating a directory.
- The installed-skill version check reports every recorded install location and names the path it checked.
- Bundled skill: write→verify guidance now advises waiting 1–2s before index-sensitive reads; edit recipes trimmed, with command semantics delegated to `--help`.

### Removed

- **Breaking:** the built-in `doc` command. All guidance ships inside the bundled agent skill: `siyuan-cli skill read` prints the skill with a manifest of its resources, `siyuan-cli skill read <path>` prints one resource, and `siyuan-cli skill list` enumerates them.
- `workspace verify --global-current`. Use `current verify`.

### Fixed

- `api file.getFile` crashed on every successful download ("is not valid JSON") because the kernel answers raw file bytes, not the JSON envelope. It now routes content by type: text prints, binary goes to a temp file (path and sha256 printed), `--outFile` chooses the destination (overwrite requires `--yes`), `--print json` returns metadata. Error behavior is unchanged; `path` is workspace-root relative and needs the `data/` prefix.
- Windows: structured errors after a kernel round trip no longer abort with a libuv assertion (exit 127) — error exits drain via `process.exitCode` instead of an immediate `process.exit()`.
- `tool brute-edit`: `--check true` + `--replacements`/`--overwrite` → parameter-conflict error instead of silent apply.
- `block.moveBlock`: `previousID` optional — omit it for first child of `parentID`. The old schema required it and advertised `""`, which the kernel rejects, so first-child moves were impossible. `--help` documents all positions.
- `tool get-block-info`: unresolved ids → explicit NOT FOUND line + trailing summary; exit stays 0.

## [0.16.0] - 2026-08-10

### Added

- Added the `history.createDocHistory` Kernel endpoint. It requires SiYuan Kernel `3.7.0` or newer, and the CLI now enforces declared minimum Kernel versions before requests.
- Upgraded `checkpoint-doc` to create both a Kernel document history entry and a local recovery package. Dry-run previews permission and approval behavior without writing either layer, and partial failures report the state of both layers.

### Changed

- **Breaking:** `siyuan-cli` is now the canonical command. `siyuan` remains a compatibility alias, but on SiYuan `3.7.0` or newer a bare `siyuan` command may resolve to SiYuan's native CLI instead.
- On older Kernels without document history support, `checkpoint-doc` creates the local recovery package and reports the missing Kernel layer instead of silently claiming a complete checkpoint.

### Fixed

- Fixed `workspaceDir` auto-resolution by reading the configured local port and verifying the runtime workspace through `getWorkspaceInfo`, rather than relying on the masked `getConf` workspace field.

## [0.15.4] - 2026-05-25

### Added

- Added `get-block-content --bodyOnly true` for clean Markdown body output without a document header.
- Added full-document overwrite support to `brute-edit` via `--overwrite @file:/path.md` and `@stdin`, while preserving the document ID.

### Removed

- Removed the built-in `push-md` tool. Use `filetree.createDocWithMd` or `import.importStdMd` for new documents, and `brute-edit --overwrite` for existing documents.

## [0.12.3] - 2026-05-07

### Added

- Added `@stdin` input support to `brute-edit`.

### Changed

- Standardized `--print json` output as an envelope and moved approval diagnostics to stderr.

### Fixed

- Corrected the `moveBlock` documentation usage.
- Corrected `get-block-info` CLI parameters and the `getChildBlocks` response guard.

## [0.12.0] - 2026-05-07

### Added

- Added `batchUpdateBlock` to the bundled SKILL.

## [0.11.3] - 2026-05-06

### Added

- Added the `root_id` permission rule alias, normalized to an ID-based `.sy` path.

## [0.11.2] - 2026-05-06

### Added

- Added version markers for the bundled SKILL.

### Fixed

- Fixed permission approval handling across resource-level authorization checks.

## [0.11.0] - 2026-05-05

### Added

- Added the `brute-edit` and `push-md` write tools.

### Fixed

- Corrected `workspace verify` usage.

## [0.10.2] - 2026-05-05

### Changed

- Improved the permission approval workflow.
- Reorganized project documentation and the README.

## [0.10.0] - 2026-05-04

### Added

- Initial feature set: workspace management, Kernel API proxying, workflow tools, and Agent SKILL installation.

[Unreleased]: https://github.com/frostime/siyuan-cli/compare/v0.19.2...HEAD
[0.19.2]: https://github.com/frostime/siyuan-cli/compare/v0.19.1...v0.19.2
[0.19.1]: https://github.com/frostime/siyuan-cli/compare/v0.19.0...v0.19.1
[0.19.0]: https://github.com/frostime/siyuan-cli/compare/v0.18.1...v0.19.0
[0.18.1]: https://github.com/frostime/siyuan-cli/compare/v0.18.0...v0.18.1
[0.18.0]: https://github.com/frostime/siyuan-cli/compare/v0.17.1...v0.18.0
[0.17.1]: https://github.com/frostime/siyuan-cli/compare/v0.17.0...v0.17.1
[0.17.0]: https://github.com/frostime/siyuan-cli/compare/v0.16.0...v0.17.0
[0.16.0]: https://github.com/frostime/siyuan-cli/compare/v0.15.4...v0.16.0
[0.15.4]: https://github.com/frostime/siyuan-cli/compare/v0.15.3...v0.15.4
[0.12.3]: https://github.com/frostime/siyuan-cli/compare/v0.12.0...v0.12.3
[0.12.0]: https://github.com/frostime/siyuan-cli/compare/v0.11.3...v0.12.0
[0.11.3]: https://github.com/frostime/siyuan-cli/compare/v0.11.2...v0.11.3
[0.11.2]: https://github.com/frostime/siyuan-cli/compare/v0.11.0...v0.11.2
[0.11.0]: https://github.com/frostime/siyuan-cli/compare/v0.10.2...v0.11.0
[0.10.2]: https://github.com/frostime/siyuan-cli/compare/v0.10.0...v0.10.2
[0.10.0]: https://github.com/frostime/siyuan-cli/releases/tag/v0.10.0
