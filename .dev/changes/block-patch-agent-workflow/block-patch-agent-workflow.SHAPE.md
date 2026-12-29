---
status: draft
---

# 变更设计：编辑视图、Patch 反馈与 Agent 指引

先让默认读取、匹配和预览围绕同一块、同一份正文工作。保留已有命令和写入语义。连续区间重写会删除旧块，放在文末单独评议，不让它拖住读写改进，也不把它混进展示改版。

## A1 · 运行代码与回归测试

本文件只划定运行行为和测试的改动。CLI Help 文案（A2）与随包 Skill / 文档（A3）见[独立交付设计](block-patch-agent-workflow.AUTHORING.md)，不混入代码提交。

以 `feat/block-patch@d7fd843` 为参照。行数是定位改动集中度的粗估，不是承诺。生产代码集中在读工具和计划阶段，不涉及执行器或内核适配层。

```text
src/
├── shared/block-safety.ts               modify +10–20/-0–5    local edit：共享叶子源码选择
└── tool/
    ├── builtins/get-block-content.ts    modify +80–130/-50–85 moderate reorganization：编辑结果、容器摘要、分页（I6 可选提示另估）
    ├── builtins/patch.ts                modify +12–25/-5–12   local edit：候选与预览呈现
    ├── builtins/update-block.ts         modify +3–8/-3–8      local edit：修正运行时警告与拒绝提示，不改写入策略
    ├── patch/planner.ts                 modify +30–65/-12–25  local edit：统一选源、消歧和定位说明
    └── patch/types.ts                   modify +2–6/-0–2      additive：预览可选上下文，复用已有候选 snippet
tests/
├── get-block-content-edit.test.ts       modify +55–95/-8–18   local edit：输出、结构和续读
└── patch-planner-executor.test.ts        modify +30–65/-0–8    additive：从返回正文构造 Patch，核对命中和恢复
```

### 谁负责哪部分

**源码归属。** `src/shared/block-safety.ts` 已经拥有块能力分类和尾部块属性拆分。把 `planner.ts::resolveTextWriteMode` 的选择规则移到这里，针对支持的叶子返回实际模式和去掉尾部块 IAL 的正文。无 ID 发现、有 ID 修改、默认编辑读取共用同一规则。显式读取 `md` 是查看指定表示，不是允许 Patch 强制用有损表示修改富块。保持单块唯一字面匹配、同块多操作和冲突检查，不加跨格式重试。

**视图归属。** `get-block-content.ts::runEditView` 继续使用 `readEditTree` 和 `fetchBlockContentsStrict`。先构造块记录，再渲染 compact；不用解析 compact 生成 JSON。已有默认查询拿到了 MD、TextMark 和属性，不为每个块再请求一次。仅改编辑分支，普通阅读、`--showId true` 的 `@@id@@type`、范围和上限不变。

- 输出按[使用样例](block-patch-agent-workflow.TARGET-SPEC.md)。去掉 `indentLines` 对正文的加工。单行前导空白有歧义时也另起一行；空块只给块头。`[p ID textmark]` 标明该块推荐 TextMark，`[t ID anchor-only]` 配简短原因。状态标记不能冒充可复制正文。
- 扩展 `containerHeaderSummary`：只取容器自身标记，不带出正文、后代 IAL 或重复 ID。实测过的 `i` 序列化可能是 `- {: id="…" ...}正文`，不能原样截首行；先采集有序、任务、自定义任务标记的真实样例再决定提取规则。`getBlockTreeInfos` 不提供任务状态。保留 callout/tab 标题；只在确认能识别时显示具体标记，不把未知状态猜成未完成。
- 非文档容器 `--range self` 仍取该容器完整表示，每次只返回这一个目标；文档 `self` 仍只有标题。标题块自身也要用 `self`，默认 `children` 是章节。对明确指定的容器重写不承诺摘要足够。
- 头部仅保留文档、范围、数量和必要提示。页首缺物理父项时，单独给可见父项的类型与 ID，不伪造一条正文记录或计入 `limit`。`next:` 保留原始锚点、方向、范围、上限、显式格式和游标。`context` 仍提示扩大窗口；不吞掉过滤与截断信息。`--bodyOnly` 仍只省头部，不把输出变成无标记导出。

**JSON 与兼容性（建议）。** 不再用一个全局格式谎称每个块都是 MD。沿用 `data.blocks[].body` 与 `editMode`，不返回两份重复源码。建议把 `data.format` 定义为视图选择策略：省略 `--format` 时为 `auto`，显式 `md` / `textmark` 保持原义；暂不增加必须学习的新参数。新增 `blocks[].format` 表示该条完整正文实际格式，摘要或标题为 `null`。`editMode` 仍描述能力而非实际返回格式。仅新分支的编辑视图有此契约调整，直接消费旧版 edit JSON 的脚本需迁移；不改通用 JSON 信封。

| 同页目标 | 默认编辑视图 | 显式 `--format md` | 显式 `--format textmark` |
|---|---|---|---|
| 普通链接段落 | MD，默认匹配 | MD | TextMark，复制标记须给 `@@ text ID textmark` |
| 行内备注段落 | TextMark，默认匹配 | MD，仅查看 | TextMark，默认匹配 |
| 树中的列表项 | 自身标记，非叶子源码 | 同左 | 同左 |

**反馈归属。** `planner.ts` 负责目标与上下文，`builtins/patch.ts` 呈现。候选与预览围绕命中点展示有区分度的短片段，而非固定截段首。优先利用已读且获准展示的实际块和邻近信息；缺内容时给出目标类型、ID、物理关系及具体的局部读取办法。不要把邻近标题断言为所属章节，也不要为一次有 ID 的操作补读整篇正文。插入已有 `locationSummary`，优先复用。若单靠当前数据无法区分两个候选，先评估一次有界批读，不能逐候选循环查上下文。保持 `TEXT_NOT_FOUND`、`AMBIGUOUS_MATCH` 等机器码；多行未命中时提醒单块边界，不把合法代码换行当作跨块错误。预览上下文只帮助核对，不改变目标绑定及审批。

### I6 · 读到目标时，能否提前知道不宜重建？（候选，待确认）

Gemini Neon 第一轮提出读时标记，Pi `01a2c046` 的 `8612e3f3` 讨论过。此前暂缓的决定是草案取舍，不是用户否决。建议只在 `--edit true` 给有证据的块加短标签，不引入额外参数。预计在读工具及相关测试各增加约 20–45 行；若需改权限模型则停下另议。

```text
[p 20261229153004-ku825ne] 周四联调。
[p 20261229153005-kcw0s9d ref custom-attr] 周五上线。
```

合并这两段时，Agent 可以先考虑保留第二段，再核对第一段能否删除。提示只说该块本身，不给父容器重复贴后代标记，不输出计数、来源、属性值或 `safe` 结论。

- `custom-attr`：已有 `batchGetBlockAttrs` 中该块自身的 `custom-*` 键；不根据正文、行内 IAL 或子树推断。不增加查询。
- `ref`：有可见的其他块引用当前块，不是当前块引用别人。对当前页 ID 有界批查，保留来源行的权限判断所需字段，过滤后再按目标去重。不能用未过滤的全局计数泄露不可见引用，也不能逐块调用 `get-block-info`。先验证查询上限、权限与延迟；做不到就暂缓这一项，不影响读正文。
- 两项都只表达观察到的事实，不能替代写前复检。SQL 滞后、过滤或截断时不把缺少标记解释成没有风险。保留已有过滤提示；精确追查用 `get-block-info` / `search-backlinks`。若采用，JSON 同步提供正向信号，不改变 `body`。

## B · 连续同级区间替换（待单独确认，不包含在 A）

父任务明确排除了区间重写。下列内容记录新提案的边界，不是现有命令，也不在 A 的 Help 或 Skill 中预告。真实 ID 在此简写。

```text
@@ replace P1..P4
时间安排：周四联调，周五上线。

@@ set P5
验收负责人：小林，遇到异常由他决定是否回滚。

@@ replace P6..P7
发布前要完成以下事项：

- 补回归测试
- 核对清单
```

这把[七段改三段的例子](block-patch-agent-workflow.TARGET-SPEC.md#七段改三段)从八条操作变为三条，但**只保留 P5，P1 和 P7 的 ID 也会消失**。若需要保留它们，就不能把两个方案当作等价。不能用跨块搜索自动触发此操作。

- 已认可的方向：同一物理父块下的正序闭区间，完整纳入其中每棵子树。一般列表、引用等嵌套不因层数被禁；展示范围、直属与总块数、旧身份消失的警告。递归发现受保护块属性、入链、数据库或闪卡绑定，或无法完成检查时拒绝。并非所有原生复杂结构都可安全重建。
- 候选冲突规则：独占区间及两端插入间隙，保护父容器和存活边界；拒绝重叠、相邻、祖先冲突和在边界插入。允许两区间共享一个留下的块且只改其正文。顺序不改变判定。高风险，只准备计划，确认后复查。
- 验证难点：优先考虑在旧首块之前插入，核对新增块、位置和旧范围再删。不能把该原语简单展开成相互冲突的普通 `before + delete`。现有 [内核探针](../block-patch/spike/R3-multi-block-insert.SPIKE.md)只证明四组样本可从回执 DOM 得到新增 ID，不证明所有内容完整，也不保证写前就能识别新稿引用待删 ID。插入后才发现风险必须停删、报告部分写入。不得静默放宽现有删前检查。
- 影响面另估：`patch/{parser,types,planner,executor,verify}.ts`、`builtins/patch.ts`、计划兼容与审批、测试及读写指引。若纳入，先补充目标、验收失败样例和独立变更设计，再决定如何组织内部动作。整篇特例、`@keep`、重命名或移除 `brute-edit` 均不随之自动获批。
