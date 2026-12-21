# SiYuan kernel compatibility

- **状态**：实施中。第一批代码 checkpoint 为 `0fbc3e5`，后续 fast-pass 改动未提交。工具 dry-run 的 Proxy 复制缺陷已在命令边界修复并隔离验证；用户明确不需要恢复 dev 内容。因果和证据见 [INCIDENT](siyuan-kernel-compatibility.INCIDENT.md)。
- **创建 / 更新**：2026-12-21（UTC+08:00）。
- **工作规范**：`change-based-development` SKILL。
- **分支 / 基线**：`fix/siyuan-kernel-compatibility`，从 `dev` 的 CLI `4a2a993`（0.17.1）切出；上游固定对照 `v3.8.0` 与 `v3.9.0`，本机 `dev` workspace 实测 `3.8.10`。

压缩上下文后先读 [R1 交接](handover/R1-implementation-entry.HANDOVER.md)。从 [TARGET-SPEC](siyuan-kernel-compatibility.TARGET-SPEC.md) 和 [PLAN](siyuan-kernel-compatibility.PLAN.md) 开始。查实现建议读 [METHOD](siyuan-kernel-compatibility.METHOD.md)，查问题和证据读 [AUDIT](siyuan-kernel-compatibility.AUDIT.md)。
