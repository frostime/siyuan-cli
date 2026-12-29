# Block Patch Range Replace：工程设计（SHAPE）

状态：**implemented · 已验收**
基线：`quasi-main`（`26b79c8`）· 依据：[TARGET-SPEC](block-patch-range-replace.TARGET-SPEC.md)、[Issue 01](issues/01-semantics-and-safety-boundaries.md)、[Issue 02](issues/02-execution-verification-and-recovery.md)、[R1 实机探针](spike/R1-container-and-mixed-insert.SPIKE.md) 与 [content-editing-model.md](../../docs/content-editing-model.md)。

## 1. 设计目标与最小改动面

在不引入本地 Markdown/Lute 解析器、不改变现有权限审批机制、不破坏已有 `StoredEditPlan` / `tool patch` 契约的前提下，为 `tool patch` 增加纯连续同级区间替换原语：

```text
@@ replace <start-id>..<end-id>
<new markdown or mixed markdown+textmark>
```

### 文件改动清单

| 文件 | 职责 |
|---|---|
| `src/tool/patch/types.ts` | 新增 `'replace'` 动词、`ParsedReplaceOp`、`ResolvedReplaceOp`、`PlanRiskFlag` 增 `'has-replace'`、`StoredEditPlan.summary.replaces`、`ExecutedStepRecord.receiptParsed`（可选） |
| `src/tool/patch/parser.ts` | 解析 `@@ replace <start-id>..<end-id>`（拒绝多余修饰符、拒绝空正文、允许 `start === end`、支持围栏内忽略 `@@ `） |
| `src/tool/patch/dom-receipt.ts`（新） | 纯函数 `extractTopLevelDomBlockIds(domHtml)`：按 `<div>` 嵌套深度提取 `depth === 0` 顶层块元素的 `data-node-id` 有序列表 |
| `src/tool/patch/planner.ts` | 区间端点与同父正序校验、顺序无关冲突校验、递归子树安全检查、指纹登记、展开为 `insertBlock(nextID: start)` + 逐块 `deleteBlock`、确认前新鲜度与入链复检 |
| `src/tool/patch/executor.ts` | 利用 `extractTopLevelDomBlockIds` 从 `insertBlock` / `appendBlock` / `prependBlock` 回执 DOM 提取完整顶层新块 ID；保持全局 `updates → inserts → beforeDeletes → deletes` 顺序 |
| `src/tool/patch/verify.ts` | 在 `phase === 'pre-delete'` 强验每个 `ResolvedReplaceOp` 的回执顶层 ID、父容器、`(leftBound, startId)` 精确间隙相等及首尾非空行保真；在 `phase === 'post-delete'` 核对所有被替换旧块消失且新块存活；停删时输出 `state: 'inserted_not_deleted'` 与 `insertedByReplace` |
| `src/tool/builtins/patch.ts` | 预览渲染（`REPLACE <start>..<end>`、直属/总块数、身份重建警告、单块提示）、JSON `actions` 预览、审批载荷适配、`--apply` 阻断高风险 `replace`、`--help` 文案（独立提交） |
| `tests/patch-planner-executor.test.ts` + `tests/patch-range-replace.test.ts`（新） | 覆盖解析、冲突、安全检查、DOM 回执解析、执行、删前停删恢复与新鲜度复检 |
| `skills/siyuan-cli/` + `.dev/docs/content-editing-model.md` | 独立提交更新 Skill 与编辑模型文档（`README.md` / `README.zh-CN.md` 仍延后到 `quasi-main → main` 发版前） |

---

## 2. 关键模块与精确契约

### 2.1 解析器（`src/tool/patch/parser.ts`）

- 头行：`@@ replace <start-id>..<end-id>`
- 规则：
  - `tokens.length !== 1` → `INVALID_HEADER`（提示：`Usage: @@ replace <start-id>..<end-id>`；不接受 `md`/`textmark` 修饰符）。
  - 按 `..` 拆成恰好两段，两端均需匹配 `BLOCK_ID_PATTERN` → 否则 `INVALID_RANGE`（若只给了单个合法 ID，hint 明确提示 `Use @@ set <id> to keep its ID, or @@ replace <id>..<id> to replace/split it.`）。
  - 正文去首尾空行后为空 → `EMPTY_CONTENT`（提示删除用 `@@ delete`）。

### 2.2 规划器（`src/tool/patch/planner.ts`）

#### (a) 版本与树加载
- `hasStructural` 包含 `o.verb === 'replace'` → 要求内核版本 `>= 3.8.8`。
- `startId`、`endId` 均必须存在于 `tree.orderSet` 且不能等于 `docId`（否则 `DOCUMENT_ROOT_FORBIDDEN` 或 `BLOCK_NOT_IN_DOCUMENT`）。
- 校验 `startParentId === endParentId`（否则 `REPLACE_DIFFERENT_PARENTS`）与 `startIdx <= endIdx`（否则 `REPLACE_INVALID_ORDER`）。
- 计算 `replacedIds = siblings.slice(startIdx, endIdx + 1)`，以及 `allSubtreeIds = replacedIds` 加上每个直属块的全部物理后代，全部加入 `contentIds` 走 `fetchBlockContentsStrict`（任一块缺失/被权限过滤则 fail-closed）。
- 将 `parentId` 也加入 `contentIds`（保障父容器指纹完整）。

#### (b) 顺序无关冲突检查
设 `replace` 覆盖物理区间 `[startIdx..endIdx]`（父容器 `parentId`），其 `subtreeSet = new Set(allSubtreeIds)`，占用两个边界间隙 `(parentId, startIdx)` 与 `(parentId, endIdx + 1)`：
- **与其他 `replace`**：
  - 同父容器且区间有交集 → `OVERLAPPING_REPLACE_OPS`；
  - 同父容器且紧邻（`a.endIdx + 1 === b.startIdx`）→ `ADJACENT_REPLACE_OPS`（hint：`Merge adjacent ranges into a single @@ replace <first>..<last>.`）；
  - 任一 `replace` 的 `parentId` 落在另一 `replace` 的 `subtreeSet` 内（祖先-后代嵌套替换）→ `DEPENDENCY_CONFLICT`。
- **与其他操作（`text`/`set`/`set-container`/`before`/`after`/`prepend`/`append`/`delete`）**：
  - 目标在 `subtreeSet` 内 → `DEPENDENCY_CONFLICT`；
  - `insert` 的规范物理槽位（`resolveInsertSlot`）命中 `(parentId, startIdx)` 或 `(parentId, endIdx + 1)` → `AMBIGUOUS_REPLACE_BOUNDARY`（hint：`Include the new content directly inside @@ replace <start>..<end>.`）；
  - `delete` 或 `set-container` 的目标是 `parentId` 或其物理祖先 → `DEPENDENCY_CONFLICT`。
- **允许**：不相邻的两个 `replace` 夹着存活中间块（如 `replace P1..P4` + `set P5` + `replace P6..P7`）。

#### (c) 递归子树安全检查与父容器校验
1. 父容器插入兼容性：调用 `validateInsertForParent({ parentType, content: op.content })`（拒绝 `tabs`/`mindmap`/`mindmap_item` 作为共同父容器；`parentType === 'l'` 时要求新内容为单个合法列表）。
2. 入链检查：对 `allSubtreeIds` 调 `checkInboundRefs`：
   - `truncated === true` → `REFS_CHECK_TRUNCATED`（fail-closed）；
   - `refTargetIds.length > 0` → `REPLACE_HAS_INBOUND_REFS`（列出前 5 个被引用块 ID，提示拆分 `replace` 并用 `@@ set <id>` 绕开保留身份）。
3. 逐块遍历 `allSubtreeIds`：
   - 不透明/不可安全重建类型：`OPAQUE_ANCHOR_ONLY_TYPES.has(type) || type === 't' || type === 'tabs' || type === 'tab'` → 收集进 `unsupportedBlocks` → `REPLACE_HAS_UNSUPPORTED_BLOCKS`（`tb` 允许）。
   - 受保护块级属性：收集 `attrs` 与末尾块 IAL 键，排除 `id`、`updated`、`fold`、`heading-fold`；若仍有剩余键（含 `custom-*`、`bookmark`、`name`、`alias`、`memo`、`style` 及不可恢复 IAL）→ 收集进 `protectedAttrBlocks` → `REPLACE_HAS_PROTECTED_ATTRS`。
   - 折叠属性提示：若存在 `fold` 或 `heading-fold`，记录计数，不拒绝，追加到警告。
   - **明确不做**：不检查 `spans.ial`，不拒绝 `cap.mode === 'textmark'` 的富内联，不扫描新正文中的自引用。
4. 风险标记与警告：
   - `riskFlags.add('has-replace')`、`riskFlags.add('has-structural-writes')`；
   - `highRisk = riskFlags.has('has-delete') || riskFlags.has('has-set-container') || riskFlags.has('has-replace')`（永远不走 `--apply` 直通）；
   - 生成清晰预览警告：
     - 若 `replacedIds.length === 1`：`Replace 1 block (${startId}, ${totalRemovedCount} total block(s)) — old block ID(s) will be destroyed; use @@ set ${startId} to keep its ID.`
     - 否则：`Replace ${replacedIds.length} sibling block(s) (${startId}..${endId}, ${totalRemovedCount} total block(s)) — all old block IDs in this range will be destroyed and recreated.`
     - 若有折叠块，追加 `Fold state on N block(s) will be reset.`
5. 指纹登记与确认前复检：
   - `recordFingerprint(parentId, { includeDescendants: true })`；
   - 对 `replacedIds` 与所有后代调用 `recordFingerprint(id, { includeDescendants: true })`；
   - 在 `verifyPlanFreshness` 中，除逐块核对指纹外，对每个 `ResolvedReplaceOp` 的实时区间子树重新执行 `checkInboundRefs`（若截断或出现新增入链，标记 `stale` 并阻断执行）。

#### (d) 底层端点调用编排（`buildOrderedEndpointCalls`）
严格保持现有全局阶段顺序：
1. `updates`（`block.batchUpdateBlock` + `attr.batchSetBlockAttrs`）；
2. `inserts`（普通 `before`/`after`/`prepend`/`append`，然后按声明顺序依次为每个 `replace` 生成 `block.insertBlock({ nextID: rep.startId, data: rep.data, dataType: 'markdown' })`，对应 `callOpIndices` 为 `rep.opIndex`）；
3. `deletes`（普通 `delete`，然后为每个 `replace` 的 `rep.replacedIds` 依次生成 `block.deleteBlock({ id })`，对应 `callOpIndices` 为 `rep.opIndex`）。

> 为什么不会与同父容器内其他操作互相漂移？因为冲突检查禁止相邻 `replace`、禁止在 `replace` 边界间隙做 `insert`、禁止删除 `replace` 区间内或父容器块；执行插入时所有原有兄弟都尚未删除，因此每个 `nextID: rep.startId` 都锚定在稳定存活的原始首块上，间隙 `(leftBound, rep.startId)` 互不重叠。

---

### 2.3 回执 DOM 解析与执行器（`dom-receipt.ts` & `executor.ts`）

`extractTopLevelDomBlockIds(domHtml: string): string[]`：
- 扫描 HTML 字符串（跳过 `<!-- ... -->` 注释及标签属性引号内的 `>`），维护 `<div>` 标签深度：
  - 遇 `<div\b...>`（非自闭合）：若 `depth === 0`，从属性提取 `data-node-id="..."`（校验 `BLOCK_ID_PATTERN`）并按序去重加入结果；`depth++`。
  - 遇 `</div>`：`depth = Math.max(0, depth - 1)`。
- 在 `executor.ts` 中，`extractCreatedIdsFromTransactions(response)` 升级为返回 `{ ids: string[]; receiptParsed: boolean }`：
  - 遍历 `tx.doOperations`，若 `op.data` 为字符串且 `extractTopLevelDomBlockIds(op.data)` 返回非空数组，使用该顶层 ID 序列（且 `receiptParsed = true`）；
  - 否则回退读取 `op.id`（`receiptParsed = false`）。
- 对已有单块插入保持完全兼容（单块时 `domTopIds` 就是 `[op.id]`）；多块插入时拿到完整顶层新块序列。

---

### 2.4 删前门禁与终验（`src/tool/patch/verify.ts`）

触发条件：`hasPriorWritesBeforeDelete` 扩展为：
`plan.summary.replaces > 0 || (plan.summary.deletes > 0 && (plan.summary.updates > 0 || plan.summary.inserts > 0))`

#### `phase === 'pre-delete'`（对每个 `ResolvedReplaceOp`）：
1. **回执完整性**：从 `opts.completed` 找到 `opIndex === rep.opIndex && endpoint === 'block.insertBlock'` 的记录，要求 `receiptParsed === true` 且 `createdBlockIds.length >= 1`（否则 `VERIFY_REPLACE_UNVERIFIABLE_BEFORE_DELETE`）。
2. **父容器与存在性**：每个 `cid` 均在 `docOrder` 中且 `treeInfos[cid]?.parentID === rep.parentId`（否则 `VERIFY_REPLACE_WRONG_PARENT` / `VERIFY_CREATED_MISSING`）。
3. **精确间隙一致**：
   - `startIdx = rep.preInsertParentChildren.indexOf(rep.startId)`；
   - `leftBound = startIdx > 0 ? rep.preInsertParentChildren[startIdx - 1]! : null`，`rightBound = rep.startId`；
   - 在实时 `liveChildrenByParent.get(rep.parentId)` 中，计算 `gapKids = liveKids.slice(leftPos + 1, rightPos)`；
   - 必须满足 `gapKids.length === created.length && gapKids.every((id, idx) => id === created[idx])`（否则 `VERIFY_REPLACE_GAP_MISMATCH`）。
4. **基本内容保真**：
   - 批量读取新插入顶层块的 live `md`（必要时回退 `textmark`）kramdown，拼接为可比对文本；
   - 提取 `rep.data` 的首尾非围栏非空行，剥除常见块前缀（`#`、`>`、`-`/`*`/`+`/`1.`、`[ ]`/`[x]`）及内联标签后，确认首尾关键片段在实时新块中可观测（防止内核把输入静默解析为空块或大幅截断；空校验片段直接放过，不做重型语义 diff）。
5. **失败停删报告**：
   - 任一 issue 出现即抛出 `PATCH_VERIFICATION_FAILED`，中止所有后续 `deleteBlock`；
   - `details` 附带：
     - `writesOccurred: true`、`partial: true`、`state: 'inserted_not_deleted'`；
     - `insertedByReplace`: 每项含 `{ opIndex, range: "${startId}..${endId}", createdBlockIds, skippedDeleteIds: rep.replacedIds }`；
     - `completed`、`skipped`、`createdBlockIds`、`verification`。
   - 提示文案明确说明「新内容已插入、旧块均未删除（新旧并存）；绝不重放此计划，请先重读文档确认现场」。

#### `phase === 'post-delete'`：
- `allDeleteIds = [...deletes.map(d => d.targetId), ...replaces.flatMap(r => r.replacedIds)]`；
- 核对每个旧 ID 已不在 `docOrder` 中（`VERIFY_DELETE_STILL_EXISTS`）；
- 核对全部 `updates` 与 `createdBlockIds` 仍在 `docOrder` 中。

---

## 3. 预览与输出样例

```text
PLAN READY: plan_xxxxxxxx
Document: 项目周报 (20261229100000-doc0001)
Workspace: dev

1. REPLACE 20261229100001-p000001..20261229100004-p000004 (parent: d 20261229100000-doc0001)
   Replace 4 sibling block(s) (4 total block(s))
   + 时间安排：周四联调，周五上线。
   Warning: Replace 4 sibling block(s) (20261229100001-p000001..20261229100004-p000004, 4 total block(s)) — all old block IDs in this range will be destroyed and recreated.

2. SET 20261229100005-p000005 (p, mode=md)  near ## 会议纪要
   - 小林负责验收。
   + 验收负责人：小林，遇到异常由他决定是否回滚。

3. REPLACE 20261229100006-p000006..20261229100007-p000007 (parent: d 20261229100000-doc0001)
   Replace 2 sibling block(s) (2 total block(s))
   + 发布前要完成以下事项：↵↵- 补回归测试↵- 核对清单
   Warning: Replace 2 sibling block(s) (20261229100006-p000006..20261229100007-p000007, 2 total block(s)) — all old block IDs in this range will be destroyed and recreated.

Summary: 1 update(s), 0 insertion(s), 0 deletion(s), 2 range replacement(s).
Risk flags: has-replace, has-structural-writes (high-risk)
High-risk plan: run `siyuan-cli tool checkpoint-doc 20261229100000-doc0001` before confirming if you want a recovery snapshot.
No changes were applied.

Apply:
  siyuan-cli tool patch --confirm plan_xxxxxxxx
```

---

## 4. 验证与验收计划

1. **自动化单测（`pnpm run test`）**：
   - `parser`：合法区间、`start === end`、缺 `..` / 单 ID 提示、非法修饰符、空正文、代码围栏内忽略 `@@ replace`。
   - `dom-receipt`：单块、多块混合、嵌套列表/引用/超级块 DOM、属性内含 `>`、HTML 注释、空/畸形回执。
   - `planner`：同父/跨父/倒序、单块区间、相邻 `replace` 拒绝、重叠拒绝、边界间隙 `insert` 拒绝、不相邻共享存活块放行、顺序无关性；入链硬拒绝、入链截断 fail-closed、`custom-*`/命名属性硬拒绝、`fold`/`heading-fold` 仅警告、不透明/表格/tabs 硬拒绝、span IAL 与富内联放行；`parentType='l'` 列表内容约束。
   - `executor` + `verify`：正常先插后删全绿；回执无法解析时停删（0 次 `deleteBlock`）；间隙失配时停删并返回 `state: 'inserted_not_deleted'` 与 `insertedByReplace`；确认前区间新增入链或内容变化触发 `PLAN_STALE`。
2. **实机黑盒验收（`dev` `3.8.10` `TEMP` 可丢弃夹具，验收后清理）**：
   - 7 段改 3 段 + 中间保留带入链 `P5`（3 条操作：`replace P1..P4` + `set P5` + `replace P6..P7`）；
   - MD + TextMark（`inline-memo` + `span IAL`）混编区间替换；
   - `start === end` 单段落拆成「段落 + 列表」；
   - 列表 `l`、引用块 `b`、超级块 `s`、提示块 `callout` 内部区间替换；
   - 触发受保护属性/入链拒绝后改拆方案成功落地。
3. **分步提交纪律**：
   - 从 `quasi-main` 切出 `feat/block-patch-range-replace`；
   - Commit 1：运行代码与测试；
   - Commit 2：CLI `--help` 文案；
   - Commit 3：捆绑 `skills/siyuan-cli/` 与 `.dev/docs/content-editing-model.md`；
   - 全量 `typecheck` / `test` / `build` + 实机验收通过后 `--no-ff` 合回 `quasi-main`。
