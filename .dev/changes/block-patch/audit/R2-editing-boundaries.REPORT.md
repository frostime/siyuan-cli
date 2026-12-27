# Block Patch R2 调研：局部修改、整块替换与格式选择

2026-12-28 · `feat/block-patch` @ `154ecec`（CLI 代码至 `bde4b95`）· SiYuan dev 3.8.10。本文记录审查、实验和设计建议，不是实施记录。**R1 的 351 项测试通过，但真实内核上仍能复现 `@@ text` 改动无关行内备注。本轮没有修复代码，也未决定退役旧命令。**

## 从哪里接着看

[项目入口](../README.md) 链接了两个 change。原始报告是 `.dev/changes/markdown-block-editing-research/markdown-block-editing-research.REPORT.md`，已随 `154ecec` 纳入 Git。R1 交接中“未跟踪”描述的是交接时的旧工作树。**判断一种格式能否使用，先看预调研 §3、§4，而不是只看旧工具失败样本。**

| 要回答的问题 | 已有证据 | 本轮补充 |
|---|---|---|
| 写入 API 能否接受 TextMark？IAL 会挂到哪里？ | 预调研 §3.2、§3.3、§4：块级和行内 IAL 的位置、可解析语法、写入端点 | [25 对 DOM 对照](../spike/R2-inline-roundtrip.SPIKE.md)：在旧段落中只改无关词，再经 `update-block` 写回 |
| Tabs、表格、脑图如何表达？ | 预调研 §3.5、§3.9–3.11；§6.2 是**旧版**整篇重写实验 | [R1 真实验收 §2](R1-edit-acceptance.AUDIT.md) 已验证能单改页签内段落。本轮没有重测 Tabs |
| 为什么做 Patch 而不是整篇替换？ | 预调研 §6、§8；[目标与验收](../block-patch.TARGET-SPEC.md) | 对照 `@@ text` 和整块替换，找出谁负责保留未编辑内容 |
| 哪些意见仍有效？ | [R1 审计 §3.1](R1-edit-acceptance.AUDIT.md) 及 [Gemini 交叉审查](R1-review-and-design-alignment.REPORT.md) 是当时的判断 | 下文区分已复现缺陷、历史结论修正、用户提议和未实施建议 |

## 1. 编辑操作决定要保留什么

用户最初希望减少 Agent 定位块、重述原文、编排多次 API 调用造成的成本和长链错误。Markdown 是表达修改的一种手段，不是要求所有笔记都能完整转成普通 Markdown。选工具先看**谁生成完整的新正文**，而非修改一处还是多处。

- **局部改字：`patch @@ text`。** Agent 只提交差异。CLI 选择旧正文的读取格式、定位文字并生成写回内容；即使只替换两个字，也必须保留范围之外的链接、备注、引用和样式。`brute-edit --replacements` 同样由 CLI 生成正文，但作用于全篇，且允许重建子块身份。
- **整块替换：`update-block` 或 `patch @@ set`。** Agent 提供完整的新正文。工具要写对块、不截断、保留约定的块级属性，不能猜测旧链接及其属性在新内容里应该附着在哪里。R1 审计用 `plain replacement` 覆盖富段落后，旧 span 消失是符合替换语义的观察，**不能据此判定 `update-block` 丢失块属性或应禁止改写富段落**。若只想改字，却从有损的阅读结果重建整段，问题出在编辑路径和源格式选择。
- **结构修改：** 页签次序、列表项身份和容器位置不是行内格式问题。能写入某种语法不代表重排后仍能让引用指向原内容。不要把 `set-container` 当作移动。

`f6fe0c3` 的 `attr-safe-update` 原始设计针对内核覆盖目标块 `custom-*` 的行为；`da3b025` 的 `siyuan-write-tools` 设计针对逐块调用负担。两种工具的原始目的不同。`mode=textmark` 是读取方式；写入仍传 `dataType: "markdown"`。`@@ set … textmark` 是显式格式声明，不会自动补回旧 span。不能把 `blocks.markdown`、`getChildBlocks` 的阅读结果和 `getBlockKramdowns(mode=md|textmark)` 当成同一份源。

## 2. 本轮实测改变了哪些判断

[Spike](../spike/R2-inline-roundtrip.SPIKE.md) 用成对段落分别读 MD 和 TextMark，仅把“今天”改为“昨天”，写回后对照原始 DOM。25 对中，TextMark 组 25 对一致，MD 组 19 对一致；6 处差异中 1 处只确认标记变化，不等于 6 次可见内容损失。样本是针对边界挑选的，不是实际笔记中的故障率。

- 普通动态/静态块引用、含 `f(x)` 的锚文本、代码、单行公式、上下标、普通链接都通过。单独的红色文字、带自定义属性的加粗和代码也通过。不要因为底层是 `NodeTextMark` 或存在 IAL 就断言 MD 必定有损。
- 行内备注变上标；链接和块引用的自定义属性变成字面正文；多行公式的换行变空格；含英文双引号的静态引用退化成普通文字。最后一种不带 IAL。红色加粗的 `text strong` 变为 `strong`，颜色和粗体仍在。**有无 IAL 都不是充分判据。**
- 预调研 §3.3 已记录原生链接后跟 IAL 可能是字面正文，且重新导出的 TextMark 会让两种结构看起来一样。本次用 DOM 复核了该风险。验证引用要看目标 ID 和子类型，验证属性要看它是否仍附着在对应元素上，不能只查字符串是否存在。
- 独立执行当前 Patch 的 11 个 `@@ text`，CLI 返回成功，11 个词都改对了，但只有 10 个样本保留了其余行内结构。`inline-memo` 被 `src/shared/block-safety.ts` 的 `classifyBlockEditCapability` 判为 MD，导致无关备注变上标。这是已复现的局部编辑缺陷。`brute-edit` 只查非空 `spans.ial` 并过滤无键结果，可能漏掉无 IAL 的备注；该路径尚未在本轮实测。

**两个验证问题不可互相代替。** MD 能正确写回 `((ID "函数 f(x) 定义"))`，不代表 `src/tool/patch/guards.ts` 能识别引用边界。隔离测试中强制使用 MD 匹配，右括号使保护正则失效，引用 ID 也可被命中；含转义美元的公式有同类问题。当前这两类通常走 TextMark，并非已证明线上可直接改坏。相反，普通链接 `[manual](https://example.org/wiki/Title_(sub)/suffix)` 的 `suffix` 已在当前 Planner 中被当作正文接受。放宽格式判断前，应同时测“改无关词不损坏结构”和“不得改到 URL、引用 ID、属性或公式源码”。

**建议：** 普通内容优先 MD，明确有损时用 TextMark，不能安全表达则拒绝对应操作。Agent 的推荐阅读格式与 CLI 执行局部匹配时的内部选择可以不同。此前讨论过对所有结构化 span 内部强制使用 TextMark；本轮数据不支持把它写成普遍要求。也不要在保护逻辑未通过反例测试前，一次性把所有无 IAL 的引用和公式都切回 MD。

## 3. Tabs 与其他特殊块：按本次读取或重写的范围判断

| 目标 | 已知边界 | 对编辑的含义 |
|---|---|---|
| Tabs 容器、页签 | 内核接受 `::: tabs`、`@tab`、`@tab:active`；`mode=md` 和 `blocks.markdown` 拍平成普通段落，TextMark 能表达页签边界和属性 | 检查完整结构用 TextMark。R1 的 `set-container` 仍可能因 `tabs-active-id` 等属性或受保护后代拒绝。看得见不等于允许整体替换 |
| 页签中的普通段落 | R1 实测修改该段落保留了页签 ID 和活动项 | 直接定位段落，按段落自己的格式处理，不用重写父 Tabs；反过来，整块重写包含 Tabs 的外层容器必须考虑后代 |
| Callout、超级块、自定义块、查询嵌入 | 预调研中相应语法可表达；复杂标题、后代和内部数据另论 | 可以提示结构存在，不应统称“必须 TextMark”，也不能由此放开 Patch 的写入限制 |
| 富表格、脑图、数据库 | 富单元格有编码内容，脑图导出为列表，AV 标记只是引用 | 不能把 TextMark 当成通用编辑器。可定位或作合法锚点，不引导 Agent 用全文覆盖绕过限制 |

## 4. `get-block-info` 的用户提议（未实现）

用户建议标出 Tabs 等复杂块，最好直接给出块 ID，避免 Agent 为找到目标再查一轮。建议在现有 `src/tool/builtins/get-block-info.ts` 中把**特殊结构清单**和**推荐源格式**分开。单块可用实时读取给出建议和原因；文档只给索引摘要，不把“有一个页签”解释为“所有块都必须读 TextMark”。示例（占位 ID）：

```text
special structures (indexed):
  tabs (2): <tabs-id-1>, <tabs-id-2>
  table (1): <table-id>
textmark recommended (indexed):
  inline-memo (1): <paragraph-id>
```

- 按类型计数、去重，按文档顺序列少量可直接使用的块 ID；建议每类上限 3–5 个，超出显示 `+N more`。只限制示例 ID，不能把截断后的行数当总数。列 Tabs 组，不逐个列 `tab`；嵌套的独立 Tabs 组有自己的 ID。
- 行内标记用 `spans.block_id` 指向所属正文块，按类别 `COUNT(DISTINCT block_id)`；不要输出 span ID。`attributes.type='b'` 是块属性，`'s'` 是行内属性，现有 `ownCustomAttrs` 查询没有区分；统计时不要混为一类。
- 摘要须遵守现有读取权限，不泄露被过滤的 ID。SQL 有滞后；缺失、被过滤、查询失败不能解释为“没有特殊内容”。不输出 `markdown-only=yes` 或整篇安全保证。单块格式也不是写许可。该工具不是 Patch 的必经步骤。
- `update-block` 的帮助目前仍引导 `--showId true`。建议改为按需 `--edit true`、`--format textmark`；预览可提示整体替换的影响，不硬禁合法纯文本替换。

## 5. 其他 R1 审查结论与待验事项

以下是技术建议，尚未实施，不改变 [原验收标准](../block-patch.TARGET-SPEC.md)。

- **截断与删除（Lute 实验、内核源码和隔离夹具）：** 段落后紧接 `{{SELECT …}}`、单列表项下一行缩进不足、同一列表混用 `-` 和 `*` 可产生多个块或项目，而内核更新只取第一个。补查有序列表分隔符。含删除的计划在删前先验证更新及插入；前序异常应报告已执行、失败或未明、跳过，不能重放。见 `src/tool/patch/{guards,executor,verify}.ts`。
- **插入（内核源码与隔离夹具）：** [SiYuan 3.8.10 的 IsSelfFolded](https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/treenode/heading.go#L14) 是 `fold == "1" && heading-fold != "1"`，不是交叉审查初稿中的 `heading-fold == "1"`。内核会把 `after` 重定向到章节末，倒序执行可使连续插入反转。建议先拒绝此类锚点。当前只数同父新增块不足以证明位置；建议在删除前按原相邻块、操作编号和返回的直属新 ID 核对位置与声明顺序。无可靠 ID 时只能有限验证，不据此继续破坏性删除。
- **计划与权限（隔离夹具）：** 模拟审批期间整篇移到只读笔记本，旧 ID 缓存仍放行，新上下文拒绝。建议绑定并复查 `box/path`。另有 `--config` 非 `.yaml` 文件被当目录、过期领取先抛错未擦除正文、JSON 预览重复输出每次插入的全部兄弟 ID。15 分钟是执行期限，不是保证擦除时间。详见 `src/tool/patch/{planner,plan-store}.ts`、`src/tool/builtins/patch.ts`。
- **`brute-edit` 去留：** 建议 Patch 接替日常编辑，不把跨块 `--replacements` 悄悄映射为单块 `text`。整篇 `--overwrite` 保留文档 ID、允许重建子块身份，仍有独立用途。改名不能省掉整篇安全审计，还涉及旧脚本和按工具名匹配的策略。待实际使用验收后再决定是否删除或改名。

## 追溯原话

本机用 `read-pi-session-history` 查 `.pi/sessions/` 下对应会话；这些本地记录不是运行或理解本报告的前提。预调研 `01a2b17a`：`63d4e34f`（转译目标）、`b68c7115`（IAL 成本）、`2abee8ec`（Agent 长链错误）；方案讨论 `01a2b319`：`58b40510`、`02ea30be`（效率和不支持时的引导）；本轮 `01a2b862`：`264715a2`（纠正块属性与行内内容的混淆）、`eb5f3e5f`（讨论旧工具去留）、`e112d1c6` 和 `f0bcbf3f`（普通行内格式与实测）、`2c8ce2c5` 和 `7059cc61`（Tabs 与复杂块 ID 提示）。早期 Gemini 会话 `c1238cbf-b188-47e3-b80e-bae27731a048` 的 Step 53 是用户提出 MD/TextMark 分级的原话，不是硬禁所有富行内块的授权。
