# 从编辑视图到确认执行：计划与验收

## Mainline

0. **评议设计（已完成）**：已确认并锁定 [SHAPE.md](block-patch-agent-workflow.SHAPE.md)（含默认 `auto` 选源、I6 读时风险提示及 `--dry-run` 尾注）；连续区间替换已拆至独立 change [block-patch-range-replace](../block-patch-range-replace/README.md)。
1. **A1 · 运行代码与回归测试（已完成，`b8c56c7` + 多行预览补丁）**：已完成 `dev` 容器 marker 校准、默认 `auto` 选源、`src/tool/edit-view.ts`、I6 读时提示、预览上下文与 363 项回归测试。
2. **A2 · CLI Help；最小 A3 · Skill / 规范对齐（已完成，`4b06e56`、`cb90389` + PowerShell 引号补丁）**：已更新 3 个工具 `--help`、随包 Skill 与 `content-editing-model.md`；`README.md` / `README.zh-CN.md` 留待决定本分支合并/发布节奏时统一收尾。
3. **联验（已完成，见 [UAT-RECORDS.md](block-patch-agent-workflow.UAT-RECORDS.md)）**：3 组独立 `flash` 黑盒 Subagent 在 `dev` 可丢弃夹具上全部通过并已清理夹具；联验发现的 PowerShell `'@stdin'` 提示与多行插入预览 `↵` 均已补修。
4. **第一性 Skill 重构与 One-Pass 压测（已完成）**：以 `d0a2773` 为基线执行 `i-ve-known-it` 消融评测（`deepseek-v4.1-flash` + `Gemini Helium Low`），补齐 `tool patch --help` 定界符边界，按「意图 × 身份保留」重构 `SKILL.md` / `recipes/edit-content.md` / `recipes/read-content.md` 并净精简 20 行；`deepseek-v4.1-flash` 6 场景 One-Pass 实机盲操 6/6 零报错通关（48/48 命令无报错）。
5. **收口状态（done）**：已连同 [block-patch-range-replace](../block-patch-range-replace/README.md) 一并合入 `quasi-main`（`299d0ef`、`273dd68` 及后续 Help/Skill 提交）；仅留 `README.md` / `README.zh-CN.md` 面向用户的发版润色待 `quasi-main → main` 发版前统一处理。

## Current Phase

**Done：** A1 / A2 / A3、第一性 Skill 重构与全部实机黑盒及 One-Pass 联验均已收口并合入 `quasi-main`。

范围外：连续同级区间替换（原 B / I5）已拆至 [block-patch-range-replace](../block-patch-range-replace/README.md)，不阻塞本单元。暂不增加精确计数、标题选择器或另一套切片协议。

## Issues

### I1 · 展示信息和目标源码混在一起（ready）

当前树缩进进入多行正文，容器又常常只剩类型。先用 dev 的普通、任务、有序列表和 `col/row` 超级块校准内核实际标记，尤其检查列表项 IAL 与任务状态的位置。若不能可靠取到，不猜标记、不引入本地 Markdown 解析器，记录实际缺口再评议。

验收：把代码块放到引用块中，包含空行、真实缩进和类似 `[p ID]` 的代码文字；原样复制两行能命中，不带任何前缀。跨页起点落在列表正文时仍能确定父项。正向、反向续读不会丢失或重复块。

### I2 · 默认视图与操作实际选源不同（ready）

当前有无 ID 的匹配已一致，但阅读和写入仍按不同规则选源。已锁定：默认编辑视图走 `auto`（按块自动选源，含非文档容器 `--range self`），JSON 返回 `data.format = "auto"` 与 `data.blocks[].format`。以同页普通链接与行内备注为对照，用读出的含标记片段分别生成有 ID 和无 ID 的 `@@ text`；核对目标、实际模式、未改行内结构及块属性。显式 MD、显式 TextMark、容器 `self` 和默认视图的续读分别检查。

### I3 · 字面命中不等于选对位置（ready）

对照两处相同的「待确认」、标题加正文的跨块搜索，以及另一个代码块内恰好存在同形文本的情况。验收 Agent 能从可见候选或一次局部读取消歧；错误目标的预览能暴露类型或位置差异。不能跨权限补读，也不能靠禁止修改代码达成。

### I4 · Agent 自然选择与工具副作用不一致（ready）

前期三个样本都选无计划 dry-run。不要改它的无落盘约定。给新 Agent 同一任务，分别要求「先给我看，稍后按计划提交」与「只检查，不留计划」。核对第一次提交、用户同意后的下一步及计划过期时的恢复。记录调用次数、重抄的正文、是否查了整篇、返工点和最终结果。另用一个无需读正文的唯一改词任务，防止示例把每次编辑都教成先读整篇。

### I6 · 读时提前提示入链与自定义属性（ready）

原型试用中 Agent 先选了删除被引用段，收到警告才改主意。已纳入 A1：在 `--edit true` 块头按需显示 `ref` 和 `custom-attr`，只提示存在，不列数量。验证：引用源可见与不可见、块属性与同名行内属性、父容器与后代、缺少查询权限或索引截断时均降级提示、不阻断读取也不误导。检查没有逐块新增请求。

> 原 I5（连续同级区间替换）已独立拆至 [block-patch-range-replace](../block-patch-range-replace/README.md)，本单元联验时仍使用现有原语验证多处独立修改与「七段改三段」场景。
