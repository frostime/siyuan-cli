# SiYuan kernel compatibility — implementation strategy

这是基于 [TARGET-SPEC](siyuan-kernel-compatibility.TARGET-SPEC.md) 和 [AUDIT](siyuan-kernel-compatibility.AUDIT.md) 的建议路线，不是用户逐项确认的实现。是否进入本轮实现见 [PLAN](siyuan-kernel-compatibility.PLAN.md)。

## 先修能够独立验证的 API

| 项 | 建议做法 | 需要保留或核对的契约 |
|---|---|---|
| I1 · `file.putFile` | 让 `path`、`isDir`、`modTime` 成为表单字段，文件走现有 [`SiyuanClient.upload`](../../../src/shared/client.ts)。本地文件用位置参数接收（JSON 模式仍可用 `file`），不占用全局 `--file`；编码给思源时使用字段 `file`。目录操作可以用同样的表单传输，但不带文件。 | 复用现有 multipart；让缺省文件字段不生成部件，并将字符串、布尔值和数字编码为表单文本。应用原有 workspace 路径权限、审批和 `--dry-run`。旧的 Base64/路径 JSON 声明没有找到可成功的行为，不为它另做传输分支。公开参数变化仍要更新帮助和迁移说明。 |
| I2 · `template.render` | 已确认保留普通渲染、整个端点按 `write` 分类。校验必填文档 `id` 和模板 `path`，显式暴露可选 `preview`，帮助说明每个取值及副作用。 | `preview` 省略时不注入 CLI 默认值，使用内核默认 `false`；预览也遵守同一写权限策略。不要因此增加所有新版模板选项。 |
| I3 · `network.forwardProxy` | 未给 `method` / `timeout` 时不注入默认值；给出时按内核契约传，明确 `timeout` 单位是毫秒，`headers` 是数组，`payload` 是请求体。 | 不保留错误的 30 ms 默认或隐式 GET。不绕过现有审批；发布说明指出旧 `timeout` 帮助和实际单位不一致。对已知有调用者使用旧字段/单位的证据，先考虑清晰迁移再决定是否兼容旧写法。 |
| I4 · 其他明确的参数 / 输出错误 | 优先修就地可证实的问题：`filetree.getPathByID` 用对象 formatter；`block.insertBlock` 要求 `data` 并核对局部参数组合；`attr.*SetBlockAttrs` 只接受内核支持的值类型；`moveBlock` 的必填、响应与 guard 一起检查。 | 别把“内核接受”直接视为“CLI 必须接受”：放宽 `moveBlock.parentID` 之前确认资源检查拿得到目标；`transferBlockRef` 的空列表等于全部，不应顺手放宽成默认批量写。补可选参数前先看实际用途、首次支持版本以及权限影响。 |

### I2 模板预览与权限

`preview` 省略时默认为 `false`。例如，模板包含数据库（属性视图）时，内核的普通渲染可保存副本；预览把这类内容渲染出来，不保存副本。见 [`v3.8.0` 的 `SaveAttributeView` 分支](https://github.com/siyuan-note/siyuan/blob/v3.8.0/kernel/model/template.go#L475-L479) 和 [`v3.9.0` 的 `saveTemplateAttributeViewCopies` 分支](https://github.com/siyuan-note/siyuan/blob/v3.9.0/kernel/model/template.go#L1216-L1220)。旧 CLI 把端点归为读，但请求一直缺 `id`；仅修 schema 会让原来不可达的写入行为按只读放行。

**用户已确认**：保留内核默认，整个端点按 `write` 分类，走现有写操作策略。`--preview true` 仍可用，但也由同一命令的写权限规则保护；不引入按参数动态分类。`id` 和模板路径仍是读取的输入资源，guard 保留资源的读方向；现有权限引擎使用端点的 `write` 动作评估规则，包括文档路径规则。

原 CLI 只有 `path`，未暴露 `preview`，额外字段校验也不允许传入。用户另要求明确标注该参数：帮助必须说明 `true` 是预览、不保存数据库副本；`false` 或省略为普通渲染、可能保存副本。命令返回内容但不自动插入文档，预览也按写权限检查；审批仍仅按原有规则触发。

## 查询：读写限制和结果边界是两件事

**I5 · 只读。** `query.sql` 在 CLI 分类为 `read`。建议让内置读用法显式发 `mode: 'readonly'`，`3.8.0` 已支持这一模式；不要把新版内核的可写默认当作工具契约，也不在本 change 顺手开放 `multiple`。在修改公共 `api query.sql` 前，检查现有调用是否依赖内核 `readonly` 拒绝的诊断语句（例如 dev 上的 `EXPLAIN QUERY PLAN SELECT ...`）。如果统一模式会破坏明确需要保留的诊断用法，区分工具内置查询和公共端点的约定，先确认对外契约；不要根据 SQL 字符串做一个自制权限解析器。

**I6 · 截断。** 在 SQL 响应边界保留已知的 `limit`/`truncated`（有值才报告）；不把这些字段塞进 `data` 的行数组。在哪一层承载 CLI `extra` 和给工具使用的元数据，先看 [endpoint schema](../../../.dev/docs/endpoint-schema.md) 和 [错误模型](../../../.dev/docs/error-model.md)，不要把所有内核响应改成另一种形状。对 `list-doc-tree`、`search-backlinks`、`update-block` 这种确实需要完整数据的调用，使用显式上限、按目的缩小查询或直接改用内核合适的接口；**不能仅靠一个顶层警告把工具返回的半份结果当完整**。旧版无 `truncated` 时只说未知，除非工具自己有证据。`update-block` 的存在性检查可按已知输入 ID 数量设明确边界，避免跟随内核的搜索默认。

## 内容工具和日历

- **I7 · 块前后文。** `children` 继续用 `block.getChildBlocks`。对 `before`/`after`/`context`，优先试 `block.getDocBlocksOrders`：给根文档 ID，内核按块树遍历返回有序 ID（含嵌套块，不含根文档；`3.8.0` 与 `3.9.0` 都有）。保持现有逻辑分组时，用同一组候选 ID 与该序列取交集，在序列中切窗口，最后批量读选中块的 Markdown；显式处理找不到锚点和候选被过滤的情况。不要全部读正文只为排序。如果目标改为严格的编辑器同级块，再用 `getBlockRelevantIDs` 的实际父节点加有序 `getChildBlocks`；这与 SQL 对标题节使用的 `parent_id` 不完全相同，不能静默换范围。`getBlockSiblingID` 有容器导航特例，不宜逐跳枚举；`filetree.getDoc` 是编辑器加载接口，返回 HTML 和嵌套块，暂不为排序引入 HTML 解析。大文档中只传顺序 ID 的成本比传全文小，实际压力大再测，先不加缓存。`locate-block` 中依赖同一顺序的上下文复用已验证的取序逻辑。
- **I8 · 大纲。** 继续调用 `outline.getDocOutline`。将顶层 `Path.blocks` 和嵌套 `Block.children` 归一为内部树；保持服务器数组顺序，`subType` 表示标题级别而非用 `depth` 猜。顶层 `name` 与子节点 `content` 是渲染文本，输出纯文本时正确处理 HTML；不要把 `nameIsHTML` 设成 3.8.0 也必填的条件。只有内核大纲不可用时才考虑现有回退路径，不用 SQL 重建已经有的大纲。
- **I9 · 文档标题。** `list-doc-tree` 继续用基于 ID 的 `path` 建树；SQL 同时取文档 `content` 作为纯文本标题（旧版存标题，新版存 `ReadDocumentTitle(...).Text`）。保留完整 `hpath` 作为路径展示；不再把标题从 `/` 拆出来，也不为这个修复引入富文本渲染。空标题的输出按内核的数据含义确认，不用拆路径来补标题。
- **I10 · CLI 日历。** 不传日期时从 CLI 本地时钟取年月日；显式日历日校验为实际存在的日期后直接转为 `yyyyMMdd` 属性值，不用 `new Date('YYYY-MM-DD')` 先变 UTC 再折回本地。已在 [`list-dailynote.ts`](../../../src/tool/builtins/list-dailynote.ts) 的默认日期分支写明同一时区假设，此注释不等于显式日期的 bug 已修。不要加内核时区探测；`system.currentTime` 只返回 epoch。
- **I11 · 内核日记。** 不带 `date` 就保持内核原本按模板路径查今日文档的行为。只有用户给了 `date` 时才使用显式日期查找；`3.8.7` 起支持，`3.8.10` 起有 `selection` 可消解歧义。早期版本收到未知 `date` 可能静默创建当天文档，因此必须在使用新字段时阻止不支持的请求，不能靠内核忽略字段。做字段级能力判定，而不是抬高整个 `filetree.createDailyNote` 的最低版本。已存在时“复用”指返回该文档 ID、不重建或重跑模板。不要自己用属性 SQL 仿造内核的创建流程。

### brute-edit 的大小限制和属性检查

**I12 · 尚待决定。** `--maxSize` 是 `brute-edit` 自己的整篇 Markdown 字节数上限，默认 `51200`，不是内核约束。工具是在读完正文后才检查，不能控制前置取数；而且替换模式没有对替换后的结果重新检查。字节数与被重建的块数、入链、属性没有稳定对应关系。文档和测试表明此参数已公开，未找到实际使用量或外部脚本依赖的证据。

- **推荐**：删除默认大小门槛并移除该参数；保留 dry-run 的修改前后字节数供判断，帮助和发布说明同步说明旧参数及大小拒绝原因的变化。不要默默接受旧旗标却不再执行它。如果确认有调用者把 `--maxSize` 当成硬约束，则考虑只移除默认上限，保留显式约束，并对替换、覆盖两条路径都执行；不要两套门槛并存。
- **属性检查与字节数独立。** 若决定给 `brute-edit --check` 增加 `bookmark`、`alias`、`memo`、`style`，把条件加到查询 `attributes` 的现有调用。两端版本都把这些属性写进 `attributes`，并在 `root_id` 上建有索引，不需要给每个块发请求；未量过实际耗时。主要代价是更多带书签或格式的正文不能无提示整篇重写。明确 `SAFE` 只覆盖哪些条件；不要因此承诺在整篇重写时能够重建并恢复所有子块属性。`update-block` 继续明确其已有保证只覆盖指定 ID 的 `custom-*`，扩大到其他属性或后代是独立决策。
- **I13 · `checkpoint-doc`**：以 `kernelHistory.status: accepted` 报告内核成功回执，与本地包 `localRecovery.status: created` 区分；端点、工具文本与 recipe 也不说历史已确认落盘。内核没有给出可供 CLI 通用验证的持久化回执，不加目录遍历或故障重试。恢复清单的 `sort` 只是类型权重；若清单消费方确实需要正文顺序，再复用 I7 的内核顺序源，不把它说成现有恢复能力已损坏。

## 列表、附件、错误与版本提示

- **I14 · `get-asset` / `insert-asset`。** 非全局资产优先用内核原生解析，保留资产引用中的 notebook 上下文，不自行拼 `data/assets/...`；验证 `asset.resolveAssetPath` 或思源实际的资产下载路由哪一种能安全复用现有 `file.getFile` guard 和下载输出。不依赖 CLI 的本地文件系统打开远端绝对路径；不以此放宽加密资产边界。音视频嵌入核对真实块类型，采用思源能生成该块的输入；如果决定只生成链接，先改承诺和帮助，不继续宣称嵌入成功。
- **I15 · `listDocsByPath`。** 保留省略参数时的内核排序、数量和隐藏项设置；说明 `maxListCount: 0` 只取消数量限制，另暴露 `showHidden`、`ignoreMaxListHint`。默认不自动取全量，没有总数就不要报告已经完整或确定被截断。只有出现分页工作流需求再看新版区间接口，暂不引入第二条列表链路。
- **I16 · 结构化错误。** 保留现有 CLI 错误类别及退出码，区分内核 `code`、消息和白名单内的详情（例如日记歧义原因、可见候选）。按错误形状、端点和 permission 范围挑选字段，不全量透传 `data`。JSON 模式仍给调用者单一可解析响应；不为带详情的失败改变成功 `data` 的形状。
- **I17 · Workspace 验证。** [`resolver.ts`](../../../src/workspace/resolver.ts) 保留 `WORKSPACE_VERIFY_FAILED` / exit 2，添加 `details.reason`：连接/超时、HTTP 401 认证、403 访问、其他 HTTP、内核非零 code、无效响应和真实路径不符。HTTP 状态和内核 code 在对应分支保留；只有成功获取 runtimeDir 后才比较身份，不再 catch 所有错误返回 false。Windows 盘符和 UNC 路径折叠大小写，POSIX 保留大小写；没有增加网络探测或放宽身份验证。行为约定见 [workspace resolution spec](../../../src/workspace/workspace-resolution.SPEC.md)。
- **I18 · 版本提示。** 能复用 `getWorkspaceInfo`、workspace verify 或已有的功能探测结果时，提示 `< 3.8.0` 未纳入验证并建议升级。对新字段只在确实使用时查所需版本，单次命令内可复用。不要为提示给普通命令加一次无条件的联网请求；尚未确定要在哪些用户入口显式提示、是否已有输出槽位，实施前检查现有 workspace/spec 和 JSON `extra`。
