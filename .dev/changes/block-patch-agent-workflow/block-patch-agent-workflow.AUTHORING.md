# CLI Help、随包 Skill 与文档交付

状态：草案。以[代码设计 A](block-patch-agent-workflow.SHAPE.md)实现并核验的行为为准。只规划文字、示例和发布说明，不在这里改变工具行为。以下两组独立评审和提交；尚未实现的区间替换不写入用户指南。

## A2 · CLI Help（仅文案）

`--help` 从工具 schema 渲染。单独提交这三个文件里的 `summary`、`description`、参数说明、`cli.guideline` 和 `cli.examples` 等文字差异，不改校验、返回值、运行时错误或权限策略：

```text
src/tool/builtins/
├── get-block-content.ts    modify grouped   local edit：视图、源码边界、格式和续读
├── patch.ts                modify grouped   local edit：目标、预览和确认入口
└── update-block.ts         modify grouped   local edit：整块替换责任
```

建议在两个 Help 的首屏分别出现：

```text
get-block-content:
Use --edit true for block IDs and editable source. Only block headers are indented.
For a list, edit the paragraph (p) and insert a sibling after the item (i).
```

```text
patch:
For a unique phrase in a known document, use @@ text without an ID.
Each match stays in one leaf. Use a block ID when the location matters.
To preview and confirm later, omit --dry-run. The default saves a local plan for 15 minutes without changing SiYuan.
Use --dry-run for a preview without a saved plan.
```

参数说明和示例保留 `--patch @stdin`、`--confirm`、显式 `--apply`、`--format`、`--bodyOnly` 的使用边界；高风险审批、显式 checkpoint、失败后不重放等现有信息不能因精简丢失。新增提示要减少真实误操作，不为解释实现机制堆新警告。

## A3 · 随包 Skill、README 与开发文档（不改 src / tests）

```text
skills/siyuan-cli/
├── SKILL.md                             modify grouped        local edit：入口路由，不教 DSL
├── recipes/{read,edit}-content.md       modify grouped        local edit：从任务到指令、误用恢复
└── siyuan-guide/markdown.md              modify grouped        local edit：区分自动编辑视图和原生序列化
.dev/docs/content-editing-model.md        modify grouped        local edit：更新实际读写契约
README.md / README.zh-CN.md               modify grouped        local edit：现有工具示例优先展示局部修改
```

下面按入口检查信息是否重复或缺失。遵循 [tools 贡献指南](../../docs/contributing/tools.md)。实际 Help 来自各工具 schema，不新建一份手写命令手册。

| 入口 | 应当就地说清 | 不放在这里 |
|---|---|---|
| `get-block-content --help` | 普通读、`--showId`、`--edit` 的区别，正文边界、`self`、默认自动格式及 JSON 取值 | 整套容器语法、Patch 动词表 |
| `patch --help` | 不要求一律先读；何时给 ID、单块匹配、准备/确认与 dry-run 的不同副作用 | 长工作流、假定所有任务都能无 ID 搜索 |
| `update-block --help` | 整段输入者负责行内内容；局改走 Patch，不因文档根被拒绝就建议全文重建 | 不新增富行内硬拒绝 |
| `SKILL.md` | 读、定位、编辑、整块替换的路由；按需加载 recipe | 不复制旗标和完整格式定义 |
| `recipes/read-content.md` | 一个列表加多行代码的短样例；容器摘要、JSON、分页、显式格式例外 | 不让 Agent 先读一份格式手册 |
| `recipes/edit-content.md` | 从同一个例子演示改字选 `p`、添同级项选 `i`，区分借标题定位和真的修改多块；预览后如何继续 | 不把 `brute-edit` 作为匹配失败的退路，不复述整个 Help |
| `siyuan-guide/markdown.md` | 保留原生 API 的 MD/TextMark/IAL 规则，指出默认编辑视图已代选 | 不把原生 `mode` 选择变成日常必做步骤 |

### 风险提示的教学边界（仅在 I6 通过后）

只在 `recipes/read-content.md` 的已有例子中加一条带提示的块，配一句解释即可，不在入口和各命令重复铺开：

```text
[p 20261229153005-kcw0s9d ref custom-attr] 小林负责验收。
```

> `ref` flags a known incoming block reference. `custom-attr` flags custom attributes on this block, not inline formatting. Missing flags do not mean deletion is safe.

### 分开验收

- A2：构建后查看三个命令的 `node bin/siyuan.mjs tool <id> --help`。只看首屏也应知道什么时候无需先读和如何预览后确认。对照真实命令核实参数、示例和默认值。
- A3：重新构建，以 `node bin/siyuan.mjs skill read recipes/read-content.md`、`recipes/edit-content.md` 等检查随包副本。核对普通 `--showId` 与编辑视图示例没有混用；不改已安装的 Skill。最后联验代码与文档，三组未对齐前不发布。
