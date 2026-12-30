# Target Spec: 解除 `tool update-block` 的过度限制并建立精准容器安全门

- **Change:** `update-block-containers`
- **Issue:** GitHub [#7](https://github.com/frostime/siyuan-cli/issues/7)
- **Baseline:** `main @ ace6304`（v0.19.1）
- **Reference Docs:** `.dev/docs/content-editing-model.md`, `.dev/docs/siyuan-markdown-fidelity.md`

---

## 1. 问题与动机

在 v0.19.0 的加固中（`4d01be2`、`bde4b95`），`tool update-block` 被一刀切地收紧为仅接受 4 类叶子块（`p`、`h`、`c`、`m`），并默认对每一项发送 `lockType: true` 锁死块类型。历史回溯表明：

- 拒绝全部容器块最初并非源于普通容器不可写，而是为了省去容器子树安全检查采取的临时捷径；
- 默认 `lockType: true` 将“需要特事特办的结构型块（如 `av`、`tabs`、`mindmap`、`d`）”与“同族可互转的普通 Markdown 块（如 `h` ↔ `p`、`p` → `l`、`b` ↔ `callout`）”混为一谈。

这在日常编辑中造成明显的效率退化：重写一个干净的普通列表、引用块、Callout 或超级块，无法再通过单次 `update-block` 完成，只能拆成逐个叶子块或被迫走 `tool patch` 的两阶段 Plan；把标题改写为段落等正常 Markdown 转换也会被默认阻断。

### 指导原则

CLI 的写前护栏用于拦住**调用方在不知情（`unknown unknown`）下容易踩中、且会造成真实静默数据损失的坑**，而不应对普通 Markdown 块施加家长式的一刀切禁令：

- 少数承载原生结构的特殊块按块类型特事特办地硬拒绝；
- 普通 Markdown 块（叶子与干净容器）默认允许直接替换与同族跨类型转换，并在输出中如实回报实际发生的类型变化；
- 隐藏在容器内部、肉眼/普通阅读难以察觉的外部依赖或块级资产，在写前检查并精确拒绝，把具体受影响的后代 ID 与原因暴露给调用方，但不设置易被 Agent 机械照抄绕过的自助强行覆盖参数。

---

## 2. 预期行为与对外契约

### 2.1 `tool update-block` 允许与拒绝的目标边界

1. **直接允许的目标类型**：
   - 叶子块：`p`、`h`、`c`、`m`（保持现有快速路径，不触发额外树查询）。
   - 普通容器块：`l`（列表）、`b`（引用）、`s`（超级块）、`callout`（提示块），以及**无嵌套子结构且仅含单个子块的列表项 `i`**（须通过下方 2.3 的容器后代检查）。
2. **特事特办硬拒绝的目标类型（`UNSAFE_UPDATE_TARGET`，零写入）**：
   - 文档根 `d`；
   - 表格 `t`（简单表格的默认 `colgroup` 问题在 Issue #4 单独处理，本变更不放开 `t`）；
   - 分隔线 `tb`（无正文）；
   - 原生/不透明/特殊结构块：`tabs`、`tab`、`mindmap`、`mindmap_item`、`av`、`custom`、`html`、`query_embed`、`audio`、`video`、`iframe`、`widget`；
   - 目标块自身带有 CLI 无法恢复的非系统块级 IAL（`findUnrestorableBlockAttrs`，如 `icon`、`text-align`、`tabs-*`、`caption`/`colgroup`）。
3. **同批次祖先/后代冲突拒绝**：
   - 若单次 `--blocks` 数组中同时包含某容器及其物理后代，写前拒绝（零写入）并指明冲突 ID，防止同一批次内相互覆盖。

### 2.2 块类型转换（`lockType`）与单顶层块防截断契约

1. **`lockType` 默认解锁，保留按项显式锁定**：
   - 当输入项省略 `lockType` 时，`tool update-block` **不再**默认发送 `lockType: true`（允许 `h ↔ p`、`p ↔ l`、`b ↔ callout`、`p → c/s` 等同族单块转换）；
   - 保留每项可选字段 `lockType?: boolean`：当调用方显式传 `lockType: true` 时，同时启用写前同类型约束并将 `lockType: true` 透传给内核。
2. **零额外开销回报类型变化**：
   - 执行 `block.batchUpdateBlock` 后，若内核回执（`doOperations` 的 BlockDOM 根节点 `data-type`）显示某块的实际类型与更新前不同，必须在结果摘要文本与 `details.updated[]` 中明确标出 `from -> to`（例如 `type changed: <id> h -> p`），确保误漏 `# ` 等情况立即可见而非静默发生。
   - 若内核回执缺少 `data-type`（例如旧内核或模拟返回 `null`），安全降级为不附带类型变化字段，不影响成功返回。
3. **继续严守 `firstContentBlock` 单顶层块边界（不可绕过）**：
   - 思源 `batchUpdateBlock` 对单块传入多个顶层块会返回成功并静默丢弃后续块。无论是否开启 `lockType`，`tool update-block` 必须拦截明显会解析出多个顶层块的输入（报错 `MULTI_BLOCK_NOT_ALLOWED_IN_SET`，零写入），并在 hint 中引导：1 块拆多块请使用 `siyuan-cli tool patch` 的 `@@ replace <id>..<id>` 或 `@@ after <id>`。
   - 当 `lockType !== true` 且目标不是列表项 `i` 时，单顶层块校验必须依据**新内容 `data` 自身的块形态**（段落、单行标题、闭合代码块/公式块、单闭合列表/引用/Callout/超级块），不得因为旧类型是 `p` 或 `h` 而拒绝合法的单容器/单代码块替换，也不得因为旧类型是 `l`/`b` 而拒绝合法的单段落替换。
   - 当目标是列表项 `i` 时，因思源 `NodeList` 内只允许 `NodeListItem` 且两项同级列表会静默丢弃第二项，必须始终按单列表项闭合规则校验（`validateContainerSetContent`）。

### 2.3 容器后代安全门（`update-block` 与 `tool patch @@ set-container` 统一口径）

当目标为普通容器（`l`、`i`、`b`、`s`、`callout`）时，写前必须基于实时物理树检查其全部物理后代，并在以下任一条件成立时硬拒绝（零写入），报错中列出具体的受影响后代 ID 与原因：

1. **嵌套列表项 `i` 防静默删子树**：
   - 目标为 `i` 且其直接物理子块数 `> 1` 或任一直接子块本身是容器块（如嵌套子列表 `l`、引用 `b`、超级块 `s` 等）时，在 `update-block` 中拒绝（`UNSAFE_UPDATE_TARGET`），并在 hint 中给出具体可行的下一步：编辑首段正文请改其子段落 ID，重排/整体修改列表请改父列表 ID 或使用 `tool patch`。
2. **后代存在不可用 Markdown 表达或受保护的结构**：
   - 任一物理后代为 `unsupported`（`tb` 除外）或 `tabs`/`tab`（例如 `av`、`t`、`mindmap*`、`html`、`custom`、`query_embed`、媒体/嵌入等）。
3. **后代存在非折叠的块级业务属性**：
   - 任一物理后代在实时 Kramdown 尾部 IAL 或 `attr.batchGetBlockAttrs` 中带有除 `id`、`updated`、`fold`、`heading-fold` 以外的任意块级属性（包含 `custom-*`、`custom-avs`、`custom-riff-decks`、`bookmark`、`name`、`alias`、`memo`、`style` 及其他非系统 IAL 键）。
   - 必须同时合并实时 Kramdown 尾部 IAL 与 `batchGetBlockAttrs`，不得因属性接口潜在滞后而漏检。
4. **后代存在外部入链（`refs`）**：
   - SQL `refs` 查询命中任一后代，或查询触及截断上限（fail-closed）。
5. **不硬拒绝、改为提示的无害项**：
   - 后代仅携带 `fold` / `heading-fold` 属性：不阻塞写入，输出非阻塞警告提示折叠状态将在重写后重置（与 `@@ replace` 口径一致）。
   - 后代携带行内富格式 / span IAL（如 `inline-memo`、带样式 span、带 span IAL 的链接）：按“行内标记归属正文、整块替换由调用方负责新正文”的原则，**不**在 `update-block` 中作为硬拦截理由；在 `--dry-run`（以及容器更新返回结果的 `warnings`）中输出非阻塞提示，提醒调用方如需保留行内标记应先用 `--edit true` 查看精确源码或改用 `tool patch @@ text`。
   - 对 `tool patch @@ set-container`：对齐上述 2–5 条后代保护口径（不再因后代仅含 `fold`/`heading-fold` 或行内 span IAL 而判为 `CONTAINER_HAS_PROTECTED_DESCENDANTS`；富行内后代未带 `textmark` 修饰符时仍保持 `patch` 既有的 `REQUIRES_TEXTMARK` 格式确认门）。
   - 对 `tool patch --apply` 的风险分级对齐：通过上述容器安全门的**干净普通容器**（`l`、`b`、`s`、`callout` 与无嵌套单子块 `i`）在 `tool patch` 中不再标记 `highRisk`（允许 `--apply` 一轮直通并走完整校验、审批与写后验证，消除“无验证的 `update-block` 1 轮直写、有验证的 `patch --apply` 反而强迫 2 轮”的效率倒挂）；`@@ delete`、`@@ replace` 以及嵌套列表项 `i` / `tabs` 的 `@@ set-container` 仍保持 `highRisk` 并停在 `PLAN READY`。

### 2.4 明确非目标（Non-Goals）与既有契约红线

- **不给 `update-block` 增加计划落盘（Plan Store）、两阶段确认或自动写后验证**：`update-block` 保持无状态、支持跨文档批处理、直写且保目标自身块属性的定位。
- **不给 `update-block` 增加 `--force` / 冗长强制覆盖参数 / 挑战码绕过口**：保护后代反链、块属性与不透明子块的安全门不可靠自我声明绕过；确需销毁受保护子树应走 `tool patch @@ delete`（经过 `delete` 权限与审批链）。
- **本变更不放开表格 `t`（Issue #4）和 `tabs` 整容器重写（Issue #5）**。
- **保留全部既有权限与属性保护不变量**：
  - `update-block` 仍先做全部 ID 的 `read` + `write(edit)` 权限检查，再发网络请求；
  - 容器与叶子更新后仍自动回填目标自身受支持的块级属性（`custom-*` 及 `bookmark`/`name`/`alias`/`memo`/`style`/`fold`/`heading-fold`）；
  - 批次中全部为叶子块时，`update-block` 不发起 `readEditTree` 或 `refs` SQL 查询。

---

## 3. 架构与质量约束

1. **单一真相源（Single Source of Truth）**：
   - 容器后代安全校验逻辑必须抽取为共享模块，由 `src/tool/builtins/update-block.ts` 与 `src/tool/patch/planner.ts` 共用，不得在两处维护两套各自演进的后代检查规则。
   - `update-block` 使用的普通容器白名单必须在 `src/shared/block-safety.ts` 集中定义，与 `EDITABLE_LEAF_TYPES`、`SET_CONTAINER_ALLOWED_TYPES` 语义清晰区分。
2. **依赖与职责边界**：
   - 共享容器校验复用 `src/tool/edit-tree.ts`（实时物理树与严格内容读取），不引入本地 Lute 解析器。
   - `update-block.ts` 仅在输入包含容器目标时才按去重后的 `root_id` 调用实时树查询，同一文档的多个容器共享一次 `readEditTree`。
3. **接口文档一致性**：
   - `tool update-block --help`（`summary`、`description`、参数描述、`cli.guideline`）、随包 Skill（`skills/siyuan-cli/SKILL.md`、`skills/siyuan-cli/recipes/edit-content.md`）以及 `.dev/docs/content-editing-model.md` 必须与新契约完全一致，消除“仅支持叶子”“默认 `lockType=true`”等过时表述。
   - `skills/siyuan-cli/`、CLI help、报错文案全部使用英文（遵循项目 `AGENTS.md`）。

---

## 4. 验收标准与验证归属

### Agent 客观验证

1. **单元测试覆盖新契约与回归边界**：
   - `update-block` 默认不传 `lockType: true`，允许 `h ↔ p`、`p → l`、`l → p`、`b ↔ callout`、`p → c`、`p → s`，并从 `doOperations` 回报 `typeChanged`；显式传 `lockType: true` 时仍严格锁类型。
   - `update-block` 允许干净普通容器（`l`/`b`/`s`/`callout` 与单段 `i`）并恢复容器自身块级属性；批次全为叶子时不触发 `readEditTree` / `refs` 查询。
   - `update-block` 零写入拒绝：含入链后代容器、含非折叠块级属性后代容器（分别覆盖 `batchGetBlockAttrs` 与实时 Kramdown IAL 检出）、含不透明/表格/tabs 后代容器、含嵌套子树/多子块的 `i`、同批次祖先+后代冲突、各类多顶层块静默截断输入（含无 `lockType` 下的跨类型多块）、文档根与特事特办不透明块。
   - `update-block` 放行仅含 `fold`/`heading-fold` 或行内富格式的干净容器，并在结果/`--dry-run` 中输出非阻塞警告。
   - `tool patch @@ set-container` 共享同一后代安全门：继续拒绝入链/非折叠块属性/不透明后代，但不再因后代仅含 `fold` 或行内 span IAL 而硬拒（富行内后代未带 `textmark` 仍报 `REQUIRES_TEXTMARK`）；干净普通容器 `highRisk === false`（可 `--apply` 直通），嵌套列表项 `i` 仍 `highRisk === true`（停在 `PLAN READY`）。
2. **构建、类型与渲染检查**：
   - `pnpm run typecheck`、`pnpm run test`、`pnpm run build` 全量通过；
   - 检查构建产物 `node bin/siyuan.mjs tool update-block --help` 与 `node bin/siyuan.mjs skill read recipes/edit-content.md`。
3. **dev SiYuan 3.8.10 实机端到端验收（`TEMP` 一次性夹具，测后清理）**：
   - 真实执行 `node bin/siyuan.mjs tool update-block` 验证：`h → p` 转换并回报类型变化、干净列表 `l` 整块重写且保留列表自身属性、含受保护子块属性或反链的 `l` 被拒绝、嵌套 `i` 被拒绝、多块输入被拒绝。

### 独立审查建议

独立 Agent 审查时可对照本文 §2–§3 核对 `git diff main..feat/update-block-containers`，重点关注边界一致性、失败路径零写入以及 `--help`/Skill/文档与代码契约是否一致。
