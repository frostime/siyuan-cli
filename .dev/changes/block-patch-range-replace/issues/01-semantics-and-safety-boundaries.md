# Issue 01：语义、操作冲突与安全边界

状态：**resolved**（2026-12-29 与用户逐项拍板确认，并与 `.dev/docs/content-editing-model.md` 三层块模型及 [R1-container-and-mixed-insert.SPIKE.md](../spike/R1-container-and-mixed-insert.SPIKE.md) 对齐）

## 1. 端点与子树范围（已敲定）

- 端点 `<start-id>..<end-id>` 必须属于同一文档的同一物理父容器（不能是文档根 `d`），且在物理兄弟顺序中 `start <= end`。
- **允许 `start === end`**：闭区间语义自然闭合，支持「单块拆成多块」「单块换块类型（如 `p` → `l`/`b`/`h`）」。预览中对单块区间显式提示旧块 ID 将重建，保留 ID 应使用 `@@ set <id>`。
- 空内容禁止用来代替显式删除（继续要求非空正文，删除请用 `@@ delete`）。
- 语法为纯 `@@ replace <start-id>..<end-id>`，不设 `md` / `textmark` 修饰符：内核 `insertBlock(dataType: "markdown")` 原生接受 Markdown 与 TextMark（含 `inline-memo`、`styled-text`、`span IAL`）混编（已实机验证）。

## 2. 递归安全检查（整棵子树，已敲定）

严格遵循 `.dev/docs/content-editing-model.md` 的三层职责划分：**CLI 管块身份、物理结构与块级元数据，不管正文内容语义**。对区间内所有直属兄弟及其全部物理后代做严格检查（缺失或权限过滤 fail-closed）：

- **硬拒绝**：
  1. **入链引用**：区间内任一块存在入链（`refs`），或 `refs` SQL 检查触及截断上限（`REFS_CHECK_TRUNCATED`）。提示拆分 `replace` 绕开被引用块（如用 `@@ set <id>` 保留身份）。
  2. **受保护块级属性**：区间内任一块存在除 `id`、`updated`、`fold`、`heading-fold` 以外的任何块级非系统属性——包括 `custom-*`（含数据库 `custom-avs`、闪卡 `custom-riff-decks`）、命名元数据（`bookmark`、`name`、`alias`、`memo`、`style`）及其他不可恢复块级 IAL（如 `caption`、`colgroup`、`tabs-*`）。
  3. **不透明/不可安全重建块类型**：区间内任一块属于 `OPAQUE_ANCHOR_ONLY_TYPES`（`av`、`custom`、`html`、`query_embed`、`mindmap`、`mindmap_item`、`iframe`、`widget`、`audio`、`video`）、`t`（表格）或 `tabs`/`tab`（`tb` 分隔线允许）。其中静态 HTML/媒体/非富表格是否放宽另记于 [Issue 03](03-future-opaque-block-relaxation.md) 后续调研，本阶段保持保守。
  4. **父容器插入约束**：复用 `validateInsertForParent`（禁止共同父容器为 `tabs`、`mindmap`、`mindmap_item`；当共同父容器为 `l` 时校验新内容为单个合法 Markdown 列表）。
- **允许并警告（走高风险两段确认）**：
  - 纯普通叶块与普通嵌套容器（`p`、`h`、`c`、`m`、`tb`、`l`、`i`、`b`、`s`、`callout`）；预览明示区间范围、直属块数、总块数及「旧块身份将全部重建」警告。
  - 区间内存在折叠属性（`fold`、`heading-fold`）时**不拒绝，仅在预览警告折叠状态将重置**。
- **不做特殊阻断（属于正文内容）**：
  - **inline span IAL**（`spans.ial`）：属于正文内容，不查不拒。
  - **富内联**（`inline-memo`、`styled-text`、`file-annotation-ref` 等 `cap.mode === 'textmark'`）：编辑视图默认已给出可编辑 TextMark 源码，且内核原生接受 MD+TextMark 混编，不拒。

## 3. 同批 Patch 内的操作冲突规则（已敲定）

保持顺序无关（调换操作书写顺序不改变判定）：

- 区间 `[start..end]`（含全部后代）与两端物理插入间隙 `(parent, startIdx)`、`(parent, endIdx + 1)` 均被该 `replace` 独占。
- **拒绝**：
  - 两个 `replace` 重叠或**直接相邻**（如 `replace P1..P2` + `replace P3..P4` → 拒绝并提示合并为 `replace P1..P4`）；
  - 与其他操作存在目标/祖先/后代冲突；
  - 在 `replace` 两端紧邻间隙做 `before`/`after`/`prepend`/`append`；
  - 同批 `delete` 或 `set-container` 命中 `replace` 的共同父容器或其物理祖先。
- **允许**：两个不相邻的 `replace` 共享中间存活块（例如 `replace P1..P4` + `set P5` + `replace P6..P7`），中间块可被 `set`/`text` 修改正文（不可删除）。

## 4. 新正文引用待删旧 ID（已敲定：不管）

遵循项目核心原则：**CLI 管块结构与落位安全，不管正文内容语义**（Agent 负责撰写正确正文，CLI 负责让 Agent 能读到正确内容并可靠落盘）。不做写前正则扫描，也不在回执 DOM 里专门拦自引用，避免把内容校验耦合进结构执行器。
