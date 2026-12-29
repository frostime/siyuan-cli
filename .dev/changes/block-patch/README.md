# Block patch

> 后续读写体验与变更设计转入子 change [block-patch-agent-workflow](../block-patch-agent-workflow/README.md)（lai #46）。本目录保留父任务的基线和历史记录。

- 使用 `change-based-development`；状态：R1 + R2 实现完成（357/357 测试通过），正在评议 [CLI 使用原型](block-patch.PROTOTYPE.md)，尚未通过用户体验验收或决定合并。任务：lai #44。
- 创建：2026-12-27 09:16 +08:00；更新：2026-12-29 +08:00（目标与使用原型）。
- 分支 `feat/block-patch`，基线 `main` 的 `10661ad`。
- **整理基线**：整理前 HEAD 为 `d0a2773`。整理前的原文可用 `git show d0a2773:<path>` 查看；历史讨论检索见下方会话索引。

## 目标与现状

Agent 应能阅读带真实块 ID 的局部内容，提交文字修改、块替换、插入、删除的组合，检查实际目标和预计效果，再用计划 ID 确认。不要要求它为了改几个字复述整篇笔记、反复查询块关系或自行编排 API 调用。

用户最初希望减少 Agent 定位块、重述原文、编排多次 API 调用造成的成本和长链错误。Markdown 是表达修改的一种手段，不是要求所有笔记都能完整转成普通 Markdown。选工具先看**谁生成完整的新正文**，而非修改一处还是多处。**建议：** 普通内容优先 MD，明确有损时用 TextMark，不能安全表达则拒绝对应操作。本轮不设计通用脚本语言、跨文档事务、区间重写或特殊结构专用编辑器；现有工具避免不必要的破坏性迁移，收紧安全边界导致的拒绝应给出具体迁移提示。

当前状态：`feat/block-patch` 已包含 R1 + R2 的实现、测试与 Skill 整理；`pnpm run typecheck`、`pnpm run build`、`pnpm run test`（357/357）通过。真实内核验收、58 次 Skill 隔离实验及当前分支对比测试见 [TEST-RECORDS.md](block-patch.TEST-RECORDS.md)；剩余问题见 [PENDING-ISSUES.md](block-patch.PENDING-ISSUES.md)。接手先读 [CLI 使用原型](block-patch.PROTOTYPE.md) 与 [已确认目标](block-patch.TARGET-SPEC.md)。原型末尾的三个问题未定；不要把候选界面、旧问题清单或改动量估计当作实施计划。核对现行实现时再读 [`.dev/docs/content-editing-model.md`](../../docs/content-editing-model.md)。

## 人机对齐与核心原则

以下原话与段落来自原始 session 或既有文档，未改写。

- **尊重 Agent 的编辑能力，不暗设围栏。** 2026-12-28 Pi session `01a2b862` entry `705cb697`：

  > ‘这意味着 Agent 也可能误改 URL、属性等源码内容，需要明确是否接受这一代价。’ 我认为这是可以接受的 ，一个简单的逻辑是不应把a减的当成什么都不懂得的东西重要的是给他完成任务的能力而不在他看不到的地方，莫名其妙给出一堆围栏，让他搞不懂发生了什么情况。

- **块属性不同于行内属性。** 2026-12-27 Pi session `01a2b862` entry `264715a2`：

  > 我认为你这个角度就不对。块属性和行内属性是一个东西吗？块属性本质上是内容的问题。旧版的块属性可能是没有，是因为你传入的信息是普通文档。所以你提出是不是要通过 text mark 的格式来解决这方面的问题，它本身不应该是错误才对啊？那你就算更新错误了，本质上是因为你内容写错了，而不是因为你的块属性写错了。
  >
  > 我建议你回顾一下之前的几个 session，我记得明确提过这件事，就是关于 text mark，可能 agent 在工作过程中把这些关键信息给丢了。但我建议你重新梳理一下，到底什么是真正的问题，什么不是问题。你需要回到源头去看一下，我最早提出这个问题的时候，我提的需求是什么。
  >
  > 回溯调研，并基于 untangle problem 思考

- **普通 inline 格式不应一律 TextMark。** 2026-12-27 Pi session `01a2b862` entry `e112d1c6`：

  > 有一些普通的 inline 格式，比如块引用、还有常见的 makrdonw 内联的 代码、公式什么的，也没有必要 textmark 吧？

- **`get-block-info` 也应标注复杂块。** 2026-12-27 Pi session `01a2b862` entry `7059cc61`：

  > 既然如此，get block info 建议也标注存在 tabs 这种复杂块（甚至可以把块 ID 标注出来）

- **最终收缩后的 `@@ text` 语义**（原 `R2-skill-refinement.HANDOVER.md` `## Trajectory`，原文保留）：

  > `ab9459f`、`6331894`：`@@ text` 是单个叶子块可编辑源码中的唯一字面子串替换，可跨行、不可跨块。URL、公式、引用、行内属性都是可编辑内容；属性和正文同词算两次。保留块级 IAL、身份、结构、冲突和删前验证等边界。旧的 `PROTECTED_SYNTAX_MATCH`、只搜可见正文、强制整行替换等方向已否决。`@@ set` / `update-block` 由调用方给完整正文，不从旧正文猜回行内样式。

- **编辑效率与复杂结构边界**（原 `R1-edit-acceptance.HANDOVER.md` `## Background & User Guidance`）：

  > 用户要减少 Agent 修改现有笔记时的工具往返、重复文本和长链错误。简单内容应便宜地编辑，遇到复杂结构应在写前拒绝不安全的操作，并在 CLI 和 Skill 两处告诉 Agent 下一步怎么做。不能把“能写入 Markdown”当作“能无损编辑任意旧笔记”。用户希望技术细节由协作者自行核实处理，只把真正影响使用方式、破坏性行为和范围的取舍交还给他。

- **显式 checkpoint**（原 `R1-edit-acceptance.HANDOVER.md` `## Background & User Guidance`）：

  > 用户要求分支开发、分阶段 checkpoint commit，Gemini 实现、Pi 审查。这里的 **Git checkpoint** 与 **思源笔记恢复包** 是两件事。后者依用户与 Gemini 的最终决定，由 Agent 显式调用 `tool checkpoint-doc`；`tool patch` 不偷偷请求历史或创建恢复包，纯删除不应因此额外要求 `add` 权限。

- **读写设计规范与 Skill 分工**（2026-12-28 Pi session `01a2b862` entry `8e4cf73d`、`c3feefd7`）：

  > 我们设计理念中，siyuan-cli 的使用，特别是关于编辑、写笔记内容的使用的设计体系是怎么做的，形成一个 .dev/docs 文档 —— 不是说提供了哪些，而是说我们怎么设计、 怎么对齐读取、 写入、 不同写入情况，给一个标准设计规范文档，这要弄清楚
  >
  > 然后再专门审查 SKILL 的改动，因为 SKILL 经过多轮改动，里面嗯可能出现各种补丁一样的改动，或者写法不合适等等问题 —— 需要参考 prune to final state 和 skill creator 的逻辑，思考 SKILL 应该怎么改
  >
  > 我建议你，下面和 gemini 就这两个问题先讨论情况，把原则、 要写什么、 怎么改等讨论清楚

完整用户可见行为见 [block-patch.TARGET-SPEC.md](block-patch.TARGET-SPEC.md)；长期设计规范见 [`.dev/docs/content-editing-model.md`](../../docs/content-editing-model.md)。

## 讨论、推进与 session 因果

### 因果链

```text
Pi 01a2b17a  预调研：Markdown ↔ 块结构、textmark、IAL、复杂块、brute-edit 风险
    │
    ├──→ Pi 01a2b319  方案设计：Patch DSL、真实 block ID、操作流/冲突、set-container
    │        │
    │        └──→ AGY c1238cbf  R1 实现与复核（Phase 1/2、checkpoint、独立复现分页/tb）
    │                     │
    │                     └──→ Pi 01a2b319 审查/修复 → R1 handover（5e7cb59）
    │                                  │
    ├──→ Pi 01a2b17a 后段  R1 独立审计（AUDIT.md，154ecec）
    │                                  │
    │                                  └──→ Pi 01a2b862  R1 审查
    │                                            │
    │                         ┌──────────────────┴──────────────────┐
    │                         ↓                                     ↓
    │              AGY 7340d647  R2 评估/实现/文档        Pi 01a2b862 后段
    │              （cc45fcc... → 收缩 ab9459f/6331894 →  content-editing-model + Skill）
    │                         │                                     │
    │                         │                         58 次隔离实验 → R2 handover
    │                         │                                     │
    │                         └──────────────┬──────────────────────┘
    │                                        ↓
    │                              AGY ea0820e6 按 handover 精简 Skill（ddcf13a）
    │                                        ↓
    │                              Pi 01a2b862 审核 ddcf13a → 最终 Skill 调整（d0a2773）
    │                                        ↓
    └──────────────────────────────→ Pi 01a2bd21  R2 后整理
                                               分支对比、实机 interface 对比、
                                               发现 --edit 格式与 patch 源不一致、
                                               提出整理与遗留 issue
```

`01a2b319 ↔ c1238cbf`、`01a2b862 ↔ 7340d647` 之间的协作通过 Herdr 的 `hc send` 消息发生；这些消息已记录在各自 session 内（表现为 `hc from t5p` / `hc from t5t`），不是独立 session。

### 会话索引

| 顺序 | Session | 时间（+08:00） | 触发原因 / 前置输入 | 产出与决定 | 因果去向 | 关键 entry / step |
|---|---|---|---|---|---|---|
| 1 | Pi `01a2b17a-56e2-76ec-9391-41c969d0842e`（旁支 `eba6fcf2`） | 12-26 16:37 → 12-28 22:49 | 用户提出 Markdown 与块结构双向转译调研 | 确立 md/textmark 保真边界；tabs、IAL、富表格、callout、AV 等事实；发现 `brute-edit` 盲区；写预调研报告；后段做 R1 独立审计、核查 `d0a2773`、创建 issue #3/#4 | 直接引出 `01a2b319` 的设计讨论；审计结论进入 R1 handover；最终核查进入当前验收 | `63d4e34f`、`bf637a83`、`cd49dd64`、`0d2bfb5d` |
| 2 | Pi `01a2b319-b791-7426-994e-505e01a87748` | 12-27 00:14 → 16:37 | 读取 `01a2b17a` 后，用户提出原子 API 编辑成本问题及自己的 PatchEdit 想法 | 确定显式真实 block ID、操作流/冲突预检、`set` vs `set-container`、计划确认、显式 checkpoint；与 AGY 分工（Gemini 实现、Pi 审查）；审查 R1、修复分页/tb；写 R1 handover | 产出 `feat/block-patch` R1 实现；交接给 `01a2b862` | `58b40510`、`feb6cbf1`、`1212bc15`、`df383bcc` |
| 3 | AGY `c1238cbf-b188-47e3-b80e-bae27731a048` | 12-27 00:55 → 15:32 | 用户让 AGY 阅读 Herdr 中 Pi `01a2b319` 的讨论并给设计建议 | 输出早期设计审查与方案；实装 R1 Phase 1/2、多个 checkpoint；审查 Pi 未提交改动并拆分 `a1ecc25`/`b19721f`；在 `b19721f` 独立复现分页漏块和 `tb` 问题 | R1 代码与复核结论进入 `01a2b319`；独立复现结果进入 R1 修复 | `step:53`、`step:125`、`step:353`、`step:469-477` |
| 4 | Pi `01a2b862-494a-70cc-a785-9d8f32faab47` | 12-28 00:58 → 21:26 | 读取 R1 handover，启动 R1 审查 | 发现并确认 R1 缺陷；用户纠正“块属性 ≠ 行内内容”；确定 md 优先/TextMark 按需、`brute-edit` 保留降级、`get-block-info` 格式提示；用户明确 `@@ text` 忠实源码替换；完成 58 次 Skill 隔离实验并写 R2 handover；审核 `ddcf13a`、最终调整 Skill | 与 `7340d647` 持续协作；58 次实验和 handover 直接触发 `ea0820e6`；最终 Skill 调整成为 `d0a2773` | `ef6ee280`、`264715a2`、`e112d1c6`、`705cb697`、`adb504bf`、`dbd5137d` |
| 5 | AGY `7340d647-b1e4-498e-8441-391501f335bc` | 12-28 01:13 → 18:22 | 读取 Pi `01a2b862` 的 R1 审查意见，用户要求独立评估 | 对齐 R1 分歧；实现 R2 提交 `cc45fcc`、`a0f3151`、`8182457`、`2d23ade`；与 Pi 确认收缩原则，提交 `ab9459f`、`6331894`；主笔 `content-editing-model.md` 与 Skill 重写 `cf082df`、`fe0f600` | R2 实现与文档回流 `01a2b862` 验证；文档原则成为后续 Skill 与实现约束 | `step:64`、`step:143-158`、`step:311`、`step:322-389`、`step:415-521` |
| 6 | AGY `ea0820e6-35ff-479f-ae09-d2dba40b82e8` | 12-28 19:07 → 19:12 | 读取 Pi `01a2b862` 写的 `R2-skill-refinement.HANDOVER.md` | 按 58 次实验结论精简 Skill，提交 `ddcf13a`；记录合并测试/自然触发/真实内核写入未测等缺口 | 交给 `01a2b862` 审核，引出最终调整 `d0a2773` | `step:0`、`step:76` |
| 7 | Pi `01a2bd21-bc9b-70a5-9f2e-e28d49e5dcb8` | 12-28 22:53 → 12-29 | 分支接近完成，用户要求比较当前分支与全局 `siyuan-cli` 0.18.1 | 实机对比行为/体感；整理 Agent interface 案例；发现 `--edit` 格式与 patch 实际格式不一致；本次 session 梳理与整理方案分析 | 产生新的 pending issue；触发本次长任务整合 | `70316953`、`02330e99`、`9508dcfb`、`401f1232` |
| 8 | Pi `01a2c046-2df5-734b-9bee-280ced5ba121` | 12-29 13:29 起 | 用户要求回到日常任务评议目标，指出 Agent 会自然地写出跨块搜索 | [CLI 使用原型与三次隔离试用](block-patch.PROTOTYPE.md)；区分可表达的操作和 Agent 实际走的路径 | 待用户判断使用范围，再定变更 | 基线 `d7fd843` |

### 会话文件与检索

- Pi 会话均位于 `.pi/sessions/`：
  - `2026-12-26T08-31-54-595Z_01a2b17a-56e2-76ec-9391-41c969d0842e.jsonl`（branch endpoints：`eba6fcf2`、`5ccd626e`，默认 `5ccd626e`）
  - `2026-12-26T16-05-36-786Z_01a2b319-b791-7426-994e-505e01a87748.jsonl`
  - `2026-12-27T16-42-58-763Z_01a2b862-494a-70cc-a785-9d8f32faab47.jsonl`
  - `2026-12-28T14-50-34-523Z_01a2bd21-bc9b-70a5-9f2e-e28d49e5dcb8.jsonl`
  - `2026-12-29T05-29-14-486Z_01a2c046-2df5-734b-9bee-280ced5ba121.jsonl`
- AGY 会话位于 `C:\Users\EEG\.gemini\antigravity-cli\brain\<conversation-id>\.system_generated\logs\transcript_full.jsonl`：
  - `c1238cbf-b188-47e3-b80e-bae27731a048`
  - `7340d647-b1e4-498e-8441-391501f335bc`
  - `ea0820e6-35ff-479f-ae09-d2dba40b82e8`
- 读取方式：Pi 使用 `read-pi-session-history`；AGY 使用 `read-antigravity-session-history`（已移动到 `C:\Users\EEG\.pi\agent\skills\#harness\read-antigravity-session-history`）。
- 原 `R1-edit-acceptance.HANDOVER.md` 中的 Pi 检索词保留如下，便于回溯原话：`操作流`、`随机生成ID号`、`技术细节的东西你和他直接讨论即可`、`b19721f`。

### 逐轮因果关系

1. **`01a2b17a` → `01a2b319`**
   `01a2b17a` 确认：Markdown 能写思源笔记但有明确边界；`textmark` 可保留更多结构但不能当通用主编辑格式；`brute-edit` 对 tabs、富表格、IAL、入链存在盲区。用户于是开启 `01a2b319` 讨论“如何让 Agent 便宜地做局部修改，同时不重写整篇”，并明确反对临时 ID 前缀、要求检查操作流和相互依赖。

2. **`01a2b319` ↔ `c1238cbf` → R1**
   `c1238cbf` 读取 `01a2b319` 并给出设计建议，用户提出 md/textmark 与 `set-container` 等边界；之后按“Gemini 实现、Pi 审查”的分工完成 R1。Pi 在真实内核复现两个问题（编辑分页、分隔线 `tb`），修正后写 `R1-edit-acceptance.HANDOVER.md`，因此有下一轮独立审查。

3. **`01a2b862` → `7340d647` → R2**
   `01a2b862` 审查 R1 时发现安全承诺缺口；用户纠正把“行内内容”误当作“块属性”的审查方向；AGY `7340d647` 独立复核并和 Pi 对齐 R2 边界：md 优先、TextMark 按需、`get-block-info` 给出提示、`brute-edit` 保留但降级。因此 R2 不是推倒重来，而是回到原需求的职责分层。

4. **`01a2b862` 用户拍板 → `ab9459f` / `6331894`**
   用户明确反对 CLI 暗设行内语法围栏，接受 Agent 修改 URL、属性等源码并承担后果；因此 `@@ text` 收敛为忠实字面源码替换；`7340d647` 实现，`01a2b862` 复核并修复验证回归。

5. **`01a2b862` → `ea0820e6` → `d0a2773`**
   收缩完成后，用户要求建立读写设计规范和 Skill 分工；`7340d647` 主笔 `content-editing-model.md` 与 Skill 改写；`01a2b862` 用 58 次隔离实验验证哪些提示是 Agent 已知、哪些需保留，写 R2 handover 交给 `ea0820e6`；`ea0820e6` 提交 `ddcf13a`，`01a2b862` 审核并做最终调整。

6. **`01a2bd21`**
   实机对比发现 `--edit` 视图仍是旧格式延续，且 `format` / `editMode` / patch `writeMode` 不完全对齐，形成当前最重要的 pending issue。

## 文档与材料

- [block-patch.TARGET-SPEC.md](block-patch.TARGET-SPEC.md)：经核实并补充后的用户可见行为与验收。
- [block-patch.TEST-RECORDS.md](block-patch.TEST-RECORDS.md)：实机测试记录汇编（含 session / commit 来源）。
- [block-patch.PENDING-ISSUES.md](block-patch.PENDING-ISSUES.md)：剩余问题、限制与验证缺口。
- [R2 调研与结论修正](audit/R2-editing-boundaries.REPORT.md)：历史调研快照（写于 R2 实施前；其中“尚未实施 R2 修复”“get-block-info 提议未实现”描述当时状态，后续实现见 TEST-RECORDS）。
- [R2 行内对照实验](spike/R2-inline-roundtrip.SPIKE.md)：25 对 DOM、11 项 Patch 实测。
- [多块插入探针](spike/R3-multi-block-insert.SPIKE.md)：连续区间替换讨论中的 dev 3.8.10 实测；区分操作 ID、回执 DOM 与实际落位，未实现区间替换。
- [R1 独立核查](audit/R1-edit-acceptance.AUDIT.md)：R1 实机验收矩阵、边界与结论（历史快照）。
- [content-editing-model.md](../../docs/content-editing-model.md)：长期有效的读写设计规范。
- **预调研**：[原始报告](../markdown-block-editing-research/markdown-block-editing-research.REPORT.md) §3.3 行内 IAL、§3.5 Tabs、§3.9–3.11 复杂块、§4 TextMark 写入。§6 记录旧版 CLI，不能据此判断当前分支。
- 相关 Skill：[`skills/siyuan-cli/SKILL.md`](../../../skills/siyuan-cli/SKILL.md)、[edit-content.md](../../../skills/siyuan-cli/recipes/edit-content.md)、[read-content.md](../../../skills/siyuan-cli/recipes/read-content.md)。
- 后续 issue：GitHub #3（Add dedicated Attribute View (database) editing tool）、#4（Research: SiYuan table structure, edit APIs, and siyuan-cli table 支持边界）。

整理前的 `block-patch.METHOD.md`、`handover/*`、`audit/R1-review-and-design-alignment.REPORT.md` 已按 `consolidate-long-task` 收起；如需核对原文，使用 `git show d0a2773:<path>` 或上方 session 索引。
