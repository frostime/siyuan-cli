# siyuan-cli

[English](README.md) · [简体中文](README.zh-CN.md)

An agent-first CLI for operating [SiYuan Note](https://b3log.org/siyuan/) from tools like Claude Code, Codex, OpenCode, and Pi Coding Agent.

`siyuan-cli` wraps SiYuan's kernel API with the pieces raw HTTP calls lack for agentic workflows: multi-workspace management (local and remote), permission checks and approval, credential separation, response filtering, on-demand docs, and TypeScript extensions.

> **Beta** · Node.js ≥ 20 · [GPL-3.0](LICENSE)

---

## Quick Start

### 1. Install

```bash
npm install -g @frostime/siyuan-cli
# or
pnpm add -g @frostime/siyuan-cli
```

Use `siyuan-cli` as the canonical command. Starting with SiYuan 3.7.0, SiYuan ships its own native `siyuan` command, so a bare `siyuan` depends on `PATH` order. Existing scripts and agent instructions should use `siyuan-cli`.

### 2. Connect a workspace

Get your API token from **Settings → About** in SiYuan, then register a workspace:

```bash
siyuan-cli workspace add local --url http://127.0.0.1:6806 --token <your-token>
siyuan-cli workspace verify local
```

For a local workspace with a dynamic port, use directory auto-discovery instead of `--url`:

```bash
siyuan-cli workspace add dev --workspace-dir /path/to/SiYuanDevSpace --token <your-token>
```

To read the token from an environment variable, use `--token-env`:

```bash
siyuan-cli workspace add ci --url http://ci-host:6806 --token-env SIYUAN_TOKEN
```

Literal tokens passed via `--token` are stored in a sibling `auth.json` (mode `0600` on POSIX), keeping `config.yaml` free of secrets so you can share it or let agents edit your policy safely.

### 3. Install the agent skill

```bash
siyuan-cli skill install                       # default: ~/.agents/skills/
siyuan-cli skill install --agent claude-code   # or pi, codex, etc.
```

Run `siyuan-cli skill targets` to see every supported agent path. Re-run `siyuan-cli skill install` after upgrading the CLI.

### 4. Verify with one query

```bash
siyuan-cli api query.sql "SELECT id, hpath FROM blocks WHERE type='d' LIMIT 5" --workspace local
```

---

## Daily Workflow (Use Through Your Agent)

Day to day, you rarely need to type `siyuan-cli api` or `siyuan-cli tool` commands yourself. Launch an agent with shell and file access, then give it the skill and target workspace:

> "Use the `siyuan-cli` skill on workspace `local`. Find my notes on X and summarize the open tasks."

If the skill is not installed locally, the agent can still load it on demand with `siyuan-cli skill read`.

### Let your agent manage policy too

To set up or adjust workspace permissions, ask your agent to follow the bundled `recipes/configure-policy.md` guide:

> "Help me configure `siyuan-cli` permissions for workspace `local` using `recipes/configure-policy.md`: block notebook `<id>`, require confirmation before edits, and keep `auth.json` untouched."

The agent checks `siyuan-cli config explain` (and `siyuan-cli config migrate --dry-run` for legacy v1 configs), confirms intent before changing rules, avoids reading or printing credentials, and verifies the final effective policy afterwards.

### Build task-specific skills

`siyuan-cli` serves as the substrate for agent access. Turn repeated workflows into separate skills on top of it:

- literature note ingestion
- daily note review
- project knowledge-base maintenance
- tag and attribute refactoring
- exporting documents for publication
- syncing issue trackers into SiYuan

Global skill installs are remembered, so a bare `siyuan-cli skill install` refreshes all of them after an upgrade; `--project` installs only into `./.agents/skills/`.

---

## Context Control & Built-in Docs

Instead of pushing a large tool catalog into the agent context upfront, `siyuan-cli` discloses capabilities on demand (`--help`, `api list`, `tool list`, `skill read`).

| Layer | Path | Covers |
|---|---|---|
| SiYuan domain knowledge | `siyuan-guide/` | Block/data model, Markdown syntax, daily note model |
| CLI usage reference | `cli-usage/` | Flags, input sources, v2 config & permission rules, extensions, errors |
| Task recipes | `recipes/` | Workspace setup, finding targets, reading, editing, configuring policy |

```bash
siyuan-cli skill read                              # entry skill + resource manifest
siyuan-cli skill read recipes/configure-policy.md  # one resource
siyuan-cli skill list                              # resource list and summaries
```

---

## Reference (For Developers & Debugging)

Everything below documents the underlying CLI surface for scripting, debugging, and custom extensions.

### Calling kernel APIs

Every registered SiYuan endpoint becomes a subcommand under `siyuan-cli api` with id `<group>.<name>` (from `/api/<group>/<name>`).

```bash
siyuan-cli api list --group block
siyuan-cli api block.updateBlock --help
```

![API Help](asset/20260501162353.png)

![Update Block](asset/20260501162444.png)

#### Invocation styles

```bash
# Positional primary field
siyuan-cli api query.sql "SELECT id, hpath FROM blocks WHERE type='d' LIMIT 5"

# Named flags
siyuan-cli api block.getBlockKramdown --id 20260425162235-pnpy21c

# Inline JSON / file / stdin payload
siyuan-cli api attr.setBlockAttrs -j '{"id":"...","attrs":{"custom-key":"value"}}'
siyuan-cli api attr.setBlockAttrs -f payload.json
cat payload.json | siyuan-cli api attr.setBlockAttrs -f -
```

![Invoke Demo](asset/20260501162653.png)

#### Field input sources

Fields that declare `INPUT SOURCES` in `<command> --help` accept external values to avoid shell escaping issues:

| Syntax | Meaning |
|---|---|
| `"plain text"` | Literal value |
| `@file:./path` | Read from file (relative to cwd) |
| `@stdin` | Read from stdin (single-use per invocation) |
| `@env:VAR_NAME` | Read from environment variable |
| `@@file:...` | Escape to pass literal `@file:...` |

```bash
siyuan-cli tool update-block --blocks @file:./updates.json --yes
echo "SELECT id FROM blocks WHERE type='d' LIMIT 3" | siyuan-cli api query.sql @stdin
```

#### Output and debugging

```bash
siyuan-cli api query.sql "SELECT id, hpath FROM blocks LIMIT 5" --print json
siyuan-cli api block.deleteBlock --id <id> --dry-run
siyuan-cli api attr.setBlockAttrs --id <id> --attrs '{"custom-key":"val"}' --debug
```

On write-like or transport endpoints, `--dry-run` returns `{ dryRun, endpoint, payload, wouldRequestApproval, decisionSource?, decisionRuleId? }` without sending the write.

### High-level tools

Tools wrap multi-step workflows, safety checks, and bounded output shaping. Run `siyuan-cli tool list` for the full catalog.

```bash
# Browse document tree (filtered per document by read permissions)
siyuan-cli tool list-doc-tree --entry <notebook-id> --depth 2

# Read bounded content, or inspect the physical block tree with real IDs and editable source
siyuan-cli tool get-block-content <doc-id> --edit true --limit 30
siyuan-cli tool locate-block "%keyword%" --id <doc-id>

# Prepare a batched patch (plan only), then confirm by plan id
siyuan-cli tool patch <doc-id> --patch @stdin <<'EOF'
@@ text
<<<
Old status
===
New status
>>>
EOF
siyuan-cli tool patch --confirm <plan-id>

# Rewrite a contiguous same-parent sibling range (IDs in the range are recreated)
siyuan-cli tool patch <doc-id> --patch @stdin <<'EOF'
@@ replace <start-id>..<end-id>
Updated section content.
EOF

# Direct whole-leaf replacement while preserving custom-* and built-in attributes
siyuan-cli tool update-block --blocks @stdin --yes <<'EOF'
[{"id":"<leaf-id>","data":"..."}]
EOF

# Guarded full-document rewrite: check → checkpoint → dry-run
siyuan-cli tool brute-edit <doc-id> --check true
siyuan-cli tool checkpoint-doc <doc-id>
siyuan-cli tool brute-edit <doc-id> --overwrite @file:/tmp/doc.md --dry-run
```

![Tool Demo](asset/20260501162956.png)

### Workspace & policy configuration (`schemaVersion: 2`)

Config files live in `~/.config/siyuan-cli/config.yaml` (respects `$XDG_CONFIG_HOME` and `$SIYUAN_CLI_CONFIG`). Tokens live in sibling `auth.json` (`{ "<workspace>": "<token>" }`) or via `token: "@env:VAR"` / `"@file:PATH"` / `"@cmd:CMD"` in `config.yaml`.

#### Selection chain

```text
--baseUrl  →  --workspace  →  $SIYUAN_CLI_WORKSPACE  →  .siyuan-cli.yaml / process binding  →  config.current
```

Run `siyuan-cli current which` to inspect how the current directory resolves without contacting the kernel. For long-lived sessions without a project file, see the experimental process binding guide: `siyuan-cli skill read cli-usage/process-binding.md`.

#### Global config & policy ladder

`defaults`, `workspaces.<name>`, and project `.siyuan-cli.yaml`'s `patch` share the exact same flat policy keys, ordered from broadest (lowest precedence) to most specific (highest precedence):

```text
baseActions  <  builtin-default  <  readonly  <  deny  <  overrides
```

```yaml
schemaVersion: 2
current: home

defaults:
  baseActions:
    read: allow          # allow | confirm | deny
    add: allow
    edit: allow
    delete: confirm
  readonly:
    notebooks: []
    docs: []             # document IDs auto-include descendants
    paths: []            # workspace-relative globs, e.g. data/assets/**
  deny:
    notebooks: ["20220305173526-4yjl33h"]
    docs: ["20260107143325-zbrtqup"]
    paths: ["conf/**"]
    endpoints: []
  overrides: []
    # - when: { endpoint: "system.getConf" }
    #   effect: allow
  allowRawApi: []        # standalone allowlist for `siyuan-cli api raw`
  approval:
    mode: broker         # broker | exit | off
    allowBypass: true    # whether --yes skips confirmation

workspaces:
  home:
    baseUrl: http://127.0.0.1:6806
  prod:
    baseUrl: http://192.168.1.100:6806
    token: "@env:SIYUAN_TOKEN"
```

Project-level `.siyuan-cli.yaml` is safe to commit (connection and credential fields are hard-rejected):

```yaml
schemaVersion: 2
workspace: prod

patch:
  baseActions:
    add: deny
    edit: deny
    delete: deny
  deny:
    docs: ["20260201000000-xyz9876"]
```

`baseActions.*`, `approval.*`, and `allowRawApi` override field-by-field (and may relax global settings; `config explain` marks them `[relaxed]`). `readonly.*` and `deny.*` union across layers. `overrides` concatenate in order `defaults → workspace → project.patch` (later entries win).

#### Built-in defaults & inspection

Eight sensitive or high-impact operations (`system.exit`, `system.logoutAuth`, `system.getConf`, `network.forwardProxy`, `notebook.closeNotebook`, `sqlite.flushTransaction`, `block.transferBlockRef`, and non-readonly `query.sql`) are enforced by a centralized `builtin-default` module regardless of `baseActions`, unless explicitly overridden in `overrides`.

```bash
siyuan-cli config explain
```

```text
Workspace: demo (source: global-current)
Precedence: baseActions < builtin-default < readonly < deny < overrides

baseActions:
  read=allow add=allow edit=allow delete=confirm

builtin-default:
  - default:system-exit: deny [active] — Shuts down the SiYuan kernel process.
  - default:system-logout: confirm [active] — Logs out the current SiYuan authentication session.
  - default:system-get-conf: confirm [active] — Returns system configuration which may contain tokens and sync secrets.
  ...
```

Calling a denied built-in rule fails with exit code `5` and names the rule source:

```text
$ siyuan-cli api system.exit

{"error":"ENDPOINT_DENIED","message":"endpoint \"system.exit\" denied: default:system-exit: Shuts down the SiYuan kernel process.","details":{"source":"builtin-default","ruleId":"default:system-exit"}}
```

Read responses (`notebook.lsNotebooks`, `query.sql`, `tool list-doc-tree`, etc.) drop denied items and emit a `CONTENT_FILTERED` warning without exposing restricted document or notebook IDs.

When an operation resolves to `confirm`:
- `approval.mode: broker` (default) opens a local loopback WebUI and prints `APPROVAL_PENDING` on stderr (`approval list | approve <id> | reject <id>`).
- `approval.mode: exit` skips the broker and returns exit `5` with `CONFIRMATION_REQUIRED` so the caller or host agent can confirm and re-run with `--yes`.
- `approval.mode: off` disables confirmation prompts.

![Approval Center](asset/approval-center.png)

#### Migrating from `schemaVersion: 1`

Legacy `schemaVersion: 1` configs continue working via in-memory compatibility migration (emitting a one-shot `CONFIG_SCHEMA_LEGACY` notice). Upgrade on disk with:

```bash
siyuan-cli config migrate --dry-run   # redacted preview + conversion report
siyuan-cli config migrate             # creates *.v1.bak (mode 0600) and validates v2 output
```

### User extensions

Add custom kernel endpoints or multi-step tools in TypeScript under `~/.config/siyuan-cli/extensions/` (loaded via `jiti` at runtime):

```bash
siyuan-cli extension init
siyuan-cli extension list
siyuan-cli extension cache
```

#### API extension example

Create `~/.config/siyuan-cli/extensions/apis/copyStdMarkdown.ts`:

```ts
import type { EndpointSchema } from "@frostime/siyuan-cli/schema";

export const schema: EndpointSchema = {
  endpoint: "/api/lute/copyStdMarkdown",
  summary: "Get standard Markdown content of a block",
  operation: "read",
  payload: {
    type: "object",
    properties: {
      id: { type: "string", description: "Block ID" }
    },
    required: ["id"]
  }
};
```

```bash
siyuan-cli extension cache
siyuan-cli api lute.copyStdMarkdown --id 20240401175210-c2iabsn
```

#### Tool extension example

Create `~/.config/siyuan-cli/extensions/tools/hello.ts`:

```ts
import type { ToolSchema } from "@frostime/siyuan-cli/schema";

export const tool: ToolSchema = {
  id: "hello-ext",
  summary: "Greet someone",
  operation: "read",
  input: {
    type: "object",
    properties: { name: { type: "string", description: "Name to greet" } }
  },
  async run(_ctx, input) {
    const { name = "world" } = input as { name?: string };
    return { content: `Hello, ${name}!` };
  }
};
```

```bash
siyuan-cli extension cache
siyuan-cli tool hello-ext --name Alice
```

Full authoring guide: `siyuan-cli skill read cli-usage/extension.md`. Authoritative upstream routes: [kernel/api/router.go](https://github.com/siyuan-note/siyuan/blob/master/kernel/api/router.go).

---

## Troubleshooting

- **Windows Git Bash / MSYS path rewriting**: Leading `/` arguments (like `--path "/TestDoc"`) may be rewritten to Windows paths. Run with `MSYS_NO_PATHCONV=1` or double the leading slash (`--path //TestDoc`).
- **Auth failures**: Run `siyuan-cli workspace verify <name>` or `siyuan-cli current verify`, check that SiYuan is running, and confirm any env var referenced by `token: "@env:VAR"` (or legacy `tokenSource: env`) is set.
- **Wrong workspace**: Run `siyuan-cli current which` to inspect selection provenance, or pass `--workspace <name>`.
- **Permission denied**: Run `siyuan-cli api <id> --dry-run` and `siyuan-cli config explain` to inspect effective policy, `builtin-default` status, and `[relaxed]` overrides; edit `config.yaml` or `.siyuan-cli.yaml` (`patch:`).

---

## License

[GPL-3.0](LICENSE) · GitHub: https://github.com/frostime/siyuan-cli
