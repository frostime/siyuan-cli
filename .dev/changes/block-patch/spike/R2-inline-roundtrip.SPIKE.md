# 单块行内内容：MD 与 TextMark 写回对照

2026-12-28，`feat/block-patch` @ `154ecec`，SiYuan dev 3.8.10，TEMP。使用 `pnpm run build` 后的 `node bin/siyuan.mjs`。仅操作新建临时文档，4 个夹具均已删除并按路径复查；一次未执行的临时计划也已清除。未修改 CLI 实现。

## 方法

沿用前期 `.dev/changes/markdown-block-editing-research/markdown-block-editing-research.REPORT.md` 的区分：`getBlockKramdowns(mode=md)`、`mode=textmark`、`blocks.markdown` 不能混用。本轮只比较前两者，不测试整篇重写。

- 每篇先建一个 `SpikeTarget` 段落作为块引用目标。每个样本建两个独立段落，格式为 `今天 K编号 <样本> end`。分别从 MD 和 TextMark 读出，去掉尾部独占一行的块 IAL，只改“今天”为“昨天”，经 `tool update-block` 批量写回。两组内核数据类型均为 `markdown`。
- 首轮 18 对看 TextMark 回读；第二轮扩为 25 对，以写前实际 DOM 为基线，比对 `block.getBlockDOM` 中样本的行内标签、属性和值、正文。忽略 U+200B、U+2060、属性顺序及 `data-type` 词序。确认所有目标均改成“昨天”，50 块 ID 及顺序不变。
- 另测当前 `tool patch <doc-id> --patch @stdin --apply`：11 个段落各提交一次 `@@ text <id>`，只替换同样的两个字。独立检查实际 DOM，不以 CLI 的成功消息为依据。

## 25 对结果

TextMark 组 25/25 与基线一致；MD 组 19/25 一致。差异如下（`ID` 指夹具内的实际引用目标）：

| 初始结构或构造输入 | MD 组回写结果 | 影响 |
|---|---|---|
| `<span data-type="inline-memo" data-inline-memo-content="校勘说明">甲</span>` | `甲<sup>（校勘说明）</sup>` | 行内备注变成上标 |
| `<span data-type="a" data-href="https://example.org">论文</span>{: custom-source="keep"}` | 链接仍在，但属性变成链接后的字面文字 | 自定义属性丢失；仅比 TextMark 回读可漏报 |
| `<span data-type="block-ref" data-subtype="s" data-id="ID">论文</span>{: custom-source="keep"}` | 同上，引用之后多了一段字面文字 | 引用的行内属性丢失 |
| `inline-math` 的 `data-content="a_esc_newline_b"`，初始 DOM 为真实换行 | `$a b$` | 公式中的换行变空格 |
| `<span data-type="text strong" style="color: red;">红色</span>` | `data-type="strong"`，颜色与粗体仍在 | 标记变化，未证明可见样式丢失 |
| `<span data-type="block-ref" data-subtype="s" data-id="ID">他说 &quot;ok&quot;</span>` | MD 导出 `((ID "他说 "ok""))`，写回变普通文字 | 不带 IAL 的静态引用也可能失效 |

两条路径均与初始 DOM 一致的 19 对：普通静态引用、动态引用、含 `f(x)` 的引用锚文本、行内代码、含反引号的行内代码、`$E=mc^2$`、`$\frac{a}{b} + \alpha$`、`$x+\$y$`、上下标、粗斜体/删除线/高亮、含括号 URL、单独红色文字、加粗带自定义 IAL、加粗链接、引用/代码/公式混排、相邻强调和代码公式、加粗公式输入、加粗引用输入、代码带自定义 IAL。此处仅对照**初次入库后的实际结构**，不保证任意输入语法、组合或其他内核版本保真。

## 现有 Patch 的真实表现

11 项均执行成功，CLI 退出码 0，独立 DOM 对比 10 项未改变范围外的结构。唯一异常是行内备注：计划选择了 `md`，更新后的备注变成上标。普通代码、含括号 URL 走 `md`；带括号或引号的引用、单行公式、含转义美元的公式、带属性链接、多行公式、加粗公式和加粗引用走 `textmark`。

**判断：** 普通格式不必一律要求 Agent 读写 TextMark。不能用“无 IAL”判定 MD 一定安全，尤其是含分隔引号的引用、行内备注与多行公式。优先修正 `inline-memo` 漏判。格式能否往返与 `@@ text` 能否正确保护语法是两个独立问题；本轮只改无关正文，不证明允许在标记内部任意搜索替换。

附带观察：先前一次通过 `tool patch --file -` 在 JSON 中提交 `apply:true` 只保存计划，未得到 `applied`。上面的实际执行数据来自显式 `--apply` 的独立夹具。
