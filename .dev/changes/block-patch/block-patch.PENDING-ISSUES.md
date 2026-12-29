# Block patch：剩余问题与限制

本文件汇总仍未解决、未验证或明确为设计边界的事项。已有文档中的原句按原文摘录；本次 session `01a2bd21` 发现的问题保留原始对话表述。

## 1. `get-block-content --edit` 的格式与 patch 实际源码不一致

2026-12-28，Pi session `01a2bd21`（用户 entry `02330e99`，分析 entry `9508dcfb`）。

用户原话：

> 当前的 get block content 看上去 edit 下的格式和 patch 实际的格式也不太一样啊？

以及：

> get content 获取的内容格式其实很繁琐，而且和 patch 实际需要的也不一定完全一致（因为本质上就是旧版的格式的延续）

分析原文：

> 对，你的观察是准确的。**底层数据来源相同，但“视图展示格式”和“patch 实际匹配/写入的格式”并不总是同一份文本**。

> `get-block-content.ts` 和 `planner.ts` 都：
>
> - 用 `block.getBlockKramdowns(mode: 'md' | 'textmark')` 取源码；
> - 用同一个 `classifyBlockEditCapability()` 判断 `md` / `textmark` / `anchor-only`；
> - 去掉尾部 block IAL。
>
> 所以一致性基础是有的。问题在**选择格式的规则不同**：
>
> - `get-block-content --edit true`：整个视图共用一个 `format`，默认 `md`；
> - `patch`：每个块根据 `cap.mode` 自行选 `writeMode`：
>
> ```ts
> function resolveTextWriteMode(capMode, opFormat) {
>   return capMode === 'textmark' || opFormat === 'textmark'
>     ? 'textmark'
>     : 'md';
> }
> ```
>
> 也就是说：
>
> | 块的 `editMode` | 编辑视图 `format=md`（默认） | 编辑视图 `format=textmark` | `patch @@ text` 未带 `textmark` | `patch @@ text ... textmark` |
> |---|---|---|---|---|
> | `md` | md 源 | textmark 序列化 | **md 源** | textmark 源 |
> | `textmark` | md 序列化 | **textmark 源** | **textmark 源**（自动） | textmark 源 |
> | `unsupported` | 仅摘要/锚点 | 仅摘要/锚点 | 拒绝 | 拒绝 |
>
> 因此有两种方向的不对齐。

方向 A 原文：

> 默认 md 视图下，`[textmark-required]` 块显示的不是 patch 源。实测夹具中的 inline-memo 段落：
>
> `get-block-content <doc> --edit true`（默认 `format=md`）显示：
>
> ```text
> @@2026...4twldch@@p [textmark-required]
> Paragraph with 标记文字<sup>（校勘说明）</sup> and normal word.
> ```
>
> 但 `patch` 实际搜索和写入的是 textmark 源：
>
> ```text
> Paragraph with <span data-type="inline-memo" data-inline-memo-content="校勘说明">标记文字</span> and normal word.
> ```
>
> 所以：
>
> - Agent 复制可见词 `normal word` → 两边都有，能成功；
> - Agent 复制 `<sup>（校勘说明）</sup>` 或整行 md 序列化 → patch 找不到，因为它在 textmark 源里搜索；
> - Agent 用 `@@ set <id>` 且不带 `textmark` → 报 `REQUIRES_TEXTMARK`（小块的错误里会直接内联 `textmarkSource`，算一个恢复手段）。

方向 B 原文：

> 反过来更容易被忽略。`--edit true --format textmark` 会把**整个视图**都按 textmark 输出，包括 `editMode: md` 的普通块。
>
> 假设普通段落中有普通链接：
>
> - 默认 md 视图 / patch 默认源：
>   ```text
>   Plain paragraph with [link](https://example.com/old)
>   ```
> - `--format textmark` 视图：
>   ```text
>   Plain paragraph with <span data-type="a" data-href="https://example.com/old">link</span>
>   ```
>
> 如果 Agent 为了看 inline-memo，整个文档用了 `--format textmark`，然后把普通块的 `<span data-type="a"...>` 复制进：
>
> ```text
> @@ text 2026...p1
> ```
>
> 但没有在 header 上写 `textmark`：
>
> - `cap.mode` 是 `md`；
> - `op.format` 未指定；
> - `resolveTextWriteMode` 返回 `md`；
> - patch 在 md 源里搜索 `<span ...>` → `TEXT_NOT_FOUND`。
>
> 而且这条路径的提示比较弱：
>
> ```text
> TEXT_NOT_FOUND
> Search text not found in target block source.
> ```
>
> 因为 `needsTmHint` 只在 `cap.mode === 'textmark' && op.format !== 'textmark'` 时触发；这种“md 块 + 用了 textmark 视图但没加 flag”的组合，不会得到格式提示。必须显式写成：
>
> ```text
> @@ text 2026...p1 textmark
> ```
>
> 才与 textmark 视图一致。

装饰与 `body` 原文：

> 即使 `format` 和 `writeMode` 对上了，文本输出也不是纯源码：
>
> - `@@<id>@@<type>` 标记；
> - 嵌套缩进（每层 2 空格）；
> - `[textmark-required]` / `[anchor-only: ...]` 标签；
> - 容器在 `--range children` 下只显示摘要，不展开完整子树；
> - 尾部 block IAL 被去掉；
> - 文档根 `--range self` 只给标题。
>
> JSON 输出相对干净。注意：`body` 没有标记和缩进，但它仍跟随 `data.format`，**不跟随 `editMode`**。所以默认 md 视图下，这个 `body` 仍是 md 文本，不是 patch 会用的 textmark 文本。只有再跑一次 `--edit true --format textmark`，`body` 才与 patch 的 textmark 源一致。容器若要完整正文，还需要 `--range self`。

评价原文：

> 这不是底层数据错了，也不是两套解析器；两边确实共用 `getBlockKramdowns` 和 `classifyBlockEditCapability`。真正的 interface 问题在于：
>
> > 对 Agent 来说，“我读到的源码”和“patch 会搜索的源码”不能仅凭一个默认视图确定，需要同时理解 `data.format`（视图格式）、`editMode`（块推荐格式）、`op.format`（操作显式格式）三层规则。
>
> 对普通可见文字改动通常没感觉，因为同一句话在 md 和 textmark 里往往都存在；一旦复制的是带格式的源码片段，就会撞到不一致。默认 md 视图有 `[textmark-required]` 标记和 header hint 可提醒；反向（textmark 视图里编辑普通块）目前只有 Skill 文档要求“`Use one format per block` / `Add textmark to force that format`”，错误提示反而更弱，是更容易踩的坑。
>
> 更一致的 interface 方向可以是：
>
> 1. **视图按块使用推荐格式渲染**（每个块用 `editMode` 对应的源），而不是整个视图强制一个 `format`；
> 2. 或至少在 JSON 中给每个块同时返回 `writeMode` 和 `writeSource`，保证它就是 `patch` 实际搜索/写入的源码；
> 3. 或至少补齐方向 B 的错误提示：当 `cap.mode === 'md'` 且 `op.format` 缺失，但搜索失败、textmark 源里能匹配时，提示 `Add textmark to @@ text / re-read with default md view`。
>
> 实现上，默认 md 视图本来就已经同时取了 md 和 textmark 两套文本（`fetchBlockContentsStrict(..., true)`），所以要在视图或 JSON 里直接给出“patch 实际 writeSource”成本并不高；textmark 视图若要同样自洽，则需要额外补取 md 文本。

## 2. `update-block` 富行内块保护仍是非强制

- R1 审计（2026-12-27）原文：

  > 风险：Agent 若走 `update-block` 并传普通 Markdown（例如旧 `get-block-content` 默认输出），会静默丢失行内 span IAL。技能文档要求用 `--edit true --format textmark` 检查，但该工具没有硬保护。

- 后续 R2 增加 `--dry-run` 提示（原文，来自 R2 收尾记录）：

  > `update-block` 保留整块替换语义，更新 `guideline` 并在 `--dry-run` 给出非阻塞富行内提示（实测命中 `inline-memo` 输出警告）

- 当前仍存在的缺口（原文，来自 2026-12-28 的 session `01a2bd21` 分析）：

  > **残留风险点在 `update-block`**：富行内警告只在 `--dry-run` 出现，真正的写入路径不会强制拒绝或附加警告；如果调用方跳过 dry-run 并传入普通 Markdown，仍可能丢失 inline span 样式/属性。走 `patch @@ text` 没有这个问题。

## 3. 复杂结构内容编辑仍是明确边界

R1 审计（2026-12-27）原文：

> - `patch` 将富表格、custom block、AV、query embed、HTML block、mindmap、textmark/行内特殊结构等分类为 `unsupported` / `anchor-only`；`tabs`/`tab` 为 `textmark-required`。
> - 可编辑：`p/h/c/m` 叶子；容器 `set-container` 仅允许 `b/l/i/s/callout/tabs`，但 tabs 通常因 `tabs-active-id` 等属性被 `UNRESTORABLE_BLOCK_ATTRS` 拒绝；`before/after` 可以用复杂块作锚点；`prepend/append` 不允许 tabs/mindmap/mindmap_item。
> - 实测富表格 cell、tabs 容器结构（增删/重排 item）、custom/AV/query/HTML 内容均不能在 `patch` 中编辑；`update-block` 也拒绝这些块。它们只能作为锚点或在思源中直接编辑。
> - 对比官方 MCP：官方 MCP 对 tabs/mindmap 提供 `dom` 读写路径；当前 `block-patch` 选择拒绝而不是 DOM 适配。这是范围选择，不是遗漏；但如果目标是“Agent 能改所有复杂结构”，当前方案不足以覆盖。

## 4. `delete` 的保护强度

R1 审计（2026-12-27）原文：

> - 源码：`patch` 的 `delete` 只对入链、`custom-avs` 数据库绑定、`custom-riff-decks` 闪卡产生 warning（入链 SQL 截断时失败关闭）；不硬拒绝，不检查目标/后代的 `custom-*` 或其他属性，也不检查 span IAL。
> - 实测：对带 `custom-source` 的富行内块 `@@ delete` `--dry-run` 显示为有效 high-risk 计划，除 `has-delete` / `has-structural-writes` 外没有额外属性警告；`--apply` 会停在 PLAN READY，需显式确认。
> - 这是“高风险操作需确认”的设计；如果期望“带属性/被引用的块绝不允许删除”，需要额外的硬拒绝或更强警告。

## 5. 审批与真实并发

R1 审计（2026-12-27）原文：

> - 本次 dev 配置 `edit=allow, delete=confirm`；普通编辑/插入/文本未触发审批。
> - 未在真实浏览器/审批中心确认 `delete` / `set-container` 高风险管理；只验证到 PLAN READY 不写入。交接说明中的审批取消/超时/权限收紧由隔离 HTTP 测试覆盖，本次未重复测试。
> - 计划 staleness 已实测（`PLAN_STALE`，0 写入）；并发写入之间的瞬时竞争由 `verifyPlanFreshness` + 源码设计声明，未在真实环境人工并发压测。

R2 收尾记录（2026-12-28）原文：

> 高风险操作必须确认计划；需要恢复包时显式运行 `checkpoint-doc`，Patch 不隐式请求历史。审批期间改动、撤销和权限收紧由隔离测试覆盖，未人工操作浏览器审批。以上不证明所有特殊语法、版本和瞬时并发场景均可无损编辑。

## 6. `brute-edit` 去留、合并发布与真实使用验收

原 `R2-skill-refinement.HANDOVER.md` `## Pending and Next` 原文：

> `brute-edit` 去留、合并发布、完整真实使用验收均另议。

原 R2 调研报告（2026-12-28）原文：

> 待实际使用验收后再决定是否删除或改名。

## 7. 其他已知限制与测试覆盖缺口

R1 审计（2026-12-27）原文：

> - `@@ text` 对富表格块（含 `colgroup`）先报 `UNRESTORABLE_BLOCK_ATTRS`，而不是 `UNSUPPORTED_BLOCK_EDIT`；仍是无写入拒绝，但诊断优先级可视为小问题。
> - `brute-edit` 的 SQL 检查仍可能短暂滞后，且无法检测外部 `siyuan://blocks/<id>` 链接（技能文档已注明）。
> - 编辑视图在我们的 27 块复杂夹具上约 2975 字符，同文档普通读取约 1190 字符（含 header/markers，约 2.5 倍）；这是单次观察，不是正式 benchmark。编辑视图是 opt-in，普通阅读不变。

原 R1 交接（2026-12-27）`## Current Status` 原文：

> 重要限制：混合操作不是整批原子事务，写前复查与写入之间仍可能有竞争。遇到部分失败或写后验证异常，先重读，不得整份重放。富表格内部、脑图、数据库等不应强行经 Markdown 重写。`brute-edit` 仍用于满足检查且允许重建身份的简单草稿，跨块替换不等价于单块 `text`。

AGY `ea0820e6`（2026-12-28，skill 精简提交 `ddcf13a`）的验证缺口原文：

> **缺口：**
> - 测试时每组只替换一处，这次合并后的整体效果没有重新测。
> - 自然触发和真实内核写入也没测。
> - 组合 Patch 示例没改，所以没有重新跑解析器。

58 次隔离测试的覆盖局限见 [TEST-RECORDS.md](block-patch.TEST-RECORDS.md#58-次-skill-隔离测试怎样解读)。
