# Block patch

- 使用 `change-based-development`；状态：R1 + R2 加固与 `@@ text` 忠实源码收缩完成（357/357 测试通过），待用户体验验收与合并决策。任务：lai #44。
- 创建：2026-12-27 09:16 +08:00；更新：2026-12-28 16:52 +08:00。
- 分支 `feat/block-patch`，基线 `main` 的 `10661ad`。先读 [目标与验收](block-patch.TARGET-SPEC.md)，再读 [实施边界](block-patch.METHOD.md)。
- **继续审查先读**：[R2 调研与结论修正](audit/R2-editing-boundaries.REPORT.md)（操作职责、Tabs、格式提示、未解决问题）和 [R2 行内对照实验](spike/R2-inline-roundtrip.SPIKE.md)（25 对 DOM、11 项 Patch）。
- **预调研**：[原始报告](../markdown-block-editing-research/markdown-block-editing-research.REPORT.md) §3.3 行内 IAL、§3.5 Tabs、§3.9–3.11 复杂块、§4 TextMark 写入。§6 记录旧版 CLI，不能据此判断当前分支。
- **历史材料**：[R1 交接](handover/R1-edit-acceptance.HANDOVER.md)、[独立核查](audit/R1-edit-acceptance.AUDIT.md)、[交叉审查初稿](audit/R1-review-and-design-alignment.REPORT.md)。关于整块替换、格式判定和折叠标题，请对照 R2 报告。
