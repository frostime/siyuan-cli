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

**I5 · SQL 模式（用户已决定，已实现）。** 保留内核三个值：`readonly`、空字符串（原生单条读写）和 `multiple`（原生不检查的多语句）。CLI schema 默认 `readonly`；端点拥有的 `prepareRequest` 在统一执行入口补齐内部工具请求的默认值，并按模式选择实际 `read` / `write` 动作。空字符串原样转发，不用 `||` 将它吃掉；帮助和 mode 说明明确“不建议非只读”，说明索引写不等于源文档写。

权限、审批、dry-run 都读取准备后的动作；静态 classification 仅表示默认的 read 模式。无 payload target 的全局写请求不能依赖路径限定的允许规则在默认拒绝下获得权限。返回行继续按读权限过滤，不把过滤当作写范围限制。`EXPLAIN QUERY PLAN` 可用显式空模式，不保证 readonly 接受；数字 `id` 诊断列不作为块 ID 去解析。最低版本 3.8.0 已有原生模式，无需新增版本探测。内部权限 ID 查找也显式 readonly，不解析 SQL、不增加另一条请求链。

**I6 · 截断（已实现）。** `SiyuanClient.call` 保持返回 data 的契约，通过可选 `onQueryLimit` 观察器交付 SQL 信封中的 `limit`/`truncated`；guard 将它记录为 JSON `extra.notices` 的 `SQL_LIMIT`，真实截断另发 `SQL_TRUNCATED`。compact 不增加正常未截断查询的噪音，真实截断在 stderr 可见；旧版缺元数据时不生成标志。不把字段塞进行数组或让每个工具处理信封，契约见 [endpoint schema](../../../.dev/docs/endpoint-schema.md) 和 [错误模型](../../../.dev/docs/error-model.md)。对 `list-doc-tree`、`search-backlinks`、`update-block` 这种确实需要完整数据的调用，使用显式上限、按目的缩小查询或直接改用内核合适的接口；**不能仅靠一个顶层警告把工具返回的半份结果当完整**。旧版无 `truncated` 时只说未知，除非工具自己有证据。`update-block` 的存在性检查可按已知输入 ID 数量设明确边界，避免跟随内核的搜索默认。

## 内容工具和日历

- **I7 · 块前后文（已实现）。** `children` 继续用 `block.getChildBlocks`。对 `before`/`after`/`context`，使用已注册的 `block.getDocBlocksOrders`：给根文档 ID，内核按块树遍历返回有序 ID（含嵌套块，不含根文档；`3.8.0` 与 `3.9.0` 都有）。保持现有逻辑分组时，用同一组候选 ID 与该序列取交集，在序列中切窗口，最后批量读选中块的 Markdown；显式处理找不到锚点和候选被过滤的情况。不要全部读正文只为排序。如果目标改为严格的编辑器同级块，再用 `getBlockRelevantIDs` 的实际父节点加有序 `getChildBlocks`；这与 SQL 对标题节使用的 `parent_id` 不完全相同，不能静默换范围。`getBlockSiblingID` 有容器导航特例，不宜逐跳枚举；`filetree.getDoc` 是编辑器加载接口，返回 HTML 和嵌套块，暂不为排序引入 HTML 解析。大文档中只传顺序 ID 的成本比传全文小，实际压力大再测，先不加缓存。取序逻辑由 [`block-order.ts`](../../../src/shared/block-order.ts) 所有，两个工具复用；注册端点在文档 read guard 后返回顺序。`locate-block` 保留已有内核导航邻居，只替换缺侧的 SQL 回退。候选列表用 `LIMIT -1`，正文查询用选中 ID 数量；锚点不在组内或选中正文已不可见时明确失败，不退回 rowid。对文档根锚点，将文档放在其 indexed child 组的起点。内核证据：[3.8.0 model](https://github.com/siyuan-note/siyuan/blob/v3.8.0/kernel/model/blockinfo.go#L558-L588)、[3.9.0 handler](https://github.com/siyuan-note/siyuan/blob/v3.9.0/kernel/api/block.go#L636-L648)。
- **I8 · 大纲。** 继续调用 `outline.getDocOutline`。将顶层 `Path.blocks` 和嵌套 `Block.children` 归一为内部树；保持服务器数组顺序，`subType` 表示标题级别而非用 `depth` 猜。顶层 `name` 与子节点 `content` 是渲染文本，输出纯文本时正确处理 HTML；不要把 `nameIsHTML` 设成 3.8.0 也必填的条件。只有内核大纲不可用时才考虑现有回退路径，不用 SQL 重建已经有的大纲。
- **I9 · 文档标题。** `list-doc-tree` 继续用基于 ID 的 `path` 建树；SQL 同时取文档 `content` 作为纯文本标题（旧版存标题，新版存 `ReadDocumentTitle(...).Text`）。保留完整 `hpath` 作为路径展示；不再把标题从 `/` 拆出来，也不为这个修复引入富文本渲染。空标题的输出按内核的数据含义确认，不用拆路径来补标题。
- **I10 · CLI 日历。** 不传日期时从 CLI 本地时钟取年月日；显式日历日校验为实际存在的日期后直接转为 `yyyyMMdd` 属性值，不用 `new Date('YYYY-MM-DD')` 先变 UTC 再折回本地。[`list-dailynote.ts`](../../../src/tool/builtins/list-dailynote.ts) 已修显式日期解析并验证西时区，默认日期分支保留同一时区假设注释。不要加内核时区探测；`system.currentTime` 只返回 epoch。
- **I11 · 内核日记（已实现）。** 不带 `date` 保持内核按模板路径查今日文档。显式日期用 JSON Schema 的 calendar date 格式校验，`3.8.7` 起可用，`3.8.10` 起接受结构化 `selection`（time、targetRevision、ancestorChoices）。统一 guard 的 source-only `requiredKernelVersion(payload)` 只在字段出现时探测并拒绝过低版本，避免旧版静默忽略字段；普通调用不增加版本请求，write dry-run 不调用目标或版本接口。选择 ID 仍经过资源 guard。已有日记返回 ID、不重建或重跑模板，不用自制 SQL 仿造创建。dev 3.8.10 在专用笔记本验证显式日期复用改名日记、普通 today，以及从两个同名父文档歧义中选择后重试成功，随后删除夹具。

### brute-edit 的大小限制和属性检查

**I12 · 已决定并实现。** 删除 `--maxSize`、50 KiB 默认和大小拒绝分支；help、recipe、测试不再依赖此参数。因为现有 CLI 默认忽略未知旗标，对显式的旧 `--maxSize` 在命令边界给出已移除错误，而不是默默丢掉调用方原本的硬约束。

- **属性阻断。** 在现有 `attributes` 查询中覆盖 `custom-*`、`bookmark`、`name`、`alias`、`memo`、`style`；两端内核均已收录，无需逐块新请求。保留原有 `custom-attrs` 阻断和数据字段，新增 `child-attrs` 与具体属性明细，audit、替换、覆盖三条路径都不能绕过。入链保护保持原样。
- **字节数是信息。** 安全文档不再因为超过 50 KiB 被拒绝；dry-run 的覆盖和替换均报告修改前后字节数。`update-block` 并未因此获得对所有属性或后代的恢复保证；遇到不可接受的属性丢失应选择保留相关块的局部编辑。
- **I13 · `checkpoint-doc`**：以 `kernelHistory.status: accepted` 报告内核成功回执，与本地包 `localRecovery.status: created` 区分；端点、工具文本与 recipe 也不说历史已确认落盘。内核没有给出可供 CLI 通用验证的持久化回执，不加目录遍历或故障重试。恢复清单的 `sort` 只是类型权重；若清单消费方确实需要正文顺序，再复用 I7 的内核顺序源，不把它说成现有恢复能力已损坏。

## 列表、附件、错误与版本提示

- **I14 · 附件（已实现）。** `get-asset` 把原 `assets/...?...box=` 引用交给 `asset.resolveAssetPath`，从返回绝对路径和已核验的 kernel-host workspaceDir 算出相对路径，仍通过 guarded `file.getFile` 下载。已物化的本地连接从 `ToolContext.workspaceDir` 复用信息；远端缺目录时调用已注册、可审批的 `system.getWorkspaceInfo`。路径计算区分内核 Windows/POSIX，只允许普通 assets 目录；不在 CLI 本地打开远端文件，不放开加密资产读取。解析可能先下载云占位文件，help 说明 dry-run 跳过最后传输但解析可 hydrate。dev 验证笔记本 box 选择和文档级目录的下载字节一致。`insert-asset` 保留图像 Markdown，用 HTML audio/video 元素生成相应媒体块，转义属性路径；真实夹具确认图片语法对媒体只能产生段落，两个 HTML 元素才生成 audio/video，修后上传插入通过，夹具已清理。
- **I15 · `listDocsByPath`。** 保留省略参数时的内核排序、数量和隐藏项设置；说明 `maxListCount: 0` 只取消数量限制，另暴露 `showHidden`、`ignoreMaxListHint`。默认不自动取全量，没有总数就不要报告已经完整或确定被截断。只有出现分页工作流需求再看新版区间接口，暂不引入第二条列表链路。
- **I16 · 结构化错误（已实现）。** 客户端抛 `KernelError`，稳定 `KERNEL_ERROR` 和退出码不变，默认只公开 details.kernelCode/kernelMessage。原始 data 供 guard 处理，不直接序列化。三个文档端点（createDailyNote/getIDsByHPath/createDocWithMd）用 endpoint-owned `filterError`，共享 [`document-errors.ts`](../../../src/api/document-errors.ts) 白名单出 reason、可见 IDs、歧义候选与重试 revision；候选在输出前按 read 权限过滤。成功 data 不变，隔离 HTTP 检查拒绝候选和无关字段不泄露；dev 日记歧义选择完整重试成功。其他内核错误不盲目透传 data。
- **I17 · Workspace 验证。** [`resolver.ts`](../../../src/workspace/resolver.ts) 保留 `WORKSPACE_VERIFY_FAILED` / exit 2，添加 `details.reason`：连接/超时、HTTP 401 认证、403 访问、其他 HTTP、内核非零 code、无效响应和真实路径不符。HTTP 状态和内核 code 在对应分支保留；只有成功获取 runtimeDir 后才比较身份，不再 catch 所有错误返回 false。Windows 盘符和 UNC 路径折叠大小写，POSIX 保留大小写；没有增加网络探测或放宽身份验证。行为约定见 [workspace resolution spec](../../../src/workspace/workspace-resolution.SPEC.md)。
- **I18 · 版本提示（已实现）。** `kernelCompatibilityWarnings` 比较已得到的版本；workspaceDir 身份核验复用 getWorkspaceInfo.siyuanVer 发 UNSUPPORTED_KERNEL，workspace add/verify 和 current verify 复用 ping 的版本（修正了原来只识别 {ver}、遗漏原生字符串的问题）。低于 3.8.0 只提示不阻断；verify 的 JSON 也带 warnings。未加普通请求的额外探测。
