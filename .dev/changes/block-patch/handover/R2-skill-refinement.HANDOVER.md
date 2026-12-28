---
title: 基于隔离测试精简 siyuan-cli 的读写 Skill
created: 2026-12-28T18:43:21+08:00
consumed: true # Reader: set to true once you have read this. Questions about missing context go under "Clarifications".
---

## Assume Reader

你是接手 `feat/block-patch` 的新 Pi 会话。**下一件事是根据已完成的测试，定点精简英文 Skill。不是重新设计 Patch、重写整套文档或重新跑一轮全面审查。** 用户已同意这个方向，特意把实际改稿留到新会话。

从仓库根目录 `H:/SrcCode/playground/siyuan-cli` 开始。核对 `git status -sb` 和 `git log -3 --oneline`，本轮基线是 `fe0f600`。按需读：

1. [内容读写设计规范](.dev/docs/content-editing-model.md)：长期设计依据，先读写入边界、格式与验证三节。不要从 R1 审计反推今天的规则。
2. [Skill 入口](skills/siyuan-cli/SKILL.md) → [编辑](skills/siyuan-cli/recipes/edit-content.md)、[读取](skills/siyuan-cli/recipes/read-content.md) → [思源语法](skills/siyuan-cli/siyuan-guide/markdown.md)。这些是 `fe0f600` 已整理过的终稿，也是测试的 A 版。下次改稿从这里出发，不从 `main` 或某个实验副本出发。
3. 本文下方的实验结论和 `tmp/skill-ab-fe0f600/`。即使临时文件或原会话不可用，也可按下面记录继续。

## Source Session

原 Pi 会话 ID：`01a2b862-494a-70cc-a785-9d8f32faab47`。加载 `read-pi-session-history`。在仓库根目录用 Bash，**明确传旧文件路径**，不要用新会话的 `$PI_SESSION_FILE`：

```bash
h='C:/Users/EEG/.pi/agent/skills/#harness/read-pi-session-history/scripts/history.py'
s='.pi/sessions/2026-12-27T16-42-58-763Z_01a2b862-494a-70cc-a785-9d8f32faab47.jsonl'
python -B "$h" overview "$s"
python -B "$h" search "$s" '58 次独立 Agent 会话' --kind assistant
python -B "$h" search "$s" '写作质量层面过关' --kind user
```

**优先精读后半段**。从第一条搜索结果找到以“测试完成”开头的 assistant 正文，按脚本的 `Read:` 命令读完整答复；再看紧随其后的用户交接指令。第二条搜索结果是用户对分工和测试的要求。从该条的方括号中复制 entry ID，用下列命令读到本次交接。`--dialogue` 会跳过体量很大的工具输出，有 `Next` 时按提示续读。

```bash
# 将下方占位符替换为搜索结果中的 entry ID，不是 session UUID。
python -B "$h" read "$s" --from '<写作质量层面过关的 entry ID>' --dialogue
```

另外两个定位点，只有需要追溯设计时才读：

```bash
python -B "$h" search "$s" '我建议下面专门做好文档层面的事情' --kind user
python -B "$h" search "$s" 'URL、属性等源码内容' --kind user
```

- 第一处开始，到“写作质量层面过关”为止：用户要的是开发规范与 Skill 的分工、Pi/Gemini 讨论、已同意的大纲。用 `read "$s" --from '<起点>' --to '<终点>' --dialogue` 限定范围。
- 第二处及接下来的问答：用户明确接受改 URL、行内属性的代价，反对 CLI 暗设语法禁区。之后才有 `ab9459f` 的语义收缩。

此会话中途压缩过，早期摘要、早期审查及 `<hc from="t5t">` 转发消息不等于用户最终决定。不必回读凌晨等待、原始日志、初版大段草稿或整份 JSONL。读不到本地会话时，不要因缺历史而重新调研。

## Background & User Guidance

用户希望知道哪些内容 agent 本来就懂，哪些只需一句提示，哪些必须写清；先保证写作质量，再谈压缩。用户说“建议你们一个人写一个人审查”，上一阶段是 Herdr `t5t` 的 Gemini 主笔、Pi 审稿和验收。若继续合作，先确认对方仍是该项目的会话，再约定唯一写入者；Gemini 写作须先读 `authoring-rule-for-gemini`。不要求必须沿用旧进程。

按 `siyuan-cli-authoring`、`skill-creator`、`prune-to-final-state`、`slim-agent-rule-text` 做修改。`i-ve-known-it` 用来诊断，不负责改稿；若需补测，重新读磁盘上的最新版本，不只看可能缓存的 description。此次是已有大纲下的小修，不需要另开一轮结构设计。**本会话按用户要求停在交接，不修改正式 Skill。** 不合并、不发布、不改运行时代码或旧 R1 handover 的 `consumed`。

## Trajectory

- `ab9459f`、`6331894`：`@@ text` 是单个叶子块可编辑源码中的唯一字面子串替换，可跨行、不可跨块。URL、公式、引用、行内属性都是可编辑内容；属性和正文同词算两次。保留块级 IAL、身份、结构、冲突和删前验证等边界。旧的 `PROTECTED_SYNTAX_MATCH`、只搜可见正文、强制整行替换等方向已否决。`@@ set` / `update-block` 由调用方给完整正文，不从旧正文猜回行内样式。
- `cf082df`、`fe0f600`：开发规范和六份 Skill 文档已分别提交，Gemini 主笔，Pi 多轮审稿。工具选择取决于谁提供完整正文及需要保留什么，不取决于改动次数。`get-block-info` 是提示，不是每次都要走的前置步骤。编辑树的缩进和 ID 注释不是源码；`data.format` 是实际返回格式，`data.blocks[].editMode` 是单块能力提示。`@@ text` 搜索和写入使用同一份源码。
- 后续 `i-ve-known-it` 实验已跑完，只验证修改建议，**尚未把任何 B/C 版内容应用到仓库**。不要把“通过写作审查”误读成“已经按实测精简过”。

## Current Status

- 交接前 `feat/block-patch` HEAD `fe0f600a43bbadcd0d320ed0e2675024c13d8463`，单一工作树，暂存、未暂存和未跟踪均为空。此后仅新建本交接文件，未提交。`lai #44` open / idle，`t5t` 当时 idle，没有待收取的写作或测试任务。
- `fe0f600` 已通过 build、12/12 Skill 测试、15 份 Markdown frontmatter、45 处资源引用及构建后资源一致性核对；组合示例已用真实 `parsePatchDsl` 解析。这是改稿前的基线，不是对后续修改的验收。
- 实验目录 `tmp/skill-ab-fe0f600/` 由 `tmp/.gitignore` 忽略，**不入 Git，不要清理或覆盖**。`results.json` 的 `groups` 给出汇总，`out` 记录每次通过与否、原因、资料读取和独立工作目录；如 `WDB.json`、`HDB.json`、`MDX1.json` 可直接看答卷。`criteria.json` 的 `units` 是每题的原文件、替换段起止、B 文本、题干和判据；`criteria3.json` 的 `C` 存放最终精简候选，`criteria2.json` 记录复测条件；`decision-criteria.json` 是追加题。`run.py`、`decision.py`、`check.mts` 是一次性实验脚本，不是待合入的测试。不要直接重跑：使用了既有结果名和固定基线。

### 58 次隔离测试，怎样解读

`opencode-go/deepseek-v4.1-flash`（D）和 `opencode-go/glm-5.3-flash`（G），`medium`。每次无历史、禁用扩展、自动上下文和自动技能。A/B/C 预载同版入口和相关资源，可只读本组其他资源和真实 CLI 帮助副本；X 无 Skill、无工具。测的是**已加载资源后的操作选择与产物**，未测自然触发、长任务或内核实际写入。P/R 的 DSL 经项目解析器核对。没有耗用 GPT 补测。下表为合计通过数，不是可靠的统计准确率。

| 单元及所在段 | A 原文 | B 删减 | C 短提示 | 结论与限度 |
|---|---:|---:|---:|---|
| P `edit-content.md` / Patch verbs | 2/2 | 2/2 | 4/4 | 可压缩动词说明。题目是指定块改词 + 另一段整块替换 + 该段前插。各版仍有组合示例，不支持删掉整个 DSL 或推断高风险动词已覆盖。 |
| W 同文件 / Whole-block leaf replacement | 4/4 | 2/4 | 4/4 | D/G 在 B 各错一次：把两个不同文档的已知段落拆成两份 Patch，还索取文档 ID。首轮部分帮助文件名未命中，复测加了相同别名后 B 也成功；不能断言示例必需。C 的关键是跨文档批量、输入形状和正文责任。 |
| C `read-content.md` / Continue an incomplete read | 2/2 | 2/2 | 4/4 | B 两次都另查帮助，C 四次均未查。可用一句保留原锚点和范围、传 `--cursor <nextCursor>`、`context` 扩大 limit、树变更重读。不要删过滤提示。 |
| H 同文件 / Get the source for a patch | 2/2 | 3/4 | 4/4 | D 在 B 漏 `--range self`，以为会读到标题，实际会读章节。保留短命令、实际格式与推荐格式、正文来源；不要因删示例丢掉标题例外。 |
| M `markdown.md` / md vs textmark and IAL rules | 2/4 | 3/4 | 3/4 | 全部 12 次都选对链接 span 路径；弯引号、漏字、附加解释导致部分不通过。C 还加了引号与输出要求，未证明要加新规则。不要凭此删掉未测的 Tabs、嵌入语法等知识。 |

余下 8 次：闭卷普通 Markdown（N）2/2；闭卷思源链接 IAL（M）0/2，两者都把 `{: ...}` 紧贴原生链接，实际会变文字，GLM 还混淆固定与动态引用。保留正确的 span 示例、属性位置和引号区别。另 GLM 两次在解释里误说 `@@ set` 总是高风险，但实际要求 `set + before` 直接应用时，R 原版和增强版各 2/2 正确，不必追加防御性长说明。

## Pending and Next

1. 用户让你接手后，先对照 `fe0f600` 的 `skills/siyuan-cli/recipes/{edit-content,read-content}.md` 和 `criteria3.json` 中的 C 文本。**逐处改稿，不是把一整个临时副本覆盖到正式目录**；每组只替换过一处，合并精简后的整体行为未测。P 保留组合示例和可直接使用的动词形式；W 可缩为 `tool update-block --blocks @stdin` 接收 `{id,data}` 数组、可跨文档、完整正文替换、保留支持的块属性、默认锁类型、预览用 `--dry-run`。C/H 按上表处理，保留精确单块取源的可用命令。
2. [入口](skills/siyuan-cli/SKILL.md) 的计划细节与 Recipe 重复，可评估移除；这是静态判断，不是入口路由测试结论。[语法指南](skills/siyuan-cli/siyuan-guide/markdown.md) 仅收短通用解释，保留思源特有知识。`find-target.md`、`data-model.md` 本轮不建议继续压缩。不要把检查工作区、权限、破坏性操作确认、显式 checkpoint、部分失败禁止盲目重放当成可删常识。`# Goal` 由现有资源测试断言。
3. 只在 `skills/siyuan-cli/` 编辑，保持英文。先做写作复核，再 `pnpm run build`、`node --import tsx --test tests/skill-and-resources.test.ts`、`node bin/siyuan.mjs skill read recipes/edit-content.md` 和相关 `--help`，核对 frontmatter、资源路由、命令及示例、`git diff --check`。不使用全局 CLI，不需要操作笔记。不要为了精简重启 R3 功能开发。若决定补测，只测会改变具体取舍的未决问题。
4. 汇报实际精简处、保留理由和验证缺口；按分支流程独立提交 Skill 文档，不混入临时答卷或未授权改动。`brute-edit` 去留、合并发布、完整真实使用验收均另议。
