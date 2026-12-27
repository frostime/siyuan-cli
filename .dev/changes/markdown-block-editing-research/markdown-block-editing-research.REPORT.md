# Markdown / block editing research — stage report

- **创建 / 更新**：2026-12-26（UTC+08:00）
- **环境**：`siyuan-cli` 项目 `.siyuan-cli.yaml` 指向 dev workspace（`H:\Project_Active\SiYuanDevSpace`），SiYuan `3.8.10`；Lute 版本从 `kernel/go.mod` 读到 `github.com/88250/lute v1.7.9-0.20261109055119-18fb7e8f8a9f`（commit `18fb7e8f8a9f`）。
- **状态**：研究快照。本目录未修改仓库源码；实验产生的文档位于 dev workspace 的 `TEMP` 笔记本，为可丢弃夹具。
- **本文档只记录**：做过的实验、观察到的结果、读过的源码/文档/项目路径，以及明确的未验证项。推测与未证实解释会单独标注。
- **相关 change**：后续 Block Patch 实现、验收与独立核查见 `.dev/changes/block-patch/`（[README](../block-patch/README.md)、[handover](../block-patch/handover/R1-edit-acceptance.HANDOVER.md) `## Extra`、[AUDIT](../block-patch/audit/R1-edit-acceptance.AUDIT.md)）。

## 0. 背景问题（用户提出的调研目标）

用户需要确认以下问题，本文档按这些问题记录实验结果：

1. SiYuan 当前版本能否在 Markdown 和块结构之间互相映射、互相转译，尤其是：
   - 属性：Kramdown IAL 能否设置任意自定义属性；
   - 数据库（AttributeView）是否可作为 HTML tag 引用处理；
   - callout、tabs（tab container）、custom block、superblock 等非标准 Markdown 结构能否由 Agent 直接写 Markdown 生成；
   - 复杂表格、富表格单元格、嵌套表格；行内样式/链接/块引用/上下标等的 IAL。
2. `siyuan-cli` 当前编辑链路依赖什么 Markdown 格式；`brute-edit` 对复杂结构是否有风险；风险是“数据结构/内核层面”还是“Agent 执行长链层面”。
3. 官方 SiYuan MCP / CLI 如何让 Agent 区分普通块与特殊结构（Agent 自己判断还是工具内部封装）。
4. 外部实验项目 `H:\Project_Active\2026-10-03T20-57_Siyuan笔记PatchEdit` 的可用性。

用户在讨论中曾澄清：`brute-edit` 要解决的“错误”是 **Agent 执行层面因长链操作出现的问题**（找 ID、读内容、拼完整替换、选 parent/previousID、状态过期等），不是“思源内核把数据结构写坏”。这两类失败模式在本文档中分开记录。

## 1. 格式与术语（实验所用）

| 名称 | 产生方式 | 特征 |
|---|---|---|
| `mode=md` | `block.getBlockKramdown --mode md`（内核默认；不传 mode 也走 md） | 标准 Markdown 标记；tabs 拍平；superblock、callout、custom block 保留；行内标记用 `**b**`、`[link](url)`、`((id 'text'))` 等；callout/tab 标题里的行内格式因 `.sy` 中 `CalloutTitle`/`TabItemTitle` 是 textmark 字符串而输出 `<span data-type="...">` |
| `mode=textmark` | `block.getBlockKramdown --mode textmark`（内核走 `render.NewFormatRenderer`） | 块级语法同 Kramdown；行内标记一律 `<span data-type="...">...</span>` + 可选 `{: ...}` span IAL；tabs 保留 `::: tabs`/`@tab`；富表格 cell 用 `{: table-cell-rich="<base64url>"}` + 投影 |
| `blocks.markdown` | SQL `blocks.markdown` 列；`block.getChildBlocks` 返回的 `markdown`；`block.getBlock` 的 `Markdown` 字段 | 由 `kernel/sql/database.go` 的 `BuildBlockFromNode` 调 `treenode.ExportNodeStdMd(n, luteEngine)` 生成；实测 tabs 拍平；对某些富表格输出结构 HTML，对另一些富表格输出拍平投影（见 §3.9、§5） |
| `export.exportMdContent` | `api export.exportMdContent` | 标准 Markdown 导出 + YAML front matter（`title`/`date`/`lastmod`）；实测 `md-mapping-test-2`：tabs 拍平、无块级 IAL 行（段落中的字面 `{: custom-l="1"}` 文本保留） |
| DOM | `block.getBlockDOM` / `getBlockDOMs`；`dataType: "dom"` 写入 | `<div data-node-id="..." data-type="NodeParagraph">...`；富 cell 用 `data-sy-table-cell-rich="<base64url>"`；tabs 为 `NodeTabs`/`NodeTabItem` |
| `.sy` JSON | workspace 磁盘文件 | 权威 AST：`NodeDocument`/`NodeParagraph`/`NodeTextMark`/`NodeTabs`/`TableCellRich` 等 |
| IAL | 块级 `{: ...}` 或行内 `{: ...}` | 块级 IAL 独占一行；行内 IAL 必须紧贴目标元素 |
| 富表格 cell | `NodeTableCell.TableCellRich` | `{spec:1, format:"kramdown", content:"..."}`；`Children` 是 inline 投影；表格块有 `custom-sy-table-rich="1"` |

证据：`getBlockKramdown0` 在 `kernel/model/block.go`（`mode=="md"` 走 `treenode.ExportNodeStdMd`，否则走 `render.NewFormatRenderer`）；`kernel/model/block.go` 的 `GetBlockKramdownInBox` 用 `NewLute()`。

## 2. 源码阅读得到的事实（未运行）

### 2.1 解析器配置

- `kernel/util/lute.go` 的 `NewLute()` 启用：`SetTextMark(true)`、`SetProtyleWYSIWYG(true)`、`SetBlockRef(true)`、`SetFileAnnotationRef(true)`、`SetKramdownIAL(true)`、`SetTag(true)`、`SetSuperBlock(true)`、`SetCustomBlock(true)`、`SetImgPathAllowSpace(true)`、`SetGitConflict(true)`、`SetCallout(true)`、`SetTabs(true)`、`SetDataTask(true)`、`SetArbitraryTaskListItemMarker(true)`、`SetEnsureListItemParagraph(true)`；行内语法来自 `MarkdownSettings`（asterisk/underscore/sup/sub/tag/inline math/strikethrough/mark 等）；禁用 footnotes、ToC、indented code、heading ID、setext、YAML front matter、link ref、GFM strikethrough1；`AutoSpace=false`，`ParagraphBeginningSpace=true`，`UnorderedListMarker="-"`。
- Lute `SetKramdownIAL(true)` 同时设置 `ParseOptions.KramdownBlockIAL/SpanIAL` 与 `RenderOptions.KramdownBlockIAL/SpanIAL`（`tmp/lute/lute.go` 中的实现）。
- `NewStdLute()`（用于 `parseStdMd`/外部 Markdown 导入）启用 `SetCustomBlock(true)`、`SetIndentCodeBlock(true)`，但不启用 `SetCallout`、`SetTabs`、`SetKramdownIAL`、`SetSuperBlock`；`parseStdMd` 另设 `SetYamlFrontMatter(true)`、`PreserveTableCellSource=true`，并对 `<audio>`/`<video>` HTML 块做后处理。`kernel/model/import.go`。
- 官方 MCP 的 `block` 写入和 `document.create` 走 `NewLute` 体系；官方 MCP 的 `import.md` 走 `ImportFromLocalPath` → `parseStdMd`/`NewStdLute`。

### 2.2 写入 API 的解析路径

- `filetree.createDocWithMd`：`kernel/model/document_create.go` 的 `CreateDocByParent` 使用 `util.NewLute()` + `SetHTMLTag2TextMark(true)`，`markdownWithFootnotes2BlockDOM` 把 Markdown 转 BlockDOM。
- `block.appendBlock` / `insertBlock` / `prependBlock` / `batch*`：`kernel/api/block_op.go` 用 `util.NewLute()` + `model.DataBlockDOM(data, luteEngine)`。
- `model.DataBlockDOM`（`kernel/model/block_update.go`）：`luteEngine.SetHTMLTag2TextMark(true)`，然后 `Md2BlockDOMTree(data, true)`；扫描树内所有 `n.ID`，要求符合 `ast.IsNodeIDPattern`（14 位数字-7 位小写字母数字）。
- `block.updateBlock` / `batchUpdateBlock`：`PerformBlockUpdates` → `buildBlockUpdateOperations` 用 `util.NewLute()`；`parseBlockUpdateData` 对 markdown 调 `DataBlockDOM`；对 `NodeDocument` 更新时删除所有非 IAL 子块，再 `appendInsert` 新数据；对非文档块执行 `normalizeBlockUpdateTree`、`pinDescendantBlockIDs`（按同级内容块顺序和类型对齐旧子块 ID），再 `Tree2BlockDOM`；`validateBlockUpdateType` 在 `LockType=true` 时拒绝类型变化（空段落例外）。
- HTTP `/api/block/updateBlock` 的 `UpdateBlockRequest` 有 `LockType bool json:"lockType" api:"optional,nullable"`（`kernel/apicontract/block_inputs.go`），`blockUpdateInput` 透传；仓库的 `siyuan-cli` 注册 schema `block.updateBlock` 未暴露 `lockType`，但 `api raw` 可用。
- `kernel/model/transaction_native_container.go` 的 `unwrapNativeContainerInsert`：当向 `NodeList`/`NodeTabs`/`NodeMindmap` 插入同类型容器片段时，拆开片段、只插入其直属 item，保留目标容器属性；随后校验 `CanContainBlock`。

### 2.3 Lute 渲染器差异（与 patch-edit 相关）

- `BlockDOM2StdMd`（Lute `protyle.go`，commit `18fb7e8f8a9f`）内部新建 `render.NewOptions()`，设置 `TabsMarkdown = true`、`KramdownBlockIAL=true`、`KramdownSpanIAL=true`、`OmitTableCellIAL=true`、`AutoSpace=false`、`FixTermTypo=false`、`KeepParagraphBeginningSpace=true`，只复制 `UnorderedListMarker`/`ExportNormalizeTaskListMarker`；**没有复制** `lute.RenderOptions.SuperBlock`；使用 `NewProtyleExportMdRenderer`。
- 内核 `ExportNodeStdMd`（`kernel/treenode/node.go`）调 `lute.ProtyleExportMdNodeSync(node, parseOptions, renderOptions)`；`renderOptions` 来自 `NewLute()`，其中 `SetSuperBlock(true)` 使 `SuperBlock=true`，`TabsMarkdown` 默认 false。
- 结论（源码事实）：`BlockDOM2StdMd` 与内核 `getChildBlocks` 的 `blocks.markdown` 输出配置不同：tabs 在 `BlockDOM2StdMd` 输出 `::: tabs`，内核 `blocks.markdown` 拍平；superblock 在 `BlockDOM2StdMd` 输出中丢失 `{{{...}}}`，内核 `blocks.markdown` 保留。

## 3. 真实内核实测：Markdown ↔ 块结构

所有实验使用 dev workspace（SiYuan 3.8.10），通过 `siyuan-cli` 调用 API。夹具集中在 `TEMP` 笔记本（`20220112192155-gzmnt6y`）。

### 3.1 基础块

`createDocWithMd` 可直接解析并建立：标题、段落、有序/无序/任务列表（含自定义任务标记、列表项 IAL）、引用块、代码块、公式块、Markdown 表格、分隔线、查询嵌入 `{{...}}`、HTML 块、数据库引用 div、callout、tabs、custom block、superblock。嵌套列表保持为普通列表，不会生成原生 mindmap（`docs/SY-FORMAT.md`；`md-mapping-test-8` 的嵌套列表仍在 SQL 中为 `l`/`i`）。

### 3.2 块级 IAL `{: ...}`

实测可用的块：标题、段落、引用块、代码块、公式块、表格、分隔线（`---` 后一行）、列表（`- item\n{: ...}`）、列表项（`- {: ...}item`）、callout、superblock、custom block、tabs group、tab item、查询嵌入、AV div、带 `id` 的 HTML 块。

- 可用属性：`id`、`updated`、`name`、`alias`、`memo`、`bookmark`、`fold`、`style`、任意 `custom-*`。
- `id` 被 API 接受后成为块 ID；`appendBlock` 写入已存在 ID 报 `block ID already exists [id] [rootID]`；非法 ID 报 `found invalid ID [x]`。
- `createDocWithMd` 在一个实验中接受过 8 位后缀的 ID（`20260101000001-callout1`），随后 `block.updateBlock` 的 CLI schema 校验拒绝该 ID（`PAYLOAD_INVALID`，要求 `^\d{14}-[0-9a-z]{7}$`）。其他实验使用标准 22 位 ID。
- `createDocWithMd` 跨文档复用已存在 ID 时实测成功，SQL 索引出现重复 ID（round-trip 实验 `md-rt-2`）；`appendBlock` 在同一文档重复 ID 时报错。
- 块 IAL 与块之间空一行，实测仍挂在前一个段落上（`md-mapping-test-9`）；紧贴块后一行是常规写法。
- HTML 块：`<div>...</div>` 后 IAL 若不含 `id`，会被吸进 HTML 块内容；含 `id` 才识别为块 IAL（`md-mapping-test-6`/`7`）。
- `updated`：显式写 `updated="..."` 会被保留；不写则按 ID 时间戳前缀（新建且带 IAL id）或当前时间生成。`updateBlock` 写显式 `updated="20200101000000"` 后仍保留该值；不写则刷新为当前时间。
- `updateBlock` 会替换块的 IAL；实测去掉 IAL 会擦除 `custom-p`/`style`；只写部分 IAL 会把未写的属性擦掉（`md-mapping-test-5`）。
- `updateBlock` 在 payload 里写不同的 `id` 不改变目标块 ID（目标 ID 由请求 `id` 决定），但实测自动生成的 `updated` 取了 payload id 的时间戳前缀（`20260101000099-other01` → `updated=20260101000099`，目标 ID 仍为 `20260101000013-paraa01`）。未写 `id` 时 `updated` 为当前时间。
- `updateBlock` 更新文档块时：完整 textmark payload（含子块 `id`）实测保留所有子块 ID；保留 `id`、去掉 `updated` 也保留所有子块 ID；同时去掉 `id`/`updated` 则所有子块 ID 重新生成（`md-ial-omit-test2`）。
- `updateBlock` 更新容器（tabs）时：子块不写 `id`/`updated`、只保留 `custom-child="yes"` 与容器 `tabs-position="left"`，实测子块 ID 按位置/类型 pin 保留，自定义属性保留，`updated` 刷新。
- 文档重写时若去掉所有块级 `id` 并保留 `@tab:active A`：内核重新生成 tab item ID，`@tab:active A` 对应的新 item 被设为 active，组 IAL 的 `tabs-active-id` 指向新 item ID（`ial-strip-tm-noid` 输出）；旧 `tabs-active-id` 中的被删 ID 不再保留。

### 3.3 行内（span）IAL

实测生效：

- `**b**{: ...}`、`*i*{: ...}`、`~~d~~{: ...}`、`==m=={: ...}`、`` `c`{: ...} ``、`#tag#{: ...}`、`<kbd>Ctrl</kbd>{: ...}`、`$a+b${: ...}`（单 `$` 行内公式）、`<u>text</u>{: ...}`（HTML 下划线）。
- 图片：`![alt](url){: custom-img="1" style="width: 50%;"}` → 自定义属性和 `style` 生效；`width`/`height` 属性会被丢弃，需用 `style`。
- HTML span 形式：
  - block-ref：`<span data-type="block-ref" data-subtype="s" data-id="<id>">anchor</span>{: custom-ref="1"}` → 生效。
  - link：`<span data-type="a" data-href="https://example.com">link</span>{: custom-link="1"}` → 生效。
  - sup/sub：`<sup>2</sup>{: custom-sup2="1"}`、`<sub>2</sub>{: custom-sub2="1"}` → 生效。

实测不生效（`{: ...}` 保留为正文文本）：

- 原生链接 `[x](url){: ...}`；
- 原生块引用 `((id "anchor")){: ...}`；
- 原生上/下标 `x^2^{: ...}`、`H~2~{: ...}`；
- 表格单元格内的行内 IAL `c{: custom-cell="1"}`；
- `++u++` 不是思源的下划线语法；
- 行内 IAL 与目标之间有空格（`**b** {: ...}`）；
- 行内 IAL 换行写（`**b**\n{: ...}`）会变成块级 IAL，挂到所在段落。

textmark 回读的实测现象：对原文 `((id "anchor")){: custom-ref="1"}` 或 `[link](url){: custom-link="1"}`（`{: ...}` 是字面正文），`mode=textmark` 输出为 `<span data-type="block-ref" ...>anchor</span>{: custom-ref="1"}` / `<span data-type="a" ...>link</span>{: custom-link="1"}`；再次解析时这些 `{: ...}` 被识别为 span IAL，属性落到 span 上（`md-rt-4-tm` 对比）。

### 3.4 Callout

- `> [!TYPE] [title]`，body 为后续 `> ` 行；内置类型 `NOTE`/`TIP`/`IMPORTANT`/`WARNING`/`CAUTION` 有默认标题/图标（`docs/SY-FORMAT.md` §5.7）；自定义类型（如 `> [!CUSTOM]`）可解析，type 保存为 `]` 前的字符串（实测大写 `CUSTOM` 保留），默认无图标。
- 自定义图标：`> [!TIP] ![callout-icon](https://example.com/icon.png) Icon Title` → DOM `<span class="callout-icon"><img class="callout-img" src="..."></span>`；`CalloutIconType=1`。
- 标题支持行内 Markdown：`> [!NOTE] Callout with **bold**{: style="color: red;"} title` → strong span 带 style；`mode=md`/`textmark` 输出 `<span data-type="...">`（因为 `.sy` 的 `CalloutTitle` 是 textmark 字符串）。
- 块 IAL 写在 callout 后：`{: custom-callout="yes"}` 生效。
- Callout 可以嵌套；callout 内可以放 tabs；tabs item 内可以放 callout（`md-mapping-test-6`）。
- **只有标题行、没有正文**（`> [!NOTE]` 或 `> [!NOTE] Title` 单独一行）会退化成 `NodeBlockquote`，`[!NOTE]` 成为正文（`md-mapping-test-8`）。
- `md` 与 `textmark` 都保留 callout；两者无结构差异（标题内行内格式两者都是 `<span>`）。

### 3.5 Tabs（tab container）

- 语法：`::: tabs`（至少 3 个冒号 + 空白 + `tabs`）；`@tab <inline title>` 开始 item；`@tab:active <inline title>` 同时选中；闭合为同长度冒号行；`:::tabs`/`:::tab` 不被识别。
- 外层围栏必须严格长于内层：`:::: tabs` 内含 `::: tabs`（`md-mapping-test-1` 用同长度失败，`md-mapping-test-2` 用 4/3 正常）。
- item IAL 紧跟在 `@tab` 标题行下一行，中间不能有空行；group IAL 在闭合围栏后。
- 支持属性：`tabs-active-id`（`@tab:active` 优先于 group IAL）、`tabs-position`（`top`/`left`）、`tabs-task`（group `"true"`；item `" "`/`"X"`/`"/"` 等）。
- 实测支持：嵌套 tabs、tabs 内放 callout、callout 内放 tabs；`docs/TAB-BLOCK.md` 声明 tabs 可嵌套在 list/blockquote/superblock 及其他 tab item 中（本次未逐一实测 list/blockquote/superblock 内的 tabs）。支持 `tabs-title="true"` 的独立标题段落（`@tab` 行无标题，正文第一个段落作标题，`md-mapping-test-6`）。
- `mode=textmark` 完整保留 `::: tabs`、`@tab`、item/group IAL、`tabs-active-id`/`tabs-position`/`tabs-task`。
- `mode=md` 把 tabs 拍平成“标题段落 + 各 item 正文”；把 `md` 输出重新建文档后，SQL 中只剩 `p`，没有 `tabs`/`tab` 块（`md-rt-2-md`）。
- `blocks.markdown` 对 tabs 也是拍平的（在 `md-textmark-api-test` 的 SQL 查询中，tabs 块的 `markdown` 为 `X\n\nX body...`）。

### 3.6 Custom block

- 语法：`;;;info\ncontent\n;;;`；开闭围栏都必须是恰好 3 个分号；info 不含 `;`，第一个空格后的内容被忽略；闭合行需 trim 后等于 `;;;`；内容中不能有单独一行 `;;;`；`NodeCustomBlock` 是叶子块；内容按原文保存，不按 Markdown 解析。
- 块 IAL 生效；`mode=md`/`textmark` 都保留 `;;;info ... ;;;`。
- 渲染依赖插件；无插件时显示 `<pre>` 兜底内容。
- 真实文档 `/query-view` 的 custom block `;;;plugin-sample-vite-svelte/counter\n27\n;;;` 在 md/textmark 输出中一致。

### 3.7 Superblock

- 语法 `{{{col`（横向）、`{{{row`（纵向）、`{{{`（默认 row）开始，`}}}` 结束；可嵌套；块 IAL 写在闭合行后。
- `mode=md`/`textmark` 都保留 `{{{...}}}`。
- 表格放在 callout/tabs/superblock 内实测能建立 `NodeTable`（`table-in-containers`）。
- superblock 内部行内标记随模式变化（`**左列**` vs `<span data-type="strong">左列</span>`）。

### 3.8 数据库（AttributeView）

- Markdown 形式：`<div data-type="NodeAttributeView" data-av-id="<AttributeViewID>" data-av-type="table"></div>`，可选块 IAL。
- `data-av-id` 是 **AttributeViewID**，不是块 ID：真实块 `20260507121731-cjsd4x4` 的 `data-av-id` 是 `20260507121256-s8qi58h`。
- `data-av-type` 是派生缓存；实际视图由块 IAL `custom-sy-av-view` 选择；写入时实测自动补 `custom-sy-av-view` 并把 `data-av-type` 纠正为实际视图类型（写 `kanban`、view 为 table 时输出 `table`）。
- 引用已有 AV 可以正常建立；`updateBlock` 更新 AV div 可以；AV 数据在单独 `.json`，**不能通过 Markdown 新建 AV**（`docs/SY-FORMAT.md` 也建议 AI 不要新建 AttributeView）。
- 不存在的 `data-av-id` 写入不报错，会产生悬空引用块（`md-mapping-test-6`）。
- 数据库元数据/行操作不在 Markdown 中表达；官方 MCP 有独立 `database` 工具，详见 §6。

### 3.9 富表格单元格（非纯文本 Cell）

- 支持内容（通过 `table-cell-rich` IAL 或结构 HTML 写入）：段落（多个）、标题 h1-h6、无序/有序/任务列表、引用块、普通代码块、公式块、行内格式/图片/块引用/链接（inline 投影）。
- `table-cell-rich` IAL 的 content 为内部 Kramdown；实测不支持并返回错误 `unsupported attribute view rich text node [NodeX]` 的块类型：
  - `NodeTable`（嵌套表格）、`NodeCallout`、`NodeSuperBlock`、`NodeAttributeView`、`NodeCustomBlock`、`NodeBlockQueryEmbed`、`NodeHTMLBlock`、`NodeAudio`。
  - `createDocWithMd` 直接失败；`updateBlock` 失败且原表格保持不变。
- Tabs 放进富 cell：不报错；cell 仍是 rich cell（`custom-sy-table-rich="1"`，`data-sy-table-cell-rich` 的 content 为 `::: tabs...`），但渲染投影为空 `<div class="table__cell-rich"></div>`，`blocks.markdown` 输出为 `::: tabs<br />@tab A<br />...` 形式；实际不可用。
- 结构 HTML 放在 cell：
  - `<ul>`/`<ol>`/`<blockquote>`/`<pre><code>`/`<h2>`/`<p>` 创建 rich cell；
  - `<table>`、`<div>`、`<audio>`、callout HTML、AV HTML 变成转义后的纯文本，表格不获得 `custom-sy-table-rich`。
- 嵌套表格：
  - `table-cell-rich` content 写 Markdown 表格 → 报错 `unsupported attribute view rich text node [NodeTable]`；
  - 结构 HTML `<table>...</table>` 写进 cell → 变成纯文本转义 HTML，不创建嵌套表格。
- 表示形式：
  - `mode=md`：cell 内结构 HTML（如 `<ul>&#10;<li>a</li>&#10;...`）。
  - `mode=textmark`：cell 开头 `{: table-cell-rich="<base64url>"}` + 拍平投影（`- a<br />- b`、`quote`、`<span data-type="code">...</span>`、`heading`、`para1<br />para2`、`1. one<br />2. two`）；base64url 解码后是 JSON `{"spec":1,"format":"kramdown","content":"..."}`。
  - `blocks.markdown`：在测试表中是结构 HTML；在真实文档 `/Markdown 样式检查（全语法）` 的表格块 `20260910195645-skl4sfr` 上是拍平投影 `- 的<br />- 带`（与同一表格的 `mode=md` 结构 HTML 不一致）；该差异的成因未确认。
  - `.sy`：`NodeTableCell.Properties` 存 cell 属性（如 `style`）；`TableCellRich` 存 `{spec,format,content}`；`Children` 是 inline 投影；表块 `Properties` 有 `custom-sy-table-rich="1"`。
- 往返实测：
  - `blocks.markdown`（结构 HTML）重写测试表：rich cell 内容保留；列表标记出现归一化（`-` → `*`）；带 `{: style="text-align: left;"}` 的 rich cell 在 `blocks.markdown` 与 `mode=md` 中丢失该 cell style（`table-rich-style-test` → `table-rich-style-test` 重写后 DOM 第一 `<td>` 无 style）。
  - `mode=md` 重写 rich table（无 style 场景）：rich cell 内容保留（`md-rt-8-md`，`custom-sy-table-rich=1`）。
  - `mode=textmark` 重写：rich cell content/base64 与 cell style 一致（`table-rich-style-test2` 的 DOM 第一 `<td>` 保留 `style="text-align: left;"` 与同一 base64）。
- 其他表格属性：
  - 表格 IAL `caption`、`colgroup` 可写；表格行 `{: row-style="height: 80px;"}` 在行末 pipe 后生效，`mode=textmark` 保留；`mode=md` 对带 caption/colgroup/row-style 的测试表格（`md-mapping-test-10`）输出 HTML `<table>`。
  - 只带 `colgroup` 或只带 `row-style` 的表格，`blocks.markdown` 是普通 Markdown 表格，属性不在 `markdown` 中；带 `caption` 的表格，`blocks.markdown` 是 HTML `<table>`。
  - 单元格 `colspan` 通过 `c{: colspan="2"}` 写不生效（保留为文本）。
  - 表格块 `caption`/`colgroup`/`row-style` 在 `mode=md`/`textmark` 的保留情况与表格是否转 HTML 相关；详见 §6.2 的 brute-edit 模拟。

### 3.10 其他结构

- 脑图（`NodeMindmap`/`NodeMindmapItem`）：没有 Markdown 语法；`docs/SY-FORMAT.md` 说明标准 Markdown 导出为列表；` ```mindmap ` 代码围栏输出普通代码块（Lute `test/mindmap_test.go`）；原生脑图需要 DOM/JSON。
- 查询嵌入：`{{SELECT * FROM blocks LIMIT 1}}` 单行；多行换行用 `_esc_newline_`；`mode=md`/`textmark`、`blocks.markdown` 保留。
- HTML 块：`<div>...</div>`；块 IAL 需带 `id` 才被识别为块 IAL，否则被吸进 HTML 内容（围栏见 §3.2）。
- 音频/视频：官方 MCP `content_syntax.go` 和现有 CLI 审计记录都表明图片语法不能建立媒体块，需 `<audio>`/`<video>` HTML 块；本次未重复实测。

### 3.11 md / textmark / blocks.markdown 映射摘要

| 内容 | Markdown 写入 | `mode=md` 读出 | `mode=textmark` 读出 | `blocks.markdown` |
|---|---|---|---|---|
| 普通块（标题/段落/列表/引用/代码/公式/普通表格） | ✅ | ✅ | ✅ | ✅ |
| 块级 IAL | ✅ | ✅ | ✅ | ✅ |
| 行内 IAL（strong/em/del/mark/code/tag/kbd/inline-math/image/u） | ✅ | ✅ | ✅ | ✅ |
| 行内 IAL（link/block-ref/sup/sub） | ❌ 原生语法；HTML span 形式 ✅ | 原生语法下为字面文本 | HTML span 形式 ✅ | 同 md |
| callout | ✅ | ✅ | ✅ | ✅ |
| tabs | ✅ | ❌ 拍平 | ✅ | ❌ 拍平 |
| custom block | ✅ | ✅ | ✅ | ✅ |
| superblock | ✅ | ✅ | ✅ | ✅ |
| AV 引用 div | ✅（仅引用已有） | ✅ | ✅ | ✅ |
| 富表格 cell | ✅（支持的块类型） | 结构 HTML | `table-cell-rich` IAL + 投影 | 结构 HTML 或拍平投影（实测两种都出现） |
| 嵌套表格 | ❌ 报错/变纯文本 | — | — | — |
| mindmap | ❌ 无 Markdown 语法 | 列表 | 列表 | 列表 |
| 查询嵌入 | ✅ | ✅ | ✅ | ✅ |
| HTML 块 | ✅ | ✅ | ✅ | ✅ |
| 表格 caption/colgroup/row-style | ✅ | 视情况 HTML/丢失 | row-style 保留 | 视情况 HTML/丢失 |

## 4. textmark 风格输入与写入 API

实验方法：在 dev workspace 的测试文档上，分别调用 `block.updateBlock`、`block.appendBlock`、`block.insertBlock`、`block.prependBlock`、`block.batchUpdateBlock`、`filetree.createDocWithMd`，`dataType` 传 `markdown`，`data` 为 textmark 风格文本（`<span data-type="...">...</span>{: ...}` 等）。

实测结果：

- `block.updateBlock` + textmark 段落：strong（`style`）、em（`custom-em`）、link（`custom-link`）、block-ref（`custom-ref`）、inline-math（`custom-math`）、tag（`custom-tag`）的属性都落到对应 span；`<span data-type="text">` + style 也生效。
- `block.updateBlock` + textmark tabs（`@tab:active` + span IAL）：tabs 结构保留，span IAL 生效。
- `block.appendBlock` + textmark 块级结构：callout、tabs、custom block、superblock、AV div 及其中 span 标记全部建立；`insertBlock` / `prependBlock` / `batchUpdateBlock` 也接受 textmark 风格的段落/span。
- `filetree.createDocWithMd` + 完整 `mode=textmark` 输出（`md-rt-2`、`md-rt-4-tm`）：tabs、callout、custom block、superblock、AV、块级 IAL、span IAL 的结构/ID/属性基本一致，差异仅为零宽空格、属性顺序、文档 IAL 被替换为新文档 ID/title。
- 对文档块做 `updateBlock`（`dataType=markdown`）并传入含子块 `id` 的 textmark：所有子块 ID 保留；去掉 `updated` 保留 `id`：ID/属性保留；同时去掉 `id`/`updated`：所有子块 ID 重新生成。

## 5. 真实文档中的 md / textmark 差异

只读实验，未修改以下真实文档：

| 真实文档 | 笔记本 / 文档 ID | md vs textmark 观察 |
|---|---|---|
| `/Markdown 样式检查（全语法）` | Devs `20260910153948-95lne1c` / `20260910195645-4ihd6m1` | 有大量差异，见下 |
| `/Doc has av` | Inbox `20231217193559-sesjqwa` / `20260507121248-9lduoqh` | 完全一致（AV div、callout、query embed、段落；无行内 textmark） |
| `/siyuan-cli 新要求: 增加对 asset 的支持` | Devs `20260910153948-95lne1c` / `20260911113601-0x4xgl4` | 只有嵌套列表空行差异；无行内 textmark；callout 一致 |
| `/query-view` | Devs `20260910153948-95lne1c` / `20260910153950-6ux12xb` | 完全一致；custom block `;;;plugin-sample-vite-svelte/counter\n27\n;;;` 一致 |

`/Markdown 样式检查（全语法）` 的具体差异（`mode=md` vs `mode=textmark`）：

- 图片：textmark 在图片前后加零宽空格 `​![...](...)​`，md 不加。
- 行内：`**粗体** *斜体* ~~删除线~~ ==高亮==` 等 md 标记 → textmark `<span data-type="strong">...` 等。
- 链接：`[GitHub](https://github.com)` → `<span data-type="a" data-href="https://github.com">GitHub</span>`。
- 行内公式：`$E = mc^2$` → `<span data-type="inline-math" data-subtype="math" data-content="E = mc^2" contenteditable="false" class="render-node"></span>`。
- 下标/上标：`<sub>2</sub>`/`<sup>2</sup>` → `<span data-type="sub">2</span>`/`<span data-type="sup">2</span>`。
- kbd：`<kbd>Ctrl</kbd>` → `<span data-type="kbd">Ctrl</span>`。
- 块引用：`((20260108210055-xflfl2p '测试文档'))` → `<span data-type="block-ref" data-subtype="d" data-id="20260108210055-xflfl2p">测试文档</span>`。
- callout 正文行内标记：`**粗体**`/`` `代码` `` → `<span data-type="strong">`/`<span data-type="code">`。
- superblock 内行内标记：`**左列**` → `<span data-type="strong">左列</span>`。
- 富表格 cell：md 用结构 HTML（`<ul>&#10;<li>的</li>...`）；textmark 用 `{: table-cell-rich="..."}- 的<br />- 带`。
- 脚注：`<sup>1</sup>` → `<span data-type="sup">1</span>`。
- 嵌套列表：textmark 在嵌套列表项之间多空行。
- callout、superblock、query embed、HTML 块、块级 IAL 的块级语法在两种模式相同。

## 6. `siyuan-cli` 当前编辑链路与 `brute-edit` 实测

### 6.1 代码路径（源码阅读）

- `src/tool/builtins/get-block-content.ts`：`self`/`context` 读 SQL `blocks.markdown`；`children` 读 `block.getChildBlocks` 的 `markdown`；`--showId` 注入 `@@id@@type` 行；不调用 `getBlockKramdown`，不支持 `mode=textmark`。
- `src/tool/builtins/brute-edit.ts`：`block.getChildBlocks` 取 `markdown` 并 `join('\n\n')`；安全门只查 `attributes` 表 `custom-%`、`bookmark`/`name`/`alias`/`memo`/`style` 和 `refs` 入链；写回 `block.updateBlock({id: docID, dataType:'markdown', data})`；代码有 TODO：未检查块被 AV 数据库引用的情况。
- `src/tool/builtins/update-block.ts`：`attr.batchGetBlockAttrs` 读取并保存 `custom-*` 与 `bookmark`/`name`/`alias`/`memo`/`style`，调 `block.batchUpdateBlock({dataType:'markdown'})`，之后 `attr.batchSetBlockAttrs` 恢复；不读取正文，不使用 `dom`/`textmark`。
- `src/tool/builtins/checkpoint-doc.ts`：调 `block.getBlockKramdown` 不传 `mode`（内核默认 `md`），另查 SQL blocks/attributes/refs。
- `textmark` 仅出现在 `src/api/endpoints/block/getBlockKramdown.ts`、`getBlockKramdowns.ts` 的 schema 和测试中；没有 CLI 工具传 `mode=textmark`。
- `skills/siyuan-cli/recipes/read-content.md` 指引“Exact source markup, refs, or attrs: `api block.getBlockKramdown --id <id>`”，未提 `mode=textmark`；`recipes/edit-content.md` 的 overwrite 流程用 `tool get-block-content <doc-id> --range children --limit=-1 --bodyOnly true > ./doc.md` 导出后交给 `brute-edit --overwrite`，该导出读的是上述 `blocks.markdown`/`getChildBlocks` Markdown。
- `skills/siyuan-cli/siyuan-guide/markdown.md` 只记录 block link、block ref、tag、IAL、单行 SQL/JS 嵌入；未包含 callout、tabs、custom block、superblock、富表格、textmark span 的语法说明（本次源码阅读）。

### 6.2 模拟 brute-edit 实验

方法：创建测试文档 → `block.getChildBlocks` 取 `markdown` → 模拟 `brute-edit` 拼接 → `block.updateBlock` 写回文档 ID → 查询块类型/SQL/DOM；同时运行 `tool brute-edit <id> --check true` 看安全门结果。

| 文档内容 | `--check true` | 模拟重写结果（实测） |
|---|---|---|
| tabs-only 文档 | SAFE | tabs 块变成 4 个段落（`First`、`First body`、`Second`、`Second body`），无 `tabs`/`tab` 块 |
| tabs + callout + custom block + superblock + 复杂表格（`brute-risk-test`） | — | tabs 拍平；custom block/callout/superblock 保留但 ID 重新生成；表格 `blocks.markdown` 为拍平投影（`- 的<br />- 带` 形式），重写后表块仍为 `type=t`、`blocks.markdown` 与重写前相同；未检查该文档 DOM 的 cell 级 rich metadata |
| 只带 `caption` 的表格（+ 段落） | SAFE | `getChildBlocks` markdown 是 HTML `<table>`；重写后表格块变为 `NodeParagraph`，内容是转义 `<table>...` 文本 |
| 只带 `colgroup` 的表格 | SAFE | `blocks.markdown` 是普通 Markdown 表格；重写后表格保留但 `colgroup` 丢失 |
| 只带 `row-style` 的表格 | SAFE | `blocks.markdown` 是普通 Markdown 表格；重写后表格保留但 row-style 丢失 |
| 带 `caption`+`colgroup`+`row-style` 的表格 | SAFE | `blocks.markdown` 是 HTML `<table>`；重写后表格块变为 `NodeParagraph` + 转义 HTML |
| 富表格（`custom-sy-table-rich=1`，含 cell `style`） | UNSAFE（`custom-attrs`、`child-attrs`） | 被安全门拦住 |
| 真实文档 `/Markdown 样式检查（全语法）` | UNSAFE（`custom-attrs`: `custom-sy-table-rich`；`child-attrs`: 多个 `style`） | 被拦住 |
| 真实文档 `/Doc has av` | SAFE | （未执行重写；仅 check） |
| 真实文档 `/query-view` | SAFE | （未执行重写；仅 check） |
| custom block + 段落（`/query-view` check；`brute-risk-test` 重写） | SAFE（`/query-view`） | `brute-risk-test` 重写后 custom block 内容保留为 custom block，ID 重新生成 |
| `md-ial-omit-test2`（tabs + 子块 custom 属性） | — | 文档重写（非 `brute-edit` 工具，直接 `updateBlock`）见 §3.2 |

`brute-edit` 安全门查询的 `attributes` 表包含 `style`（表格 cell style 会出现在这里）、`custom-sy-table-rich` 等；不包含 `tabs-active-id`/`tabs-position`/`tabs-task`/`colgroup`/`caption`/`row-style`/`fold`。代码中的 AV 引用检查 TODO 未实现。

## 7. 官方 SiYuan MCP / CLI（源码阅读，未执行其运行时）

来源：SiYuan `v3.8.10` 的 `kernel/mcp/tools/*.go`、`kernel/cli/cmd/*.go`。

### 7.1 MCP `block` 工具

- `get_kramdown` 固定 `mode="md"`（`model.GetBlockKramdownInBox(id, "md", boxID)`）；`batch_kramdown` 也固定 `"md"`。
- 工具描述明确写：`get/get_kramdown/batch_kramdown` 返回的是阅读 Markdown，会拍平 tabs、把 mindmap 渲染成列表；编辑这些容器前用 `dom`；不要用 reading Markdown 重建这些容器；更新用 `dataType=dom` + `lockType=true`，除非用户明确要求类型转换；保留已有 `data-node-id` 和属性（包括 active tab、mindmap metadata）。
- `update`：`lockType` 未显式传时，若目标块类型是 `tabs`/`tab`/`mindmap`/`mindmap_item`，默认 `true`，否则 `false`。`lockType=true` 时，解析出的块类型与原类型不同则拒绝。
- `insert`/`append`/`prepend`：支持 `dataType=markdown|dom`，默认 `markdown`；`markdownToBlockDOM` 用 `NewLute` + `SetHTMLTag2TextMark(true)` + `model.DataBlockDOM`。
- `dom` 写入：`prepareBlockWriteData` 解析 DOM；缺失 `data-node-id` 的新块生成新 ID；校验 ID（`ast.IsNodeIDPattern`：14 位数字-7 位小写字母数字）与唯一性；缺失 `updated` 时设为 ID 前 14 位。
- tabs/mindmap 规则（描述中）：tabs 的 `NodeTabs` 只能包含 `NodeTabItem`，每 item 至少一个 body block，可嵌套；`tabs-position`/`tabs-active-id` 用 `attr.set`；mindmap 的 `NodeMindmap` 只能包含 `NodeMindmapItem`，item 可含内容块和嵌套 `NodeMindmap`；` ```mindmap ` 代码围栏是普通代码块；新增 tabs/mindmap sibling item 时传只含新 item 的 group 给 `insert/append/prepend`；目标容器同类型时只插入 group 直属 item，保留目标容器属性（实现：`kernel/model/transaction_native_container.go` 的 `unwrapNativeContainerInsert`）；移动/删除用 `move`/`delete` 现有 item ID。
- `content_syntax.go` 的 `markdownContentSyntax`：
  - 普通块优先标准 Markdown。
  - 块引用必须带锚文本：`((<blockID> "<static anchor text>"))` 或 `((<blockID> '<dynamic anchor text>'))`；不写 `((<blockID>))` 或 `[[<blockID>]]`。
  - SQL 嵌入：单行 `{{SQL}}` 用 `dataType=markdown`；多行 SQL 用 `dataType=dom` + `NodeBlockQueryEmbed` + HTML 转义 `data-content`（`&#10;` 表示换行）。
  - Superblock：优先 Markdown `{{{col ...}}}`/`{{{row ...}}}`；原始 DOM 用 `data-type="NodeSuperBlock"` + `data-sb-layout="row"|"col"`，不用 `data-layout`；每个子块需显式 `data-type`。
  - 行内标记：颜色/背景/字号用 `<span data-type="text" style="...">`；多标记合并到 `data-type`（如 `text strong`）；语义标记 `<span data-type="u">`、`x<span data-type="sup">2</span>`、`H<span data-type="sub">2</span>O`、`<span data-type="kbd">Ctrl</span>`、`<span data-type="tag">todo</span>`；不要用 CSS 伪造标记；不要写无 `data-type` 的裸 `<span style="...">`。
  - HTML 块：用裸 `<div>` 开头独占一行；其他根元素包在 `<div>...</div>` 内；不要用 html 代码围栏。

### 7.1.1 格式选择由谁承担（源码观察）

- `get_kramdown`/`batch_kramdown` 不暴露 `mode` 参数，固定 `md`；Agent 无法让 `get_kramdown` 返回 `textmark`。
- 读取 tabs/mindmap 时，Agent 需自行改调 `dom`；源码没有按目标块类型自动把 `get_kramdown` 切换为 DOM 或 textmark。
- `update`/`insert`/`append`/`prepend` 的 `dataType`（`markdown`|`dom`）由 Agent 输入，默认 `markdown`；源码没有按目标块类型自动改 `dataType`。
- `update` 的 `lockType` 默认值按目标块类型计算：`tabs`/`tab`/`mindmap`/`mindmap_item` → `true`，其他 → `false`；`lockType=true` 只在解析出的块类型与原类型不同时拒绝。
- `database`、`attr` 是独立工具，由 Agent 选择调用；Markdown 写入不处理 AV 数据或块属性设置。
- 语法选择说明集中在工具描述（`content_syntax.go` 的 `markdownContentSyntax` 与 `block.go` 的 tabs/mindmap 说明）中，由 Agent 读取后使用。

### 7.2 MCP 其他工具

- `document.create`：接受 `markdown`（描述带 `markdownContentSyntax`），内部 `CreateDocByParent`/`CreateDocByMd`；`document.get` 返回元数据 + `Markdown`（标准 Markdown），描述说文档 body 用 `block.get_kramdown`。
- `export.md`：`ExportMarkdownContent`，`MarkdownYFM=true`；`export.html`/`preview`/`docx`/`sy`/`md-zip`/`data` 分别导出。
- `import.md`：`model.ImportFromLocalPath`；`kernel/model/import.go` 内 `parseStdMd` 使用 `NewStdLute`（§2.1）；`import.sy` 导入 `.sy.zip`，`import.data` 恢复备份。
- `database`：结构化 AV action：`create`、`search`、`get`、`render`、`keys`、`key_add`、`key_update`、`key_set_template`、`key_remove`、`item_add`、`item_remove`、`item_update`、`view_get`、`view_add`、`view_duplicate`、`view_remove`、`view_update`、`view_move`、`view_field_move`、`view_visibility_set`、`view_filters_set`、`view_sorts_set`、`view_group_set`、`view_layout_set`、`unused`、`clean`、`items_add`、`items_update`。不使用 Markdown 写 AV 数据。
- `attr`：`get`/`set`/`batch-get`；值必须字符串或 null；null/空串删除；文档 tags 用 `tags` 属性；正文行内 tag 属内容，用 block 工具编辑。

### 7.3 原生 SiYuan CLI

来源：`kernel/cli/cmd/block.go`、`document.go`、`export.go`、`import.go`、`attr.go`、`database.go`。

- `block kramdown --id <id> --mode md|textmark`：默认 `md`；`mode` 由 flag 选择。
- `block dom --id <id>`：返回 DOM。
- `block insert/append/prepend/update`：只接受 `--data <markdown> | --file <path>`，内部 `markdownToBlockDOM`（`NewLute` + `SetHTMLTag2TextMark(true)`）；没有 `dataType=dom` 参数；`block update` 有 `--lock-type`，默认 `false`。
- `block batch-kramdown`：固定 `mode="md"`，没有 mode 参数。
- `document create --markdown`：`CreateDocByMd`。
- `import md`：`ImportFromLocalPath`；`export md`：`ExportMarkdownContent`（YAML front matter）；`attr set`；`database` 结构化命令。

## 8. 外部项目 `siyuan-patch-edit` 的检查记录

### 8.1 项目与测试

- 路径：`H:\Project_Active\2026-10-03T20-57_Siyuan笔记PatchEdit`
- 主要文件：
  - `siyuan-patch-edit/src/patch-edit.ts`（699 行；与顶层 `patch-edit.ts` 的 SHA-256 相同：`8d366c55...`）
  - `siyuan-patch-edit/README.md`、`PERFORMANCE.md`、`BENCHMARK.json`、`tests/patch-edit.test.mjs`、`tests/kernel-fixture.mjs`、`tests/vendor/lute.min.cjs`（2026-10-03 版本）、`siyuan-patch-edit-design.md`、`GPT-解释.txt`
- 在临时副本 `H:\SrcCode\playground\siyuan-cli\tmp\patch-edit-test` 执行了 `npm ci` 和 `npm test`：TypeScript 构建通过，**31 个测试全部通过**。原项目目录未安装依赖、未修改。
- 测试覆盖（从测试名/源码）：唯一原文坐标匹配、重叠/歧义拒绝、跨三块只改中间段、嵌套列表 ID/属性保留、列表项插入、段落→标题、拆分、删除保护（引用/属性）、dryRun、并发编辑检测、失败后 partial/journal、旧内核 getBlockDOM fallback、写预算、位置参数签名、代码/行内格式、blockquote 内插入、多行代码空白、容器合并保留后代属性、大 diff 线性回退、身份丢失 opt-in、同文档并发串行、空文档、只读不支持的块保留、同形重排、fastPath 解析 4 节点、围栏变化、代码中的字面 IAL。
- 测试夹具 `kernel-fixture.mjs` 用 `lute.BlockDOM2StdMd` 生成 `getChildBlocks` 的 `markdown`，而模块的投影检查也用同一个 `BlockDOM2StdMd`；因此夹具与该检查自洽。
- `PERFORMANCE.md` 自述（模拟内核，非真实 API 端到端）：100/1000/5000 段单处编辑各 8 次 API 调用/1 次写；40 项列表全改默认 8 次 API/1 次写、强制细粒度 47 次 API/40 次写；100 项列表插入一个列表项 8 次 API/1 次写。本报告未复测该基准。

### 8.2 源码结构（阅读）

- 入口：`patch_edit({replace: [{old,new}], documentId})` 或 `patch_edit(replaceArray, documentId)`。
- 读取：`/api/block/getBlockInfo` + `/api/block/getChildBlocks`；`markdown = rows.map(r => r.markdown).join('\n\n')`；缺失 `markdown` 时 fallback 到 `getBlockDOM` + `BlockDOM2StdMd`。
- 匹配：`planReplacements` 要求每个 `old` 在原始文档中恰好出现一次；空 `old` 拒绝；重叠拒绝；按原始坐标从右到左替换；`trimmedChange` 去掉相同前后文。
- `LEAVES = {NodeParagraph, NodeHeading, NodeCodeBlock, NodeMathBlock, NodeTable, NodeThematicBreak}`；`CONTAINERS = {NodeList, NodeListItem, NodeBlockquote, NodeSuperBlock, NodeCallout}`；`ABBR` 只映射这些 + `NodeCallout`/`NodeSuperBlock`。
- `supported(n)`：不在 LEAVES/CONTAINERS 的类型 → `UNSUPPORTED_BLOCK`；检查 `n.actual` 是否带 `custom-table-cell-rich`/`custom-table-cell-rich-version` → `UNSUPPORTED_METADATA`（本次实测与 `docs/SY-FORMAT.md` 中的属性是表块 `custom-sy-table-rich`、cell `data-sy-table-cell-rich`；在这些表格 DOM 中未看到源码检查的 `custom-table-cell-rich`/`custom-table-cell-rich-version`）。
- `createSiyuanLute` 设置与 `NewLute` 类似（SetTextMark/ProtyleWYSIWYG/BlockRef/FileAnnotationRef/KramdownIAL/Tag/SuperBlock/Callout/Tabs/CustomBlock/...），未设置 `SetHTMLTag2TextMark(true)`。
- 顶层叶子 fastPath：仅当编辑的 `insert` 和原文本都不含换行，且编辑严格位于某个 `p`/`h`/`c`/`m`/`t` 顶层块内部（`s.start < e.start && e.end < s.end`），才只解析该块并单块更新；整段替换不满足严格内部条件，会走一般路径。
- 一般路径：解析整篇 `old`/`target`，按顶层块前缀/后缀裁剪；对候选块读取 `getBlockDOM`/`getBlockDOMs` 并 `attach`（比较块类型与直接子块数量，回读 DOM `BlockDOM2StdMd` 的 `key` 与解析节点一致性）；`reconcile`/`sequence` 做同形递归、LCS/唯一锚点序列比较；`update` 用目标 DOM clone + 旧 metadata，`splice` 用局部 `insertBlock`/`deleteBlock`；不调用文档级 `updateBlock`；写前检查顶层内容/顺序、受影响 DOM 未变（并发）、持久属性/入链保护。
- 选项默认值：`maxDocumentBytes=1MiB`, `maxNodes=20000`, `maxDepth=32`, `maxReplacements=128`, `maxDiffCells=4096`, `coalesceAfterWrites=8`, `maxCoalesceBlocks=128`, `maxCoalesceBytes=64KiB`, `maxWrites=128`, `readConcurrency=4`, `batchDOMReads=true`, `fastLeafEdits=true`, `protectReferences=true`, `protectAttributes=true`, `allowIdentityLoss=false`, `verify=true`, `dryRun=false`。
- README 明确声明：“HTML、数据库、查询嵌入、页签、脑图、自定义块等没有完整编辑适配；不受影响且能维持投影的块可以保留，需要改动时明确报错。富文本表格单元格也需要专门适配。”；“尚未连接用户的真实思源内核运行联调”。

### 8.3 真实内核联调结果

方法：在 `tmp/patch-edit-test` 用模块 `dist/patch-edit.js`，注入 request 适配器（通过 `node bin/siyuan.mjs api raw` 调 dev 3.8.10 内核，返回内核 `data`）、linkedom DOM、项目 vendored `lute.min.cjs`（2026-10-03）。每个场景在 TEMP 新建测试文档，运行 `patch_edit`，检查 `getChildBlocks` 类型和表格 DOM。测试文档为可丢弃夹具。

| 场景 | 结果 | 观察 |
|---|---|---|
| 简单文档整段替换 | 模块 fixture 测试通过 | 真实内核未单独测整段替换；整段替换（不满足 fastPath 严格内部条件）会走一般路径 |
| callout 正文修改 / 带行内格式的 callout 标题（改正文） | ✅ | 1 写入；标题 `<span data-type="strong">` 保留 |
| 列表内编辑（项目测试） | ✅ | 31 测试覆盖 |
| **tabs + 段落，子串替换**（`尾部`→`尾部改`） | ✅ | `fastPath:true`，1 写入，tabs 保留 |
| **tabs + 段落，整段替换**（`尾部段落`→`尾部段落改`） | ❌ `PROJECTION_MISMATCH` | 0 写入；整段替换不满足 fastPath 严格内部条件 |
| **tabs + 段落，结构编辑**（拆分无关段落） | ❌ `PROJECTION_MISMATCH` | 0 写入 |
| **tabs 内部文字编辑** | ❌ `PROJECTION_MISMATCH` | 0 写入 |
| **superblock 内部文字编辑**（整段或子串） | ❌ `PROJECTION_MISMATCH` | 0 写入；错误位置为 `attachDOM` 回读 superblock DOM 的投影检查 |
| **callout 内嵌 tabs，改 callout 段落** | ❌ `PROJECTION_MISMATCH`（`Markdown does not round-trip to the stored block structure`） | 0 写入 |
| **富表格 + 段落，改段落** | ✅ | 1 写入；`custom-sy-table-rich` 和 `data-sy-table-cell-rich` 的 base64 内容一致 |
| **富表格 + 段落，结构编辑外段落** | ✅ | 3 写入；富表格和 cell rich 保留 |
| **富表格，编辑 cell 文字**（`a</li>`→`x</li>`） | ❌ `PROJECTION_MISMATCH`（`Stored content differs from the editable Markdown projection`） | 0 写入；在 `attachDOM` 的表格回读检查处失败 |
| **caption 表格 + 段落，整段替换/结构编辑** | ❌ `PROJECTION_MISMATCH` | 0 写入 |
| **caption 表格 + 段落，子串替换** | ✅ | `fastPath:true`，1 写入，表格保留 |
| **custom block + 段落，改段落** | ✅ | 1 写入；custom block 保留 |
| **custom block 内部编辑** | ❌ `PROJECTION_MISMATCH` | 0 写入 |
| **AV + 段落，改段落** | ✅ | 1 写入；AV 保留 |
| **query embed + 段落，改段落** | ✅ | 1 写入；query embed 保留 |
| **HTML 块 + 段落，改段落** | ✅ | 1 写入；HTML 块保留 |

补充：在 `kernel-fixture` 模拟内核中，tabs/callout/superblock/custom block 的 `plain()` 由 `lute.BlockDOM2StdMd` 生成，输出 `::: tabs` / 丢失 superblock 围栏 / 丢失 custom block 的 `data-info`/`data-content` 等；该夹具与真实内核 `getChildBlocks` 的 `blocks.markdown` 不一致。真实内核探针中：
- 真实内核 `getChildBlocks` 对 tabs 返回的 `markdown` 是拍平的（模块报 `PROJECTION_MISMATCH`，`parsedNodes` 增加）。
- 真实内核 `getChildBlocks` 对 superblock 返回 `{{{col\n左\n\n右\n\n}}}`，但模块的 `BlockDOM2StdMd`（vendored Lute）对实际 superblock DOM 输出 `左\n\n右`，导致 `attachDOM` 回读比较失败。
- 模块 `BlockDOM2StdMd` 的 Lute 源码选项（`protyle.go`）为 `TabsMarkdown=true`、未复制 `SuperBlock`；内核 `ExportNodeStdMd` 用 `NewLute()` 的 `RenderOptions`（`SuperBlock=true`、`TabsMarkdown` 默认 false）。这是源码级别差异，不依赖版本偶然性。

### 8.4 未验证 / 未覆盖项

- 真实内核联调用的是项目 `tests/vendor/lute.min.cjs`（2026-10-03），**不是** SiYuan 3.8.10 安装里的当前 app Lute；superblock/callout/富表格在当前 app Lute 下的投影结果未测。tabs 的 `::: tabs` vs 拍平差异在源码上来自 `BlockDOM2StdMd` 选项与内核 `ExportNodeStdMd` 选项的不同；当前 app Lute 下的具体输出仍未测。
- 未测试 mindmap（Markdown 创建会变列表；未构造原生 DOM 脑图）。
- 未测试 Fmisc 插件实际运行环境、浏览器端 Lute、真实编辑器刷新/UI 行为。
- 未测试 `patch-edit` 的 `allowIdentityLoss`、`protectReferences` 在真实数据库绑定/闪卡/历史事务上的行为。
- 未测试富表格在“投影恰好 round-trip”时的行为；因此源码中的 `custom-table-cell-rich` 错误检查是否会导致静默丢 `TableCellRich` 未在真实内核中观察到（本次富 cell 编辑在投影检查处失败，0 写入）。
- 未执行官方 MCP / 原生 CLI 的运行时命令（仅读源码）；官方 MCP 的 `import.md` 路径仅通过 `ImportFromLocalPath`/`parseStdMd` 源码确认。
- 未穷举所有块类型/所有属性/所有异常输入；`createDocWithMd` 对畸形 ID 的宽松行为只观察到一个 8 位后缀样例。
- `blocks.markdown` 与 `mode=md` 在真实文档富表格上不一致（`blocks.markdown` 为 `- 的<br />- 带` 形式，`mode=md` 为结构 HTML）；成因未确认。

## 9. 已确认事实与未验证项摘要

### 已确认（真实内核实测 / 源码阅读 / 项目测试）

1. API 写入路径（`createDocWithMd`、`appendBlock`/`insertBlock`/`prependBlock`、`updateBlock`/`batchUpdateBlock` 的 `dataType=markdown`）均使用 `NewLute()` 并启用 `SetHTMLTag2TextMark(true)`（`createDocWithMd` 走 `markdownWithFootnotes2BlockDOM`；其余 markdown 写入走 `DataBlockDOM`），因此可解析标准 Markdown 与 textmark 风格 `<span data-type="...">`。
2. 块级 IAL 在多数块类型上可用；`updateBlock` 会替换块的 IAL；`id`/`updated` 可省略（新建自动生成；更新目标 ID 由请求 `id` 决定，`updated` 默认刷新，显式写则保留）；`id` 需符合 22 位模式。
3. `textmark` 模式保留 tabs、span IAL、`table-cell-rich`、callout/tab 标题行内格式；`mode=md` 拍平 tabs、对富表格 cell 用结构 HTML、可能丢富 cell 的 `style`。
4. 富表格 cell 只支持段落/标题/列表/引用/普通代码/公式；嵌套表格、callout、superblock、AV、custom block、query embed、HTML block、媒体通过 `table-cell-rich` 会报错；tabs 放进 rich cell 不报错但投影为空；结构 HTML 只对支持的标签创建 rich cell，其他标签退化为纯文本。
5. 数据库 AV 只能引用已有 `AttributeViewID`，`data-av-id` 不是块 ID；不能通过 Markdown 新建 AV；不存在的 av-id 产生悬空块。
6. `siyuan-cli` 当前编辑链路读 `blocks.markdown`/`getChildBlocks` 的 `markdown`，写 `dataType=markdown`，不使用 `textmark`/`dom`；`brute-edit` 安全门只查 `custom-*`、`bookmark`/`name`/`alias`/`memo`/`style`、入链；未检查 `tabs-*`、`colgroup`、`caption`、`row-style`、`fold`、AV 行引用。
7. 模拟 `brute-edit` 在 tabs-only 文档（SAFE）上把 tabs 拍平；带 `caption` 表格（SAFE）把表格变成段落 + 转义 HTML；只带 `colgroup`/`row-style` 的表格（SAFE）保留表格但丢属性；`custom-sy-table-rich`/cell `style` 会被安全门判为 UNSAFE。
8. 官方 MCP `block.get_kramdown`/`batch_kramdown` 固定 `mode=md`；描述明确要求对 tabs/mindmap 用 `dom` + `dataType=dom` + `lockType=true`；`block.update` 对 tabs/tab/mindmap/mindmap_item 默认 `lockType=true`；`prepareBlockWriteData` 对 DOM 生成/校验 ID、补 `updated`；`unwrapNativeContainerInsert` 对同类型容器 group 插入 unwrap 并保留目标容器属性。
9. 官方 MCP 有独立 `database`（结构化 AV action）与 `attr` 工具；`import.md` 走 `ImportFromLocalPath`（`parseStdMd`/`NewStdLute`）。
10. `patch-edit` 31 个项目测试全部通过（临时副本，fixture 模拟内核）；真实内核探针中，callout 正文、富表格/custom block/AV/query/HTML 文档中的无关段落修改、富表格结构外编辑、tabs/caption 表格文档的 fastPath 子串修改成功；tabs 整段/结构/内部编辑、superblock 内部编辑、富表格 cell 编辑、caption 表格整段/结构编辑、custom/AV/query/HTML 内部编辑、callout 嵌套 tabs 等返回 `PROJECTION_MISMATCH` 且 0 写入。
11. `patch-edit` 的 `BlockDOM2StdMd` 与内核 `ExportNodeStdMd` 选项不同（`TabsMarkdown=true` vs 默认 false；`SuperBlock` 未复制 vs `NewLute()` 设 true）；真实内核探针中 tabs/superblock 投影失败，两者同时出现；项目夹具用同一 `BlockDOM2StdMd` 生成 `markdown`，因此测试无法暴露该差异。

### 未验证 / 待确认

- 当前 3.8.10 app Lute（而非项目 vendored 2026-10-03 Lute）下 `patch-edit` 的 superblock/callout/富表格行为。
- 富表格在投影 round-trip 恰好通过时的行为（源码 `custom-table-cell-rich` 检查名与实际属性名不符；cell 级 `data-sy-table-cell-rich`/cell style 不在写后验证内）。
- 官方 MCP/CLI 的运行时行为（本次仅源码阅读）。
- mindmap 的编辑/保存行为（未构造原生脑图）。
- AV 行引用保护（`brute-edit` 的 TODO）在真实数据库绑定上的表现。
- `blocks.markdown` 在真实文档富表格上与 `mode=md` 不一致的成因。

## 10. 材料与产物

### 10.1 源码 / 文档（只读）

SiYuan `v3.8.10`：

- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/util/lute.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/model/block_update.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/api/block_op.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/model/document_create.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/model/import.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/model/transaction_native_container.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/treenode/node.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/sql/database.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/apicontract/block_inputs.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/mcp/tools/block.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/mcp/tools/content_syntax.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/mcp/tools/document.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/mcp/tools/export.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/mcp/tools/import.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/mcp/tools/database.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/mcp/tools/attr.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/cli/cmd/block.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/cli/cmd/document.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/cli/cmd/export.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/cli/cmd/import.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/cli/cmd/attr.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/cli/cmd/database.go`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/docs/SY-FORMAT.md`
- `https://github.com/siyuan-note/siyuan/blob/v3.8.10/docs/TAB-BLOCK.md`

Lute commit `18fb7e8f8a9f`：

- `https://github.com/88250/lute/blob/18fb7e8f8a9f/parse/callout.go`
- `https://github.com/88250/lute/blob/18fb7e8f8a9f/parse/tabs.go`
- `https://github.com/88250/lute/blob/18fb7e8f8a9f/parse/custom_block.go`
- `https://github.com/88250/lute/blob/18fb7e8f8a9f/parse/super_block.go`
- `https://github.com/88250/lute/blob/18fb7e8f8a9f/parse/inline_attribute_list.go`
- `https://github.com/88250/lute/blob/18fb7e8f8a9f/render/format_renderer.go`
- `https://github.com/88250/lute/blob/18fb7e8f8a9f/render/protyle_export_md_renderer.go`
- `https://github.com/88250/lute/blob/18fb7e8f8a9f/render/callout.go`
- `https://github.com/88250/lute/blob/18fb7e8f8a9f/render/tabs.go`
- `https://github.com/88250/lute/blob/18fb7e8f8a9f/render/custom_block_renderer.go`
- `https://github.com/88250/lute/blob/18fb7e8f8a9f/ast/node.go`
- `https://github.com/88250/lute/blob/18fb7e8f8a9f/lute.go`
- `https://github.com/88250/lute/blob/18fb7e8f8a9f/protyle.go`

本仓库文件：

- [`src/tool/builtins/brute-edit.ts`](../../../src/tool/builtins/brute-edit.ts)
- [`src/tool/builtins/update-block.ts`](../../../src/tool/builtins/update-block.ts)
- [`src/tool/builtins/get-block-content.ts`](../../../src/tool/builtins/get-block-content.ts)
- [`src/tool/builtins/checkpoint-doc.ts`](../../../src/tool/builtins/checkpoint-doc.ts)
- [`src/api/endpoints/block/getBlockKramdown.ts`](../../../src/api/endpoints/block/getBlockKramdown.ts)
- [`src/api/endpoints/block/getBlockKramdowns.ts`](../../../src/api/endpoints/block/getBlockKramdowns.ts)
- [`skills/siyuan-cli/recipes/edit-content.md`](../../../skills/siyuan-cli/recipes/edit-content.md)
- [`skills/siyuan-cli/recipes/read-content.md`](../../../skills/siyuan-cli/recipes/read-content.md)
- [`skills/siyuan-cli/siyuan-guide/markdown.md`](../../../skills/siyuan-cli/siyuan-guide/markdown.md)

外部项目：

- `H:\Project_Active\2026-10-03T20-57_Siyuan笔记PatchEdit\siyuan-patch-edit\README.md`
- `H:\Project_Active\2026-10-03T20-57_Siyuan笔记PatchEdit\siyuan-patch-edit\src\patch-edit.ts`
- `H:\Project_Active\2026-10-03T20-57_Siyuan笔记PatchEdit\siyuan-patch-edit\tests\patch-edit.test.mjs`
- `H:\Project_Active\2026-10-03T20-57_Siyuan笔记PatchEdit\siyuan-patch-edit\tests\kernel-fixture.mjs`
- `H:\Project_Active\2026-10-03T20-57_Siyuan笔记PatchEdit\siyuan-patch-edit\PERFORMANCE.md`
- `H:\Project_Active\2026-10-03T20-57_Siyuan笔记PatchEdit\siyuan-patch-edit\BENCHMARK.json`
- `H:\Project_Active\2026-10-03T20-57_Siyuan笔记PatchEdit\siyuan-patch-edit-design.md`
- `H:\Project_Active\2026-10-03T20-57_Siyuan笔记PatchEdit\GPT-解释.txt`

### 10.2 实验夹具

dev workspace `TEMP` 笔记本（`20220112192155-gzmnt6y`）内创建了以下测试文档（可丢弃；部分后续被更新/重写）：

- `md-mapping-test-1` .. `md-mapping-test-10`、`md-rt-2`、`md-rt-2-md`、`md-rt-4-md`、`md-rt-4-tm`、`md-rt-8-md`、`md-textmark-api-test`、`md-ial-omit-test`、`md-ial-omit-test2`
- `table-rich-test`、`table-rich-style-test`、`table-rich-style-test2`、`rich-complex-cell`、`rich-complex-cell2`、`rich-style-colgroup`、`table-in-containers`、`rich-html-*`；`rich-case-*` 中除 tabs 外的 8 种不支持块（嵌套表格/callout/superblock/database/custom block/query embed/HTML block/media）在 `createDocWithMd` 时报错、未生成文档，tabs case 生成了文档但投影为空
- `brute-risk-test`、`brute-tabs-only`、`brute-table-only`、`brute-table-colgroup`、`brute-table-rowstyle`、`brute-table-caption`、`brute-table-caption-colgroup`
- `ial-strip-test`
- `patch-probe-*`、`patch-probe2-*`、`patch-probe3-*`（patch-edit 真实内核联调新建）

真实文档（只读）：

- `/Markdown 样式检查（全语法）`：Devs `20260910153948-95lne1c` / doc `20260910195645-4ihd6m1`
- `/Doc has av`：Inbox `20231217193559-sesjqwa` / doc `20260507121248-9lduoqh`
- `/siyuan-cli 新要求: 增加对 asset 的支持`：Devs `20260910153948-95lne1c` / doc `20260911113601-0x4xgl4`
- `/query-view`：Devs `20260910153948-95lne1c` / doc `20260910153950-6ux12xb`

临时脚本/副本：

- `H:\SrcCode\playground\siyuan-cli\tmp\patch-edit-test`：外部项目的临时副本，执行了 `npm ci` + `npm test` + 真实内核探针脚本（`tests/_real_probe*.mjs`）；`tmp/` 已被 `.gitignore` 忽略。
- 本仓库测试期间未修改 `src/`、`skills/` 或 `.dev/` 以外的项目文件。

### 10.3 复现命令（摘要）

- 文档创建：`siyuan-cli api filetree.createDocWithMd --notebook 20220112192155-gzmnt6y --path <path> --markdown @file:<file> --yes`
- 读取：`siyuan-cli api block.getBlockKramdown --id <id> --mode md|textmark`；`block.getBlockDOM`；`block.getChildBlocks`；`api raw /api/block/...`
- 写入：`block.appendBlock` / `insertBlock` / `prependBlock` / `updateBlock` / `batchUpdateBlock`（`--dataType markdown`；`api raw` 可传 `lockType`）
- 运行 brute-edit check：`siyuan-cli tool brute-edit <id> --check true --print json`
- 外部项目测试：`cd <temp copy> && npm ci && npm test`；真实内核探针见 `tests/_real_probe*.mjs`（依赖 `siyuan-cli` 项目目录下的 dev workspace 配置）。
