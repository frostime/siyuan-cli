# Block patch：实机与隔离测试记录

本文件汇编开发与验收阶段的实机测试记录。原始测试报告保留原文：

- [R1 edit acceptance — independent audit](audit/R1-edit-acceptance.AUDIT.md)：R1 独立验收（基线 `main 10661ad`，代码至 `bde4b95`，Pi session `01a2b17a`）。
- [R2 editing boundaries report](audit/R2-editing-boundaries.REPORT.md)：R2 调研与结论（基线 `154ecec` / 代码至 `bde4b95`；历史快照）。
- [R2 inline round-trip spike](spike/R2-inline-roundtrip.SPIKE.md)：25 对 DOM 对照与 11 项 Patch 实测。

以下各节为原 `block-patch.METHOD.md` / `handover/R2-skill-refinement.HANDOVER.md` 中的验证记录，以及当前 session 的对比测试；正文按原文保留，仅调整已删除文件的链接和章节层级。

## R2 收尾与验收（2026-12-28）

来源：原 `block-patch.METHOD.md`（整理前基线 `d0a2773`）；相关 session：Pi `01a2b862`、AGY `7340d647`。

`pnpm run typecheck`、`pnpm run build`、`pnpm run test`（**357/357**）全部通过；构建产物的 `--help` 和 `skill read` 已核对。以下真实验收均在 dev 3.8.10 TEMP 下新建的独立临时文档完成，测试后已删除：

- **`@@ text` 收缩为忠实字面源码替换**：移除 `guards.ts` 中全部隐式行内语法屏蔽（URL、块引用、行内代码、公式、span/行内属性及行内语法注入限制），属性与正文同词按两次真实源码命中拒绝歧义；保留单块/类型/围栏边界，并在 `@@ text` 与 `@@ set`（非 `c`/`m`）拒绝独占一行的块级 `{: ...}` 注入（放行同行 span IAL，不改变 `update-block` 契约）；列表 `l` 复用 `leadingIndentWidth` 拦截 1 格缩进换符号（`- one\n * two`）后停止扩张正则。无 ID 与有 ID `@@ text` 共用 `resolveTextWriteMode`，拒绝同块混用 `md`/`textmark`；`verify.ts` 保持源码级校验并按需做对侧 `md`/`textmark` 内核回读以兼容合法转写。实测 dev 3.8.10：`@@ text` 修改 URL、行内公式、行内 span 属性以及在 `inline-memo` 段落中插入 `**加粗**` 均通过验证且 DOM 保真；同词歧义、块尾独立 IAL 注入、列表 1 格缩进换符号均正确拒绝。
- **MD 优先、TextMark 按需**：`classifyBlockEditCapability` 补入 `inline-memo`、多行 `inline-math`、含双引号静态 `block-ref`、无空格 span IAL 及 `file-annotation-ref`；普通无 IAL `block-ref`（含 `f(x)`）、单行 `inline-math`、`sup`/`sub` 放宽回 `md`。实测 `tool patch --file -` 提交 `apply:true` 修改含 `inline-memo` 段落的无关词，经 `block.getBlockDOM` 确认 `data-type="inline-memo"` 与备注内容完整保留；普通含 `f(x)` 引用 + 公式 + 括号 URL 段落在 `md` 模式下改字保留全部行内结构。
- **Patch 安全与验证加固**：补齐 `{{` 查询嵌入、列表项 `i` marker 缩进宽度、列表 `l` 符号与有序分隔符检查；拒绝自折叠标题（`fold="1" && heading-fold!="1"`）的 `@@ after`（实测返回 `FOLDED_HEADING_AFTER_UNSUPPORTED`）；计划绑定 `docBox`/`docPath` 并在 `verifyPlanFreshness` 复核；含删除的计划在执行 `deleteBlock` 前先校验前序更新与插入，插入按原兄弟间隙与 `opIndex` 声明顺序核对（混合删除无可靠 ID 时 fail-closed 停删）；精简 JSON 预览 `actions`；修复 `configPath` 路径处理与过期计划领取时立即擦除正文；修复 `command.ts` 布尔参数默认值覆盖 `--file`/`--json` 载荷的问题。
- **周边工具对齐**：`update-block` 保留整块替换语义，更新 `guideline` 并在 `--dry-run` 给出非阻塞富行内提示（实测命中 `inline-memo` 输出警告）；`brute-edit` 在文档与 `guideline` 中降级为纯草稿 `--overwrite`，STEP 4 同步补查并拦截无 IAL 的 `inline-memo`/`text`（实测 `--check true` 拦截）；`get-block-info` 修正块级 `type='b'` 自定义属性统计，单块增加实时 advisory `contentFormat`（容器标明仅针对自身），文档增加按权限过滤的 `special structures (indexed)` 与 `textmark recommended (indexed)` 摘要及去重块 ID（实测准确列出 `tabs`、`table` 与 `inline-memo` 所属段落 ID）；`get-block-content --edit true` 在出现 `[textmark-required]` 块时附带查看精确源码提示。

## R2 复核（2026-12-28，代码仍为 `bde4b95`）

来源：原 `block-patch.METHOD.md`。说明：此节是 R2 修复前的历史记录，其中“尚未实施 R2 修复”描述当时状态；后续修复见上节。

[行内对照实验](spike/R2-inline-roundtrip.SPIKE.md) 中，局部 `@@ text` 修改无关词时把行内备注改成上标，CLI 仍返回成功。下方 R1 验收只覆盖当时的样本。整段主动改写为纯文本与局部改字误伤其他内容，验收标准不同。见 [R2 调研报告](audit/R2-editing-boundaries.REPORT.md) 和 [原始预调研](../markdown-block-editing-research/markdown-block-editing-research.REPORT.md) §3–4。尚未实施 R2 修复。

## 分支验收（2026-12-27，代码至 `bde4b95`）

来源：原 `block-patch.METHOD.md`。

`pnpm run typecheck`、`pnpm run build`、`pnpm run test`（351/351）通过。构建产物的 `--help` 和 `skill read` 已核对。以下真实验收均在 dev 3.8.10 TEMP 下的独立临时文档完成，夹具已删除。

- 嵌套列表、尾段和分隔线共 11 个块。编辑视图每页 1 块和 3 块，按 `nextCursor` 续读，拼接输出与不限量读取一致。`e0e3387` 保留起始 ID 和范围，避免把深层游标误用为新锚点。隔离测试还逐页执行 `next:` 所给参数，覆盖标题范围和反向续读。视图随实时树变化，不是冻结快照。
- `update-block` 对 `tb` 在预览时拒绝，`patch` 可在其后新增段落。`bde4b95` 将 `p/h/c/m` 统一为可编辑正文的叶子类型，不改变 `brute-edit` 的整篇检查名单。
- 在含 tabs 的文档里，提交含无 ID 文本替换、段落更新、同锚点连续插入和列表项插入的计划。确认后顺序正确，重复确认被拒。单独删除列表项成功，修改预览后的目标会触发 `PLAN_STALE`。TextMark 改加粗文字保留链接及自定义属性；未编辑的 tabs 内容、ID 和属性保留（内核有时重排 IAL 键）。文档尾部追加成功。
- 同时删除父列表和在其子项后插入、向普通段落 prepend，预检一次报告两个错误。段落后紧接新标题的 `set` 在写前拒绝。

高风险操作必须确认计划；需要恢复包时显式运行 `checkpoint-doc`，Patch 不隐式请求历史。审批期间改动、撤销和权限收紧由隔离测试覆盖，未人工操作浏览器审批。以上不证明所有特殊语法、版本和瞬时并发场景均可无损编辑。

## 内核探针结果

来源：原 `block-patch.METHOD.md`。

2026-12-27 用 `9409933` 构建的 CLI 对 dev 3.8.10 的 TEMP 笔记本执行；仅在新建的 `pi-patch-smoke-*` 文档上测试，均已删除。以下是原生端点行为，不等于 Patch 已覆盖这些场景。

- `batchUpdateBlock` 带 `lockType: true` 对段落写 `first\n# Heading`、`first\n- listItem`、`first\n> quote`、`first\n---`、`first\n\nsecond` 都返回成功，`getChildBlocks` 只读到 `first`。`first\nsecond` 则保留两行。单查空行不够。对空段落写 `## New type` 可变成标题，二级标题也可变三级。
- 列表 `apple, pear` 整体改成 `pear, apple` 后列表项 ID 仍停在原位置。不能把容器重写当成保留后代身份的移动。反之，用首个列表项作 `previousID` 一次插入 `- C\n- D`，得到 `A,C,D,B` 四个同级项。
- `getBlockKramdowns(mode=textmark)` 返回 ID 到字符串的映射。替换其中强标记内的文字并带原 IAL 回写，链接和 `custom-source` 保留，原 `updated` 也被保留。因此不能仅以 `updated` 判断新鲜度；更新时不要主动回填旧时间戳。
- 带 tabs、表格的文档被 `brute-edit --check` 判为不合格；`update-block --dry-run` 对 tabs 返回 `UNSAFE_UPDATE_TARGET`。

## 58 次 Skill 隔离测试，怎样解读

来源：原 `R2-skill-refinement.HANDOVER.md`（Pi session `01a2b862`；基线 `fe0f600`）。

`opencode-go/deepseek-v4.1-flash`（D）和 `opencode-go/glm-5.3-flash`（G），`medium`。每次无历史、禁用扩展、自动上下文和自动技能。A/B/C 预载同版入口和相关资源，可只读本组其他资源和真实 CLI 帮助副本；X 无 Skill、无工具。测的是**已加载资源后的操作选择与产物**，未测自然触发、长任务或内核实际写入。P/R 的 DSL 经项目解析器核对。没有耗用 GPT 补测。下表为合计通过数，不是可靠的统计准确率。

| 单元及所在段 | A 原文 | B 删减 | C 短提示 | 结论与限度 |
|---|---:|---:|---:|---|
| P `edit-content.md` / Patch verbs | 2/2 | 2/2 | 4/4 | 可压缩动词说明。题目是指定块改词 + 另一段整块替换 + 该段前插。各版仍有组合示例，不支持删掉整个 DSL 或推断高风险动词已覆盖。 |
| W 同文件 / Whole-block leaf replacement | 4/4 | 2/4 | 4/4 | D/G 在 B 各错一次：把两个不同文档的已知段落拆成两份 Patch，还索取文档 ID。首轮部分帮助文件名未命中，复测加了相同别名后 B 也成功；不能断言示例必需。C 的关键是跨文档批量、输入形状和正文责任。 |
| C `read-content.md` / Continue an incomplete read | 2/2 | 2/2 | 4/4 | B 两次都另查帮助，C 四次均未查。可用一句保留原锚点和范围、传 `--cursor <nextCursor>`、`context` 扩大 limit、树变更重读。不要删过滤提示。 |
| H 同文件 / Get the source for a patch | 2/2 | 3/4 | 4/4 | D 在 B 漏 `--range self`，以为会读到标题，实际会读章节。保留短命令、实际格式与推荐格式、正文来源；不要因删示例丢掉标题例外。 |
| M `markdown.md` / md vs textmark and IAL rules | 2/4 | 3/4 | 3/4 | 全部 12 次都选对链接 span 路径；弯引号、漏字、附加解释导致部分不通过。C 还加了引号与输出要求，未证明要加新规则。不要凭此删掉未测的 Tabs、嵌入语法等知识。 |

余下 8 次：闭卷普通 Markdown（N）2/2；闭卷思源链接 IAL（M）0/2，两者都把 `{: ...}` 紧贴原生链接，实际会变文字，GLM 还混淆固定与动态引用。保留正确的 span 示例、属性位置和引号区别。另 GLM 两次在解释里误说 `@@ set` 总是高风险，但实际要求 `set + before` 直接应用时，R 原版和增强版各 2/2 正确，不必追加防御性长说明。

## 当前分支对比实机测试（2026-12-28，Pi session `01a2bd21`）

- **环境**：全局安装的 `siyuan-cli` 0.18.1（构建于 12-24，对应旧版）对比当前构建 `node bin/siyuan.mjs`（`feat/block-patch` HEAD `d0a2773`）；SiYuan dev 3.8.10，TEMP 笔记本。
- **夹具**：新建临时文档 `20261228225710-h1a76rd`，包含标题、普通段落与链接、带 `<span data-type="inline-memo" data-inline-memo-content="校勘说明">` 的段落、嵌套列表、tabs（A/B）。只在该夹具上执行写入；测试后已删除文档并清理本次计划文件。
- **`get-block-info <doc>`**：旧版只有基本信息；新版增加：
  ```text
  special structures (indexed):
    tabs (1): 20261228225710-fv91jk1
  textmark recommended (indexed):
    tabs (1): 20261228225710-fv91jk1
    inline-memo (1): 20261228225710-4twldch
  ```
- **单块 `get-block-info <p>`**：旧版无格式提示；新版增加 `content format: textmark (block contains inline-memo; use textmark mode)`。
- **`get-block-content --range children --showId true`（旧） vs `--edit true`（新）**：旧版返回 5 个子块，tabs 拍平，inline-memo 显示为 `标记文字<sup>（校勘说明）</sup>`；新版 `--edit true` 返回 13 个物理块，区分 `i` 列表项与 `p` 子段落、显示 tab 标题，并标记 `[textmark-required]`。`--edit true --format textmark` 输出：
  ```text
  Paragraph with <span data-type="inline-memo" data-inline-memo-content="校勘说明">标记文字</span> and normal word.
  ```
  默认 `--edit true`（`format=md`）在 `[textmark-required]` 段落上显示的是 md 序列化 `<sup>（校勘说明）</sup>`，与 patch 使用的 textmark 源不同（详见 [PENDING-ISSUES.md](block-patch.PENDING-ISSUES.md)）。
- **`brute-edit --check true`**：旧版 `SAFE: document 20261228225710-h1a76rd can use brute-edit (232 bytes, 5 child blocks)`；新版 `UNSAFE: document 20261228225710-h1a76rd should not use brute-edit (unsupported-block-types, block-ial-attrs, span-attrs)`。
- **`update-block --dry-run`（文档根 / tabs）**：旧版 `[dry-run] Would update 1 block(s) (0 with attrs to preserve).`；新版返回 `UNSAFE_UPDATE_TARGET`，拒绝文档根与 tabs，并给出叶子块/思源内编辑提示。
- **`update-block --dry-run`（inline-memo 段落）**：旧版只有 `[dry-run] Would update 1 block(s) (0 with attrs to preserve).`；新版给出 `[warn] Block 20261228225710-4twldch: block contains inline-memo; use textmark mode. Whole-block replacement with plain Markdown will overwrite existing inline markup/attributes; ...` 及 `lockType=true by default; 1 with rich inline content (see warnings)`。
- **`patch --dry-run`**：提交两处 `@@ text`（无块 ID）+ 一处 `@@ after`，新版自动为普通段落选 `mode=md`、为 inline-memo 段落选 `mode=textmark`；预览 2 update + 1 insert，`Risk flags: has-structural-writes`。
- **预检拒绝**：重复词返回 `AMBIGUOUS_MATCH` 并列出两个候选块 ID 与片段；`@@ set` 含空行返回 `MULTI_BLOCK_NOT_ALLOWED_IN_SET`，提示改用 `@@ after <id>`。
- **`patch` 准备并 `--confirm`**：`APPLIED`，`Updated: 2, Insertions: 1, Deleted: 0`，新块 ID `20261228225754-q8hbik0`，`Verified 4 block(s).`；`block.getBlockDOM` 确认 inline-memo 的 `data-type="inline-memo"`、`data-inline-memo-content="校勘说明"` 与改后的文字均保留；重复确认返回 `PLAN_ALREADY_USED`。

## 旧原型的三次 Agent 试用

2026-12-29 · 对照版本 `d7fd843`。旧原型留底：`git show 2f8c0eb:.dev/changes/block-patch/block-patch.PROTOTYPE.md`。这里测的是 `type ID | body` 记录，不是后来评议的方括号块头。

前两次任务相同：「把方案 B 的状态改为『已确认。』，附录的备注改为『已复核』，联调后面加一项『回归测试』。先给我看看改动，不要写笔记。」方案 A、B 均为「待确认」，备注是 inline-memo，联调和上线同属一个列表。第三次要求改 B 的状态并将两段时间安排合成一句，先预览；第二轮模拟告知被删段有入链。

**试用条件（Pi `01a2c046`，2026-12-29）。** 三个独立的 `deepseek-v4.1-flash` 会话，没有父对话，指定先读当前随包 Skill，只模拟下一步，不运行 CLI。向它们提供文字样例，未给标准答案。用 `d7fd843` 的解析器和 Planner 配模拟内核数据复核三份 Patch；未测实际写入、耗时或自然触发。

| 起点 | 实际选择 | 暴露的问题 |
|---|---|---|
| 已有旧原型的候选编辑视图 | 选对 B、备注属性、列表项；只替换属性片段 | 仍显式写 `textmark`，不能据此认定格式选择负担已消失 |
| 只有同一篇笔记的普通阅读结果 | 请求 `--edit true --limit=-1`，给它同一份候选视图后也选对三处 | 读取不限量，且把整条备注段落抄进新旧文本。小笔记成功不代表长文便宜 |
| 已有两段安排，要求合并并预览 | 先留第一块、删第二块；收到模拟入链警告后停下，提出检查引用或改留第二块 | Agent 不会凭一句「合并」就知道该留谁；警告必须在决定写入之前可见 |

三次都选了 `--dry-run`，满足「不写笔记」。前两次再给出模拟预览和「就按刚才看的改」，两者给出的下一条命令都要重新提交整份 Patch，准备再用计划号确认。**这是一条真实出现过的多余往返，并非 Agent 违反指令。** 重新准备基于当时的新内容，目标可能变化。需要比较「先备好可确认计划」与「只检查不留计划」两条使用路径，不能凭这三个样本断言频率或修改默认行为。

## 同期隔离复现与内核探针

同一 Pi 会话使用真实工具逻辑和模拟内核数据，未对下列反例执行写入：

- 把默认编辑视图中的整行 MD 备注当作 `@@ text` 原文：有 ID 报 `REQUIRES_TEXTMARK`，无 ID 报 `TEXT_NOT_FOUND`。改读整页 TextMark 后，复制普通链接 span 到默认匹配也会失败。若代码示例恰好包含备注的 MD 表示，无 ID 搜索会唯一命中代码示例。
- 把标题和独立状态段一起搜索，或把两段用空行连接搜索，不等于跨块定位。只有相邻段落时无 ID 匹配失败；另有同形示例代码时可生成修改代码块的计划。拆成两条段内操作可以生成正确计划。
- 两段干净草稿只导出第一段，交给 `brute-edit --overwrite --dry-run` 返回 `canApply: true`（35 → 16 bytes）。带编辑标记或 `--showId` 标记的全文同样通过（35 → 91 bytes）。检查旧文档不等于校验新稿完整性。
- 会议纪要七段改三段加清单，现有 Planner 可生成三次更新、一次插入、四次删除的计划。只验证可表达性，未验证 Agent 能顺利构造或执行，也未实现区间原语。

另见[多块插入探针](spike/R3-multi-block-insert.SPIKE.md)：在 dev 3.8.10 临时文档里确实执行了四次插入并回读；不要与模拟计划混为一谈。
