---
title: User Extensions
slug: user-extensions
summary: Write custom API endpoints and workflow tools for siyuan-cli.
---

# User Extensions

Extensions live under `<config dir>/extensions/` (default `~/.config/siyuan-cli/extensions/`; follows `$SIYUAN_CLI_CONFIG`/`$XDG_CONFIG_HOME`). Add API extensions in `apis/*.ts` or `.mjs` and tool extensions in `tools/*.ts` or `.mjs`. TypeScript loads at execution time via `jiti`; sibling `*.schema.json` files cache discovery metadata.

## Extension or downstream skill?

Use an extension for reusable code; use a skill for policy, defaults, templates, or decisions about when/where/how to use the CLI. An API extension wraps one HTTP endpoint and declares schema/guards/format; a tool extension exposes a multi-call workflow. Files live under `extensions/apis/` (`export const schema`) and `extensions/tools/` (`export const tool`); `extension init` creates `tsconfig.json` mapping `@frostime/siyuan-cli/schema` and a `.gitignore` for `node_modules/` and `*.schema.json`.

```text
1. siyuan-cli extension init
2. create apis/foo.ts or tools/bar.ts
3. siyuan-cli extension cache
4. siyuan-cli extension list
5. siyuan-cli api|tool describe <id>
6. siyuan-cli api|tool <id> ...
```

Run `describe` after `cache` to confirm the contract is recognized before executing; `cache` regenerates sidecar metadata and `list` shows cache status.

## Authoring contract

| Kind | Location | Export | Required fields |
|------|----------|--------|-----------------|
| API extension | `apis/*.ts` or `apis/*.mjs` | `export const schema` | `endpoint` (`/api/<group>/<name>`), `summary`, `payload`, `classification` |
| Tool extension | `tools/*.ts` or `tools/*.mjs` | `export const tool` | `id` (kebab-case), `summary`, `input`, `classification`, `run(ctx, input)` |

Notes:

- Source scan accepts `.ts` and `.mjs`, skipping `.d.ts`, `.test.ts`, and `.schema.json`.
- Extension ids/endpoints colliding with built-ins are skipped with a `conflicts with builtin` warning.
- Discovery (`list`, `--help`) reads sidecar `*.schema.json` metadata; execution imports the real module. After editing, run `extension cache` (running the extension also writes its cache).

## API extension example

```ts
import type { EndpointSchema } from "@frostime/siyuan-cli/schema";

export const schema: EndpointSchema = {
  endpoint: "/api/custom/echo",
  summary: "Echo payload",
  payload: {
    type: "object",
    properties: {
      text: { type: "string", description: "Echo text" }
    },
    required: ["text"]
  },
  classification: { action: "read", domain: "meta", cardinality: "single" },
  format: ({ payload }) => String((payload as { text: string }).text)
};
```

The path determines the id: `/api/custom/echo` → `custom.echo`. This example requires a kernel that implements the endpoint; registering a schema does not create it.

For an unwrapped kernel endpoint, [`kernel/api/router.go`](https://github.com/siyuan-note/siyuan/blob/master/kernel/api/router.go) and `kernel/api/*.go` are authoritative for payload shape (read with `gh`, no clone). Community schemas may lag: <https://leolee9086.github.io/siyuan-kernelApi-docs/>, <https://github.com/siyuan-community/siyuan-sdk/tree/main/schemas/kernel/api>.

## Tool extensions

A tool exports `ToolSchema` with `id`, `summary`, `classification`, `input`, and `run(ctx, input)`. `run()` returns a `ToolResult`: `content` is compact stdout; optional `details` is JSON `data` for `--print json`, plus optional `warnings` and `meta`.

### Tool permission guards

Tools declare `guard.payloadTargets` using the same target schema as endpoints; the CLI evaluates them before `run()` (with the tool id in call context):

```ts
import type { ToolSchema } from "@frostime/siyuan-cli/schema";

export const tool: ToolSchema = {
  id: "my-reader",
  summary: "Read a block with permission",
  classification: { action: "read", domain: "content", cardinality: "single" },
  input: {
    type: "object",
    properties: { id: { type: "string", description: "Block ID" } },
    required: ["id"]
  },
  guard: { payloadTargets: [{ path: "id", kind: "id", access: "read" }] },
  async run(ctx, input) {
    const { id } = input as { id: string };
    const result = await ctx.callEndpoint<{ kramdown: string }>(
      "block.getBlockKramdown", { id }
    );
    return { content: result.kramdown };
  }
};
```

Use `skipEmpty: true` when an empty string means an optional field is absent. For embedded/polymorphic references that pointer targets cannot express, check in `run()` with `ctx.permission.checkContentRef({ kind: "id", value: id, access: "write" }, { tool: "my-tool" })`. A write tool that inspects before changing should check both read and write access. Use the guarded endpoint by default. Only consider `bypassPermission` for internal calls after a tool-level check covers the entire operation, including all returned resources. A read check cannot authorize a write.

## Calling kernel APIs from a tool

`run(ctx, input)` receives `ToolContext`:

- `ctx.callEndpoint(id, payload, opts?)` — call a registered endpoint through the guard pipeline.
- `ctx.callEndpointRaw(endpoint, payload)` — call any `/api/...` path directly; returns unwrapped kernel `data`.
- `ctx.client` — underlying `SiyuanClient`; `ctx.permission` — permission engine; `ctx.logger` — stderr logger; `ctx.args` — global args.

| Variant | Permission + approval | Response filter | Debug / dry-run |
|---------|-----------------------|-----------------|-----------------|
| `callEndpoint(id, payload)` | full | yes | yes |
| `callEndpoint(id, payload, { bypassPermission: true })` | skipped | skipped | yes |
| `callEndpointRaw(path, payload)` | skipped | skipped | no |

Use `callEndpoint` for registered endpoints. Use `callEndpointRaw` only for a one-off internal lookup where re-entering the pipeline distorts the tool; it also skips registry lookup and payload validation. Repeated raw use or needs for permission control, validation, formatting, or help belong in an API extension. `ctx.logger` writes to stderr so `--print json` stdout stays parseable.

## Discovery cache and type authority

`list`/`--help` use `*.schema.json` sidecars; missing metadata shows `[uncached]`, stale/incompatible metadata is flagged in `list`. Run `extension cache` after edits.

`EndpointSchema`, `ToolSchema`, `ToolContext`, `EndpointClassification`, and `FilterSpec` are declared in the installed package's `shared/schema.d.mts`, imported as `@frostime/siyuan-cli/schema`. Read those declarations for exact fields; `extension init` writes the `tsconfig.json` paths entry for that subpath.

## Permission schema coupling

Schema fields determine what user permission rules can enforce, for both API and tool extensions.

### `classification`

Every endpoint and tool must declare `classification`:

```ts
classification: { action: "write", domain: "content", cardinality: "batch" }
```

Fields: `action` (`read`/`write`/`invoke`), `domain` (`meta`/`content`/`config`/`storage`/`runtime`/`network`/`ui`), optional `concerns`, `cardinality` (`single`/`batch`/`global`), and `severity` override (`low`/`medium`/`high`). It supplies endpoint facts and derived display metadata; approval is never inferred from severity and comes only from explicit user rules.

### `guard.payloadTargets`

User rules with `notebook` or `path` can match only when the schema declares `guard.payloadTargets`:

```ts
guard: {
  payloadTargets: [
    { path: "id", kind: "id", access: "read" },
    { path: "ids[*]", kind: "id", access: "write" }
  ]
}
```

`kind`: `id` resolves a block to its owning document's `notebook`+`path`; `notebook` uses the value as a notebook id; `path` uses it as an id-based document path. `access` sets resource access direction; `path` is a pointer expression (arrays via `[*]`); `skipEmpty` ignores empty strings. Without targets, notebook/path rules cannot match the payload.

### `guard.response`

Global read endpoints (`action: "read"`, `cardinality: "global"`) MUST declare `guard.response` or `guard.filterResponse` so disallowed items can be removed:

```ts
guard: {
  response: {
    itemsAt: "[*]",
    fieldMap: { id: "id", path: "path", notebook: "box" }
  }
}
```

`itemsAt` is evaluated against unwrapped kernel `data`. `filterResponse(response, engine, context?)` is the imperative fallback and can call `context.emitWarning`. Filtering removes only `deny` matches; `approval` matches are kept (pre-execution gate). Removal emits `CONTENT_FILTERED`.

### Author checklist

1. Pick accurate `classification`: `action`, `domain`, optional `concerns`/`cardinality`/`severity`.
2. Does the payload contain block ids, notebook ids, or paths? → declare `guard.payloadTargets`.
3. Is it a global read? → declare `guard.response` or `guard.filterResponse`.
4. Does a tool access protected resources through embedded refs? → use `ctx.permission.checkContentRef()` in `run()` and keep endpoint guards enabled unless the tool covers the entire check.

## Raw API vs extension

`api raw` bypasses schemas, permission rules, approval, and response filtering; see `permission.md` §Raw API boundary. Config fields/precedence → `workspace-config.md` §Behavior.

| Situation | Use |
|-----------|-----|
| One-off probe of an unregistered kernel API | `api raw` |
| Repeated use, schema validation, guards, formatting, or help | API extension |
| Multi-call workflow | Tool extension |
| Resource-scoped permission on the operation | API extension with `guard.payloadTargets` |

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| `Cannot find module '@frostime/siyuan-cli/schema'` | `extensions/tsconfig.json` missing/bad `paths` entry | Check `paths` against one created by `extension init`; it is not overwritten if present |
| Extension missing from `list` or shows `[uncached]` | Missing/stale sidecar metadata | Run `siyuan-cli extension cache` |
| `conflicts with builtin` warning | Extension id/endpoint collides with a built-in | Rename the extension id or endpoint |
| `TOOL_MISSING_CLASSIFICATION` at execution | Tool schema omitted `classification` | Add `classification: { action, domain, ... }` |
