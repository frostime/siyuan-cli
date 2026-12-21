---
name: siyuan-cli-authoring
description: "Use when adding or changing siyuan-cli commands, endpoint or tool schemas, help text, or the bundled user-facing skill."
---

# Authoring SiYuan CLI

For implementation contracts, read the relevant project guide:

- Endpoints: `.dev/docs/contributing/endpoints.md`
- Tools: `.dev/docs/contributing/tools.md`
- Schema semantics: `.dev/docs/endpoint-schema.md`

## Where information belongs

The bundled skill maps user goals to workflows. Endpoint and tool help opens with the summary and an optional paragraph of description, followed by any `GUIDELINE` before `USAGE`. Write the introduction so it reads naturally without a description heading.

- `summary`: what the command does.
- `description`: results, limits and side effects that change command choice or how to interpret the outcome. Omit it if the summary and parameters suffice. Mention implementation details only when they explain an observable consequence.
- Parameter descriptions: what each value means and how to supply it.
- `cli.examples`: invocations of this command.
- `cli.guideline`: advice for an agent arriving directly at this command. Omit it if it adds no useful decision.

For commands rendered directly by citty, use `meta.guideline` instead. Parent command lists reuse `meta.description`, so keep it short.

Lead with the most consequential information: agents may read only the first lines of help. Do not hard-wrap prose to a fixed width. Reserve explicit newlines for structure, such as separate steps or command examples.

Write guidelines in natural language. Name a safer alternative when the obvious command risks data loss. If a result feeds another command, say which value to pass where. For longer workflows, point to `siyuan-cli skill read <path>` rather than copying a recipe.

## Keep guidance consistent

Keep global routing, safety rules and cross-command workflows in `skills/siyuan-cli/`. Avoid repeating syntax available through `--help`. When behavior changes, check neighboring commands, recovery hints and bundled resources for outdated advice.

Build with `pnpm run build`. Inspect the rendered `node bin/siyuan.mjs api <id> --help` or `node bin/siyuan.mjs tool <id> --help` and verify referenced resources with `node bin/siyuan.mjs skill read <path>`.
