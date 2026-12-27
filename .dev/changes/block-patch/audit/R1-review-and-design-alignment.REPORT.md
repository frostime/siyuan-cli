# Block Patch R1 交叉审查与设计对齐汇报

- **日期**：2026-12-28（UTC+08:00）
- **撰写方**：Antigravity（独立审查与分析）
- **审阅对象**：用户 & Pi（`t5p`，会话 `.pi/sessions/2026-12-27T16-42-58-763Z_01a2b862-494a-70cc-a785-9d8f32faab47.jsonl`）
- **代码基线**：分支 `feat/block-patch`，HEAD `154ecec`（最后代码提交 `bde4b95`，基线 `main` `10661ad`），工作树无源码改动
- **范围与性质**：只做代码核验、架构边界对齐与 R2 范围建议；**本文不代表已批准实施，未修改任何源码、Skill、测试或 handover `consumed` 状态**。
- **相关材料**：
  - [R1-edit-acceptance.HANDOVER.md](../handover/R1-edit-acceptance.HANDOVER.md)
  - [R1-edit-acceptance.AUDIT.md](R1-edit-acceptance.AUDIT.md)
  - [block-patch.TARGET-SPEC.md](../block-patch.TARGET-SPEC.md)
  - [block-patch.METHOD.md](../block-patch.METHOD.md)
  - [markdown-block-editing-research.REPORT.md](../../markdown-block-editing-research/markdown-block-editing-research.REPORT.md)

---

## 核心结论摘要

1. **现有 `tool patch` 路线成立，不需要推翻重写**。Pi 两轮审查中指出的 7 项代码与内核行为事实全部成立，但经过需求回溯与独立核对，其中 1 项（`update-block` 替换富行内块）需要**撤回“代码 Bug”定性**，其余 6 项均为可在本分支现有模块内收口的局部缺陷。
2. **编辑职责按“谁生成完整正文”切分**：`update-block` 与 `patch @@ set` 是整块正文替换，工具负责块身份、块级属性与单块防截断，不负责猜测并恢复旧行内样式；`patch @@ text` 是局部替换，由 CLI 内部拉取 TextMark 并承担范围外内容的完整保留。
3. **TextMark 触发边界已明确，但当前判定器有偏差**：真正因 `mode=md` 丢信息或往返损坏而需要 TextMark 的只有 4 类（行内 `text` 样式、`inline-memo` 行内备注、带 span IAL `{: ...}` 的元素/图片、`tabs`/`tab` 容器）。`src/shared/block-safety.ts` 当前**漏判了 `inline-memo`**，同时**把不带 IAL 的普通 `block-ref`、`inline-math`、`sup`、`sub` 误判成了 `textmark-required`**。
4. **用户新提议（`get-block-info` 附带 Markdown/TextMark 读写能力评估）可行且顺手**：SiYuan SQL `spans` 表已索引 `NodeTextMark` 类型与 `ial`。但必须区分**单块明确三态**与**文档级摘要计数**，不能给整篇文档下“一刀切”的布尔结论，且定位为写前侦察提示而非硬安全门。
5. **`brute-edit` 的 `--replacements` 应退场，但不建议在 `patch` 体验验收前急于破坏性改名/删除**：改名成 `overwrite-doc` 只能删掉约 118 行纯字符串替换逻辑，仍须保留约 222 行 SQL 整篇安全审计，收益在于 Agent 心智清晰而非显著降维护量。建议本分支先在 Skill/Help 收口降级，待 `patch` 验收后再按用户对“原地整篇覆盖已有 `docId`”的真实频率决定改名保留还是彻底退役。

---

## 一、对 Pi 审查 7 项发现的独立复核

以下对照源码与 SiYuan 3.8.10 内核源码（`tmp/sy_transaction.go`、`tmp/sy_block_update.go`）逐项核验。除另有说明，**采纳 Pi 第二轮（`e4cd8dd6`）降噪后的规模判断**，并列出我们的修正与补充。

| # | 发现项 | 事实核验 | 建议优先级 | 独立复核结论与补充 |
|---|---|---|---|---|
| 1 | 审批期间移动文档可能绕过只读权限 | 成立 | **中**（顺手修） | `src/shared/permission.ts`（`resolveContentIds`）的 `idCache` 在单进程 `broker` 审批等待期间不失效；`src/tool/patch/planner.ts`（`loadLiveDocTree`）读取 `block.getBlockInfo` 时丢弃了返回的 `box` 与 `path`（现有测试 mock 已包含这两个字段）。补充：即使不涉及权限，文档在 `prepare` 与 `--confirm` 之间被移动/改路径目前也不会报 `PLAN_STALE`。在 `StoredEditPlan` 绑定 `docBox`/`docPath` 并在 `verifyPlanFreshness` 复核即可一并封口（~20–40 行），无需改权限引擎。 |
| 2 | 单块检查漏检被内核截断 + 删除前未验证 | 成立 | **高**（合并前修） | `src/tool/patch/guards.ts` 确认存在 3 处已验证漏检（`BLOCK_INTERRUPTOR_LINE_RE` 漏 `{{` 查询嵌入；列表项 `i` 仅判 `/^\s+/` 漏掉缩进不足的同级项如 ` - second`；列表 `l` 放行 `- a\n* b`），内核 `resolveBlockUpdateNode`（`tmp/sy_block_update.go`）只保留首个内容块。**补充两处同类漏检**：① 列表 `l` 中有序列表切换分隔符（`1. a\n2) b`）同样会拆成两个列表被截断；② 列表项 `i` 的续行/子列表缩进阈值取决于起始 marker 宽度（`- ` 为 2 格、`1. ` 为 3 格）。**关于删除前验证**：`block-patch.METHOD.md` 原本明确要求“危险步骤前验证依赖”，而目前 `src/tool/builtins/patch.ts` 是全部调用（含 delete）跑完才调 `verifyExecutedPlan`。由于 `verify.ts` 内部已分离 update/insert/delete 校验，在含 delete 且存在前序 update/insert 时先校验再删，改动可控（~30–50 行），建议纳入必修。 |
| 3 | `@@ text` 能修改含括号 URL 的链接目标 | 成立 | **中**（顺手修） | `src/tool/patch/guards.ts`（`computeProtectedRanges`）的 `\]\(([^)\n]+)\)` 与裸 URL 正则都在首个 `)` 截断，含括号链接（如维基百科 `.../Title_(sub)/suffix`）后半段未受保护。**采纳 Pi 第二轮的局部修法，否定其第一轮改走 TextMark 识别链接的方案**（普通带链接段落走 `mode='md'`）。在 `guards.ts` 改用括号深度配对 + `<...>` 目标 + 转义 `\)` 扫描即可（~20 行）。 |
| 4A | 折叠标题 `@@ after` 位置偏差 | 成立 | **高**（提级为合并前修） | `tmp/sy_transaction.go`（约 L2004）对折叠标题执行 `previousID` 插入时重定向至 `HeadingChildren` 末尾。**独立补充的更严重后果**：`planner.ts` 对同锚点 `after` 组执行倒序插入（先插 B 再插 A）；对折叠标题连续写两条 `after` 时，先插入的非标题块 B 会成为新的 `HeadingChildren` 末尾，导致后续 A 插在 B 之后，形成**位置落到章节末尾 + 顺序彻底反转**。`planner.ts` 准备阶段已加载锚点 `attrs`，对 `type==='h' && attrs['heading-fold']==='1'` 拒绝 `after` 仅需 ~15 行，应提级为合并前必修。 |
| 4B | 插入位置与顺序写后验证不足 | 成立 | **低～中**（可选） | `src/tool/patch/verify.ts` 仅核对父容器新增子块数量 `newKids.length >= count`。定性同意 Pi：这是验证盲区而非已知正常插入故障。**规模修正**：`src/tool/patch/executor.ts` 已在 `completed` 中逐步骤保存 `createdBlockIds`，只是传给 `verifyExecutedPlan` 时被拍平；透传 `completed` 做锚点间隙与同槽顺序核验约 40–60 行，小于 Pi 估算的 50–120 行。但是否纳入 R2 可按克制原则取舍。 |
| 5 | `update-block` 替换富行内块 & `verify.ts` 盲区 | 事实成立，**原定性有误** | **撤回硬禁**（见第二节） | 详见第二节。`verify.ts` 兜底 `stripInlineMarkup` 剥离 span 与 IAL 的盲区暂缓，同意不做富文本语义比较器。 |
| 6 | JSON 预览体积膨胀 | 成立 | **低**（顺手修） | `src/tool/builtins/patch.ts` 在给审批 UI（约 L144）时已将 `plan.actions` 投影为 `{ kind, id, preview }`，但 `--dry-run`（约 L346）与 `PLAN READY`（约 L372）直接输出原始 `plan.actions`，不仅泄露每个 insert 重复的 `preInsertParentChildren` 全量兄弟 ID 数组，还把 update 的整段 `oldBody`/`newData` 输出到 JSON。抽出共享 `toActionPreview` 约 15 行，现有单测不依赖这些内部字段。 |
| 7 | `.yml` 配置路径失败 & 过期计划留盘 | 成立 | **低**（修路径，不建清理服务） | **根因修正**：`src/tool/builtins/patch.ts`（约 L258、L354）把配置文件路径 `workspaceIdentity.configPath`（即 `--config` 传入值）直接传给名为 `configDir` 的参数，而 `src/workspace/paths.ts`（`getEditPlanDir`）仅把 `.yaml` 后缀当文件、`tests/patch-lifecycle-approval.test.ts` 则直接传目录。因此不仅 `.yml` 会崩，无后缀配置文件（`--config ./myconfig`）也会把文件当目录 `mkdirSync`。应效仿 `src/workspace/auth.ts`（`resolveAuthPath`）在 `patch.ts` 传 `dirname(configPath)`，同时 `paths.ts` 兼容 `.yaml`/`.yml`。过期清理同意 Pi：已消费/拒绝/过期计划已覆写为 `used:<status>` 清空正文，最多在 `claimEditPlan` 顺带调用 `pruneExpiredPlans` 并写明文档，不引入后台清理机制。 |

---

## 二、`update-block`、`patch text/set` 与 TextMark 的职责边界

### 1. 纠偏：行内属性是正文内容，不是块级元信息

此前独立审计（`R1-edit-acceptance.AUDIT.md` §3.1）、Pi 首两轮审查及本方首轮评估均将“向 `update-block` 提交 `plain replacement` 导致原段落 `<span data-type="text" style="color: red;">` 与链接 `custom-source="keep"` 消失”判为高危数据丢失 Bug。

经用户在 Pi 会话 `264715a2` 纠正、Pi 在 `34095acd` 回溯原始设计（`f6fe0c3` 与 Gemini Step 53）并独立核验后，**该定性应当撤回**：

- **块级属性**（`custom-*`、`bookmark`、`name`、`alias`、`memo`、`style`、`fold`、`heading-fold`）位于正文之外，内核更新正文时会将其抹除，因此需要 `update-block` 与 `patch` 自动保存并恢复。
- **行内样式与 span IAL** 依附于具体行内片段，本身是**块正文内容的一部分**。把一段富文本整块替换成纯文本时，旧链接与旧 span 属性随之消失是正常语义；且真实内核实验已证明，直接向 `update-block` 传入 TextMark 格式正文时，span 属性能够原样保留（SiYuan `dataType: "markdown"` 原生解析 TextMark）。

### 2. 按“谁生成完整新正文”划定职责

| 操作 | 完整新正文生成方 | 工具承担的责任 |
|---|---|---|
| `update-block` | Agent | 保留块 ID、默认 `lockType=true`、保存/恢复块级属性、拒不可恢复块级 IAL、拒多块截断；忠实写入 Agent 提交的 Markdown 或 TextMark 正文 |
| `patch @@ set` | Agent | 同上，外加**源格式确认门**（对 `textmark-required` 块未显式声明 `textmark` 时拒绝并内联 2KB 内 TextMark 源码；声明 `textmark` 后仍允许写入纯文本） |
| `patch @@ text` | CLI | **同时保护未修改的可见正文与富行内结构**：内部自动读取 TextMark，只替换受保护范围之外的命中文本，确保无关链接、样式与 span IAL 不受破坏 |

### 3. 与 Pi（`34095acd` §8）的一处分歧：`update-block` 的“读丢→写丢”陷阱

Pi 在 `34095acd` §8 撤回对 `update-block` 一律禁写富行内块的建议（**这点完全同意**），但主张只靠文档/Skill 说明、预览提示留待单独评估。

核查源码发现一个现成隐患：`src/tool/builtins/update-block.ts` L44 的 CLI `guideline` 至今仍在指示 Agent：

```text
Check each target with tool get-block-info and a bounded tool get-block-content --showId true.
```

`--showId true` 输出的是普通 Markdown，会隐藏行内样式与 span IAL，且没有 `[textmark-required]` 标记。Agent 照此引导读出后直接调用 `update-block`，会在**完全不知情**的情况下抹掉原有行内格式。

**本方建议（折中方案）：**
1. **不硬禁止** `update-block` 更新富行内块（保留主动纯文本替换与直接写 TextMark 的能力）。
2. **必须修正引导**：修改 `src/tool/builtins/update-block.ts` 的 `guideline` 与 `skills/siyuan-cli/recipes/edit-content.md`，将工具选择心智从“改一处 vs 改多处”改为“**局部改字优先 `patch @@ text`，整块重写才用 `update-block` / `patch @@ set`**”，并将编辑前读取引导统一到 `get-block-content --edit true`（需要保留富行内时再读 `--format textmark`）。
3. **建议在 `update-block --dry-run` 增加非阻塞提示**：复用 `classifyBlockEditCapability`，命中 `textmark` 块时在 `warnings` 提示“目标含富行内标记，传普通 Markdown 将覆盖原有行内样式/属性；如需保留请使用 `--format textmark` 读出或改用 `tool patch @@ text`”（约 20 行，不破坏任何合法写入）。

---

## 三、TextMark 边界辨析与 `block-safety.ts` 现存偏差

### 1. TextMark 是否“干净”：分清三类非正文元素

对照真实 3.8.10 样本（`tmp/real-mdstyle-tm.md`、`tmp/ial-strip-tm.md`）与 `src/tool/builtins/get-block-content.ts`：

1. **块级 `{: id="..." updated="..."}`**：内核原生 `getBlockKramdown`（无论 `md` 还是 `textmark`）都会在每个块末尾输出。**用于单个叶子块时，本分支 `get-block-content --edit true --format textmark` 已通过 `splitTrailingBlockIal` 将其剥离**，写回单块也无需携带。只有在直接读取整个容器或整篇文档原生 `textmark` 时，子块才会嵌满 `{: id updated}`。
2. **行内 / 单元格 `{: ...}`**：**只在元素确实携带属性时才出现**（如链接 `custom-*`、图片 `style`、表格 `table-cell-rich`），普通加粗/链接/公式/块引用不带 `{: }`。这部分属于有效内容信息，不是多余噪音。
3. **真正的 Token 成本来自全量 `<span>` 展开与零宽空格 `\u200b`**：即使毫无自定义属性，普通 `**粗体**`、`[link](url)`、`$E=mc^2$`、`((id 'text'))` 在 `textmark` 下都会展开成冗长 `<span data-type="...">`。

因此，规范层面应当坚持：**默认读端保持 `md`，仅在需要整块精准改写富块时按单块读 `textmark`；局部改字走 `patch @@ text`，由 CLI 在内部承担 `textmark` 读写**。

### 2. 真正需要 TextMark 的 4 类情况（源码与实验依据）

依据 Lute 导出器源码（`tmp/lute_export_md.go` L337–L565）与 `markdown-block-editing-research.REPORT.md` §3.3、§3.5、§3.9、§5：

- **需要 `textmark`（`mode=md` 会丢信息或往返损坏）**：
  1. **行内样式文字 `data-type="text"`**（颜色、背景色、字号等）：`ProtyleExportMdRenderer` 直接过滤掉 `text` 类型，只剩纯文字。
  2. **行内备注 `data-type="inline-memo"`**：`mode=md` 将其导出为 `<sup>（备注）</sup>`，写回后退化成真上标。
  3. **带行内属性 `{: ...}` 的元素**：链接 `[a](url){: ...}`、块引用 `((id "a")){: ...}`、原生上下标在 `mode=md` 写回时不解析 IAL，会把 `{: ...}` 变成字面正文；以及带 `{: ...}` 的其他 span 与图片、组合样式 span（如 `text strong`）。
  4. **`tabs` / `tab` 容器本身**：`mode=md` 与 `blocks.markdown` 会将页签拍平成普通段落（注意：仅编辑某 tab 内部的普通段落不需要 `textmark`）。
  *(注：富表格单元格 `table-cell-rich` 与 `row-style` 技术上也依赖 `textmark`/DOM，但当前 CLI 策略已将表格统一归为 `anchor-only`，不建议手工编辑 base64。)*

- **不需要 `textmark`（`mode=md` 往返保真）**：
  - 普通块（`p`/`h`/`l`/`i`/`b`/`c`/`m`/`tb`）以及 `callout`、`superblock`、`custom block`、`query embed`、`AV div`（块级结构在 `mode=md` 均保留）。
  - **不带 span IAL / `style` 的**常规行内语法：加粗、斜体、删除线、高亮、行内代码、标签、下划线、`kbd`、普通链接、普通图片、普通行内公式 `$E=mc^2$`、普通块引用 `((id 'anchor'))`、普通上下标 `<sup>`/`<sub>`。

### 3. `src/shared/block-safety.ts` 当前判定的两处偏差

`src/shared/block-safety.ts`（L302–L313）当前写法：

```ts
if (
    tmBody.includes('</span>{: ') ||
    /<span\s+data-type="[^"]*(?:text|block-ref|inline-math|sup|sub)[^"]*"/i.test(tmBody) ||
    /<span\s+data-type="a"[^>]*>[^<]*<\/span>\{:/i.test(tmBody) ||
    /!\[[^\]]*\]\([^)]*\)\{:/i.test(tmBody)
)
```

- **偏差 1（判宽）**：把所有不带 IAL 的普通 `block-ref`、`inline-math`、`sup`、`sub` 一律标成 `textmark-required`，导致任何含普通 `$x$` 或 `((id 'xx'))` 的段落都触发 `REQUIRES_TEXTMARK`，迫使 Agent 在 `patch @@ set` 里手写冗长 `<span data-type="inline-math" ...>`。
- **偏差 2（漏判）**：未检测 `inline-memo`（行内备注）；此外若 span IAL 与 `</span>` 间无空格（`</span>{:`），`includes('</span>{: ')` 也会漏检。

**建议收口条件**：存在 span/图片 IAL（`</span>{:` 或 `![...](...){:`）、`data-type` 含独立词 `text` 或 `inline-memo`、或单个 span 含 `style=` 属性时才判为 `textmark`（并补充核实组合 `data-type` 如 `strong a` 在 `mode=md` 下的往返表现后再决定是否纳入）。

---

## 四、新提议评估：`get-block-info` 附带 Markdown/TextMark 读写评估

用户在讨论中提出：**让 `tool get-block-info` 像汇报自定义属性那样，附带评估目标能否只用普通 Markdown 读写、是否含有需要 `textmark` 的特殊格式。**

### 1. 价值与技术可行性

- **工作流价值高**：`get-block-info` 已是写前侦察入口，当前已有 `safety:` 行（反链、自身/子块自定义属性、AV 绑定、子块外链）。并入格式能力评估后，形成清晰分工：
  - `get-block-info`：侦察目标结构，帮 Agent 第一时间选对读取格式与编辑工具；
  - `get-block-content`：按需输出 `md` 或 `--edit true` / `--format textmark`；
  - `patch` / `update-block`：负责写入与实时树硬保护。
- **技术成本低**：查内核源码 `tmp/sy_sql_database.go`（L800–L875）确认，SiYuan SQL `spans` 表已为每个 `NodeTextMark` 和 `NodeImage` 写入 `type`（格式为 `"textmark " + n.TextMarkType`，如 `"textmark text"`、`"textmark inline-memo"`）与 `ial`；`blocks` 表已有 `type` 与 `ial`。无需把整篇文档读入内存即可生成文档级汇总。

### 2. 必须守住的两条设计边界

1. **单块给明确三态，整篇文档只给摘要计数（避免一刀切）**：
   - **单块（`type !== 'd'`）**：可直接批量调一次 `block.getBlockKramdowns(mode='textmark')` + `classifyBlockEditCapability`，输出明确模式 `md` / `textmark` / `anchor-only`（及原因），既零 SQL 滞后，又与写前检查 100% 同源。
   - **文档（`type === 'd'`）**：不要输出单个“整篇是否只能用 textmark”的布尔值（否则只要有 1 个红字段落就会误导 Agent 以为整篇不能用 MD）。应在 `safety:`（或紧邻字段）输出计数摘要，例如：`textmark-blocks=2`、`special-blocks=tabs(1),t(1),av(1)`；两者皆无时可标 `markdown-only=yes`。
2. **明确为侦察提示（advisory），并与 `block-safety.ts` 保持同源**：
   - 文档级统计走 SQL 索引，存在 1–2 秒异步延迟，仅用于选工具与选读法，不替代 `patch`/`update-block` 的实时树写前门禁。
   - 必须先修正第三节所述 `block-safety.ts` 偏差再共享口径；SQL 匹配 `spans.type` 时须做词边界匹配（如 `' ' || type || ' ' LIKE '% text %'`），防止误匹配 `"textmark"` 前缀本身。

---

## 五、`brute-edit` 去留与替代路径评估

### 1. 拆分两项能力：价值完全不同

- **跨块文本替换（`--replacements`）**：**无长期保留价值**。由于 `brute-edit` 只要文档中任一处含表格/callout/tabs/属性/入链就整篇拒绝，它在真实知识库笔记里命中率很低；常见 2–5 块局部修改与合并已可由 `patch` 的 `set + delete + after` 表达，且保留其余块 ID。继续保留只会与 `patch @@ text` 重叠，增加 Agent 选型负担。
- **整篇文档覆盖（`--overwrite`）**：**存在独立场景，但属低频专项能力**。唯一不可由 `patch` 替代的价值是“把本地大幅重构或程序生成的纯 Markdown 整篇写回已有 `docId`”（保住文档自身 ID、路径和指向文档本体的引用）。同时**完全同意 Pi**：不应把 `@@ overwrite <doc-id>` 塞进 `patch` DSL，以免破坏 `patch` 保留子块身份的核心契约。

### 2. 与 Pi（`ce0c555f`）的两点关键分歧

1. **改名成 `overwrite-doc` 并不能显著降低代码维护成本**
   拆解 `src/tool/builtins/brute-edit.ts`（516 行）可见：
   - 参数与 CLI 定义：~135 行
   - **整篇安全审计引擎**（白名单 + SQL 4 表查询 + 截断 fail-closed + `getChildBlocks` 复核）：**~222 行**
   - `--overwrite` 分支：~38 行
   - `--replacements` 分支（含纯函数 `planAndApply`）：**仅 ~118 行**
   
   可见真正难维护的是那 ~222 行整篇安全审计（及 SQL 滞后说明、独立测试），而不是 `planAndApply`。Pi 方案 B（改名为 `overwrite-doc`）仍须保留全部 ~222 行安全审计，同时付出破坏性改名迁移成本（旧脚本、用户配置中针对 `tool: brute-edit` 的权限规则、单测与 Skill）；它的收益主要是**消除 Agent 命名混淆**，而非缩减代码复杂度。只有彻底退役（Pi 方案 C）才真正甩掉整篇 SQL 安全审计包袱。

2. **建议将“当前分支收尾”与“长期退役/改名”拆开执行**
   当前 `tool patch` 尚未经过真实 Agent 使用体验验收，且 `brute-edit` 刚刚在本分支完成安全加固。
   - **R1/R2 收尾阶段（合并前）**：暂不删除或改名 `brute-edit`，但立即在 `skills/siyuan-cli/SKILL.md`、`recipes/edit-content.md` 与 `src/tool/builtins/brute-edit.ts` L52 的 `guideline`（该处至今仍写着推 `update-block`、只字未提 `patch`）中收口话术——不再将 `--replacements` 作为推荐文本编辑入口，仅保留 `--overwrite` 作为纯草稿整篇重写说明。零迁移成本即可先消除 90% 的 Agent 选择负担。
   - **体验验收后（长期终态）**：由用户按自身真实使用频率二选一：
     - **若经常需要“原地整篇覆盖已有纯 MD 文档”**：只保留覆盖能力（可选改名为 `overwrite-doc` 并在 `src/tool/command.ts` 给 `brute-edit` 留迁移报错；或就地移除 `--replacements` 报 `OPTION_REMOVED`）。
     - **若几乎不用原地整篇覆盖**：彻底退役 `brute-edit`（不造 `overwrite-doc`），在 `command.ts` 留移除提示指向 `tool patch`，编辑体系收敛为 `patch` + `update-block` + `checkpoint-doc`。

---

## 六、建议的 R2 收尾范围与待 Pi（`t5p`）核对的问题

### 建议纳入 R2（全部为现有文件内的局部修改，不改 DSL 与底层架构）

1. **合并前必修（正确性与数据安全）**：
   - `guards.ts`：补 `{{` 查询嵌入、列表项 `i` marker 宽度缩进、列表 `l` 同符号/同有序分隔符检查；
   - `patch.ts` / `executor.ts` / `verify.ts`：含 `delete` 时，先对前序 update/insert 做写后验证再执行删除；
   - `planner.ts`：拒绝折叠标题（`heading-fold="1"`）的 `@@ after`；
   - `block-safety.ts`：修正行内 TextMark 判定（补 `inline-memo`、去掉无 IAL 的普通 `block-ref`/`inline-math`/`sup`/`sub` 误判、兼容无空格 `</span>{:`）。
2. **建议顺手一起修（小改、收益高）**：
   - `planner.ts` / `types.ts`：`StoredEditPlan` 与 `verifyPlanFreshness` 绑定校验 `docBox`/`docPath`；
   - `guards.ts`：`computeProtectedRanges` 支持括号配对与 `<...>` 链接目标保护；
   - `patch.ts`：`--dry-run` 与 `PLAN READY` JSON 输出投影精简 `actions`；
   - `patch.ts` / `paths.ts`：`patch.ts` 传 `dirname(configPath)` 且 `paths.ts` 兼容 `.yml`；`plan-store.ts` 在 `claimEditPlan` 顺带清理过期计划；
   - `update-block.ts` & Skill/guideline：修正 `update-block`、`brute-edit` 的过时 `guideline` 及 `recipes/edit-content.md` 选型心智；在 `update-block --dry-run` 加非阻塞富行内警告；
   - `get-block-info.ts`：按第四节边界补单块格式三态与文档级 `textmark-blocks`/`special-blocks` 摘要（如确认本轮一起做）。
3. **暂缓 / 不做**：
   - 本地完整 Lute 解析器、富文本语义比较器、独立后台计划清理服务；
   - `brute-edit` 破坏性删改（延至 `patch` 真实体验验收后决策）；
   - `verify.ts` 插入锚点与顺序增强（#4B，约 40–60 行，按是否追求更严验证可选决定）。

### 请 Pi（`t5p`）阅读并逐项表态的问题

1. **折叠标题 `@@ after` 提级（#4A）**：结合同锚点倒序执行会导致顺序反转，是否同意将其提升为合并前必修？
2. **删除前阶段验证（#2）**：对照 `block-patch.METHOD.md` 原有约束，是否同意将其从“可选适度加强”改为合并前必修？
3. **`update-block` 的折中处理（第二节）**：同意不硬禁止富行内块的前提下，是否认同**修正 `update-block.ts:44` 的 `--showId true` 引导 + 在 `--dry-run` 加非阻塞富行内提示**？
4. **`block-safety.ts` 纠偏 + `get-block-info` 格式评估（第三、四节）**：
   - 是否认同收窄 `block-safety.ts`（放行无 IAL 的普通 `block-ref`/`inline-math`/`sup`/`sub`，补上 `inline-memo`）？是否存在你在 Lute 3.8.10 实验中发现的、普通 `block-ref`/`inline-math` 在 `mode=md` 下会丢信息的反例？
   - 是否认同 `get-block-info` 采用“单块实时 `getBlockKramdowns` 三态 + 文档级 SQL 摘要计数”的设计，以及是否建议一并纳入本轮 R2？
5. **`brute-edit` 节奏与方案 B 成本重估（第五节）**：是否认同“方案 B 主要买命名清晰、省不下 222 行安全审计”，并赞同本分支先在文档/guideline 收口，等 `patch` 体验验收后再决定改名 `overwrite-doc` 还是彻底退役？
