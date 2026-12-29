# Block Patch Range Replace：独立黑盒实机联验记录（UAT）

- 日期：2026-12-29 · 分支：`feat/block-patch-range-replace`（`890aaf9`）· 环境：SiYuan `dev` `3.8.10`（`TEMP` 临时夹具，验收后已删除且 SQL 复查 `0 rows`）
- 方法：派发 2 组独立 `flash` 黑盒 Subagent（`range-uat-tester`），严禁读取 `src/`、`tests/`、`.dev/`、`skills/`，仅通过构建后的 `node bin/siyuan.mjs`（含 `--help`、`skill read`、`tool ...`）完成真实编辑任务。

## 验收结果汇总

| 组别 | 覆盖场景 | 结果 | 关键指标 |
|---|---|---|---|
| **UAT-1** | 7 段会议纪要改 3 段 + 中间保留带入链 `P5`；附录 2 段含 `inline-memo` 混编 MD+TextMark 合并为 1 段 | ✅ **一次通过** | 单批 4 操作（3× `@@ replace` + 1× `@@ set`），主动 `checkpoint-doc`，`--confirm` 零报错；`P5` 原 ID 与 `backlinks=1` 保留，`inline-memo` 无损保留 |
| **UAT-2** | `start === end` 单块拆「段落+列表」；引用块 `b` 内替换连续 2 段；列表 `l` 内替换中间 2 项为 3 项；受保护 `custom-owner` 区间硬拒绝后再安全绕开 | ✅ **一次通过** | 先触发 `REPLACE_HAS_PROTECTED_ATTRS` 零写入硬拒绝（精准点出 `wngslo1 (custom-owner)` 与拆分提示）；随后单批 6 操作（3× `@@ replace` + 3× `@@ set`）预览并 `--confirm` 全部精准落位，`custom-owner` 属性完整保留 |

## 发现与顺手微调

1. **单块区间警告措辞微调**：UAT-2 指出用 `@@ replace id..id` 做「单段落拆成段落+列表」时，原提示 `use @@ set <id> to keep its ID` 略容易让读者误以为 `@@ set` 也能拆分。已微调 `src/tool/patch/planner.ts` 为 `use @@ set <id> only for single-block in-place edits that keep the ID`。
2. **其他观察**：两组均一次正确使用 PowerShell `'@stdin'` 引号规范（无 splatting 报错），均主动先建 `checkpoint-doc`，且无误用 `--dry-run`。
