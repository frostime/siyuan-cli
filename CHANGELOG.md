# Changelog

All notable changes to `@frostime/siyuan-cli` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/2.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `api filetree.createDailyNote` accepts explicit `date` (SiYuan >=3.8.7) and ambiguity `selection` (>=3.8.10), rejecting unsupported fields before sending a write.
- `api system.getWorkspaceInfo` exposes the kernel-host workspace directory and version.
- `api block.getDocBlocksOrders` returns body block IDs in kernel document-tree order.
- `api block.getBlockKramdown` accepts `--mode md|textmark`, matching the batch endpoint; omission keeps the kernel default.
- Endpoint and tool authors can use `cli.guideline` to suggest alternatives, next steps and related skill resources in `--help`.

### Changed

- **Breaking:** `query.sql` defaults to `readonly` for direct calls and built-in tools. Explicit empty-string and `multiple` modes retain kernel behavior but use write permissions and write dry-run handling; non-readonly modes are discouraged.
- **Breaking:** `brute-edit --maxSize` and its 50 KiB limit are removed. Rewrites are also blocked for child bookmarks, names, aliases, memos and styles; byte lengths remain informational.
- API and tool help now presents the summary, optional description and workflow guidance before `USAGE` and parameter details.
- **Breaking:** `skill read` no longer accepts `siyuan-guide/siyuan-block.md` or `siyuan-guide/sql-query-guide.md`. Use `siyuan-guide/data-model.md` for block hierarchy and SQL, and `siyuan-guide/markdown.md` for SiYuan markup.
- The bundled skill now focuses on task selection and safety checks, directing agents to command help for parameter syntax.

### Fixed

- SQL responses preserve kernel `limit`/`truncated` information in JSON notices and warn on actual truncation, without changing result rows.
- Structured document errors retain the kernel code/message and known failure details; candidate documents are read-permission filtered before display.
- Attribute setters reject non-string/non-null values before sending requests. `block.moveBlock` accepts a destination supplied by `previousID` alone and declares the actual null response.
- `tool get-asset` resolves global, notebook and document asset locations through the kernel, retaining `?box=`; verified local workspace metadata is reused, remote hosts are not accessed through the CLI filesystem.
- `tool insert-asset` creates audio/video blocks using media HTML instead of Markdown image syntax.
- Existing workspace/version probes warn without blocking when SiYuan is below 3.8.0; version strings are correctly recognized by connection verification.
- `tool get-block-content` sibling ranges and `tool locate-block` fallback context use kernel document order instead of index row IDs, preserving heading-section and container groups after edits. Context with `--limit 1` returns only the anchor; unlimited sibling reads no longer inherit the kernel SQL row cap.
- Workspace verification distinguishes connection, authentication, access, response and identity failures instead of reporting every failure as a mismatched workspace.
- Workspace identity checks preserve case differences in POSIX paths while normalizing Windows drive and UNC paths.
- **Breaking:** `tool checkpoint-doc` reports successful kernel history requests as `kernelHistory.status: "accepted"`, not `"created"`; local recovery status remains separate.
- History commands clarify that a successful kernel response does not verify history was saved to disk.
- Write tools now honor `--dry-run`; the flag previously failed to reach tool execution, allowing real writes instead of a preview.
- `tool get-block-info` includes deeply nested headings in the document outline.
- `tool list-doc-tree` preserves `/` in document titles and no longer inherits the kernel's default SQL row limit.
- Batch block lookups and update existence checks no longer misreport IDs beyond the kernel's default SQL row limit as missing.
- `tool list-dailynote` keeps explicit calendar dates unchanged in western time zones and rejects invalid dates.
- `api filetree.listDocsByPath` exposes `showHidden` and `ignoreMaxListHint`, with help distinguishing count limits from hidden-document filtering.
- `api block.insertBlock` rejects a missing `data` field before sending the request.
- `api file.putFile` uploads the local file passed as a positional argument (or JSON `file`) and supports `--isDir true` without a file.
- **Breaking:** `api template.render` requires the document `id` and uses write permissions, including previews. `--preview true` avoids saving database copies; omitted or false preserves normal rendering.
- **Breaking:** `api network.forwardProxy` now uses the kernel's method and timeout defaults. Use `--payload` instead of `--body`, an array of header objects, and milliseconds for `--timeout`.
- `api filetree.getPathByID` displays the notebook and storage path in compact output instead of `[object Object]`.
- `tool brute-edit` help and recovery hints now recommend `tool update-block` for local edits to preserve custom attributes.
- The bundled skill now directs agents to `tool list-dailynote` for other dates instead of passing unsupported `--atDate` to `block.appendDailyNoteBlock`.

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

[Unreleased]: https://github.com/frostime/siyuan-cli/compare/v0.17.1...HEAD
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
