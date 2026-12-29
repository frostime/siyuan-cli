# Block Patch：Agent 日常读写体验

- 使用 `change-based-development`；状态：**ongoing · 设计草案，未授权实施**。lai #46，父任务 #44。
- 父 change：[block-patch](../block-patch/README.md)。本单元在同一分支 `feat/block-patch` 上，以 `d7fd843` 的运行代码为基线，不是另开 Git 分支。
- 创建 / 更新：2026-12-29 +08:00。Pi session `01a2c046-2df5-734b-9bee-280ced5ba121`；方案讨论参考 AGY Gemini Neon High `1ee73d63-9ec9-4a83-8a23-3328fcef810f`。

## 从这里开始

新会话先读 [R1 交接：继续设计评议](handover/R1-design-review.HANDOVER.md)。已知限制和待确认项以当前 PLAN 与 SHAPE 为准。

1. [目标和使用样例](block-patch-agent-workflow.TARGET-SPEC.md)：判断读取结果能否直接支持用户任务，区分已认可的方向和待定项。
2. [代码与测试设计](block-patch-agent-workflow.SHAPE.md)：A1 运行行为、compact / JSON 契约、读时风险提示候选，另列可选的区间替换。
3. [Help 与文档设计](block-patch-agent-workflow.AUTHORING.md)：A2 CLI Help 与 A3 随包 Skill / 文档各自的范围、示例及验证方式。
4. [计划与验收](block-patch-agent-workflow.PLAN.md)：本轮做什么、何时停下、如何判断 Agent 真能用。

父目录保留 R1/R2 实现记录、[上一版原型的三次试用](../block-patch/block-patch.TEST-RECORDS.md#旧原型的三次-agent-试用)及[多块插入探针](../block-patch/spike/R3-multi-block-insert.SPIKE.md)。旧版 `type ID | body` 是历史对照，不是本轮展示格式。设计评议和后续验证记在本单元，不回填父目录。现行跨工具约定见[读写设计规范](../../docs/content-editing-model.md)。
