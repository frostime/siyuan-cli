# Issue 02：执行顺序、写后验证与失败恢复

状态：**resolved**（2026-12-29 与用户确认，且多容器与自折叠标题边界已由 [R1-container-and-mixed-insert.SPIKE.md](../spike/R1-container-and-mixed-insert.SPIKE.md) 实机实证）

## 1. 执行顺序与锚点选择（已敲定）

- 沿用现有 [executor.ts](../../../../src/tool/patch/executor.ts) 的**全局两阶段流水线**：
  1. **非破坏性阶段**：先执行全部 `update`（`batchUpdateBlock` + `batchSetBlockAttrs`），再执行全部 `insert`（普通 `before`/`after`/`prepend`/`append` 以及每个 `replace` 对应的单次 `block.insertBlock({ nextID: rep.startId, data: rep.data, dataType: 'markdown' })`）。
  2. **统一删前门禁（`beforeDeletes` → `verifyExecutedPlan(..., phase: 'pre-delete')`）**：全部新块均已落位并通过严格验证后，才进入删除阶段。
  3. **删除与终验阶段**：逐个执行 `block.deleteBlock`（包括普通 `delete` 与每个 `replace` 的 `[start..end]` 直属旧块），最后执行 `phase: 'post-delete'` 核对旧块消失且新块与更新块存活。
- 只要任一 `replace`（或同批其他插入/更新）的删前验证不通过，**整批零删除**。
- 多容器与自折叠标题边界已通过 `dev` `3.8.10` 实机探针与上游 `kernel/model/transaction.go` 源码互证：在 `d`/`b`/`l`/`i`（普通与任务）/`s`（col 与 row）/`callout`/`tab` 以及自折叠标题相邻位置下，`insertBlock(nextID: start)` 均精确落位、不触发 `previousID` 折叠重定向。

## 2. 多块插入的删前验证契约（已敲定）

- 新增轻量 BlockDOM 顶层解析器，解析 `insertBlock` 回执 `doOperations[0].data` 中 `depth === 0` 的顶层 `data-node-id` 有序列表，写入执行记录 `createdBlockIds`（取代当前只提取首个 `op.id` 的做法）。
- 删前门禁对每个 `replace` 强制核对四项（任一项不通过即**停删**）：
  1. 回执 DOM 成功解析出 `>= 1` 个顶层新块 ID，且首项等于 `doOperations[0].id`；
  2. 实时树（`getDocBlocksOrders` + `getBlockTreeInfos`）中每个顶层新块 ID 均存在且 `parentID === rep.parentId`；
  3. 在实时 `parentId` 的直属子块序列中，预期旧间隙 `(leftBound, rep.startId)` 内的实际块列表与回执解析出的顶层新块 ID 列表**完全一一相等（数量、成员、顺序一致）**；
  4. 读取新插入顶层块的 live kramdown，核对输入 Markdown 的首尾非围栏非空行确实落入新块（防止内核静默解析为空块或截断）。

## 3. 中途失败与「新旧并存」报告（已敲定）

- 当删前门禁触发停删时，抛出 `PATCH_VERIFICATION_FAILED`（非零退出），结构化 `details` 明确给出：
  - `writesOccurred: true`、`partial: true`、`state: 'inserted_not_deleted'`；
  - `insertedByReplace`：按每个 `replace` 列出已插入的新块顶层 ID 列表、对应区间及被跳过未删除的旧块 ID 列表；
  - 完整 `completed`、`skipped` 与 `verification.issues`；
  - 明确恢复提示：计划已消耗绝不重放，先执行 `tool get-block-content <doc-id> --edit true` 查看现场，再按需清理多余新块或旧块。
- `checkpoint-doc` 保持与现有高风险操作（`delete` / `set-container`）一致：在预览中强提示建议先执行 `siyuan-cli tool checkpoint-doc <doc-id>`，不硬性阻断。
