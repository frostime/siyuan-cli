# SiYuan kernel compatibility

- **状态**：实施中。已提交 checkpoint `0fbc3e5`（接口）和 `8b9dccc`（读取/日期/批量上限/dry-run）。`31f4077` 保存 Workspace 诊断和历史回执。本轮选定的剩余修复已全部实现并通过最终验证，随本次提交保存，待审查与合并；非选定字段与恢复排序保持 backlog。用户已确认 SQL 默认 readonly、保留原生其它模式；删除 maxSize 并阻断有属性风险的整篇重写。本地 dev 权限已按用户要求设为 allow。工具 dry-run 的根因及用户不恢复 dev 内容的决定见 [INCIDENT](siyuan-kernel-compatibility.INCIDENT.md)。
- **创建 / 更新**：2026-12-21 / 2026-12-22（UTC+08:00）。
- **工作规范**：`change-based-development` SKILL。
- **分支 / 基线**：`fix/siyuan-kernel-compatibility`，从 `dev` 的 CLI `4a2a993`（0.17.1）切出；上游固定对照 `v3.8.0` 与 `v3.9.0`，本机 `dev` workspace 实测 `3.8.10`。

接手先读 [TARGET-SPEC](siyuan-kernel-compatibility.TARGET-SPEC.md) 和 [PLAN](siyuan-kernel-compatibility.PLAN.md)。[R1 交接](handover/R1-implementation-entry.HANDOVER.md) 已消费，只记录开始实现前的历史状态，不代表当前工作树。查实现建议读 [METHOD](siyuan-kernel-compatibility.METHOD.md)，查问题和证据读 [AUDIT](siyuan-kernel-compatibility.AUDIT.md)。
