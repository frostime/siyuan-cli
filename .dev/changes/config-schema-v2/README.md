# Config Schema v2

- **状态**：已在独立分支 `feat/config-schema-v2` 完成全部 6 阶段实现与验证，待审查与合并。
- **创建 / 更新**：2026-12-22（UTC+08:00）。
- **范围**：全局 `config.yaml` 与项目 `.siyuan-cli.yaml` 的 `schemaVersion: 2`、对称权限模型、集中式 `builtin-default` 模块、`workspace-path` 补齐、Tool 入口统一鉴权、严格校验、`1 → 2` 内存兼容、`config migrate` / `config explain` / `config.schema.json`，以及对应开发文档与 bundled skill 同步更新。
- **范围外（独立 pending）**：
  - [local-workspace-tools.md](../../pending/local-workspace-tools.md) — 仅本地 workspace 可用的文件探索与原生 CLI 兜底。
  - [process-binding-review.md](../../pending/process-binding-review.md) — 本轮维持现状不动，后续评估是否移除。

## 文档索引

- [TARGET-SPEC](config-schema-v2.TARGET-SPEC.md) — 已封板的 v2 目标规格（配置格式、优先级阶梯、`builtin-default` 清单、校验与迁移契约）。
- [PLAN](config-schema-v2.PLAN.md) — 分阶段实施计划与验证清单（含开发文档、模块 spec、bundled skill、示例与 README 同步任务）。

## 核心设计速览

```text
自上而下，越具体优先级越高：
  baseActions  <  builtin-default  <  readonly  <  deny  <  overrides
```

- `defaults`、`workspaces.<name>` 与项目 `.siyuan-cli.yaml` 的 **`patch:`** 完全同构。
- `allowRawApi` 是独立的未注册 API 白名单数组，不混入 `baseActions` 优先级潜规则。
- `approval`（默认 `mode: broker`、`allowBypass: true`）只管“怎么确认”，与“是否需要确认”正交。
- 运行时保留 `1 → 2` 内存兼容（不自动改盘），提供显式 `siyuan-cli config migrate`（`--dry-run` + `.v1.bak` 备份）。
