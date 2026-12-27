# 实施边界（设计基线，未验证项不当作已实现）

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
