# Config Schema v2 Implementation Plan

> 依据：[TARGET-SPEC](config-schema-v2.TARGET-SPEC.md)。每阶段结束后跑 `pnpm run typecheck && pnpm run test && pnpm run build`。

## Phase 1 — Schema 类型、`builtin-default` 与严格校验
- [x] 在 `src/shared/schema.ts` 定义 v2 类型：`OperationKind`（`read | add | edit | delete`）、`PolicyEffect`（`allow | confirm | deny`）、`BaseActions`、`ReadonlyScope`、`DenyScope`、`OverrideRule`（`when` + `effect`）、`ApprovalConfig`（含 `allowBypass`）、`PolicyConfig`、`AppConfigV2`、`ProjectConfigV2`。
- [x] 新增 `src/shared/default-rules.ts` 实现 `builtin-default` 8 条集中特殊规则（`system.exit`、`system.logoutAuth`、`system.getConf`、`network.forwardProxy`、`notebook.closeNotebook`、`sqlite.flushTransaction`、`block.transferBlockRef`、非只读 `query.sql`）。
- [x] 实现全量严格校验器（枚举、类型、未知键、`token` 冲突、`allowRawApi` 字符串数组），消灭静默 fail-open；统一合并 `warnRulesSmoke` / `warnProjectPermissionSmoke` 为共享校验 helper。
- [x] 生成/维护 `config.schema.json`（随包发布）。

## Phase 2 — Endpoint & Tool 操作标注与元数据解耦
- [x] 为 `src/api/endpoints/index.ts` 注册的全部 86 个内置端点显式标注 `operation`（`read | add | edit | delete`；5 个非内容端点由 `builtin-default` 接管），保留 `globalRead`（兼容 `cardinality: 'global'`）静态防呆检查。
- [x] 核查未注册文件 `src/api/endpoints/block/transaction.ts`（忽略或说明）。
- [x] 为全部 11 个内置 Tool 显式标注 `operation`（`brute-edit`/`update-block` → `edit`，`insert-asset`/`checkpoint-doc` → `add`，其余 7 个 → `read`）。
- [x] 更新 `src/api/registry.ts`：不再强制 `domain` / `concerns` / `severity` 参与权限逻辑；老 `extension` 未标注 `operation` 时保守回退（`read` → `read`，其余 → `edit`）并在 `extension list` 提示补标。
- [x] 更新 `IMPLICIT_WORKSPACE` 判定为 `source === 'global-current' && operation !== 'read'`。

## Phase 3 — 统一求值引擎、`workspace-path` 与 Tool 鉴权修复
- [x] 重写 `src/shared/permission.ts` 为 `TARGET-SPEC §4` 单次求值阶梯：`baseActions < builtin-default < readonly < deny < overrides`（携带完整 caller + resource + operation 上下文，携带决策来源 `source` 与规则 ID）。
- [x] 实现 `workspace-path`：支持 `workspacePath` glob 匹配工作空间相对路径；`data/<notebookId>/...` 自动解析 `notebook` 接入 `readonly.notebooks` / `deny.notebooks`。
- [x] 实现无资源条件时的 `resolveContentId` SQL 短路优化。
- [x] 更新 `src/api/guard.ts` 与 `src/api/command.ts`：`allowRawApi` 按 `TARGET-SPEC §4.3` 独立判定；透出 `source: "builtin-default"`；修复审批判定漏看资源上下文的裂缝。
- [x] 更新 `src/tool/command.ts`、`src/tool/registry.ts`：在 `run()` 之前一次性评估并触发 `confirm`（不再丢弃 `needsApproval`）。
- [x] 修复 `src/tool/builtins/insert-asset.ts`（消费 `confirm` 并触发审批）与 `src/tool/builtins/update-block.ts`（用受控 `callEndpoint` 替代 `callEndpointRaw('/api/attr/batchSetBlockAttrs')`）。

## Phase 4 — Config v2 加载、`1 → 2` 内存兼容、`migrate` 与 `explain`
- [x] 更新 `src/workspace/config.ts`、`src/workspace/project-config.ts`：支持 `schemaVersion: 2`（含 `patch:` 与 `@env:` / `@file:` / `@cmd:` 统一 `token` 解析）；移除 `normalizePermission` 原地改写副作用与 `"in alpha stage"` 文案；修复未知 `workspaces.<name>` 字段被静默丢弃的问题。
- [x] 新增 `src/workspace/migrate.ts`：实现 `migrateV1ToV2()`（运行时内存兼容 + `CONFIG_SCHEMA_LEGACY` 一次性提示）及全部折叠规则与转换报告。
- [x] 新增 CLI 子命令：
  - `siyuan-cli config migrate [--global | --project | --file <path>] [--dry-run]`（自动生成 `.v1.bak` 备份、保留 `0600` 权限、写入后跑 v2 校验自检）。
  - `siyuan-cli config explain`（输出有效策略、全部 `builtin-default` 条目、来源与 `[relaxed]` 标记）。
- [x] 更新 `siyuan-cli workspace add`：生成简洁 v2 条目（不往 YAML 写入默认 `rules[]` 或 `builtin-default` 条目）。

## Phase 5 — 测试覆盖
- [x] 严格校验测试（非法枚举、未知键、`url` 误写、冲突 `token`、`allowRawApi` 类型错误）。
- [x] 求值阶梯测试（`baseActions < builtin-default < readonly < deny < overrides`、`patch` 放宽与 `[relaxed]`、`deny` 高于 `builtin-default`、`overrides` 覆盖 `builtin-default`、非只读 `query.sql` 默认 `deny`、`transferBlockRef` 默认 `confirm`、`history.createDocHistory` 默认 `allow`、`allowRawApi` 契约）。
- [x] `workspace-path` 测试（`conf/**`、`data/assets/**`、`data/<notebookId>/...` 反解 `notebook`）。
- [x] Tool 权限测试（`runTool` 入口一次性 `confirm`、`insert-asset` 不再跳过审批、`update-block` 不再 raw 绕过）。
- [x] `1 → 2` 内存兼容与 `config migrate` 测试（折叠规则、`.v1.bak`、v1 空项目配置 `[semantic-note]`、`[kept-as-override]`、无损性、不注入 `builtin-default`）。
- [x] 回归：无资源条件时 SQL 短路、现有 `dev` workspace 冒烟验证。

## Phase 6 — 开发文档、模块 Spec 与 Bundled Skill 同步
- [x] 更新 `.dev/docs/permission-model.md`（替换为 v2 阶梯模型、`builtin-default`、`workspace-path`、Tool 统一鉴权与 `allowRawApi` 契约）。
- [x] 更新 `.dev/docs/endpoint-schema.md`（`operation` 标注、`globalRead` 静态检查、`domain/concerns/severity` 降级说明）。
- [x] 更新 `.dev/docs/error-model.md`（新增/变更错误码与 `CONFIG_SCHEMA_LEGACY` 等诊断事件）。
- [x] 更新 `.dev/docs/contributing/endpoints.md` 与 `.dev/docs/contributing/tools.md`（贡献者新增端点/工具的最小标注要求）。
- [x] 更新 `src/workspace/workspace-resolution.SPEC.md`（`patch:` 同构结构、`token` 语法、v2 合并与放宽规则）。
- [x] 更新 `skills/siyuan-cli/cli-usage/workspace-config.md`、`permission.md`、`extension.md`、`cli-overview.md`（保持与 CLI 一致，英文撰写；绝不直接改 `~/.agents/skills/`）。
- [x] 更新 `.siyuan-cli.yaml.example`（改为 v2 `patch:` 示例，修正失效文档链接与错误的替换说明）。
- [x] 更新 `README.md`（权限与配置章节示例更新为 v2，说明 `config migrate` 与 `config explain`）。
- [x] 若改动影响本仓库 `.siyuan-cli.yaml`，同步迁移并核验 `pnpm run typecheck && pnpm run test && pnpm run build`。
