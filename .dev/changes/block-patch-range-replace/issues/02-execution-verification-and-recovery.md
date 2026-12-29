# Issue 02：执行顺序、写后验证与失败恢复

状态：open（进入正式设计前必须敲定）

## 1. 先插后删与锚点选择

思源没有跨多块原子事务，必须把破坏性删除放到最后：

- 优先策略：在旧首块 `start` 之前调用一次 `block.insertBlock`（`nextID: start`，或依据容器边界选定安全锚点），等新块落位并通过验证后，再逐个删除 `[start..end]` 的旧直属块。
- 不能把 `@@ replace` 简单展开成普通 `@@ before` + `@@ delete` 的组合：一方面它们在现有冲突规则里互冲，另一方面 `replace` 需要把「新块完整落位验证」和「旧块删除」绑定为同一个受控步骤。
- **待核实**：不同父容器（文档根、引用块 `b`、列表 `l`、列表项 `i`、超级块 `s`、callout）里用 `nextID: start` 一次插入多块的行为边界；[R3-multi-block-insert.SPIKE.md](../../block-patch/spike/R3-multi-block-insert.SPIKE.md) 仅在 dev 3.8.10 测了文档根、引用块和列表四组样本，未覆盖超级块、callout、自折叠标题相邻位置及其他内核版本。

## 2. 多块插入的写后验证

[R3-multi-block-insert.SPIKE.md](../../block-patch/spike/R3-multi-block-insert.SPIKE.md) 已证实：
- `insertBlock` 返回的 `doOperations[0].id` 只包含首个新块 ID；
- 同一操作的 `doOperations[0].data`（BlockDOM）在四组样本中包含了全部新块 ID 及 `block-ref` 标记。

当前 `src/tool/patch/executor.ts` 与 `src/tool/patch/verify.ts` 只按 `op.id` 收集与核验单块，无法直接证明多块插入全部正确落位。后续设计需明确：
- 如何解析回执 DOM 中的新增顶层块序列，并与实时树（`getDocBlocksOrders` / `getBlockTreeInfos`）核对间隙、父容器和顺序；
- 回执缺失或与实时树不一致时，必须**停删**（绝不放宽删前检查）；
- 如何核对多块新内容的文本保真（回执 DOM 不能单独证明输入 Markdown 在内核解析时没有静默丢失语义）。

## 3. 中途失败与「新旧内容并存」善后

- 当插入已生效，但删前验证失败（例如发现新块 DOM 含指向待删 ID 的 `block-ref`、或新增位置/数量异常、或并发变化）时，执行器停止删除旧块。
- 此时文档处于**新内容已插入、旧内容未删除（新旧并存）**状态：虽然没有丢失旧数据，但计划已消耗、绝不能重放。
- 必须设计清晰的失败报告格式（列出已插入的新块 ID 列表、跳过的待删旧块列表、下一步重读与清理建议），并明确是否要求或强提示用户在确认前先运行 `tool checkpoint-doc`。

## 4. 预计改动面（待正式 SHAPE 细化）

`src/tool/patch/{parser,types,planner,executor,verify}.ts`、`src/tool/builtins/patch.ts`（预览与计划格式兼容）、审批载荷、回归测试与读写文档。
