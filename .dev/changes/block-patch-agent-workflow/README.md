# Block Patch：Agent 日常读写体验

- 使用 `change-based-development`；状态：**done · A1/A2/A3、第一性 Skill 重构与多轮黑盒/One-Pass 实机验收均已完成并合入 `quasi-main`**。lai #46，父任务 #44。
- 关联 change：
  - 父 change：[block-patch](../block-patch/README.md)（done，已合入 `quasi-main`）。
  - 独立拆出的兄弟 change：[block-patch-range-replace](../block-patch-range-replace/README.md)（连续同级区间替换 `@@ replace`，done，已合入 `quasi-main` `273dd68`）。
- 创建 / 更新：2026-12-29 +08:00。
- 会话记录：
  - `2026-12-29 13:29 +08:00` - Agent from Pi, session `01a2c046-2df5-734b-9bee-280ced5ba121`（设计起草与 R1 交接，已退役）
  - `2026-12-29 17:02 +08:00` - Agent from Antigravity, session `1ee73d63-9ec9-4a83-8a23-3328fcef810f`（完成 A1/A2/A3、3 组黑盒 UAT、按 `skill-creator`/`i-ve-known-it` 完成 Skill 第一性重构与 6/6 One-Pass 实机盲操压测并合入 `quasi-main`）

## 从这里开始

新会话直接按以下文档进入 A1 → A2 → A3（[R1 交接](handover/R1-design-review.HANDOVER.md)已消费）：

1. [目标和使用样例](block-patch-agent-workflow.TARGET-SPEC.md)：判断读取结果能否直接支持用户任务。
2. [代码与测试设计](block-patch-agent-workflow.SHAPE.md)：已锁定的 A1 运行行为、compact / JSON 契约与读时风险提示（I6）。
3. [Help 与文档设计](block-patch-agent-workflow.AUTHORING.md)：A2 CLI Help 与 A3 随包 Skill / 文档各自的范围、示例及验证方式。
4. [计划与验收](block-patch-agent-workflow.PLAN.md)：分阶段实施顺序、退出条件与联验标准。
5. [独立黑盒 Subagent 联验记录](block-patch-agent-workflow.UAT-RECORDS.md)：3 组 `flash` 黑盒实机结果与修复项。

父目录保留 R1/R2 实现记录、[上一版原型的三次试用](../block-patch/block-patch.TEST-RECORDS.md#旧原型的三次-agent-试用)及[多块插入探针](../block-patch/spike/R3-multi-block-insert.SPIKE.md)。旧版 `type ID | body` 是历史对照，不是本轮展示格式。设计评议和后续验证记在本单元，不回填父目录。现行跨工具约定见[读写设计规范](../../docs/content-editing-model.md)。
