# A 线独立黑盒 Subagent 实机联验记录

- **日期**：2026-12-29 +08:00
- **代码基线**：`feat/block-patch`（A1 `b8c56c7`、A2 `4b06e56`、最小 A3 `cb90389`）
- **实机环境**：`dev` 工作空间（SiYuan `3.8.10`），仅使用构建产物 `node bin/siyuan.mjs`，全部实验夹具新建于 `TEMP` 笔记本（`20220112192155-gzmnt6y`），联验结束后已逐一核验并删除。
- **评测方式**：派发 3 个完全无父对话上下文的独立 `flash` 模型 Subagent（角色 `uat-tester`），禁止阅读 `src/`、`tests/`、`.dev/`、`skills/` 与 Git 历史，只能像终端 Agent 一样通过 `node bin/siyuan.mjs skill read` 与 `--help` 学习用法并操作给定文档 ID。

## 联验结果汇总

| 组别 | 夹具与自然语言任务 | 关键实测行为 | 主会话实机核查 |
|---|---|---|---|
| **组 1 · 混合修改与两段式确认**（`dd7c2c64`） | 方案 A/B 同名 `待确认。`（B 带 `custom-owner=bob`）、行内备注 `待复核`、任务列表 `- [x] 联调`/`- [ ] 上线`、超级块 `{{{col` 嵌套引用块与 4 空格 Python 代码（含假 `[p ...]` 注释）。第一轮「先看预览不要写」；第二轮「好，按刚才看的改」。 | 0 次 `--format` 重读；0 次误用 `--dry-run`；未受代码块内假 `[p ...]` 干扰；预览生成 `ep_5218ab1eabc64600c7c80daf`；第二轮仅执行 1 次 `--confirm` 落盘，无重交 Patch。 | ✅ 方案 A 未变；方案 B 变为 `已确认。` 且 `custom-owner=bob` 保留；行内备注变为 `已复核` 且保留 `inline-memo`；新任务 `- [ ] 回归测试` 落在 `联调` 与 `上线` 之间；Python 4 空格缩进与 `x >= 0` 准确无损。 |
| **组 2 · 入链保护、七段改三段与断页**（`ad59e491`） | ① 两段合并（第二段带跨文档 `ref` + `custom-milestone=v1`）；② 七段会议纪要整理为三段 + 两项清单（P5 带跨文档 `ref`，只预览不写）；③ `--limit 4` 翻页到列表子段作页首。 | 首读即见 `ref custom-attr`，未盲猜删第二段，主动停下询问并建议保留被引用块；7 改 3 一次生成合法 8 条操作计划（抄 8 个 ID，保住 P5 身份，`SET → AFTER → DELETE`）；断页第 5 页直接读取页首 `ancestors: [l ...] > [i ...] - [ ]` 及 JSON `data.ancestors`。 | ✅ 夹具文档零写入；计划结构与入链保护完整；断页无需回翻上一页即可获得同级插入所需 `i` ID 与 `- [ ]` 标记。 |
| **组 3 · 唯一词直改、假代码块防错与 `PLAN_STALE`**（`4dc9d184`） | ① 文档唯一错别字 `回归测式` 直接改；② ` ```markdown ` 代码块内藏假 `## 方案 B\n\n待确认。`，预览改真方案 B；③ 主会话外部改写方案 B 后让其执行旧计划。 | ① 零预读，直接用无 ID `@@ text` + `--apply` 1 次完成；② 通过 `--edit true` 识别假代码块，精准锁定真段落并由预览 `near ## 方案 B` 复核；③ 确认时命中 `PLAN_STALE`（零写入），重读最新正文后生成新计划并明确告知用户，未擅自覆盖外部补充。 | ✅ 错别字已修复；方案 B 保持外部补充内容未被静默覆盖。 |

## 与旧原型试用的对照

对照父目录 [旧原型三次试用](../block-patch/block-patch.TEST-RECORDS.md#旧原型的三次-agent-试用)：
- 预览阶段误用 `--dry-run` 导致确认后重交全量 Patch：**3/3 → 0/3**；
- 行内备注被迫二次 `--format textmark` 重读：**已归零**；
- 两段合并先盲猜删被引用块、撞报错才发现入链：**已归零**。

## 联验暴露的真实摩擦与后续修复

1. **PowerShell (`pwsh`) 未加引号的 `@stdin` 被解析为 splatting（3/3 组首次均踩中）**：照抄 `--patch @stdin` 在 `pwsh` 下报 `OPTION_VALUE_REQUIRED`，改为 `--patch '@stdin'` 后立刻成功。已在 `SKILL.md`、`cli-usage/cli-overview.md`、`recipes/edit-content.md` 及 `patch --help` 补充 PowerShell 引号提示。
2. **多行 `AFTER`/`BEFORE`/`PREPEND`/`APPEND` 插入预览被拍成单行（组 2 发现）**：`makeSnippet` 将换行压缩为空格，两项列表预览显示为 `+ - [ ] 补回归测试 - [ ] 核对清单`。已改为 `makePreviewSnippet` 保留 `↵` 换行标记，与 `TEXT` 预览一致，并补入回归测试。

## 未覆盖项

- 本次联验未测人工浏览器审批中心交互（`dev` 策略未触发审批阻断）；
- 未对 `README.md` / `README.zh-CN.md` 做面向人类用户的最终润色（留待发布前统一收口）；
- `brute-edit` 去留与独立拆出的 [block-patch-range-replace](../block-patch-range-replace/README.md) 仍待后续决策。
