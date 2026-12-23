# SiYuan kernel compatibility — plan

[TARGET-SPEC](siyuan-kernel-compatibility.TARGET-SPEC.md) 记录已确认的目标和原则；[AUDIT](siyuan-kernel-compatibility.AUDIT.md) 记录证据；[METHOD](siyuan-kernel-compatibility.METHOD.md) 记录建议路线和取舍。编号 I1–I19 在三个文件中一致。记录问题不意味着承诺本轮逐项修复。

## Tool dry-run defect and user disposition

[INCIDENT](siyuan-kernel-compatibility.INCIDENT.md) records the root cause: commit `7128600` copied citty's argument Proxy into a plain object, losing the `dryRun` alias and allowing the Agent's live dry-run test to write to dev. The user explicitly declined dev content recovery and prioritized correct diagnosis and a maintainable fix. Do not inspect backups or restore these notes. The tool command boundary now explicitly constructs `GlobalArgs`, matching the API command pattern; the real CLI passes isolated write/no-write regression checks. Never use existing notes as dummy write targets.

## Mainline

0. **审计和定向验证 — 完成。** CLI 基线 `4a2a993`，对照 3.8.0/3.9.0；`dev` 3.8.10 复现三个 API 的请求错误、SQL 截断、路径显示、大纲漏层级，并验证了几个可替代的内核调用。审计本身未改运行逻辑；后续实现和验证状态见以下阶段。
1. **第一批独立接口修复 — 已实现并验证。** I1/I2 在 `dev` 3.8.10 实测，I3 经 CLI dry-run 和审批约束测试，I4 的路径输出实测正常。I2 经用户确认保留内核默认、整个端点按写操作，明确暴露 `preview`。后续在用户将 dev 权限改为全允许后，代理以本地 echo 服务验证默认 POST 和显式方法/headers/payload 成功。数据库模板的副本持久化仍未做运行测试。
2. **工具结果及版本内兼容 — 已实现并验证。** I4/I5–I12/I15 已完成所选范围，I19 仅补单块 Kramdown mode，其余可选字段维持 backlog。复杂实现由主 Agent 亲自完成。工具 dry-run 根因已确诊修复，dev 恢复按用户决定取消。
3. **诊断和附件 — 已完成并验证，随本次提交保存 `<< CURRENT`。** I13/I17 已在 `31f4077` 保存；本轮 I14/I16/I18 已实现，附加 SQL 信封信息、日记字段版本门槛和局部 schema 修正。真实运行只使用可清理夹具。退出标准已满足：typecheck/build/全套 268 项通过，文档与状态一致；用户已授权提交；提交后等待审查或合并指令，不主动合并。

## Current Phase

**Now:** 已有提交 `0fbc3e5`（接口）、`8b9dccc`（读取/日期/批量上限/dry-run）、`31f4077`（Workspace 诊断/历史回执）、`bf64af7`（所有已选剩余修复）。用户审查后要求清理本分支 bundled skill 的全部改动：5 个资源已按操作价值精简，createDailyNote 的 help 补齐 selection 字段来源和重试示例；此文本调整未提交。`bf64af7` 保存的内容包括顺序、SQL 模式/元数据、重写保护、属性和移动契约、日记字段、错误详情、附件和旧版本提示。最终全套 268 项测试与 typecheck 通过，build 和专用 dev 夹具的结果见以下证据。用户明确要求本地 dev 的所有操作 allow，已定向更改全局 dev 规则及项目 overlay，其他 workspace 和凭据未改。不再调查或恢复 dev 内容。

- **已验证**：在 `dev` 内核 `3.8.10` 用构建产物实测 `putFile` 的 dry-run 不落盘、纯表单建目录、上传后读回一致的二进制字节、毫秒 `modTime`，随后清理夹具；`getPathByID` 在 compact 和 JSON 都有 notebook / path。代理用真实 dev 配置检查默认与显式 payload 的 dry-run 和审批提示，自动化测试也检查没有审批时不能发送；本轮未获代理审批，未实发。原审计有原生请求的运行证据，但不是修复后从 CLI 通过审批的测试。
- **模板验证**：三个回归测试先在旧实现失败；新实现覆盖缺必填 ID 拒绝、省略/false/true 原样转发、文档路径写拒绝在预览和普通模式均生效、dry-run 不渲染且提示写审批。构建产物在 `dev` 用独立纯文本模板实测三个模式均返回标记、上下文文档未变，随后清理夹具。未演练数据库模板的落盘副作用；该结论来自两个固定标签源码。帮助已检查，明确参数和默认。
- **Fast-pass 证据**：旧实现先复现两个读取回归；大纲解析修复后 `dev` 返回与原生顺序一致的全部 36 个标题；文档树读取了样本 notebook 的 64 篇文档并逐项核对标题字段，`listDocsByPath` 新布尔参数被内核接受；80 ID 的查询暴露并修了权限引擎隐式截断。日历通过西时区和非法日期的隔离回归。批量更新验证有副作用，不能记作通过；详见 INCIDENT。
- **本轮诊断证据**：Workspace 隔离 HTTP 测试覆盖正常 token、真实身份不符、HTTP 401/403、内核非零 code、无 workspaceDir、非 JSON、连接拒绝和超时；路径单测覆盖 Windows 盘符/UNC 忽略大小写和 POSIX 区分大小写。保留 `WORKSPACE_VERIFY_FAILED` / exit 2，以 `details.reason` 区分原因。checkpoint 复用现有测试验证 history `accepted` 与 localRecovery `created`，包括一层失败的分支；没有制造实际内核落盘故障。较宽测试调用中 current-command 子进程受 35 秒命令超时中断，未认作通过；直接相关测试与单独 current verify 已重跑通过。
- **本轮顺序证据**：四个回归在旧代码上失败，覆盖重索引导致的行号乱序、before 续读、context=1 和 locate-block 邻居预览。新实现另覆盖 90 块（模拟内核默认最多 64 行）不限量读取、文档根锚点；新端点在请求前检查文档读权限。最终全套 254 项测试、typecheck 和 build 通过。构建 CLI 在 dev 3.8.10 只读核对 context=7、before=3、after=-1 与原生顺序一致，嵌套列表分组不变；单块两种 Kramdown 模式可用。本轮没有改文档来制造重索引，乱序由隔离夹具覆盖，实际内核只验证当前序列。
- **本轮模式证据**：SQL 三项及重写两项回归先在旧代码失败。默认 readonly 覆盖 CLI 与内部 guarded 调用；非只读保留空串和 multiple，受 write 拒绝、审批和 dry-run 保护，路径 allow 不能授权默认拒绝下的全局写。隔离 CLI/HTTP 断言默认发 readonly，非只读预览不发送 SQL；数字诊断 id 不再当块 ID。重写夹具验证 bookmark/name/alias/memo/style 在 audit、替换、覆盖均阻断，安全大文档不再按字节数拒绝，dry-run 不写。最终 typecheck、build、全套 261 项测试通过。构建 CLI 在 dev 3.8.10 验证默认 SQL payload 明确含 readonly、显式空模式执行只读 EXPLAIN 并返回数字 id、multiple 的 dry-run 只返回计划；重写 audit 不再含 maxSize，旧 --maxSize 明确报 OPTION_REMOVED。实际 help 已检查，明确非只读不推荐与属性阻断。本轮没有执行写 SQL 或真实整篇重写。
- **本轮剩余契约证据**：属性 schema 拒绝数值/对象/数组，保留字符串和 null；moveBlock.previousID 仍受目标权限拒绝，返回类型改 null。隔离 HTTP 验证 SQL 元数据、旧版无元数据不猜测、拒绝候选和无关字段不输出、日记字段在版本门槛前不写、旧内核 ping 只警告。build CLI 在 dev 3.8.10 的专用笔记本验证属性阻止整篇重写且正文未变、previous-only 跨文档移动并返回 null、显式日期复用改名日记、默认 today、两同名父文档的 ambiguity 错误和 selection 重试。独立资产夹具验证 notebook ?box= 以及 document-local 下载字节一致；媒体图片语法实际仅产生段落，HTML audio/video 生成真实媒体块，修后 insert-asset 实测通过。1200 行只读 SQL 在 dev 实际被限到 64 行，JSON 有 SQL_LIMIT/SQL_TRUNCATED。代理经本地 echo 验证默认和显式请求。所有专用笔记本、上传文件和本地夹具清理，不操作真实笔记。
- **验证边界**：实际内核仅 3.8.10；3.8.0/3.9.0 为固定源码对照。SQL 索引异步，夹具设置属性后曾第一次查询未见新属性、重跑已见；测试未进行错误重写，不能将 SQL safety audit 说成原子快照。模板数据库副本持久化、加密资产、云占位和非 Windows 内核未实测；加密资产仍不支持。
- **下一步**：最终整体验证已完成，用户已授权提交；等待后续审查或合并指令。I19 其余可选字段、I13 恢复清单排序不属于选定退出条件，不因“还有字段”继续扩张。

## Issues

每项的证据和具体故障见 [AUDIT](siyuan-kernel-compatibility.AUDIT.md)，解决路线见 [METHOD](siyuan-kernel-compatibility.METHOD.md)。`ready` 表示技术前提明确，不等同于已开始实施。

| 编号 | 状态 | 要解决的差距及通过条件 |
|---|---|---|
| I1 · 写文件 | implemented / dev verified | 正常 CLI 可在 `dev` 用 multipart 写入并读回同一字节；目录无文件也能请求。原权限、提示和 dry-run 保留。 |
| I2 · 渲染模板 | implemented / dev verified | CLI 要求文档 `id` 和 `path`，暴露 `preview` 并标注 true/false/省略；普通和预览均受写操作规则约束。纯文本模板实测通过，数据库副本落盘仅有源码证据。 |
| I3 · 请求代理 | implemented / dev local echo verified | 默认 POST 与显式方法/headers/payload 实测；permission 和 dry-run 回归不变。 |
| I4 · 局部 API 契约 | implemented / selected contracts verified | 路径输出、insertBlock 必填 data 已修；属性值限 string/null；moveBlock 接受 parentID 或 previousID，目标 guard 保留且有拒绝回归，实际成功 data=null。其他可选写参数列 I19。 |
| I5 · SQL 读写契约 | implemented / user decision applied | 默认 readonly，空串 / multiple 保留内核行为，非只读按 write 规则与 dry-run，帮助不推荐；内置查询和权限查找也只读。不自制 SQL 安全解析。 |
| I6 · SQL 完整性 | implemented / HTTP and dev verified | 完整工具查询显式限定；内核信封 limit/truncated 经 observer 成为 extra.notices，真实截断发 warning；data 行不变，旧版缺字段不猜测。 |
| I7 · 块前后顺序 | implemented / regressions and dev read verified | 新增 guarded `getDocBlocksOrders`，与同一 indexed parent 的 ID 集合取交集后切窗口，仅取选中正文；locate-block 保留原生近邻并替换其 rowid 回退。`children` 不变，context=1 不超限，候选与正文显式 LIMIT 不受搜索默认值截断。 |
| I8 · 大纲嵌套 | implemented / dev 36 headings verified | 同一解析逻辑兼容两个基准标签，大纲显示深层标题且保持内核顺序。 |
| I9 · 标题显示 | implemented / regression and dev read verified | `A/B` 原样显示为标题，两端版本沿用基于 ID 的树结构，不从人类路径拆标题。 |
| I10 · 日历日期 | implemented / western-zone regression passed | 西时区的显式日历日不偏移；默认按 CLI 本地“今天”。维持已确认、且已有代码注释的同一时区假设。 |
| I11 · 日记查找/创建 | implemented / version tests and dev retry verified | date>=3.8.7、selection>=3.8.10，未传不探测版本。专用笔记本验证显式日期复用和歧义选择重试，过低版请求在写入前拒绝。 |
| I12 · 重写保护 | implemented / user decision applied | maxSize 和默认大小门槛已删除，保留字节预览；custom-*、bookmark/name/alias/memo/style 和入链均阻断整篇重写。显式旧旗标报已移除，未扩大属性恢复承诺。 |
| I13 · 历史回执 | implemented / recovery order backlog | history 状态改为 `accepted`，本地包单列 `created`；命令帮助、端点文本和 recipe 同步。不验证落盘、不扫描历史。恢复清单排序仍单独留后。 |
| I14 · 附件 | implemented / dev byte and media checks passed | resolveAssetPath 保留 box 后转换 kernel-host 路径，用 guarded getFile 下载；复用已核验本地目录，远端用 getWorkspaceInfo。专用 notebook/document 资产字节一致；audio/video HTML 块实测。加密仍排除。 |
| I15 · 文档列表 | implemented / dev options smoke passed | 保持思源默认，明确数量和隐藏项两个维度，按两端契约暴露需要的选项；不凭返回数量冒称完整。 |
| I16 · 错误详情 | implemented / filtered fixture and dev ambiguity verified | KernelError 保留 code/msg，源 filterError 仅为三个文档端点挑选已知 data 并过滤候选读权限；不透传任意错误数据。 |
| I17 · Workspace 发现 | implemented / isolated and dev read verified | 稳定错误和退出码不变，details.reason 区分连接/超时、认证/访问、内核拒绝、响应不合法和真实路径不符。POSIX 保留大小写，Windows 盘符/UNC 归一。未实际运行其它平台。 |
| I18 · 旧版本警告 | implemented / isolated old-version tests passed | workspaceDir 核验复用 siyuanVer，workspace/current verify 复用 ping 并返回 warnings，低于 3.8.0 提示不阻断，无每请求新增探测。 |
| I19 · 其他 API 选项与类型 | 单块 Kramdown mode 已补，其他 backlog | `getBlockKramdown --mode md|textmark` 在两端标签支持且 dev 已接受；省略不加 CLI 默认。其他字段按真实场景择项，不作逐字段镜像。 |
