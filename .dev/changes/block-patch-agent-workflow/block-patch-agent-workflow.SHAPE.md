---
status: locked
locked: 2026-12-29
---

# 变更设计：编辑视图、Patch 反馈与 Agent 指引

先让默认读取、匹配和预览围绕同一块、同一份正文工作。保留已有命令和写入语义。连续同级区间替换（`@@ replace`）已独立拆至 [block-patch-range-replace](../block-patch-range-replace/README.md)，不在本单元实施范围内。

## A1 · 运行代码与回归测试

本文件只划定运行行为和测试的改动。CLI Help 文案（A2）与随包 Skill / 文档（A3）见[独立交付设计](block-patch-agent-workflow.AUTHORING.md)，不混入代码提交。

以 `feat/block-patch@d7fd843` 为参照。行数是定位改动集中度的粗估，不是承诺。生产代码集中在读工具和计划阶段，不涉及执行器或内核适配层。

```text
src/
├── shared/block-safety.ts               modify +15–25/-0–5    local edit：共享叶子源码选择（resolveTextWriteMode / resolveLeafEditableSource）
└── tool/
    ├── edit-view.ts                     create ~140–190       new module：容器 marker 提取、compact 渲染、断页祖先链、I6 可见入链批查
    ├── builtins/get-block-content.ts    modify +60–90/-50–85  moderate reorganization：编辑视图编排、auto 格式与 JSON 契约
    ├── builtins/patch.ts                modify +15–30/-5–12   local edit：候选、预览呈现与 --dry-run 尾注提示
    ├── builtins/update-block.ts         modify +3–8/-3–8      local edit：修正文档根拒绝与 dry-run 富行内提示，不改写入策略
    ├── patch/planner.ts                 modify +45–80/-15–25  local edit：统一选源、命中点居中片段、best-effort 预览上下文与方向 B/跨行提示
    └── patch/types.ts                   modify +2–8/-0–2      additive：预览可选上下文
tests/
├── get-block-content-edit.test.ts       modify +80–130/-15–25 local edit：输出、容器 marker、I6 权限/降级、结构和续读
└── patch-planner-executor.test.ts        modify +40–80/-0–8    additive：从返回正文构造 Patch，核对命中、上下文预览和恢复
```

### 谁负责哪部分

**源码归属。** `src/shared/block-safety.ts` 已经拥有块能力分类和尾部块属性拆分。把 `planner.ts::resolveTextWriteMode` 的选择规则移到这里，针对支持的叶子返回实际模式和去掉尾部块 IAL 的正文。无 ID 发现、有 ID 修改、默认编辑读取共用同一规则。显式读取 `md` 是查看指定表示，不是允许 Patch 强制用有损表示修改富块。保持单块唯一字面匹配、同块多操作和冲突检查，不加跨格式重试。

**视图归属。** `get-block-content.ts::runEditView` 继续使用 `readEditTree` 和 `fetchBlockContentsStrict`。先构造块记录，再渲染 compact；不用解析 compact 生成 JSON。已有默认查询拿到了 MD、TextMark 和属性，不为每个块再请求一次。仅改编辑分支，普通阅读、`--showId true` 的 `@@id@@type`、范围和上限不变。

- 输出按[使用样例](block-patch-agent-workflow.TARGET-SPEC.md)。去掉 `indentLines` 对正文的加工。单行前导空白有歧义时也另起一行；空块只给块头。`[p ID textmark]` 标明该块推荐 TextMark，`[t ID anchor-only]` 配简短原因。状态标记不能冒充可复制正文。
- 扩展 `containerHeaderSummary`：只取容器自身标记，不带出正文、后代 IAL 或重复 ID。实测过的 `i` 序列化可能是 `- {: id="…" ...}正文`，不能原样截首行；先采集有序、任务、自定义任务标记的真实样例再决定提取规则。`getBlockTreeInfos` 不提供任务状态。保留 callout/tab 标题；只在确认能识别时显示具体标记，不把未知状态猜成未完成。
- 非文档容器 `--range self` 仍取该容器完整表示，每次只返回这一个目标；省略 `--format` 时同样走 `auto`（按该容器的推荐模式选源，如 `tabs` 用 `textmark`、普通列表用 `md`，并在 `blocks[0].format` 如实标出）；文档 `self` 仍只有标题。标题块自身也要用 `self`，默认 `children` 是章节。对明确指定的容器重写不承诺摘要足够。
- 头部仅保留文档、范围、数量和必要提示。页首缺物理父项时，单独给可见祖先链的类型与 ID（并 best-effort 补出最近父容器的自身 marker，拉不到则仅列类型与 ID，绝不因祖先权限阻断当前页），不伪造一条正文记录或计入 `limit`。`next:` 保留原始锚点、方向、范围、上限、显式格式和游标。`context` 仍提示扩大窗口；不吞掉过滤与截断信息。`--bodyOnly` 仍只省头部，不把输出变成无标记导出。

**JSON 与兼容性（已锁定）。** 不再用一个全局格式谎称每个块都是 MD。沿用 `data.blocks[].body` 与 `editMode`，不返回两份重复源码。将 `data.format` 定义为视图选择策略：省略 `--format` 时为 `auto`，显式 `md` / `textmark` 保持原义；不增加必须学习的新参数。新增 `blocks[].format` 表示该条完整正文实际格式，摘要或标题为 `null`。`editMode` 仍描述能力而非实际返回格式。仅新分支的编辑视图有此契约调整，直接消费旧版 edit JSON 的脚本需迁移；不改通用 JSON 信封。

| 同页目标 | 默认编辑视图 | 显式 `--format md` | 显式 `--format textmark` |
|---|---|---|---|
| 普通链接段落 | MD，默认匹配 | MD | TextMark，复制标记须给 `@@ text ID textmark` |
| 行内备注段落 | TextMark，默认匹配 | MD，仅查看 | TextMark，默认匹配 |
| 树中的列表项 | 自身标记，非叶子源码 | 同左 | 同左 |

**反馈归属。** `planner.ts` 负责目标与上下文，`builtins/patch.ts` 呈现。候选与预览围绕命中点截取前后窗口（非固定截段首）。优先利用已读且获准展示的实际块和邻近信息；对有 ID 操作需要补读邻近标题/兄弟片段时，必须走**独立的 best-effort `block.getBlockKramdowns` 批读**（每个动作最多 1–2 个邻近 ID，绝不混入 fail-closed 的 `fetchBlockContentsStrict`，避免邻近块权限拒绝误杀合法写入）。不要把邻近标题断言为所属章节（中性展示如 `near ## 方案 B`），也不要为一次有 ID 的操作补读整篇正文。插入已有 `locationSummary`，优先复用。保持 `TEXT_NOT_FOUND`、`AMBIGUOUS_MATCH` 等机器码；多行未命中时提醒单块边界，不把合法代码换行当作跨块错误；`md` 块未带 `textmark` 却在内存 `tmRaw` 命中时，直接给出方向 B 纠偏提示。预览上下文只帮助核对，不改变目标绑定及审批。`--dry-run` 保持不保存计划语义；当计划有效时在尾注提示 `Omit --dry-run to save a confirmable plan ID.`，防止 Agent 本能传 `--dry-run` 后重交整份 Patch。

### I6 · 读时风险提示（已纳入 A1）

在 `--edit true` 下给有证据的块在块头内加短标签（`ref` / `custom-attr`），不引入额外参数。预计在读工具及相关测试各增加约 20–45 行。

```text
[p 20261229153004-ku825ne] 周四联调。
[p 20261229153005-kcw0s9d ref custom-attr] 周五上线。
```

合并这两段时，Agent 可以先考虑保留第二段，再核对第一段能否删除。提示只说该块本身，不给父容器重复贴后代标记，不输出计数、来源、属性值或 `safe` 结论。

- `custom-attr`：复用已有 `batchGetBlockAttrs` 中该块自身的 `custom-*` 键；不根据正文、行内 IAL 或子树推断。不增加查询。
- `ref`：有可见的其他块引用当前块，不是当前块引用别人。对当前页 ID 做有界批查，SQL 必须将 `block_id` 别名为 `id` 并带上 `box`、`path`（`SELECT DISTINCT block_id AS id, box, path, def_block_id FROM refs WHERE def_block_id IN (...) LIMIT ...`），以直接复用 `query.sql` 现有的 `filterResponse` 权限引擎，不改权限模型、不泄露不可见引用、不逐块调用 `get-block-info`。**降级底线**：若 SQL 查询被权限拒绝、失败或触发上限截断，省略无法确认的 `ref` 标记并在头部给出简短提示，绝不阻塞 `--edit` 正常读取正文。
- 两项都只表达观察到的事实，不能替代写前复检。SQL 滞后、过滤或截断时不把缺少标记解释成没有风险。保留已有过滤提示；精确追查用 `get-block-info` / `search-backlinks`。JSON 同步提供正向布尔/标志信号，不改变 `body`。

## 范围外（已拆出）

连续同级区间替换（`@@ replace A..B`）已独立拆至 [block-patch-range-replace](../block-patch-range-replace/README.md)，本单元不实施，也不在 A2/A3 的 Help 或 Skill 中预告。
