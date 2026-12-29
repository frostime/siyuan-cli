---
title: Block Patch 子任务首次交接：从日常读写设计评议继续
created: 2026-12-29T16:54:31+08:00
consumed: false # Reader: set to true once you have read this. Questions about missing context go under "Clarifications".
---

## Assume Reader

新 Pi 会话，仓库 `H:/SrcCode/playground/siyuan-cli`，分支 `feat/block-patch`，lai #46（父任务 #44）。在仓库根执行 `git status -sb` 和 `git log -4 --oneline`，确认包含设计基线 `b500204` 及其后的交接提交。下列路径从仓库根起算。

先读 `.dev/changes/block-patch-agent-workflow/README.md`，依次打开该目录的 `block-patch-agent-workflow.TARGET-SPEC.md`、`block-patch-agent-workflow.PLAN.md`、`block-patch-agent-workflow.SHAPE.md`。讨论 Help 或 Skill 时再读 `block-patch-agent-workflow.AUTHORING.md`。正常接手不需要翻阅旧对话或重新跑实验。

## Source Session

Pi：`.pi/sessions/2026-12-29T05-29-14-486Z_01a2c046-2df5-734b-9bee-280ced5ba121.jsonl`。仅需追溯原话时用 `read-pi-session-history`，检索：

- 「主干根基不稳」：为什么改为先用真实任务评议目标，不以技术细节代替体验验收。
- 「replace sequential block」：区间原语的动机，后续讨论允许整棵普通容器进入范围。
- 「多行的内容块」：原样顶格输出的要求与 DS Flash 理解测试。
- 「ref, custom-attr」：用户提醒读时风险提示，以及要求拆分代码和 Skill / 文档。

## Background & User Guidance

用户希望 Agent 不必为了改几个字反复查关系、抄整段、自己编排多次 API。评议时先展示一篇笔记、用户原话、Agent 会看到的输出和下一条操作，再解释限制。不要只证明开发者能手写出合法 Patch。用户已要求单开子 change，后续讨论和进度记在 #46，父目录仅作为历史基线。

已认可的展示方向：每个物理块一个方括号块头，用真实长度的 ID，不重复展开祖先和子树。缩进只放在块头；列表项展示自己的 marker，引用块和超级块显示自身特征。用户特别强调「多行的内容块，直接换行不缩进保持原样」——不能删掉代码本身的缩进。默认编辑叶子与默认 `@@ text` 应使用同一份源码；普通阅读不必承担无损回写任务。

本次用户同意的是整理、提交设计草案和交接。**没有授权开始实现、锁定 SHAPE、合并或发布。** 后续若获准开发，运行代码与测试、CLI Help 文案、随包 Skill 与项目文档分开审阅和提交，最后一起验收。原 R1/R2 的 Gemini 实现、Pi 审查是历史分工，不把本次 Gemini 头脑风暴视为新一轮实现授权。

## Trajectory

- R1/R2 已有真实 ID、单篇组合 Patch、预检、计划确认与验证。当前编辑视图仍全页选一种格式，Planner 按块选源；还有树缩进混入正文。普通阅读、编辑定位和重写容器不是同一需求。不要恢复隐式行内语法屏蔽：URL、公式、引用和行内属性可编辑；保留块身份、块级属性与结构检查。
- 旧原型三次独立试用都选了不存计划的 `--dry-run`；两次继续对话都要重交 Patch。先改善帮助与工作流，不改变 dry-run 不落盘的约定。方括号版本只做过一次无说明理解测试：19 块关系读对，转写 Markdown 漏段间空行。不能据此认定已通过实际编辑验收。
- 「跨块」可能只是借标题消歧，也可能真的要重建一节。前者靠上下文和真实段落 ID；后者才涉及候选 `@@ replace A..B`。不要从一次搜索失败推导出可整篇重建。用户接受同级端点之间完整包含普通列表、引用等，并警告身份丢失；受保护后代仍需检查。未决定纳入本版，不能在 Help 提前承诺。
- `.dev/changes/block-patch/spike/R3-multi-block-insert.SPIKE.md` 记录 dev 3.8.10 四组实测：操作 ID 只给首块，回执 DOM 在样本中包含其他新 ID。临时文档已删除。它不证明完整的区间替换安全，也不能把写入后的引用检查当成写前拒绝。

## Current Status

- `d7fd843` 为运行代码对照点。本会话在该版本重跑 typecheck、build 和测试（357/357 通过）。之后仅改 change 文档，没有实现新的编辑输出、风险标签或区间原语，未改实际 Help 和 Skill。
- `2f8c0eb` 保存旧原型全文；如需原样对照，执行 `git show 2f8c0eb:.dev/changes/block-patch/block-patch.PROTOTYPE.md`。`6a41744` 整理父目录，试用证据见 `.dev/changes/block-patch/block-patch.TEST-RECORDS.md`；`b500204` 提交子任务设计，含合并两段与七段改三段、保护引用的案例。
- 写交接前仅有主工作树，暂存、未暂存和未跟踪变更均为空。本交接和子目录入口将单独提交。无待接管的子代理、后台测试或待确认的实机计划。父子任务都未关闭。

## Pending and Next

1. **先评议设计，不直接施工。** 阅读子任务 PLAN 的 Current Phase，对照 TARGET-SPEC 的混合编辑样例。若用户未给新指令，先请其确认 A1 实施范围：默认自动选源与 JSON 兼容方案（SHAPE 中 `data.format=auto` 是建议），以及 I6 是否一并做。不要重新争论已认可的多行格式。
2. I6 尚是候选。`ref` 指有可见入链，不是出链；`custom-attr` 指自身块级 `custom-*`，不是行内 IAL。现有 `get-block-info` 有相关信息，`--edit` 还没有。属性可复用已有批读；引用要核实来源权限、索引滞后和有界批查，不能逐块查或将无标记解释为可安全删除。
3. B 独立决定是否纳入本版，不阻塞 A 评议。若纳入，先修订子任务目标并另做写入设计，特别处理边界冲突、删前验证失败与新旧并存。全文重建、`brute-edit` 去留未定，不随 B 自动改变。
4. 获得用户授权后按 PLAN 分阶段推进。先校准容器实际 marker，尤其列表项 IAL 与任务状态；按 `AGENTS.md` 只用构建后的 `node bin/siyuan.mjs` 和 dev 新建夹具，dev 未运行就停下请用户启动。参考 `.dev/docs/content-editing-model.md` 和 `siyuan-cli-authoring`，不要编辑已安装的 Skill。
