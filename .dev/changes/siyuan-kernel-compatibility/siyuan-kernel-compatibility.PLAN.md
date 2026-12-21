# SiYuan kernel compatibility — plan

[TARGET-SPEC](siyuan-kernel-compatibility.TARGET-SPEC.md) 记录已确认的目标和原则；[AUDIT](siyuan-kernel-compatibility.AUDIT.md) 记录证据；[METHOD](siyuan-kernel-compatibility.METHOD.md) 记录建议路线和取舍。编号 I1–I19 在三个文件中一致。记录问题不意味着承诺本轮逐项修复。

## Tool dry-run defect and user disposition

[INCIDENT](siyuan-kernel-compatibility.INCIDENT.md) records the root cause: commit `7128600` copied citty's argument Proxy into a plain object, losing the `dryRun` alias and allowing the Agent's live dry-run test to write to dev. The user explicitly declined dev content recovery and prioritized correct diagnosis and a maintainable fix. Do not inspect backups or restore these notes. The tool command boundary now explicitly constructs `GlobalArgs`, matching the API command pattern; the real CLI passes isolated write/no-write regression checks. Never use existing notes as dummy write targets.

## Mainline

0. **审计和定向验证 — 完成。** CLI 基线 `4a2a993`，对照 3.8.0/3.9.0；`dev` 3.8.10 复现三个 API 的请求错误、SQL 截断、路径显示、大纲漏层级，并验证了几个可替代的内核调用。默认日记日期的同一时区注释已单独加在工作树内；没有改运行逻辑。
1. **第一批独立接口修复 — 已实现并验证。** I1/I2 在 `dev` 3.8.10 实测，I3 经 CLI dry-run 和审批约束测试，I4 的路径输出实测正常。I2 经用户确认保留内核默认、整个端点按写操作，明确暴露 `preview`。代理实发仍需按现有规则审批；数据库模板的实际副本持久化未做运行测试。其他 I4 项需分别核对，不因同编号一并改动。
2. **优先修工具结果以及版本内兼容 — `<< CURRENT`。** 按用户要求 fast pass，简单明确项先做；复杂项由主 Agent 自己处理，不再委派。I8/I9/I10/I15 和 I4 的 insertBlock.data 已实现；I6 已局部修显式 SQL 上限（含权限 ID 解析），共享元数据链仍推迟。I7/I11 及未决对外行为留后。工具 dry-run 根因已确诊并修复，dev 恢复按用户决定取消。
3. **补会误导后续操作的诊断，按收益选次要项目。** I12–I14、I16–I18；I19 仅择有具体调用需求者。决策有独立影响时分别处理，不把附件路径解析、错误模型和版本探测混成一次重构。退出标准：未验证的持久化状态不当成成功；旧版本、不可用字段和 workspace 失败都有明确、相称的提示；记录本轮有意推迟的事项。

## Current Phase

**Now:** Checkpoint `0fbc3e5` 保存第一批接口修复，`8b9dccc` 保存读取工具、日期、批量上限和 dry-run 边界修复（提交前 53 项通过）。本轮提交保存 I13/I17 诊断修复；44 项直接相关测试、单独的 current verify 集成测试、typecheck、build 通过。dev 3.8.10 正常 materialize/版本查询通过，未做任何真实写入。不再调查或恢复 dev 内容。

- **已验证**：在 `dev` 内核 `3.8.10` 用构建产物实测 `putFile` 的 dry-run 不落盘、纯表单建目录、上传后读回一致的二进制字节、毫秒 `modTime`，随后清理夹具；`getPathByID` 在 compact 和 JSON 都有 notebook / path。代理用真实 dev 配置检查默认与显式 payload 的 dry-run 和审批提示，自动化测试也检查没有审批时不能发送；本轮未获代理审批，未实发。原审计有原生请求的运行证据，但不是修复后从 CLI 通过审批的测试。
- **模板验证**：三个回归测试先在旧实现失败；新实现覆盖缺必填 ID 拒绝、省略/false/true 原样转发、文档路径写拒绝在预览和普通模式均生效、dry-run 不渲染且提示写审批。构建产物在 `dev` 用独立纯文本模板实测三个模式均返回标记、上下文文档未变，随后清理夹具。未演练数据库模板的落盘副作用；该结论来自两个固定标签源码。帮助已检查，明确参数和默认。
- **Fast-pass 证据**：旧实现先复现两个读取回归；大纲解析修复后 `dev` 返回与原生顺序一致的全部 36 个标题；文档树读取了样本 notebook 的 64 篇文档并逐项核对标题字段，`listDocsByPath` 新布尔参数被内核接受；80 ID 的查询暴露并修了权限引擎隐式截断。日历通过西时区和非法日期的隔离回归。批量更新验证有副作用，不能记作通过；详见 INCIDENT。
- **本轮诊断证据**：Workspace 隔离 HTTP 测试覆盖正常 token、真实身份不符、HTTP 401/403、内核非零 code、无 workspaceDir、非 JSON、连接拒绝和超时；路径单测覆盖 Windows 盘符/UNC 忽略大小写和 POSIX 区分大小写。保留 `WORKSPACE_VERIFY_FAILED` / exit 2，以 `details.reason` 区分原因。checkpoint 复用现有测试验证 history `accepted` 与 localRecovery `created`，包括一层失败的分支；没有制造实际内核落盘故障。较宽测试调用中 current-command 子进程受 35 秒命令超时中断，未认作通过；直接相关测试与单独 current verify 已重跑通过。
- **下一步**：按 fast-pass 次序继续；复杂改动由主 Agent 自己执行。I17 和 I13 的回执修复不需要再加探测、重试或自动恢复。写操作验证先用隔离 HTTP 夹具，真实运行只用独立命名的数据夹具，不能把已有文档作为占位修改目标。I7 保持已约定的分组语义；不要抢做 I5/I12 的未决对外行为。

## Issues

每项的证据和具体故障见 [AUDIT](siyuan-kernel-compatibility.AUDIT.md)，解决路线见 [METHOD](siyuan-kernel-compatibility.METHOD.md)。`ready` 表示技术前提明确，不等同于已开始实施。

| 编号 | 状态 | 要解决的差距及通过条件 |
|---|---|---|
| I1 · 写文件 | implemented / dev verified | 正常 CLI 可在 `dev` 用 multipart 写入并读回同一字节；目录无文件也能请求。原权限、提示和 dry-run 保留。 |
| I2 · 渲染模板 | implemented / dev verified | CLI 要求文档 `id` 和 `path`，暴露 `preview` 并标注 true/false/省略；普通和预览均受写操作规则约束。纯文本模板实测通过，数据库副本落盘仅有源码证据。 |
| I3 · 请求代理 | implemented / CLI dry-run tested | 默认不再注入错方法和超时；正确发送显式字段和值。批准前不发外部请求。 |
| I4 · 局部 API 契约 | 部分完成，路径输出已在 dev 验证 | 其余项需核对必填字段和类型是否与内核一致。若放宽锚点影响权限判断，需先证实资源校验仍完整再改。 |
| I5 · SQL 读写契约 | needs-discussion if public behavior changes | 内置读流程不依赖默认可写模式。公共命令是否统一禁用现有诊断语句，在明确对使用者的影响后决定；不引入自制 SQL 安全判断。 |
| I6 · SQL 完整性 | 局部显式上限已修，共享元数据留后 | 来自内核的真实截断可见；要求完整的工具不受隐式默认限制。无元数据的旧版不生成假标志。 |
| I7 · 块前后顺序 | ready for bounded implementation | 以内核顺序替换数据库行号，覆盖内容更新后的顺序、标题节、列表和续读。若选编辑器实际父节点而改变已有同组范围，先确认该行为变化。 |
| I8 · 大纲嵌套 | implemented / dev 36 headings verified | 同一解析逻辑兼容两个基准标签，大纲显示深层标题且保持内核顺序。 |
| I9 · 标题显示 | implemented / regression and dev read verified | `A/B` 原样显示为标题，两端版本沿用基于 ID 的树结构，不从人类路径拆标题。 |
| I10 · 日历日期 | implemented / western-zone regression passed | 西时区的显式日历日不偏移；默认按 CLI 本地“今天”。维持已确认、且已有代码注释的同一时区假设。 |
| I11 · 日记查找/创建 | ready | 不传日期按内核默认；显式日期最小支持 3.8.7、`selection` 最小支持 3.8.10，过低则提示该参数不可用且不创建别的日记。 |
| I12 · 重写保护 | needs-discussion | 决定删除 `--maxSize` 还是保留显式限制，以及书签/别名/备注/样式是阻断还是提示。修改时 `--check` 的承诺、dry-run 信息和发布说明一致。 |
| I13 · 历史回执 | implemented / recovery order backlog | history 状态改为 `accepted`，本地包单列 `created`；命令帮助、端点文本和 recipe 同步。不验证落盘、不扫描历史。恢复清单排序仍单独留后。 |
| I14 · 附件 | needs-spike | 非全局附件先用 `dev` 的普通夹具验证真实解析/下载路径和权限边界；音视频确认内核创建的实际块类型。不以本项放开加密范围。 |
| I15 · 文档列表 | implemented / dev options smoke passed | 保持思源默认，明确数量和隐藏项两个维度，按两端契约暴露需要的选项；不凭返回数量冒称完整。 |
| I16 · 错误详情 | needs-design | 在现有 CLI 错误外补可解释的内核信息，结构化 stdout 契约不变，仅输出端点已知且允许的详情。 |
| I17 · Workspace 发现 | implemented / isolated and dev read verified | 稳定错误和退出码不变，details.reason 区分连接/超时、认证/访问、内核拒绝、响应不合法和真实路径不符。POSIX 保留大小写，Windows 盘符/UNC 归一。未实际运行其它平台。 |
| I18 · 旧版本警告 | needs-design | 明确哪些已有探测入口能发现低于 3.8.0，发非阻塞英文提示；警告不造成每条请求新增探测。 |
| I19 · 其他 API 选项与类型 | backlog | 按证实的调用场景择项；没有工作流影响的字段不作为此 change 的退出条件。 |
