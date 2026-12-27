# R1 edit acceptance — independent audit

- **日期**：2026-12-27（UTC+08:00）
- **核查来源 session**：`.pi/sessions/2026-12-26T08-31-54-595Z_01a2b17a-56e2-76ec-9391-41c969d0842e.jsonl`（前期内核调研 session 的延续；2026-12-27 在本次核查中继续写入）
- **核查范围**：[R1-edit-acceptance.HANDOVER.md](../handover/R1-edit-acceptance.HANDOVER.md)、[TARGET-SPEC](../block-patch.TARGET-SPEC.md)、[METHOD](../block-patch.METHOD.md)、`feat/block-patch` 的代码与 bundled skill。
- **做法**：只读代码 + 运行 CLI 做实测。未修改源码；未修改 handover 的 `consumed: false`。真实写入只在 dev 3.8.10 的 `TEMP` 笔记本中新建的一次性夹具上执行，测试后已删除。
- **基线**：`main` `10661ad`；`feat/block-patch` HEAD `5e7cb59`（代码至 `bde4b95`）。
- **全量测试**：`pnpm run test` → **351/351 通过**（约 121s）。

## 1. 变更概览（源码阅读）

相对 `main` `10661ad`，新增/修改的关键内容：

- `tool patch`：`src/tool/builtins/patch.ts`、`src/tool/patch/{parser,guards,planner,executor,verify,plan-store,types}.ts`。
  - DSL：`@@ text [id] [textmark]`、`@@ set <leaf-id> [textmark]`、`@@ set-container <container-id> [textmark]`、`@@ before|after|prepend|append <id>`、`@@ delete <id>`。
  - 默认保存 15 分钟本地计划（`PLAN READY: ep_...`），不写笔记；`--confirm <plan-id>` 执行；`--dry-run` 不保存；`--apply` 只直通低风险计划，`delete` / `set-container` 仍停在 PLAN READY。
  - 计划绑定 workspace/doc/fingerprints；确认前重新 preflight + 审批 + `verifyPlanFreshness`（复核后写入）；计划单次使用并有文件锁。
- `get-block-content --edit true`：使用 `getDocBlocksOrders` + `getBlockTreeInfos` 物理树；区分 `i` 列表项与 `p` 子段落；标记 `[textmark-required]` / `[anchor-only: ...]`；支持 `--format md|textmark`、`--cursor` 分页。
- `src/shared/block-safety.ts`：统一 `EDITABLE_LEAF_TYPES`（`p/h/c/m`）、`SAFE_BRUTE_EDIT_BLOCK_TYPES`（`p/h/l/i/b/c/m/tb`）、`SET_CONTAINER_ALLOWED_TYPES`、`PREPEND_APPEND_CONTAINER_TYPES`、`OPAQUE_ANCHOR_ONLY_TYPES`、保留/不可恢复属性检测、类型分类（md / textmark / unsupported）。
- `brute-edit`：白名单限制为 `p/h/l/i/b/c/m/tb`；拒绝 tabs、tables、callout、superblock、AV、custom、HTML、query embed、mindmap 等；检查块级非系统 IAL、SQL attributes（含 `custom-avs` / `custom-riff-decks`）、`spans` 行内 IAL、入链；SQL 截断时失败关闭。
- `update-block`：只允许 `p/h/c/m`；拒绝文档根、容器、表格、opaque/native 块；默认 `lockType=true`；保留 `custom-*` 与 `bookmark/name/alias/memo/style/fold/heading-fold`；拒绝不可恢复属性；校验单块边界。
- `executor` / `verify`：按计划顺序调用真实端点（不 `bypassPermission`）；区分内核拒绝/权限拒绝/状态未知；部分失败要求重读、不得重放；写后用实时树和对应 `md`/`textmark` 读回验证更新、插入、删除、ID、属性、首尾内容。
- Skill/文档：`skills/siyuan-cli/SKILL.md`、`recipes/edit-content.md`、`recipes/read-content.md` 更新为 `tool patch` 优先、`--edit true` 检查、富行内/tabs 使用 textmark 等。

## 2. 真实 CLI 实测（dev 3.8.10，一次性夹具）

夹具：`TEMP` 笔记本中新建文档，包含普通段落、富行内段落（`<span data-type="text" style="color: red;">` 和带 `custom-source="keep"` 的 link span）、标题、嵌套列表、tabs（两个 item）、富表格（`<ul>` 富单元格）、custom block、AV div、callout、superblock、query embed、HTML block、分隔线。测试后已删除。

| 实测项 | 结果 |
|---|---|
| `get-block-content --edit true --range children --limit=-1` | 返回 27 个物理块；嵌套列表显示 `i` → `p`；富行内 p、tabs、tab item 标 `[textmark-required]`；富表格、custom、AV、query_embed、html、tb 标 `[anchor-only]` |
| `--edit true --format textmark` | 富行内输出 `<span data-type="text">...` + span IAL；tabs 输出 `@tab` + item IAL |
| `--edit true --limit 4` 后按 `nextCursor` 续读 | 第二页从 `i` 列表项开始，游标按物理平坦序列推进 |
| `patch @@ text`（无 block ID，唯一匹配普通段落） | 计划预览后 `--confirm` 成功；只改目标段落，tabs/表格/custom/AV 等块 ID 不变 |
| `patch` 一次计划多个 `before/after` 锚点（table/tabs/custom/query/html 附近） | `--apply` 成功插入 5 个新段落；复杂块 ID 保留、内容未重写 |
| `patch @@ text` 富行内块（未写 `textmark`） | 自动用 `mode=textmark`；替换 styled → styled2 后 `style="color: red;"`、link 的 `custom-source="keep"` 保留 |
| `patch @@ set` 富行内块不带 `textmark` | 拒绝 `REQUIRES_TEXTMARK`，并在错误中内联当前 textmark 源 |
| `patch @@ set` 富行内块带 `textmark` | `--dry-run` 有效计划（mode=textmark） |
| `patch @@ set` 富表格 / tabs / custom / AV / query / HTML / tb | 全部写前拒绝；富表格也可先被 `colgroup` 的 `UNRESTORABLE_BLOCK_ATTRS` 拦截；tabs 为 `TARGET_IS_CONTAINER`；tb 为 `UNSUPPORTED_BLOCK_EDIT` |
| `patch @@ text` 富表格块 | 拒绝（`colgroup` → `UNRESTORABLE_BLOCK_ATTRS`），0 写入 |
| `patch` 改 tab item 内段落 | `--apply` 成功；tabs 结构、item ID、`tabs-active-id` 保留 |
| `patch` 删除列表项同时修改其子段落 | 预检 `DEPENDENCY_CONFLICT`，0 写入 |
| `patch` 同一物理插入槽混用 `after A` + `before B` | 预检 `AMBIGUOUS_INSERT_SLOT`，0 写入 |
| `patch` 删除 tab item 唯一子块 | 预检 `CANNOT_EMPTY_TAB_ITEM`，0 写入 |
| `patch @@ prepend` 普通段落 | 预检 `INVALID_CONTAINER`，0 写入 |
| `patch --apply` 低风险计划 | 直接执行并验证通过 |
| `patch --apply` 高风险 `delete` / `set-container` | 停在 `PLAN READY`，0 写入；`delete` 计划仍为 high-risk |
| 计划生成后修改目标再 `--confirm` | `PLAN_STALE`（content modified），0 写入 |
| 重复 `--confirm` | `PLAN_ALREADY_USED` |
| 段落带 `custom-owner` / `bookmark` / `style` 的 `patch @@ text` | 属性全部保留，ID 保留，内容更新 |
| `brute-edit --check true` 复杂夹具 | **UNSAFE**；blockingReasons：`unsupported-block-types`、`custom-attrs`、`child-attrs`、`block-ial-attrs`、`span-attrs`；列出 table/callout/superblock/tabs/tab/custom/AV/query_embed/html |
| `brute-edit --check true` 纯净段落/列表文档 | **SAFE** |
| `update-block --dry-run` 表格 / tabs / custom / tb | 全部 `UNSAFE_UPDATE_TARGET`；tabs/container 给 leaf-child 提示；tb 给 before/after 提示 |
| `update-block` 普通段落带 block attrs | 更新后 `bookmark`、`custom-owner`、`style` 保留 |
| `update-block` 富行内块传纯 Markdown | 接受并执行；**span `style` / `custom-source` 丢失**（见 §3.1） |
| `update-block` 富行内块传 textmark 源 | 执行成功；span attrs 保留（但工具无 textmark 参数/检测） |

## 3. 发现与剩余边界

### 3.1 `update-block` 对富行内块缺少 textmark 保护（已实测的数据丢失路径）

- 新建一次性富行内段落：`Rich: Check <span data-type="text" style="color: red;">styled</span> and <span data-type="a" data-href="https://example.com">link</span>{: custom-source="keep"} done.`
- `tool update-block --dry-run` 接受 `data: "plain replacement"`，无警告。
- 真正执行后，块 ID 保留，但内容变成 `plain replacement`；textmark 中 `style="color: red;"` 和 link 的 `custom-source="keep"` 丢失。
- 若传 `get-block-content --edit true --format textmark` 得到的 textmark 源给 `update-block`，文本更新后 span attrs 保留；但 `update-block` 自身没有 `classifyBlockEditCapability`，不会拒绝/自动选择 textmark。
- 对比：`tool patch` 对富行内块 `@@ text` 自动使用 textmark；`@@ set` 不带 `textmark` 会报 `REQUIRES_TEXTMARK`；`@@ set` 带 `textmark` 有效。
- 风险：Agent 若走 `update-block` 并传普通 Markdown（例如旧 `get-block-content` 默认输出），会静默丢失行内 span IAL。技能文档要求用 `--edit true --format textmark` 检查，但该工具没有硬保护。

### 3.2 复杂结构内容编辑仍是明确边界

- `patch` 将富表格、custom block、AV、query embed、HTML block、mindmap、textmark/行内特殊结构等分类为 `unsupported` / `anchor-only`；`tabs`/`tab` 为 `textmark-required`。
- 可编辑：`p/h/c/m` 叶子；容器 `set-container` 仅允许 `b/l/i/s/callout/tabs`，但 tabs 通常因 `tabs-active-id` 等属性被 `UNRESTORABLE_BLOCK_ATTRS` 拒绝；`before/after` 可以用复杂块作锚点；`prepend/append` 不允许 tabs/mindmap/mindmap_item。
- 实测富表格 cell、tabs 容器结构（增删/重排 item）、custom/AV/query/HTML 内容均不能在 `patch` 中编辑；`update-block` 也拒绝这些块。它们只能作为锚点或在思源中直接编辑。
- 对比官方 MCP：官方 MCP 对 tabs/mindmap 提供 `dom` 读写路径；当前 `block-patch` 选择拒绝而不是 DOM 适配。这是范围选择，不是遗漏；但如果目标是“Agent 能改所有复杂结构”，当前方案不足以覆盖。

### 3.3 `delete` 的保护强度

- 源码：`patch` 的 `delete` 只对入链、`custom-avs` 数据库绑定、`custom-riff-decks` 闪卡产生 warning（入链 SQL 截断时失败关闭）；不硬拒绝，不检查目标/后代的 `custom-*` 或其他属性，也不检查 span IAL。
- 实测：对带 `custom-source` 的富行内块 `@@ delete` `--dry-run` 显示为有效 high-risk 计划，除 `has-delete` / `has-structural-writes` 外没有额外属性警告；`--apply` 会停在 PLAN READY，需显式确认。
- 这是“高风险操作需确认”的设计；如果期望“带属性/被引用的块绝不允许删除”，需要额外的硬拒绝或更强警告。

### 3.4 审批与真实并发

- 本次 dev 配置 `edit=allow, delete=confirm`；普通编辑/插入/文本未触发审批。
- 未在真实浏览器/审批中心确认 `delete` / `set-container` 高风险管理；只验证到 PLAN READY 不写入。交接说明中的审批取消/超时/权限收紧由隔离 HTTP 测试覆盖，本次未重复测试。
- 计划 staleness 已实测（`PLAN_STALE`，0 写入）；并发写入之间的瞬时竞争由 `verifyPlanFreshness` + 源码设计声明，未在真实环境人工并发压测。

### 3.5 其他观察

- `@@ text` 对富表格块（含 `colgroup`）先报 `UNRESTORABLE_BLOCK_ATTRS`，而不是 `UNSUPPORTED_BLOCK_EDIT`；仍是无写入拒绝，但诊断优先级可视为小问题。
- `brute-edit` 的 SQL 检查仍可能短暂滞后，且无法检测外部 `siyuan://blocks/<id>` 链接（技能文档已注明）。
- 编辑视图在我们的 27 块复杂夹具上约 2975 字符，同文档普通读取约 1190 字符（含 header/markers，约 2.5 倍）；这是单次观察，不是正式 benchmark。编辑视图是 opt-in，普通阅读不变。
- `tool patch` 计划文件是本地临时 artifact（15 分钟 TTL）；本次测试产生的已应用/过期计划不影响笔记；测试夹具文档已删除。

## 4. 是否足以解决原编辑问题

- **普通文本/多点多块编辑 + 复杂结构保护**：基本解决。
  - 不再整篇 Markdown 转录；局部读、局部写；不调用文档级 `updateBlock`。
  - `@@ text` 可全文唯一匹配，无需逐个查块 ID；多操作合在一个计划；确认不需要重新生成 Patch。
  - 无关复杂块不会被重写；复杂块内容编辑在写入前拒绝；`brute-edit` 在白名单和属性/入链检查下不再可能静默拍平 tabs/表格。
  - 属性保留、冲突预检、过期计划、重复确认、高危 `--apply` 阻断、写后验证均有真实 CLI 证据。
- **Agent 通过文本替换编辑所有复杂结构**：没有解决，且按当前 TARGET-SPEC 是明确不做。富表格 cell、tabs 结构、custom/AV/query/HTML/mindmap 仍需专用适配或思源内直接编辑。
- **最具体的残留风险**：`update-block` 对富行内块不检测 textmark，传普通 Markdown 会丢 span IAL（§3.1）；走 `tool patch` 不会触发该问题。

## 5. 材料

- [Handover](../handover/R1-edit-acceptance.HANDOVER.md)
- [TARGET-SPEC](../block-patch.TARGET-SPEC.md)
- [METHOD](../block-patch.METHOD.md)
- 代码：`src/tool/builtins/{patch,get-block-content,update-block,brute-edit,checkpoint-doc}.ts`、`src/tool/patch/*`、`src/tool/edit-tree.ts`、`src/shared/block-safety.ts`、`src/api/endpoints/block/{updateBlock,batchUpdateBlock}.ts`、`src/api/guard.ts`
- Skill：`skills/siyuan-cli/{SKILL.md,recipes/edit-content.md,recipes/read-content.md}`
- 前期调研报告：`.dev/changes/markdown-block-editing-research/markdown-block-editing-research.REPORT.md`
