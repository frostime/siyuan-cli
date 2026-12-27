---
title: 思源 Block Patch v1 — 实现与回归完成，待用户体验验收
created: 2026-12-27T16:25:59+08:00
consumed: false # Reader: set to true once you have read this. Questions about missing context go under "Clarifications".
---

> **后续复核（2026-12-28）**：下文保留 R1 交接时的现场。预调研报告已随 `154ecec` 提交，见 [change 入口](../README.md)；格式问题先查原报告 §3.3、§3.5、§3.9–3.11 和 §4。继续验收前请读 [R2 调研报告](../audit/R2-editing-boundaries.REPORT.md)，其中记录了新复现的行内备注损失及对 R1 审计的修正。

## Assume Reader

接手 `siyuan-cli` 的新 Agent。交接基线是 `feat/block-patch` 上的 `5e7cb59`（代码至 `bde4b95`）。本文所有项目路径均从仓库根目录起算，不依赖交接文件的位置。

先读 `.dev/changes/block-patch/block-patch.TARGET-SPEC.md` 和 `.dev/changes/block-patch/block-patch.METHOD.md`，了解目标、实现边界和实测结果。再从 Agent 视角看 `skills/siyuan-cli/recipes/edit-content.md` 和 `skills/siyuan-cli/recipes/read-content.md`。正常接手不需要原会话在线，也不必重做调研。

## Source Session

仅在需要核对用户原话、设计取舍或实验细节时，使用下列 Skill 只读检索本地历史。无需恢复原会话。历史记录用于查证，不代表新的执行授权。

- **本轮 Pi 实施与审查**：使用 `read-pi-session-history`，直接传入 `.pi/sessions/2026-12-26T16-05-36-786Z_01a2b319-b791-7426-994e-505e01a87748.jsonl`。可用下表关键词进行 `search`。
- **Gemini / Antigravity CLI 协作**：使用 `read-antigravity-session-history`，直接传入 Conversation ID `c1238cbf-b188-47e3-b80e-bae27731a048`。先用 `overview` 定位，再用 `search` 查 `checkpoint-doc`、`APPROVAL_CANCELLED` 或 `b19721f`，核对用户在 Pi 额度中断期间确认的调整。
- **前期 Pi 内核调研**：使用 `read-pi-session-history`，传入 `.pi/sessions/2026-12-26T08-31-54-595Z_01a2b17a-56e2-76ec-9391-41c969d0842e.jsonl`。本机未跟踪的 `.dev/changes/markdown-block-editing-research/markdown-block-editing-research.REPORT.md` 第 6、8 节分别记录旧 `brute-edit` 和外部 PatchEdit 的失败样本，不是当前 CLI 的使用说明。

| 当前 Pi 会话检索词 | 用途 |
|---|---|
| `操作流` | 用户要求检查整批依赖、顺序和不可能满足的操作，而不是只验单条语法 |
| `随机生成ID号` | 用户提出两阶段确认，避免 Agent 重复生成整份 Patch |
| `技术细节的东西你和他直接讨论即可` | Pi 审查、Gemini 调研和实现的分工，以及哪些问题才应交还用户 |
| `b19721f` | 额度中断期间 Gemini 与用户确认的 checkpoint、审批取消和分页调整，及恢复后再次审查 |

## Background & User Guidance

用户要减少 Agent 修改现有笔记时的工具往返、重复文本和长链错误。简单内容应便宜地编辑，遇到复杂结构应在写前拒绝不安全的操作，并在 CLI 和 Skill 两处告诉 Agent 下一步怎么做。不能把“能写入 Markdown”当作“能无损编辑任意旧笔记”。用户希望技术细节由协作者自行核实处理，只把真正影响使用方式、破坏性行为和范围的取舍交还给他。

用户要求分支开发、分阶段 checkpoint commit，Gemini 实现、Pi 审查。这里的 **Git checkpoint** 与 **思源笔记恢复包** 是两件事。后者依用户与 Gemini 的最终决定，由 Agent 显式调用 `tool checkpoint-doc`；`tool patch` 不偷偷请求历史或创建恢复包，纯删除不应因此额外要求 `add` 权限。用户尚未要求合并、推送或发布。当前请求仅为交接。

## Trajectory

1. 旧方案依赖整篇 Markdown 转录，实测可把 tabs 拍平、丢表格属性；之前外部 PatchEdit 的全篇投影检查又会因无关复杂块拒绝普通段落修改。现在局部定位、局部写入。保留原始块 ID，区分列表项 `i` 与正文 `p`，不使用 `@1234` 临时编号或按动词偷偷换目标。不要把 `set-container` 当作移动操作，内核可能按位置重新绑定后代 ID。
2. `9409933`、`4d01be2` 加固旧工具；`a2d87be`、`a399bfc` 引入编辑视图、批量授权和 Patch。`c9f557e`、`81b30ef` 修复真实父块未读却记录空指纹、混合锚点、内容截断、属性保护和写后验证等问题。使用同步块端点，不直接提交异步 `/api/transactions`。声明式检查不等同于本地重写 Lute 或内核事务。
3. Pi 额度中断期间，Gemini 将 Pi 的集成修订单独提交为 `a1ecc25`，再把与用户确认的修改提交为 `b19721f`。已批准的业务计划不代替权限；审批后再复核目标状态。明确取消或拒绝后计划不可复用，`CONFIRMATION_REQUIRED` 和审批超时在未执行且未过期时仍可重试。
4. 最后两处双方独立复现的问题已解决。`e0e3387` 让 `--edit true` 按原始起点、范围和 `--cursor` 在展开后的树内翻页，不再对最深的末块直接 `--range after`。`bde4b95` 统一 `update-block` 与 Patch 的正文类型为 `p/h/c/m`，分隔线 `tb` 可定位但无正文可改。`5e7cb59` 记录验收结果。Gemini 的 `tmp/agy-edit-design-v1.md`、`tmp/agy-edit-design-review2.md`、`tmp/antigravity-review-patch-edit-plan.md` 仅是本机早期讨论材料，分歧以现有代码、测试和上述用户决定为准。

## Current Status

- 建立本交接前：`main` 为 `10661ad`，`feat/block-patch` 领先 12 笔，HEAD `5e7cb5920a599a0784ee6b8f7639b1db09cc3898`。仅本工作树，无已暂存或未暂存的已跟踪修改。原有未跟踪文件是 `.dev/changes/markdown-block-editing-research/` 中的 `README.md` 和 `markdown-block-editing-research.REPORT.md`。不要顺手清理或一起暂存。此交接是其后新建的本地文件。`lai #44` 为 open / idle，等待验收。
- `pnpm run typecheck`、`pnpm run build`、全量 `pnpm run test`（351/351）通过。dev 3.8.10 的 TEMP 临时文档已清理；分页、分隔线、普通与富行内编辑、冲突、重放、过期目标、列表操作和无关 tabs 的实测范围见 METHOD。审批等待期间变更由隔离 HTTP 夹具验证，未人工操作真实浏览器审批；其他内核版本未逐一实测。
- 工作流：`tool get-block-content <doc-id> --edit true` → `tool patch <doc-id> --patch @stdin` → 审阅预览 → `tool patch --confirm <plan-id>`。默认会保存短期本地计划（15 分钟）；`--dry-run` 不保存，`--apply` 仅让低风险计划直通。优先用 `@stdin` 或 `@file:`，避免首行 `@@` 被 CLI 字面转义。不要复用上个会话的计划 ID。
- 重要限制：混合操作不是整批原子事务，写前复查与写入之间仍可能有竞争。遇到部分失败或写后验证异常，先重读，不得整份重放。富表格内部、脑图、数据库等不应强行经 Markdown 重写。`brute-edit` 仍用于满足检查且允许重建身份的简单草稿，跨块替换不等价于单块 `text`。

## Pending and Next

1. **先检查现场**：`git status -sb`、`git log -3 --oneline`，与交接基线对照。用户没有提出新需求时，不必重新实现、重跑全部实验或改动工作树。
2. **建议下一轮做使用体验验收**，尚非用户批准的新增开发。可先用 `pnpm run build` 后的 `node bin/siyuan.mjs tool patch --help` 和 `node bin/siyuan.mjs skill read recipes/edit-content.md` 展示真实使用方式，让用户评价 DSL 易用性、编辑视图的 Token 成本、Plan 信息量。涉及实际写入只在获准后用 dev 的可丢弃夹具；dev 没启动就停下请用户启动。不要使用全局安装的 CLI，不要在真实笔记上演示写入。
3. 只针对用户反馈或新证据改动。若用户接受现状，先确认合并或发布指令后再操作；不要自行推送。届时同步 change 状态及 `lai #44`。本地会话记录及调研文件的归档与否不属于本轮授权。

## Extra

在 handover 完成之后，用户请最初做预调研的 agent 对当前 `feat/block-patch` 变更做了独立核查（只读代码并运行 CLI 测试，未修改源码，未修改本 handover 的 `consumed` 状态），对方发现了一些问题（仅代表对方的核查结果），见 [R1-edit-acceptance.AUDIT.md](../audit/R1-edit-acceptance.AUDIT.md)。

对应 session：`.pi/sessions/2026-12-26T08-31-54-595Z_01a2b17a-56e2-76ec-9391-41c969d0842e.jsonl`
