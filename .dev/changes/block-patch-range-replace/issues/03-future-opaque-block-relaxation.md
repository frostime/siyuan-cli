# Issue 03（后续调研）：`@@ replace` 对不透明/静态类块的放宽评估

状态：**deferred**（不阻塞 `block-patch-range-replace` 首版实现，待上线后再评估或转 GitHub Issue 跟进）

## 背景

在首版 `@@ replace <start>..<end>` 中，为了与现有写入安全基线对齐，递归子树安全检查对以下块类型保持**保守硬拒绝**：

- `OPAQUE_ANCHOR_ONLY_TYPES`：`av`、`custom`、`html`、`query_embed`、`mindmap`、`mindmap_item`、`iframe`、`widget`、`audio`、`video`
- `t`（表格，包括普通表格与富文本表格）
- `tabs` / `tab`

## 后续可调研方向

其中部分块类型在思源中本质上属于较简单的静态 HTML/媒体标签或普通 Markdown 表格（而非依赖外部状态或复杂内部编码的数据库/脑图/富表格）：

1. **静态媒体与嵌入块**（`html`、`iframe`、`audio`、`video`）：核实 `get-block-content --edit` 展示内容与重新写入的真实保真边界，以及在区间替换中允许「显式警告后整体替换/删除」是否安全。
2. **普通 Markdown 表格**（`t` 且无 `custom-sy-table-rich`、`caption`、`colgroup`、`row-style` 等布局元数据）：核实用户在重写一节包含简单对照表的笔记时，是否需要放开区间替换（带明确警告）。
3. **与 `set-container` / `update-block` 的边界一致性**：决定放宽范围是仅限于 `@@ replace`（用户明确要销毁旧块换新内容），还是同步更新共享分类器。
