---
title: Block Patch Range Replace 讨论前交接（上下文压缩前存档）
created: 2026-12-29T18:40:07+08:00
consumed: false # Reader: set to true once you have read this. Questions about missing context go under "Clarifications".
---

## Assume Reader

上下文 `/compact` 后的主 Agent（或新会话），仓库根目录 `H:/SrcCode/playground/siyuan-cli`，分支 `quasi-main`，已包含合并提交 `299d0ef`（以及本交接文档提交）。执行 `git status -sb` 和 `git log -4 --oneline` 确认工作树干净。下列路径均从仓库根起算。

先依次读取：
1. `.dev/changes/block-patch-range-replace/README.md`
2. `.dev/changes/block-patch-range-replace/block-patch-range-replace.TARGET-SPEC.md`
3. `.dev/changes/block-patch-range-replace/issues/01-semantics-and-safety-boundaries.md`
4. `.dev/changes/block-patch-range-replace/issues/02-execution-verification-and-recovery.md`

需要对照底层实测证据或现行读写契约时，再读 `.dev/changes/block-patch/spike/R3-multi-block-insert.SPIKE.md` 与 `.dev/docs/content-editing-model.md`。

## Source Session

- **本会话（Antigravity）**：`1ee73d63-9ec9-4a83-8a23-3328fcef810f`（已验证在当前环境可直接通过 `read-antigravity-session-history` 读取 `transcript_full.jsonl`）：
  ```bash
  python -B "C:/Users/EEG/.pi/agent/skills/#harness/read-antigravity-session-history/scripts/history.py" overview "1ee73d63-9ec9-4a83-8a23-3328fcef810f"
  ```
  常用检索词（`search "1ee73d63-9ec9-4a83-8a23-3328fcef810f" "<keyword>"`）：
  - `replace 功能单独拆出来`：拆出独立 change、不用 `lai`、用 `issues/*.md` 记录的决定。
  - `黑盒联验`：3 组独立 `flash` Subagent 实机联验细节与发现的两个小摩擦点。
  - `quasi-main`：基于 `main` 创建 `quasi-main` 并 `--no-ff` 合并 `feat/block-patch` 的分支策略。
- **上游设计讨论（Pi，已退役）**：`.pi/sessions/2026-12-29T05-29-14-486Z_01a2c046-2df5-734b-9bee-280ced5ba121.jsonl`，检索 `replace sequential block` 可回查用户最初提出区间替换与普通子树警告的原话。

## Background & User Guidance

用户已确认采用 `git-branch-workflow` 中的 **`quasi-main` 集中工作分支模式**：
- `feat/block-patch`（R1/R2 + 日常读写体验 A1/A2/最小 A3 + 3 组实机联验）已经合并进 `quasi-main`（`299d0ef`），`main` 仍停留在 `10661ad`（`0.18.1`），尚未对外发布。
- 接下来用户希望推进独立拆出的 `.dev/changes/block-patch-range-replace/`（连续同级区间替换 `@@ replace <start>..<end>`）。
- **硬约束（已拍板）**：
  - 本 change **不使用 `lai`**，未决问题直接记在 `.dev/changes/block-patch-range-replace/issues/*.md`。
  - 区间替换语义是**纯连续同级区间 `@@ replace <start>..<end>`**，中间需要保留身份的块靠拆成多条操作绕开（例如 `replace P1..P4` + `set P5` + `replace P6..P7`）。**`@keep` 内嵌语法、整篇替换特例、重命名或移除 `brute-edit` 均不在默认获批范围内**。
  - **尚未授权开始编码**：先和用户逐项讨论并拍板 Issue 01 与 Issue 02，起草并确认 `SHAPE` 后，再从 `quasi-main` 切出独立 `feat/*` 分支开发（完成后 `--no-ff` 合回 `quasi-main`）。
  - README 面向用户的最终润色延后到 `quasi-main` 准备合并进 `main` 发版前统一处理，避免每加一个功能反复改大文档。

## Trajectory

1. **历史 change 清理与拆分（`e59a20e`、`3915b81`）**：直接删除了 3 个已合入 `main` 并随 `0.18.1` 发布的无关旧 change（`config-schema-v2`、`siyuan-kernel-compatibility`、`validate-cli-options`）；将 `@@ replace` 独立拆出至 `.dev/changes/block-patch-range-replace/`。
2. **A1 运行代码与回归测试（`b8c56c7`）**：先在 `dev`（SiYuan 3.8.10）实机校准容器 marker（核实列表项 IAL 位于 `- ` 之后且任务框序列化为大写 `[X]`，`tabs`/`tab` 须从 `textmark` 读取）；抽取 `src/shared/block-safety.ts` 共享选源函数与 `src/tool/edit-view.ts`（方括号块头、顶格多行正文、断页 `ancestors:`、I6 权限兼容 `SELECT DISTINCT block_id AS id, box, path, def_block_id FROM refs` 批查与降级）；在 `planner.ts` 增加命中点居中 snippet、best-effort 邻近标题上下文（不混入 `fetchBlockContentsStrict`）、方向 B / 多行提示及 `--dry-run` 尾注。
3. **A2 CLI Help 与最小 A3 Skill 对齐（`4b06e56`、`cb90389`）**：分别独立提交了 3 个工具的 `--help` 文案，以及 `skills/siyuan-cli/` 和 `.dev/docs/content-editing-model.md` 的行为对齐（未改 `README.md` / `README.zh-CN.md`）。
4. **3 组独立 `flash` 黑盒 Subagent 实机联验与修补（`109d230`、`d4d86ed`）**：在 `dev` 可丢弃 `TEMP` 夹具上验证混合修改+两段确认、入链保护+七段改三段+断页列表、唯一词直改+假代码块+`PLAN_STALE` 全部通过（记录见 `.dev/changes/block-patch-agent-workflow/block-patch-agent-workflow.UAT-RECORDS.md`）。顺手修掉联验暴露的两处摩擦：多行插入/替换预览保留 `↵` 换行；Help/Skill 补充 PowerShell 需给 `'@stdin'` / `'@file:...'` 加引号。
5. **合并至 `quasi-main`（`299d0ef`）**：全量 `pnpm run typecheck`、`pnpm run test`（363/363 通过）、`pnpm run build` 通过后，基于 `main` 创建 `quasi-main` 并 `--no-ff` 合并 `feat/block-patch`（保留 `feat/block-patch` 分支）。

## Current Status

- **Git**：分支 `quasi-main`，包含 `299d0ef` 及本交接提交，工作树干净，无未提交改动、无临时 worktree。
- **测试基线**：`299d0ef` 合并前全量 `typecheck`、`test`（363/363）、`build` 全部通过。
- **外部环境**：联验期间在 `dev` `TEMP` 笔记本创建的 4 篇临时夹具已全部删除；3 个 UAT subagent 已终止，无残留后台任务。

## Pending and Next

1. **与用户讨论并敲定两个未决 Issue（不直接编码）**：
   - `.dev/changes/block-patch-range-replace/issues/01-semantics-and-safety-boundaries.md`：`start === end` 是否允许用于单块拆多块；递归子树保护哪些属性/结构直接拒绝 vs 警告；同批 Patch 冲突边界；新正文引用待删旧 ID 是在写前做围栏外保守扫描提醒，还是插后靠回执 DOM 拦删。
   - `.dev/changes/block-patch-range-replace/issues/02-execution-verification-and-recovery.md`：不同父容器（特别是超级块 `s`、callout、列表项 `i`、自折叠标题相邻位置）下 `insertBlock(nextID: start)` 多块插入的实机核查；回执 DOM + 实时树的删前验证契约；验证失败停删后的「新旧并存」失败报告与恢复建议。
2. **补充探针与工程设计**：对未覆盖的父容器在 `dev` `TEMP` 夹具做最小实机探针（遵守 `AGENTS.md`：只用构建后的 `node bin/siyuan.mjs` 和 `dev` 新建夹具），之后起草 `block-patch-range-replace.SHAPE.md` 与 `PLAN.md` 交用户确认。
3. **分支开发与最终发版收口**：用户批准 `SHAPE` 后，从 `quasi-main` 切出 `feat/block-patch-range-replace` 实施与联验，完成后 `--no-ff` 合回 `quasi-main`；等下版全部功能（含 `brute-edit` 去留判断）定型后，统一补齐 `README.md` / `README.zh-CN.md` 并将 `quasi-main` 合并进 `main`。
