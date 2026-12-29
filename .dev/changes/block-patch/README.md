# Block patch

- 使用 `change-based-development`；状态：**done · R1/R2 及子 change 均已实现验收并合入 `quasi-main`（待发版前 README 润色与合入 `main`）** · lai #44。
- 创建：2026-12-27 09:16 +08:00；整理：2026-12-29 +08:00。分支 `feat/block-patch`，基线 `main` 的 `10661ad`。
- 整理前快照：`2f8c0eb`。旧原型全文可用 `git show 2f8c0eb:.dev/changes/block-patch/block-patch.PROTOTYPE.md` 回查；更早的 R1/R2 原始交接见 `d0a2773`。

## 目标与现状

用户希望 Agent 在原笔记上做局部修改时，少查块关系、少抄正文、少编排写入。思源的部分结构无法无损转成普通 Markdown，因此 R1/R2 用真实块 ID 表达位置，用单块源码差异或完整新正文表达修改，并在执行前检查整批操作。用户确认的边界和原话见[父任务目标](block-patch.TARGET-SPEC.md)。

R2 采用普通内容优先 MD、必要时 TextMark 的规则。`@@ text` 可以跨行但不跨块，不屏蔽 URL、引用或行内属性；`@@ set` / `update-block` 由调用方提供完整正文。计划确认与权限审批、显式 `checkpoint-doc` 互相独立。现行契约见[读写设计规范](../../docs/content-editing-model.md)。

**子 change 均已完成并合入 `quasi-main`**：日常读写体验 [block-patch-agent-workflow](../block-patch-agent-workflow/README.md)（lai #46，done）与连续同级区间替换 [block-patch-range-replace](../block-patch-range-replace/README.md)（`@@ replace`，done）。旧基线 `d7fd843` 的读写选源不一致与确认摩擦均已在子 change 中闭环解决，并经多轮独立黑盒与 6 场景 One-Pass 压测验证。父目录保留[验证记录](block-patch.TEST-RECORDS.md)与[当时的问题清单](block-patch.PENDING-ISSUES.md)作为历史快照。

## 历史会话索引

| 顺序 | Session | 时间（+08:00） | 触发原因 / 前置输入 | 产出与决定 | 因果去向 | 关键 entry / step |
|---|---|---|---|---|---|---|
| 1 | Pi `01a2b17a-56e2-76ec-9391-41c969d0842e`（旁支 `eba6fcf2`） | 12-26 16:37 → 12-28 22:49 | 用户提出 Markdown 与块结构双向转译调研 | 确立 md/textmark 保真边界；tabs、IAL、富表格、callout、AV 等事实；发现 `brute-edit` 盲区；写预调研报告；后段做 R1 独立审计、核查 `d0a2773`、创建 issue #3/#4 | 直接引出 `01a2b319` 的设计讨论；审计结论进入 R1 handover；最终核查进入当前验收 | `63d4e34f`、`bf637a83`、`cd49dd64`、`0d2bfb5d` |
| 2 | Pi `01a2b319-b791-7426-994e-505e01a87748` | 12-27 00:14 → 16:37 | 读取 `01a2b17a` 后，用户提出原子 API 编辑成本问题及自己的 PatchEdit 想法 | 确定显式真实 block ID、操作流/冲突预检、`set` vs `set-container`、计划确认、显式 checkpoint；与 AGY 分工（Gemini 实现、Pi 审查）；审查 R1、修复分页/tb；写 R1 handover | 产出 `feat/block-patch` R1 实现；交接给 `01a2b862` | `58b40510`、`feb6cbf1`、`1212bc15`、`df383bcc` |
| 3 | AGY `c1238cbf-b188-47e3-b80e-bae27731a048` | 12-27 00:55 → 15:32 | 用户让 AGY 阅读 Herdr 中 Pi `01a2b319` 的讨论并给设计建议 | 输出早期设计审查与方案；实装 R1 Phase 1/2、多个 checkpoint；审查 Pi 未提交改动并拆分 `a1ecc25`/`b19721f`；在 `b19721f` 独立复现分页漏块和 `tb` 问题 | R1 代码与复核结论进入 `01a2b319`；独立复现结果进入 R1 修复 | `step:53`、`step:125`、`step:353`、`step:469-477` |
| 4 | Pi `01a2b862-494a-70cc-a785-9d8f32faab47` | 12-28 00:58 → 21:26 | 读取 R1 handover，启动 R1 审查 | 发现并确认 R1 缺陷；用户纠正“块属性 ≠ 行内内容”；确定 md 优先/TextMark 按需、`brute-edit` 保留降级、`get-block-info` 格式提示；用户明确 `@@ text` 忠实源码替换；完成 58 次 Skill 隔离实验并写 R2 handover；审核 `ddcf13a`、最终调整 Skill | 与 `7340d647` 持续协作；58 次实验和 handover 直接触发 `ea0820e6`；最终 Skill 调整成为 `d0a2773` | `ef6ee280`、`264715a2`、`e112d1c6`、`705cb697`、`adb504bf`、`dbd5137d` |
| 5 | AGY `7340d647-b1e4-498e-8441-391501f335bc` | 12-28 01:13 → 18:22 | 读取 Pi `01a2b862` 的 R1 审查意见，用户要求独立评估 | 对齐 R1 分歧；实现 R2 提交 `cc45fcc`、`a0f3151`、`8182457`、`2d23ade`；与 Pi 确认收缩原则，提交 `ab9459f`、`6331894`；主笔 `content-editing-model.md` 与 Skill 重写 `cf082df`、`fe0f600` | R2 实现与文档回流 `01a2b862` 验证；文档原则成为后续 Skill 与实现约束 | `step:64`、`step:143-158`、`step:311`、`step:322-389`、`step:415-521` |
| 6 | AGY `ea0820e6-35ff-479f-ae09-d2dba40b82e8` | 12-28 19:07 → 19:12 | 读取 Pi `01a2b862` 写的 `R2-skill-refinement.HANDOVER.md` | 按 58 次实验结论精简 Skill，提交 `ddcf13a`；记录合并测试/自然触发/真实内核写入未测等缺口 | 交给 `01a2b862` 审核，引出最终调整 `d0a2773` | `step:0`、`step:76` |
| 7 | Pi `01a2bd21-bc9b-70a5-9f2e-e28d49e5dcb8` | 12-28 22:53 → 12-29 | 分支接近完成，用户要求比较当前分支与全局 `siyuan-cli` 0.18.1 | 实机对比行为/体感；整理 Agent interface 案例；发现 `--edit` 格式与 patch 实际格式不一致；本次 session 梳理与整理方案分析 | 产生新的 pending issue；触发本次长任务整合 | `70316953`、`02330e99`、`9508dcfb`、`401f1232` |
| 8 | Pi `01a2c046-2df5-734b-9bee-280ced5ba121` | 12-29 13:29 起 | 用户要求回到日常任务评议目标，指出 Agent 会自然地写出跨块搜索 | [三次隔离试用](block-patch.TEST-RECORDS.md#旧原型的三次-agent-试用)、多块插入实测；与 AGY `1ee73d63` 讨论编辑视图 | 转入子任务 #46，未改运行代码 | 运行基线 `d7fd843`，原型留底 `2f8c0eb` |
| 9 | AGY `1ee73d63-9ec9-4a83-8a23-3328fcef810f` | 12-29 15:39 → 21:30 | 接手 Pi `01a2c046` 交接推进子任务 #46，并拆出 `block-patch-range-replace` | 落地 A1/A2/A3 与 3 组黑盒 UAT；独立设计、实机探针并实现 `@@ replace` 与 2 组黑盒 UAT；按 `skill-creator`/`i-ve-known-it` 重构 Skill 与 `--help` 并通过 `deepseek-v4.1-flash` 6/6 One-Pass 实机盲操压测 | 全套合入 `quasi-main`，三个 change 与 lai #44/#46 收敛为 `done` | `299d0ef`、`273dd68` |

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
  - `1ee73d63-9ec9-4a83-8a23-3328fcef810f`（子任务：`step:25` 读时入链提示，`step:50` 容器标记与多行正文；候选意见，不是用户决策）
- 读取方式：Pi 使用 `read-pi-session-history`；AGY 使用 `read-antigravity-session-history`（已移动到 `C:\Users\EEG\.pi\agent\skills\#harness\read-antigravity-session-history`）。
- 原 `R1-edit-acceptance.HANDOVER.md` 中的 Pi 检索词保留如下，便于回溯原话：`操作流`、`随机生成ID号`、`技术细节的东西你和他直接讨论即可`、`b19721f`。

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
