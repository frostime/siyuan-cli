# Block Patch：连续同级区间替换（`@@ replace`）

- 使用 `change-based-development`；状态：**done · 已实现并通过黑盒实机联验，合入 `quasi-main`**。不使用 `lai`，未决项记录在本目录 `issues/`。
- 创建 / 更新：2026-12-29 +08:00。当前从 [block-patch-agent-workflow](../block-patch-agent-workflow/README.md) 拆出，父 change 为 [block-patch](../block-patch/README.md)。
- 关联 change：
  - 父 change：[block-patch](../block-patch/README.md)（R1/R2 基线与核心写入边界）
  - 兄弟 change：[block-patch-agent-workflow](../block-patch-agent-workflow/README.md)（done，已完成 A1/A2/A3、第一性 Skill 重构及黑盒/One-Pass 联验，已合入 `quasi-main`）
- 会话记录：
  - `2026-12-29 15:08 +08:00` - Agent from Pi, session `01a2c046-2df5-734b-9bee-280ced5ba121`（提出区间替换方向并完成多块插入探针）
  - `2026-12-29 17:11 +08:00` - Agent from Antigravity, session `1ee73d63-9ec9-4a83-8a23-3328fcef810f`（拆出独立 change、完成多容器与 MD+TextMark 混编实机探针、敲定 Issues 01/02 并起草 SHAPE）

## 从这里开始

1. [目标与范围](block-patch-range-replace.TARGET-SPEC.md)：动机、典型案例、已认可方向与明确排除项。
2. [工程设计（SHAPE）](block-patch-range-replace.SHAPE.md)：改动面、DSL 解析、冲突与安全规则、回执 DOM 解析、删前门禁与验收计划。
3. [黑盒实机联验记录（UAT）](block-patch-range-replace.UAT-RECORDS.md)：2 组独立 `flash` 黑盒测试在 `dev` `3.8.10` 的完整验收记录。
4. [补充探针 R1](spike/R1-container-and-mixed-insert.SPIKE.md)：`dev` 3.8.10 实测 11 组（MD+TextMark 混编、`s`/`callout`/`i`/任务项/`l`/`tab`/自折叠标题相邻）+ 上游 `doInsert0` 源码对照。
5. [Issue 01 · 语义、冲突与安全边界](issues/01-semantics-and-safety-boundaries.md)（resolved）与 [Issue 02 · 执行顺序、写后验证与失败恢复](issues/02-execution-verification-and-recovery.md)（resolved）。
6. [Issue 03 · 后续调研：不透明/静态类块放宽评估](issues/03-future-opaque-block-relaxation.md)（deferred，不阻塞首版）。
7. 历史交接：[R1 讨论前交接](handover/R1-pre-design-entry.HANDOVER.md)（consumed）。

另见父目录前置探针 [R3-multi-block-insert.SPIKE.md](../block-patch/spike/R3-multi-block-insert.SPIKE.md)。
