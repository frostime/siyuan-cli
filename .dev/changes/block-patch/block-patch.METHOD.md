# Block patch：实施边界与验证

## R2 收尾与验收（2026-12-28）

`pnpm run typecheck`、`pnpm run build`、`pnpm run test`（**357/357**）全部通过；构建产物的 `--help` 和 `skill read` 已核对。以下真实验收均在 dev 3.8.10 TEMP 下新建的独立临时文档完成，测试后已删除：

- **`@@ text` 收缩为忠实字面源码替换**：移除 `guards.ts` 中全部隐式行内语法屏蔽（URL、块引用、行内代码、公式、span/行内属性及行内语法注入限制），属性与正文同词按两次真实源码命中拒绝歧义；保留单块/类型/围栏边界，并在 `@@ text` 与 `@@ set`（非 `c`/`m`）拒绝独占一行的块级 `{: ...}` 注入（放行同行 span IAL，不改变 `update-block` 契约）；列表 `l` 复用 `leadingIndentWidth` 拦截 1 格缩进换符号（`- one\n * two`）后停止扩张正则。无 ID 与有 ID `@@ text` 共用 `resolveTextWriteMode`，拒绝同块混用 `md`/`textmark`；`verify.ts` 保持源码级校验并按需做对侧 `md`/`textmark` 内核回读以兼容合法转写。实测 dev 3.8.10：`@@ text` 修改 URL、行内公式、行内 span 属性以及在 `inline-memo` 段落中插入 `**加粗**` 均通过验证且 DOM 保真；同词歧义、块尾独立 IAL 注入、列表 1 格缩进换符号均正确拒绝。
- **MD 优先、TextMark 按需**：`classifyBlockEditCapability` 补入 `inline-memo`、多行 `inline-math`、含双引号静态 `block-ref`、无空格 span IAL 及 `file-annotation-ref`；普通无 IAL `block-ref`（含 `f(x)`）、单行 `inline-math`、`sup`/`sub` 放宽回 `md`。实测 `tool patch --file -` 提交 `apply:true` 修改含 `inline-memo` 段落的无关词，经 `block.getBlockDOM` 确认 `data-type="inline-memo"` 与备注内容完整保留；普通含 `f(x)` 引用 + 公式 + 括号 URL 段落在 `md` 模式下改字保留全部行内结构。
- **Patch 安全与验证加固**：补齐 `{{` 查询嵌入、列表项 `i` marker 缩进宽度、列表 `l` 符号与有序分隔符检查；拒绝自折叠标题（`fold="1" && heading-fold!="1"`）的 `@@ after`（实测返回 `FOLDED_HEADING_AFTER_UNSUPPORTED`）；计划绑定 `docBox`/`docPath` 并在 `verifyPlanFreshness` 复核；含删除的计划在执行 `deleteBlock` 前先校验前序更新与插入，插入按原兄弟间隙与 `opIndex` 声明顺序核对（混合删除无可靠 ID 时 fail-closed 停删）；精简 JSON 预览 `actions`；修复 `configPath` 路径处理与过期计划领取时立即擦除正文；修复 `command.ts` 布尔参数默认值覆盖 `--file`/`--json` 载荷的问题。
- **周边工具对齐**：`update-block` 保留整块替换语义，更新 `guideline` 并在 `--dry-run` 给出非阻塞富行内提示（实测命中 `inline-memo` 输出警告）；`brute-edit` 在文档与 `guideline` 中降级为纯草稿 `--overwrite`，STEP 4 同步补查并拦截无 IAL 的 `inline-memo`/`text`（实测 `--check true` 拦截）；`get-block-info` 修正块级 `type='b'` 自定义属性统计，单块增加实时 advisory `contentFormat`（容器标明仅针对自身），文档增加按权限过滤的 `special structures (indexed)` 与 `textmark recommended (indexed)` 摘要及去重块 ID（实测准确列出 `tabs`、`table` 与 `inline-memo` 所属段落 ID）；`get-block-content --edit true` 在出现 `[textmark-required]` 块时附带查看精确源码提示。

## R2 复核（2026-12-28，代码仍为 `bde4b95`）

[行内对照实验](spike/R2-inline-roundtrip.SPIKE.md) 中，局部 `@@ text` 修改无关词时把行内备注改成上标，CLI 仍返回成功。下方 R1 验收只覆盖当时的样本。整段主动改写为纯文本与局部改字误伤其他内容，验收标准不同。见 [R2 调研报告](audit/R2-editing-boundaries.REPORT.md) 和 [原始预调研](../markdown-block-editing-research/markdown-block-editing-research.REPORT.md) §3–4。尚未实施 R2 修复。

## 分支验收（2026-12-27，代码至 `bde4b95`）

`pnpm run typecheck`、`pnpm run build`、`pnpm run test`（351/351）通过。构建产物的 `--help` 和 `skill read` 已核对。以下真实验收均在 dev 3.8.10 TEMP 下的独立临时文档完成，夹具已删除。

- 嵌套列表、尾段和分隔线共 11 个块。编辑视图每页 1 块和 3 块，按 `nextCursor` 续读，拼接输出与不限量读取一致。`e0e3387` 保留起始 ID 和范围，避免把深层游标误用为新锚点。隔离测试还逐页执行 `next:` 所给参数，覆盖标题范围和反向续读。视图随实时树变化，不是冻结快照。
- `update-block` 对 `tb` 在预览时拒绝，`patch` 可在其后新增段落。`bde4b95` 将 `p/h/c/m` 统一为可编辑正文的叶子类型，不改变 `brute-edit` 的整篇检查名单。
- 在含 tabs 的文档里，提交含无 ID 文本替换、段落更新、同锚点连续插入和列表项插入的计划。确认后顺序正确，重复确认被拒。单独删除列表项成功，修改预览后的目标会触发 `PLAN_STALE`。TextMark 改加粗文字保留链接及自定义属性；未编辑的 tabs 内容、ID 和属性保留（内核有时重排 IAL 键）。文档尾部追加成功。
- 同时删除父列表和在其子项后插入、向普通段落 prepend，预检一次报告两个错误。段落后紧接新标题的 `set` 在写前拒绝。

高风险操作必须确认计划；需要恢复包时显式运行 `checkpoint-doc`，Patch 不隐式请求历史。审批期间改动、撤销和权限收紧由隔离测试覆盖，未人工操作浏览器审批。以上不证明所有特殊语法、版本和瞬时并发场景均可无损编辑。

## 内核探针结果

2026-12-27 用 `9409933` 构建的 CLI 对 dev 3.8.10 的 TEMP 笔记本执行；仅在新建的 `pi-patch-smoke-*` 文档上测试，均已删除。以下是原生端点行为，不等于 Patch 已覆盖这些场景。

- `batchUpdateBlock` 带 `lockType: true` 对段落写 `first\n# Heading`、`first\n- listItem`、`first\n> quote`、`first\n---`、`first\n\nsecond` 都返回成功，`getChildBlocks` 只读到 `first`。`first\nsecond` 则保留两行。单查空行不够。对空段落写 `## New type` 可变成标题，二级标题也可变三级。
- 列表 `apple, pear` 整体改成 `pear, apple` 后列表项 ID 仍停在原位置。不能把容器重写当成保留后代身份的移动。反之，用首个列表项作 `previousID` 一次插入 `- C\n- D`，得到 `A,C,D,B` 四个同级项。
- `getBlockKramdowns(mode=textmark)` 返回 ID 到字符串的映射。替换其中强标记内的文字并带原 IAL 回写，链接和 `custom-source` 保留，原 `updated` 也被保留。因此不能仅以 `updated` 判断新鲜度；更新时不要主动回填旧时间戳。
- 带 tabs、表格的文档被 `brute-edit --check` 判为不合格；`update-block --dry-run` 对 tabs 返回 `UNSAFE_UPDATE_TARGET`。

## 改动顺序与职责

1. 加固 `src/tool/builtins/` 中的 `brute-edit`、`update-block` 与相关入口提示。暂留原命令，整篇重写只适用于允许重建子块身份的简单草稿；局部修改不应导向整篇覆盖。`--replacements` 可跨块，不把它静默改成单块查找。保留 `checkpoint-doc` 原恢复包约定，不把 Markdown、TextMark 或历史请求受理等同于可自动回滚。
2. `tool patch` 采用一套输入语法。普通 `text` 用原文唯一匹配，`set` 只处理支持的单个叶子块；`set-container` 是显式的高风险子树替换，不含文档根。按锚点进行 `before`、`after`，按容器进行 `prepend`、`append`，另有 `delete`。不支持的结构组合必须拒绝。读取和写入共用能力判断，避免给每个工具单独复制一套黑名单。
3. 把 Patch 解析、文档局部状态与冲突检查、计划存取及执行封装在编辑模块。现有权限层负责各操作的策略和审批，不能让工具自己绕过 guard。`get-block-content` 增加可选编辑视图，`locate-block` 仍负责定位。命令帮助解释输入和错误；`skills/siyuan-cli/` 负责选工具、验证、异常处理和不可用时的引导。

## 必须验证的实现假设

- 先确定输入允许修改的范围。不能把标签、URL、块引用目标或 IAL 当成一般正文。仅靠空行分割不能证明 `set` 只有一块，例如段落后紧跟 ATX 标题。`lockType` 对空段有例外，且不检查块数量。容器更新可能按位置给内容重新分配旧身份。见 [SiYuan 3.8.10 block_update.go](https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/model/block_update.go#L218)。不通过本地 Lute 猜测整个文档的无损转录。输入或保留条件没有把握就收窄支持范围，给出可操作错误。
- 用树接口取得正文和实际父子关系。`getChildBlocks(heading)` 是标题范围，不是物理父关系；`getBlockTreeInfos` 提供物理父块和相邻块。`attributes` 表不包含所有 IAL，SQL 索引有延迟。预检、提交前复查和写后验证都不能把索引视作已落盘正文。不要因过滤、缺失或截断而假定不存在冲突。
- 默认准备并保存短期计划；显式 `--dry-run` 只验证不保存。计划绑定工作空间与文档，限制本地敏感内容和生命周期。确认时重新检查计划、目标与策略；审批后、写入前复核内容与位置。两次进程竞争确认只有一方可执行。没有服务端条件写入或整批回滚承诺。
- [3.8.0 的更新接口](https://github.com/siyuan-note/siyuan/blob/v3.8.0/kernel/api/block_op.go#L39) 已解析 `lockType`；结构写入不能按同一版本推断。[3.8.7 的 prepend](https://github.com/siyuan-note/siyuan/blob/v3.8.7/kernel/api/block_op.go#L611) 走队列，[3.8.8 的同步接口](https://github.com/siyuan-note/siyuan/blob/v3.8.8/kernel/model/block_operation.go#L17) 返回事务错误。采用同步 `/api/block/*`，而非直接使用普通操作异步入队的 `/api/transactions`。合并独立更新、确定插入顺序、最后删除；危险步骤前验证依赖，任一步失败即停。版本不满足所需语义时明确拒绝，不静默退化。
