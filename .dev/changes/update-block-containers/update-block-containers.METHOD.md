# Method: `update-block-containers`

- **Change:** `update-block-containers`
- **Target Spec:** [update-block-containers.TARGET-SPEC.md](update-block-containers.TARGET-SPEC.md)
- **Status:** Active design

---

## 1. Dev SiYuan 3.8.10 实测证据（2026-12-30）

在 `dev` 工作空间（SiYuan `3.8.10`）的 `TEMP` 笔记本下用一次性夹具验证（全部夹具已通过 `filetree.removeDocByID` 清理），结果直接决定了以下设计：

1. **无 `lockType` 跨类型转换**：单次与批量 `block.batchUpdateBlock` 执行 `h → p`、`p → h`、`p → l`、`l → p`、`b → callout`、`callout → b`、`p → c`、`p → s` 全部成功，保留目标 ID，且 `h → p` 不影响物理兄弟段落。
2. **回执 `doOperations` 携带新类型**：`data[0].doOperations` 逐项返回 `update` 操作，其 `data`（BlockDOM）根节点 `<div ... data-type="Node...">` 准确反映更新后的真实类型。
3. **列表项 `i` 边界**：
   - 对 `i` 传纯文本或标题（无 `lockType`）：内核返回 `KERNEL_ERROR: NodeList cannot contain NodeParagraph`；
   - 对 `i` 传两项同级列表 `- a\n- b`：内核返回 `ok=true` 并静默丢弃第二项；
   - 对含嵌套子列表的 `i` 传单行 `- Parent edited`：内核返回 `ok=true` 并静默清空整个嵌套子列表。
4. **无 `lockType` 下的 `firstContentBlock` 截断**：对 `h` 传 `"Para 1\n\nPara 2"` 返回 `ok=true`，块转为 `p` 且静默丢弃 `"Para 2"`。
5. **容器子块属性擦除与接口滞后**：
   - 实时 `getBlockKramdown` / `getBlockDOM` 证实：哪怕 3→3 原位重写列表 `l` 或 2→2 重写引用 `b`，子块的 `custom-*` 与 `fold` 属性全部被擦除；顶部前插（3→4）时新首项占用原首项 ID（位置重绑）。
   - 写后立即调用 `attr.getBlockAttrs` 读子块仍可能返回滞后的旧属性；因此后代属性检查必须合并实时 Kramdown 尾部 IAL 与 `batchGetBlockAttrs`。
6. **`block.getChildBlocks` vs 实时物理树**：在 `b`/`s`/`l`/`i` 内嵌标题时，`getChildBlocks` 在等待索引后返回物理子节点，但因其依赖异步 SQL 索引，容器安全门继续选用无 SQL 滞后的 `readEditTree`。

---

## 2. 模块与代码路线

### 2.1 `src/shared/block-safety.ts`
- 新增常量 `UPDATE_BLOCK_CONTAINER_TYPES = new Set(['l', 'i', 'b', 's', 'callout'])` 与 `FOLD_ONLY_ATTRS = new Set(['fold', 'heading-fold'])`。
- 新增 `extractOwnBlockIal(kramdown, blockId)`：按 `id="<blockId>"` 精确匹配块自身的 IAL（兼容列表项首行内联 `- {: id="..." ...}` 与常规尾行 IAL），防止列表项 `i` 的尾行读取误把子段落 IAL 串到 `i` 上（dev 3.8.10 E2E 实测发现并修正）。
- 保持 `EDITABLE_LEAF_TYPES = new Set(['p', 'h', 'c', 'm'])` 与 `SET_CONTAINER_ALLOWED_TYPES = new Set(['b', 'l', 'i', 's', 'callout', 'tabs'])` 不变。

### 2.2 `src/tool/container-safety.ts`（新建共享模块）
抽取 `planner.ts` 中的容器后代收集与校验逻辑，供 `update-block.ts` 与 `planner.ts` 共用：
- `collectPhysicalDescendants(tree, rootId)`
- `checkInboundRefs(ctx, blockIds, opts?)`（支持 `bypassPermission` 透传给 `update-block` 内部检查；SQL `LIMIT 1001` fail-closed）
- `inspectContainerDescendants(ctx, { tree, containerId, descendants, attrsMap, tmMap, bypassPermission? })`：
  - 返回结构化结果：
    - `protectedReasons: string[]`（不透明/不支持后代、`tabs`/`tab`、非折叠块级属性、入链或 SQL 截断）
    - `foldDescendantIds: string[]`（仅含 `fold`/`heading-fold` 的后代，转为非阻塞警告）
    - `textmarkDescendantIds: string[]`（需要 TextMark 的富行内后代，供 `patch @@ set-container` 触发 `REQUIRES_TEXTMARK`、供 `update-block` 触发非阻塞警告）
    - `refTargetIds: string[]`（供 `planner.ts` 记入 `BlockFingerprint.inboundRefHash`）
- 单独导出辅助判断 `isNestedListItem(tree, itemId)`：当 `type === 'i'` 且直接物理子块数 `> 1` 或任一直接子块属于 `PHYSICAL_CONTAINER_BLOCK_TYPES` 时返回嵌套详情（子块数、首个子段落 ID、父列表 ID）。

### 2.3 `src/tool/patch/guards.ts`
新增 `validateUpdateBlockContent({ targetType, currentBody, newContent, lockType })`：
- 当 `lockType === true`：
  - 叶子目标（`p`/`h`/`c`/`m`）调用 `validateLeafSetContent(..., allowTypeChange: false)`，并补充 `update-block` 场景下“如系有意改类型可省略 `lockType` 或设 `lockType: false`”的清晰提示；
  - 容器目标（`l`/`i`/`b`/`s`/`callout`）调用 `validateContainerSetContent({ targetType, newContent })`。
- 当 `lockType !== true`（默认）：
  - 若 `targetType === 'i'`：始终调用 `validateContainerSetContent({ targetType: 'i', newContent })`（因列表父块只接受单列表项）。
  - 否则按 `newContent`（去除尾部块 IAL 后）首行推断目标单块形态，分别调用对应的单闭合校验：
    - 代码围栏（```` ``` ```` / `~~~`）→ 单闭合代码块；
    - `$$` → 单闭合公式块；
    - `{{{` → 单闭合超级块（`validateContainerSetContent('s')`）；
    - `> [!TYPE]` → 单闭合 Callout（`validateContainerSetContent('callout')`）；
    - `>` → 单闭合引用块（`validateContainerSetContent('b')`）；
    - 列表标记（`- ` / `* ` / `+ ` / `1. `）→ 单闭合列表（`validateContainerSetContent('l')`）；
    - `#{1,6}` 标题 → 必须为单行（多行标题会被内核拆成标题+段落并丢弃第二行起的内容）；
    - 独立 `---`/`***`/`___` 分隔线或 `::: tabs` 等特殊单块 → 单行/闭合防截断，避免漏过首行特殊语法后紧跟第二块；
    - 普通段落 → 禁止空行与第 2 行起的单换行块中断符（`BLOCK_INTERRUPTOR_LINE_RE`）。
  - 所有多块截断报错 hint 指向 `siyuan-cli tool patch` 的 `@@ replace <id>..<id>` 或 `@@ after <id>`。

### 2.4 `src/tool/builtins/update-block.ts`
1. SQL 初始查询补充 `root_id`：`SELECT id, root_id, type, ial, markdown FROM blocks WHERE id IN (...) LIMIT ...`。
2. 目标类型检查：允许 `EDITABLE_LEAF_TYPES` 与 `UPDATE_BLOCK_CONTAINER_TYPES`；其余全部 `UNSAFE_UPDATE_TARGET` 并给出精确下一步。
3. 仅当批次中存在容器目标时：
   - 按 `root_id` 去重调用 `readEditTree(ctx, rootId)`（`bypassPermission` 不用于 `readEditTree`？注意：`update-block` 开头 1b 已对每个目标 ID 做过 `read` + `write(edit)` 权限检查；`readEditTree` 和 `fetchBlockContentsStrict` 正常通过 `ctx.callEndpoint` 走读权限过滤并在缺失时 fail-closed，与 `planner.ts` 一致，不绕过权限！——但需注意在只含受限子块的场景下 `BLOCK_READ_INCOMPLETE` 会 fail-closed 保护受限后代，符合安全要求；而在已有单测 mock 里只有叶子目标，不会触发 `readEditTree`）。
   - 检查同批次祖先/后代重叠（`CONFLICTING_UPDATE_TARGETS`）。
   - 检查嵌套 `i`（`isNestedListItem` → `UNSAFE_UPDATE_TARGET`）。
   - 拉取所有容器及其物理后代的实时 `textmark` 与 `attrs`（`fetchBlockContentsStrict`），合并到容器自身的 `findUnrestorableBlockAttrs` 检查，并执行 `inspectContainerDescendants`。
   - 收集非阻塞警告（`fold` 重置提示、后代富行内提示）。
4. 单块内容校验改调 `validateUpdateBlockContent({ targetType, currentBody, newContent, lockType: item.lockType })`。
5. `block.batchUpdateBlock` 载荷：仅在 `b.lockType !== undefined` 时透传 `lockType: b.lockType`（默认不锁类型）。
6. 回执解析：从 `batchUpdateBlock` 返回的 `BatchUpdateTransaction[] | null` 中遍历 `doOperations`，提取 `<div ... data-type="...">`，用 `normalizeBlockType` 映射后与旧类型比较，收集 `typeChanged: { from, to }`，写入 `details.updated[]` 与 compact 输出摘要。
7. `--dry-run`：继续支持叶子富行内提示，并补充容器后代数量与 `fold`/富行内提示，去掉过时的 `lockType=true by default` 文案。

### 2.5 `src/tool/patch/planner.ts`
- `@@ set-container` 复用 `src/tool/container-safety.ts` 的 `collectPhysicalDescendants`、`checkInboundRefs`、`inspectContainerDescendants`。
- 相应调整：
  - 后代仅含 `fold`/`heading-fold` 时不再硬拒绝，改为 `planWarnings` 警告（与 `@@ replace` 一致）；
  - 后代行内 span IAL 不再作为 `CONTAINER_HAS_PROTECTED_DESCENDANTS` 硬拒绝（仍通过 `textmarkDescendantIds` 触发 `REQUIRES_TEXTMARK` 源格式确认门；`verifyPlanFreshness` 中 `set-container` 移除多余的 `checkSpanIals` 复查，保留 `inboundRefHash` 与后代结构/属性指纹复查）。
- 保留 `riskFlags.add('has-set-container')` 作为预览提示；仅对 `tabs` 与嵌套列表项 `i`（`inspectListItemNesting(tree, targetId).nested`）保持 `highRisk = true`，干净普通容器（`l`/`b`/`s`/`callout`/无嵌套单子块 `i`）在通过后代检查后 `highRisk = false`，支持 `tool patch --apply` 直通执行并完成写后验证。

### 2.6 文档与 Skill 同步
- `src/tool/builtins/update-block.ts`：`summary`、`description`、`blocks` 参数描述、`cli.guideline`。
- `skills/siyuan-cli/SKILL.md`、`skills/siyuan-cli/recipes/edit-content.md`：更新 `update-block` 适用范围（叶子 + 干净普通容器，默认不锁类型并回报类型变化；多块拆分用 `@@ replace <id>..<id>`）。
- `.dev/docs/content-editing-model.md`：同步更新写入边界表、执行保证表与容器检查说明。

---

## 3. 遗留与待议项

- **简单表格 `t`**：继续由 GitHub [#4](https://github.com/frostime/siyuan-cli/issues/4) 跟进。
