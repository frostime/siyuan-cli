# 一次 `insertBlock` 能插入多少块？回执能否用于删前核对？

2026-12-29 · Pi `01a2c046-2df5-734b-9bee-280ced5ba121` · `feat/block-patch` 运行代码 `d7fd843` · SiYuan dev 3.8.10。为讨论连续同级块替换而做的内核探针，未实现或执行区间替换。

**结论：** `block.insertBlock` 可以接收一段未指定块数的 Markdown。此次四次插入各返回一条 `insert` 操作，`doOperations[0].id` 只标识首个实际插入块；同一操作的 `data` 是内核生成的 BlockDOM，包含本次观察到的全部新块 ID。不可把操作条数或 `op.id` 数量当成插入块数。

## 复核方式与观察

`pnpm run build` 后以 `node bin/siyuan.mjs` 确认 `current which` 为 `dev`，`api system.version` 为 `3.8.10`。在 TEMP 新建 `pi-range-probe-55f6205f4fe4`（`20261229152309-dirzkgz`），只对这篇文档写入。结束时核对笔记本、标题与 ID 后删除，SQL 复查该 `root_id` 无剩余块。

先建文档段落、含两个段落的引用块、含两项的列表和两个引用目标。每行调用一次 `api block.insertBlock`，传 `dataType: "markdown"`、`nextID` 和 `data`。下表的 `\n` 表示换行。

| `nextID` 指向 | `data` | 新增直属块（按顺序） | 含后代合计 |
|---|---|---|---:|
| 文档内的段落 | `X\n\nY\n\n- ONE\n- TWO\n\n> QUOTED\n\nZ` | 段落、段落、列表、引用块、段落 | 10 |
| 引用块内第二段 | `QX\n\nQY\n\nQZ` | 三个段落，仍属该引用块 | 3 |
| 列表内第二个列表项 | `- LX\n- LY\n- LZ` | 三个同级列表项，没有新增外层列表 | 6 |
| 文档末段 | 正文中的 `((A "Ref"))`，再加一个 text 围栏代码块，其中有 `((B "Literal"))`（A、B 用真实段落 ID） | 段落、代码块 | 2 |

以 HTML 解析器读取每条回执 `data` 中的 `data-node-id`、`data-type` 及块引用标记。前后通过 `getDocBlocksOrders`、`getBlockTreeInfos`、`getBlockKramdowns` 检查实际插入间隙、物理父块和正文。四处新 ID 顺序均与各自回执 DOM 遍历一致，首 ID 均等于 `op.id`，原有 ID 的相对顺序未变。引用样本中只有 A 产生了 `block-ref` 标记；稍后查夹具的 `refs` 也只有 A。这不是对 SQL 即时可见性的测试。

## 对候选设计的约束

- [内核插入入口](https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/api/block_op.go#L606-L643)调用 [DataBlockDOM](https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/model/block_update.go#L167-L195)，由内核解析 Markdown；空解析结果可能补成空段落。不能用空字符串代替显式删除。
- [内核插入实现](https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/model/transaction.go#L1926-L2010)处理目标父容器、首节点与其余节点；[操作 ID 赋值](https://github.com/siyuan-note/siyuan/blob/v3.8.10/kernel/model/transaction.go#L2108)只取首节点。当前 CLI [收集操作 ID](../../../../src/tool/patch/executor.ts#L30)和[检查插入位置](../../../../src/tool/patch/verify.ts#L560)不能单独证明多个新块均已落位。
- 若后续做区间替换，可比较内核回执所描述的新块与实时树中实际出现的块，核对位置、层级、顺序，并检查新内容是否引用待删 ID。回执是在写入后才拿到的；若验证失败，必须停删并报告已经插入的内容。它不能证明输入没有在解析时丢失语义，也不能兑现写前零副作用的引用检查。未验证所有容器、其他内核版本、并发或整篇重建等价性。
