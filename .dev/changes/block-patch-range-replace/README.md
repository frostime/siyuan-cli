# Block Patch：连续同级区间替换（`@@ replace`）

- 使用 `change-based-development`；状态：**ongoing · 候选提案，待排期（不阻塞当前版本）**。不使用 `lai`，未决项记录在本目录 `issues/`。
- 创建 / 更新：2026-12-29 +08:00。当前从 [block-patch-agent-workflow](../block-patch-agent-workflow/README.md) 拆出，父 change 为 [block-patch](../block-patch/README.md)。
- 关联 change：
  - 父 change：[block-patch](../block-patch/README.md)（R1/R2 基线与核心写入边界）
  - 兄弟 change：[block-patch-agent-workflow](../block-patch-agent-workflow/README.md)（当前优先推进的读写视图、反馈与 Help/Skill 改进，不包含本能力）
- 会话记录：
  - `2026-12-29 15:08 +08:00` - Agent from Pi, session `01a2c046-2df5-734b-9bee-280ced5ba121`（提出区间替换方向并完成多块插入探针）
  - `2026-12-29 17:11 +08:00` - Agent from Antigravity, session `1ee73d63-9ec9-4a83-8a23-3328fcef810f`（从 `block-patch-agent-workflow` 拆出独立 change 并沉淀未决 issue）

## 从这里开始

压缩上下文或新开会话先读 [R1 讨论前交接](handover/R1-pre-design-entry.HANDOVER.md)，再依次查看：

1. [目标与范围](block-patch-range-replace.TARGET-SPEC.md)：动机、典型案例、已认可方向与明确排除项。
2. [Issue 01 · 语义、冲突与安全边界](issues/01-semantics-and-safety-boundaries.md)：同级区间规则、普通子树检查与操作冲突。
3. [Issue 02 · 执行顺序、写后验证与失败恢复](issues/02-execution-verification-and-recovery.md)：先插后删策略、回执 DOM 核对限制与部分写入善后。

实机前置证据见父目录 [多块插入探针](../block-patch/spike/R3-multi-block-insert.SPIKE.md)（dev 3.8.10 四组实测，仅验证 `insertBlock` 回执 DOM 含新增 ID，不代表完整区间替换已验证）。待 `block-patch-agent-workflow` 完成联验后再决定是否进入本 change 的正式工程设计与实现。
