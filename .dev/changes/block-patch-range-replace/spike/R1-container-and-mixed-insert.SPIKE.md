# 补充探针：多容器 `insertBlock(nextID)`、MD+TextMark 混编与折叠标题相邻实测

2026-12-29 · Antigravity `1ee73d63-9ec9-4a83-8a23-3328fcef810f` · `quasi-main`（`26b79c8`）· SiYuan `dev` `3.8.10`。补充父目录 [R3-multi-block-insert.SPIKE.md](../../block-patch/spike/R3-multi-block-insert.SPIKE.md) 未覆盖的父容器、混编格式与自折叠标题相邻行为。

## 结论

1. **Markdown + TextMark 混编原生无损落地**：单次 `block.insertBlock(dataType: "markdown", nextID)` 同时包含标准 Markdown（加粗、链接、无序列表）与 TextMark（`inline-memo`、`styled-text`、`span IAL`）时，内核全部无损解析，读回 `mode=textmark` 完全保留。
2. **全部受测容器内 `nextID` 多块插入精确落位**：在文档根 `d`、超级块 `s`（`{{{col` 与 `{{{row`）、提示块 `callout`、普通列表 `l`、普通列表项 `i`、任务列表项 `i`（`ListData.Typ == 3`）、页签项 `tab` 内，单次 `insertBlock(nextID: start)` 插入多块时，所有新顶层块均精确落入预期父容器的 `(leftBound, start)` 间隙，无弹出、无错位。
3. **回执 DOM 顶层块 ID 与实时树 100% 一致**：全部 11 组实测中，解析 `doOperations[0].data` 中 `depth === 0` 的 `data-node-id` 列表，首项严格等于 `doOperations[0].id`，整个有序 ID 列表与实时树中 `(leftBound, start)` 间隙内的新增直属子块完全一致（包括列表 `l` 内插多列表项时，内核 `unwrapNativeContainerInsert` 已展开外层 `NodeList`，回执 DOM 顶层直接为多个 `NodeListItem`）。
4. **自折叠标题相邻位置不受 `previousID` 重定向 bug 影响**：对照 SiYuan `v3.8.10` 上游源码 [`kernel/model/transaction.go` `doInsert0`（L1997-L2023）](https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/model/transaction.go#L1997-L2023)，只有 `previousID` 分支会因 `treenode.IsSelfFolded(node)` 将插入重定向到折叠章节末尾；`nextID` 分支直接执行 `node.InsertBefore(...)`。实机 4 组测试（`nextID` 为自折叠标题后的首块、自折叠标题自身、折叠章节后的下个标题，含真实 `block.foldBlock` 折叠）全部精准落位。

## 复核方式与实测矩阵

使用已构建的 `node bin/siyuan.mjs`，先确认 `current which` 为 `dev`、`api system.version` 为 `3.8.10`。在 `TEMP`（`20220112192155-gzmnt6y`）分两轮新建可丢弃夹具（`20261229185545-rs9dwdy` 与 `20261229185726-gtp7d9l`），每轮结束均调 `filetree.removeDocByID` 删除并用 SQL 复查 `SELECT id FROM blocks WHERE root_id = '<id>'` 返回 `0 rows`。

| # | 场景 / 父容器 | `nextID` 锚点 | 输入 `data`（`dataType: "markdown"`） | 回执顶层 DOM 块 | `firstId === op.id` | `gapKids === domTopIds` |
|---|---|---|---|---|:---:|:---:|
| 1 | `d` 混编 MD+TextMark | 文档段落 | `**bold**` + `[link]` + `inline-memo` + `styled-text` + `span IAL` + 2 项列表 | 2 `NodeParagraph` + 1 `NodeList` | ✅ | ✅ |
| 2a | `s` 超级块 `{{{col` | 块内第 2 段 | 2 段普通文本 | 2 `NodeParagraph`（`parentID=s`） | ✅ | ✅ |
| 2b | `s` 超级块 `{{{row` | 块内第 2 段 | 2 段普通文本 | 2 `NodeParagraph`（`parentID=s`） | ✅ | ✅ |
| 3 | `callout` 提示块 | 块内第 2 段 | 2 段普通文本（**不带 `>` 前缀**） | 2 `NodeParagraph`（`parentID=callout`） | ✅ | ✅ |
| 4 | `i` 普通列表项 | 项内第 2 子段 | 1 段落 + 1 个 2 项子列表 | `NodeParagraph` + `NodeList`（`parentID=i`） | ✅ | ✅ |
| 5 | `tab` 页签项 | 项内第 2 段 | 2 段普通文本 | 2 `NodeParagraph`（`parentID=tab`） | ✅ | ✅ |
| 6a | `d` 自折叠标题后首块（`setBlockAttrs fold=1`） | 章节首段 | 2 段普通文本 | 2 `NodeParagraph`（未重定向，位于标题与首段间） | ✅ | ✅ |
| 6b | `d` 自折叠标题自身 | 折叠标题 | 2 段普通文本 | 2 `NodeParagraph`（位于标题之前） | ✅ | ✅ |
| 6c | `d` 折叠章节后同级标题 | 下一标题 | 2 段普通文本 | 2 `NodeParagraph`（位于下一标题之前） | ✅ | ✅ |
| 7 | `d` 真 `block.foldBlock` 折叠后首块 | 章节首段 | 2 段普通文本 | 2 `NodeParagraph`（未重定向） | ✅ | ✅ |
| 8 | `l` 普通列表内插多列表项 | 第 2 列表项 | `- LX\n- LY\n- LZ` | 3 `NodeListItem`（`depth=0`，外层 `NodeList` 已拆） | ✅ | ✅ |
| 9 | `i` 任务列表项内插多子块 | 项内第 2 子段 | 2 段普通文本 | 2 `NodeParagraph`（`parentID=task item`） | ✅ | ✅ |

## 混编 TextMark 回读原样（样本 #1）

输入段落 1：
```markdown
Plain **bold** and [link](https://example.com) with <span data-type="inline-memo" data-inline-memo-content="核对备注">关键短语</span>.
```
内核 `getBlockKramdowns(mode="textmark")` 回读：
```html
Plain <span data-type="strong">bold</span> and <span data-type="a" data-href="https://example.com">link</span> with <span data-type="inline-memo" data-inline-memo-content="核对备注">关键短语</span>.
```

输入段落 2：
```markdown
Styled <span data-type="text" style="color: var(--b3-font-color1);">红字</span> and <span data-type="a" data-href="https://example.com/a">带IAL链接</span>{: custom-inline="ok"}.
```
内核 `getBlockKramdowns(mode="textmark")` 回读：
```html
Styled <span data-type="text">红字</span>{: style="color: var(--b3-font-color1);"} and <span data-type="a" data-href="https://example.com/a">带IAL链接</span>{: custom-inline="ok"}.
```

## 对 `@@ replace` 设计的直接影响

- 无需为 `@@ replace` 增设 `md` / `textmark` 切换修饰符，也无需因区间包含富内联或 `span IAL` 而硬拒绝。
- 删前门禁可以直接基于「解析 `doOperations[0].data` 中 `depth === 0` 的 `data-node-id`」与「实时树 `(leftBound, startId)` 间隙精确相等」建立强校验契约，无需针对 `l`、`s`、`callout`、`i`、`tab` 写特判分叉。
- 仍须复用 `validateInsertForParent` 保护 `parentType === 'l'`（新内容须为单个合法列表）及禁止直接在 `tabs`/`mindmap`/`mindmap_item` 下做 `replace`。
