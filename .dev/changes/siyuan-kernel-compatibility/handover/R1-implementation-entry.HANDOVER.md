---
title: SiYuan compatibility — implementation entry after compaction
created: 2026-12-21T18:02:45+08:00
consumed: true # Reader: set to true once you have read this. Questions about missing context go under "Clarifications".
---

## Assume Reader

这是给压缩上下文后的主 Agent 的交接。工作目录是 `H:/SrcCode/playground/siyuan-cli`；当前在 `fix/siyuan-kernel-compatibility`，从 `dev` 的 `4a2a993` 切出。先读 [TARGET-SPEC](../siyuan-kernel-compatibility.TARGET-SPEC.md) 和 [PLAN](../siyuan-kernel-compatibility.PLAN.md)，需要方案与证据时查 [METHOD](../siyuan-kernel-compatibility.METHOD.md) 和 [AUDIT](../siyuan-kernel-compatibility.AUDIT.md)。这些文件足以接手，无需重读会话或临时审计文件。

## Source Session

`H:/SrcCode/playground/siyuan-cli/.pi/sessions/2026-12-21T07-04-22-152Z_01a2976a-6587-70b4-8b70-1085f0940df2.jsonl`

- `不要把手段当成目的` — 用户要求先解决功能目标，再决定是否保留当前实现链。
- `默认先假设 CLI 和思源运行在一个时区` — 已确认的简化及代码注释要求。
- `价值的期望` — 用户问 `maxSize` 是否值得保留，未授权直接删除参数。
- `创建独立的 branch` — 本次授权边界：建分支、写交接，压缩后再安排实现。

## Background & User Guidance

目标是让 CLI 在思源 `3.8.0` 起的支持区间内按连接内核的实际契约工作；`3.8.0` 以下不维护兼容，能检测到时可提示升级，不为检测给每条命令再加一次请求。先修已经证实的参数、单位和请求格式错误；可选字段按对工作流的收益择项。工具层用户明确要求「不要把手段当成目的」：例如要得到正确的块顺序，就优先选择思源原生顺序，而不是把现有 SQL 排序修得更复杂。局部错误可以局部解决；改变共享契约、权限或实际结果范围时，先说清代价与备选。

用户明确要求按 `discuss-technical-crux` 的方式交流：直接说当前 CLI 怎么做、思源实际怎么运行、用户会看到什么；明确区分实测和源码判断。此前用户拒绝用比喻替代真实机制，也要求先核实三个接口的实际行为再下结论。

## Trajectory

- **三个独立接口故障已经实测，不要重新争论是否为特殊约定。** `dev` 内核为 `3.8.10`。`putFile` 的旧 JSON 请求失败、同一路径 multipart 上传和读回通过；`template.render` 补 `id` 而且走原生预览则成功；代理默认 30 ms 超时，仅延长超时即成功，内核原生省略参数时发 POST。测试临时模板已清理；未改真实文档或审批。复现和固定标签证据见 AUDIT 的 I1–I3。
- **不要把顺序、分组和渲染混成一次改动。** 直接子块路径本来就保留内核顺序；错的是 SQL 按 `rowid` 取前后。两个标签都有 `getDocBlocksOrders`。先用它替代顺序来源，保留现有前后文的分组范围；若要切成编辑器的实际父节点，可能改变标题节下的返回集合，需要单独确认。大纲已调用专用接口，只需正确读取顶层 `blocks` 和嵌套 `children`。
- **有意保留的边界。** 日历同一时区假设已写入代码，显式 `YYYY-MM-DD` 的偏日 bug 尚未修。`maxSize` 建议删掉默认和参数，但用户只询问价值，还没决定对公开参数如何处理。内置 SQL 只读方案和公共 SQL 诊断兼容也要分开，不要把建议当成已确认的破坏性变更。

## Current Status

- `HEAD`: `4a2a993`，分支 `fix/siyuan-kernel-compatibility`。没有新增提交、push、额外 worktree 或暂存内容。
- 唯一已有源码改动是 [`list-dailynote.ts`](../../../../src/tool/builtins/list-dailynote.ts) 中的两行时区假设注释；无行为变化。change 的 README、TARGET-SPEC、AUDIT、METHOD、PLAN 和本交接文档均未提交。
- 最近一次运行验证在本机 `dev`（内核 `3.8.10`）；正式版本 `3.8.0`、`3.9.0` 的结论来自固定标签源码。原审计基线 build 与 30 项针对性测试通过，尚无修复后测试结果。`tmp/compat-main/` 的旧脚本只是辅助证据，不是实施依赖。

## Pending and Next

1. 压缩后先确认当前分支和工作树；用户给出开始调整的指令后，从 PLAN 当前阶段 I1–I3 开始：`src/api/endpoints/file/putFile.ts`、`src/api/endpoints/template/render.ts`、`src/api/endpoints/network/forwardProxy.ts`。这次建分支和交接本身没有启动代码实现。
2. 读项目的 `siyuan-cli-authoring` SKILL。先实现最小的正确请求；复用现有 transport/审批边界。若接口问题必须改共享上传行为、权限或旧参数迁移策略，先说明具体影响，不将其偷渡进局部修复。I4 中明显独立的 formatter/校验项按计划纳入，不抢跑后续设计。
3. 验证时使用 `pnpm run build` 和 `node bin/siyuan.mjs`，只对本仓库 `dev` workspace 做实测。临时写入用唯一命名夹具并清理。`dev` 未运行就请用户启动，不能替换成全局安装的 CLI。验证 SQL 声明和行为不需要对真实 workspace 做 SQL 写入。
