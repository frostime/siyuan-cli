# Config Schema v2 Target Specification

> 状态：已封板（2026-12-22）。核心原则：**简单的通用框架 + 明确且集中的特殊规则集 + 从宽到严单一优先级阶梯**。

## 1. 背景与 v1 审计问题清单

对照现行代码（`src/shared/schema.ts`、`src/shared/permission.ts`、`src/api/guard.ts`、`src/tool/command.ts`、`src/tool/registry.ts`、`src/workspace/config.ts`、`src/workspace/project-config.ts`、`.siyuan-cli.yaml.example`）：

### 1.1 真实 bug 与逻辑裂缝
- **校验静默 fail-open**（`src/shared/schema.ts`）：`validatePermissionRulesRaw` 未校验 `permission.default` 枚举、`rule.effect` 枚举（仅查 `typeof === 'string'`）、`rule.action` 枚举及 `permission` 顶层未知键。拼错 `effect: "block"` / `default: "denyy"` 会静默放行。
- **手写配置未知键被吞**（`src/workspace/config.ts`）：`normalizeConfig` 静默丢弃 `workspaces.<name>` 下的未知字段（如误写 `url:`）。
- **审批判定漏看资源上下文**（`src/api/guard.ts:258`）：`engine.evaluate({ ...caller, action: endpointAction })` 不带 `notebook`/`path`；`[{ notebook: "A", effect: allow }, { action: write, effect: approval }]` 仍会误触发审批。
- **Tool 入口丢弃审批需求**（`src/tool/command.ts:181`）：`runTool` 调 `applyPayloadGuard(...)` 后忽略返回的 `needsApproval`。
- **`insert-asset` 静默跳过审批**（`src/tool/builtins/insert-asset.ts`）：手动 `checkContentRef` 只拦 `deny`，随后以 `bypassPermission: true` 调 `asset.upload`，完全绕过审批。
- **`update-block` 内部绕过权限**（`src/tool/builtins/update-block.ts`）：用 `callEndpointRaw('/api/attr/batchSetBlockAttrs')` 恢复属性，绕过所有权限检查。
- **`workspace-path` 假护栏**（`src/shared/permission.ts`）：`checkContentRef` 对 `kind === 'workspace-path'` 是空分支，但 `file.getFile` / `file.readDir` / `file.putFile` 等已声明它。
- **无谓 SQL 开销**（`src/shared/permission.ts`）：即使无任何资源条件且默认 `allow`，`resolveContentId` 仍会查询 `blocks`。
- **示例注释与实际行为矛盾**：`.siyuan-cli.yaml.example` 声称项目 `permission` 会 **COMPLETELY REPLACES** 下层配置（且引用失效路径 `docs/extending/30-config.md`），实际 `cascadePermission` 为前置叠加。

### 1.2 配置格式与概念问题
- 命名混杂：camelCase 中夹杂 `root_id`（snake_case）；`confirm` 静默 alias 为 `approval`。
- 缩进割裂：全局策略在第 3 层缩进，`.siyuan-cli.yaml` 在第 1 层缩进，无法复制粘贴；`defaults.permission.default` 绕口令。
- 与 CLI 语法割裂：CLI 参数用 `@env:` / `@file:`，配置里另设 `token` 与 `tokenSource: { type, value }` 双字段。
- `rawApi` 冗余双开关：`enabled: true` + `allow: [...]`。
- 三种合并规则并存：`rules` 前置拼接、`allowYes`/`approval.*` 逐字段合并、`rawApi` 整对象替换。
- 暴露内核细节：`path` 匹配 raw `blocks.path` 而非 `hpath`，护住文档及子树需写 `**/*.sy` + `/<id>/**` 两条；`normalizePermission` 保存时会原地污染 YAML。
- 缺乏 JSON Schema (`$schema`)；错误提示残留 `"in alpha stage"`；`warnRulesSmoke` 与 `warnProjectPermissionSmoke` 重复维护两份。

---

## 2. v1 → v2「留 / 改 / 调 / 弃」

| 决策 | 条目 |
|---|---|
| **保留** | 笔记本/文档级隔离 + `CONTENT_FILTERED` 响应过滤；`.siyuan-cli.yaml` 硬禁凭证 + `IMPLICIT_WORKSPACE` 警告；`workspaceDir` 运行时身份校验；`query.sql` 默认 `readonly` + `--dry-run`；`update-block` / `brute-edit --check` / `checkpoint-doc` 数据防损护栏；显式 `schemaVersion` 强校验；`approval.mode: broker` 默认值；Process Binding（现状不动，见 `.dev/pending/process-binding-review.md`） |
| **改进** | 全量严格枚举/类型/未知键校验；统一 camelCase 与 `token` 引用语法；`rawApi` → 单数组 `allowRawApi`；文档 ID 自动含子文档；补齐 `workspace-path` 实现；修复 `guard.ts` / `runTool` / `insert-asset` / `update-block` / 无资源 SQL 短路；发布 `config.schema.json`；新增 `config explain`；合并重复烟雾校验 |
| **调整** | `allowYes` → `approval.allowBypass`；`mode` 与 `confirm` 合并为对称的 `baseActions`（默认 `read/add/edit: allow, delete: confirm`）；`workspace add` 不再往 YAML 塞默认 `rules[]`；术语统一 `confirm`（策略效果）与 `approval`（审批配置）；`domain` / `concerns` / `severity` 与权限逻辑解耦（保留 `globalRead` / `cardinality: 'global'` 静态防呆检查） |
| **抛弃** | 双阶段 Phase 1/2 隐式遮蔽模型；默认面向用户的 `rules[]` 防火墙；`mode` vs `confirm` 双字段打架；`write` 集合别名、`rewrite`、`invoke`、`control`、`runtime`、`system` 等模糊大桶；黑箱 `profile` 与 `scope` 嵌套；`normalizePermission` 原地改写 YAML；`EFFECT_ALIASES` 静默映射；重复的 `warn*Smoke`；`"in alpha stage"` 过时文案 |

---

## 3. Schema v2 结构

### 3.1 结构原则
1. **对称且无歧义**：策略结果统一只有 3 个值——`allow` / `confirm` / `deny`；不存在 `mode` vs `confirm` 双重表达。
2. **YAML 从上到下 = 优先级从低到高**：最宽的兜底在最上方，越往下越具体、优先级越高。
3. **结构同构**：`defaults`、`workspaces.<name>` 与项目 `.siyuan-cli.yaml` 的 **`patch:`** 共享完全同一套平铺策略字段，可直接复制粘贴。

### 3.2 全局配置：`~/.config/siyuan-cli/config.yaml`

```yaml
# yaml-language-server: $schema=./config.schema.json
schemaVersion: 2
current: home

defaults:
  # 1. 最宽：全库基础兜底（每一项均为 allow | confirm | deny）
  baseActions:
    read: allow
    add: allow
    edit: allow
    delete: confirm

  # (2. 隐含层：builtin-default —— 固化在源码中的 8 条特殊高危接口，用 config explain 查看)

  # 3. 更具体：对特定对象设为只读（覆盖 baseActions / builtin-default）
  readonly:
    notebooks: []
    docs: []               # 自动含子文档
    paths: []              # 工作空间相对路径 glob（如 data/assets/**）

  # 4. 更严：对特定对象或端点完全禁止（覆盖上面）
  deny:
    notebooks: []
    docs: []               # 自动含子文档
    paths: []              # 工作空间相对路径 glob（如 conf/**）
    endpoints: []

  # 5. 最具体：显式例外（永远最高，可覆盖上面所有层与 builtin-default）
  overrides: []
    # - when:
    #     endpoint: "system.getConf"   # 可选: endpoint | tool | operation | notebook | doc | path | workspacePath
    #   effect: allow                  # allow | confirm | deny

  # 独立开关：未注册 API 白名单（空/省略 = 关闭；显式列入后直接放行）
  allowRawApi: []

  # 审批机制本身（只管“怎么确认”，不管“要不要确认”）
  approval:
    mode: broker                       # broker | exit | off
    allowBypass: true                  # 是否允许 --yes 跳过确认（原 allowYes）
    timeout: 60
    autoOpen: true
    openDebounceMs: 1000

workspaces:
  home:
    baseUrl: http://127.0.0.1:6806     # 或 workspaceDir: /abs/path
    token: "@env:SIYUAN_TOKEN"         # 字面量 | @env:VAR | @file:PATH | @cmd:CMD
    deny:
      notebooks: ["20220305173526-4yjl33h"]
      docs: ["20260107143325-zbrtqup"]
```

### 3.3 项目配置：`.siyuan-cli.yaml`

硬禁凭证与连接字段（`token`、`baseUrl`、`workspaceDir`、`defaults`、`current`）。`patch:` 与全局 `defaults` / `workspaces.<name>` **100% 同构**。

```yaml
schemaVersion: 2
workspace: home

patch:
  baseActions:
    add: deny
    edit: deny
    delete: deny
  deny:
    docs: ["20260201000000-xyz9876"]
  allowRawApi: ["lute.copyStdMarkdown"]
  approval:
    allowBypass: false
  overrides:
    - when:
        endpoint: "notebook.closeNotebook"
      effect: allow
```

---

## 4. 优先级阶梯与跨层合并

### 4.1 跨层合并（`project.patch` > `workspaces.<name>` > `defaults`）
- **`baseActions.*`、`approval.*`、`allowRawApi`**：逐字段就近覆盖（**允许项目 `patch` 放宽**；`config explain` 对放宽项标 `[relaxed]`）。
- **`readonly.*`、`deny.*`**：各层取并集叠加，防止项目文件不小心清空全局私密库保护；如项目确实需要放宽某条具体限制，通过 `patch.overrides` 显式写 `effect: allow`（`config explain` 标 `[relaxed]`）。
- **`overrides`**：按 `defaults.overrides` → `workspaces.<name>.overrides` → `project.patch.overrides` 顺序拼接，**后者优先**（越靠下越优先，与单文件阅读顺序一致；匹配时从最后一项向前扫 / 等价于反转列表 first-match-wins，或者在 `config explain` 中明确按从低到高编号展示）。

### 4.2 单次请求求值阶梯（从低到高，后项覆盖前项）

```text
1. baseActions[operation]     （read / add / edit / delete 各自 allow | confirm | deny）
2. builtin-default            （源码中 8 条集中特殊规则）
3. readonly                   （命中的 notebooks / docs / paths；非 read 操作 → deny）
4. deny                       （命中的 notebooks / docs / paths / endpoints → deny）
5. overrides                  （defaults → workspace → patch，后者优先，返回其 effect）
```

> 关键性质：
> - 没有 Phase 1 / Phase 2 隐式遮蔽；求值携带完整 `caller + resource + operation` 上下文一次完成。
> - `deny` 永远高于 `readonly`、`builtin-default` 和 `baseActions`；`overrides` 永远高于以上所有层。
> - 读响应过滤仅执行最终判定为 `deny` 的项，并输出 `CONTENT_FILTERED`。

### 4.3 `allowRawApi` 独立契约
- `allowRawApi` 只回答一个问题：**“允不允许通过 `siyuan-cli api raw` 调用这个未注册 endpoint？”**
- 不参与 `baseActions` 优先级猜测，不区分“精确名 vs 通配符”。
- 规则：
  1. 未匹配有效 `allowRawApi` → 拒绝（`RAW_API_DISABLED` 或 `RAW_API_ENDPOINT_DENIED`）。
  2. 命中 `deny.endpoints` → 拒绝（`ENDPOINT_DENIED`）。
  3. 命中 `overrides` → 采用其 `effect`（`allow` / `confirm` / `deny`）。
  4. 其余 → 直接放行（用户已显式将其放入白名单）。

### 4.4 性能短路
- 若有效策略中 `readonly.{notebooks,docs,paths}`、`deny.{notebooks,docs,paths}` 及所有 `overrides[].when` 均无资源条件（且 `baseActions` 对应项明确、无需解析资源），直接跳过 `resolveContentId` 的 SQL 查询。

---

## 5. 操作分类 + 集中式 `builtin-default` 模块

### 5.1 通用操作类别（Schema 显式标注）
每个已注册的 `EndpointSchema`（86 个）与 `ToolSchema`（11 个）显式标注 `operation`（不靠名称正则猜测；注：`src/api/endpoints/block/transaction.ts` 未在 `index.ts` 注册，核对后忽略或按需清理）：
- **`read`**：只读查询（含 `system.currentTime`、`system.version`、`system.bootProgress`、`system.getWorkspaceInfo`、`system.getConf`、`query.sql` 的 `readonly` 模式）
- **`add`**：新增数据（创建文档/笔记本/每日笔记、追加/插入块、上传资源、导入 Markdown、`history.createDocHistory`、`insert-asset`、`checkpoint-doc`）
- **`edit`**：修改已有数据（改块、改属性、重命名、移动、写文件、改配置、`brute-edit`、`update-block`、`block.transferBlockRef`）
- **`delete`**：删除数据（删块、删文档、删笔记本、删文件）
- **极少数非内容端点**（`system.exit`、`system.logoutAuth`、`network.forwardProxy`、`sqlite.flushTransaction`、`notebook.closeNotebook`）：不在 `baseActions` 里另造大桶，直接由 `builtin-default` 管控（若用户未通过 `overrides` 覆盖，均命中 `builtin-default`）。
- **静态防呆**：保留 `globalRead: true`（兼容现有 `cardinality: 'global'`）检查，确保全局读必须声明 `guard.response` / `guard.filterResponse`。
- **老 `extension` 兼容**：未标注 `operation` 时沿用 `classification.action`——`read` → `read`，`write`/`invoke` → 保守回退为 `edit`，并在 `extension list` 提示补标。
- **`domain` / `concerns` / `severity`**：从权限决策中彻底解耦，降级为可选展示元数据；`IMPLICIT_WORKSPACE` 警告简化为 `source === 'global-current' && operation !== 'read'`。

### 5.2 `builtin-default` 源码模块（如 `src/shared/default-rules.ts`）

| 规则 ID | 匹配条件 | 默认效果 | 依据 |
|---|---|---|---|
| `default:system-exit` | `endpoint: "system.exit"` | `deny` | 直接关闭思源内核进程 |
| `default:system-logout` | `endpoint: "system.logoutAuth"` | `confirm` | 退出登录态，中断使用 |
| `default:system-get-conf` | `endpoint: "system.getConf"` | `confirm` | 只读但返回含密钥/Token 的系统配置 |
| `default:network-proxy` | `endpoint: "network.forwardProxy"` | `confirm` | 借思源代理发起外部 HTTP 请求 |
| `default:close-notebook` | `endpoint: "notebook.closeNotebook"` | `confirm` | 关闭正在使用的笔记本 |
| `default:flush-tx` | `endpoint: "sqlite.flushTransaction"` | `confirm` | 高负载强制刷库 |
| `default:transfer-block-ref` | `endpoint: "block.transferBlockRef"` | `confirm` | 上游 `v3.9.0` `kernel/api/block.go:168-170` 默认调用 `util.ReloadUI()` 重载界面 |
| `default:sql-non-readonly` | `endpoint: "query.sql"` 且 `mode !== 'readonly'` | `deny` | 非只读 SQL 过于敏感；只读模式直接放行 |

**明确默认放行（不列入 `builtin-default`）**：
- `history.createDocHistory`（默认 `add` → 放行）
- `system.currentTime` / `system.version` / `system.bootProgress` / `system.getWorkspaceInfo`（无害 `read`）
- `notification.pushMsg` / `notification.pushErrMsg`（轻度 UI 提示）

**透明性保证**：
- `builtin-default` 触发的拒绝/确认/`--dry-run` 提示必须带 `source: "builtin-default"` 与规则 ID。
- `siyuan-cli config explain` 全量列出生效的 `builtin-default` 条目，并标注已被 `overrides` / `readonly` / `deny` 覆盖的项。
- 修改 `baseActions`（例如全设 `allow`）**不会**关闭 `builtin-default`；要改某条必须显式写 `overrides`。
- 后续版本新增 `builtin-default` 条目必须在 CHANGELOG 中显式标出。

---

## 6. `workspace-path` 实现与 Tool 入口统一鉴权

### 6.1 `workspace-path` 补齐实现
1. `overrides[].when` 支持 `workspacePath`（glob，统一 `/` 分隔符匹配工作空间相对路径），与 `readonly.paths` / `deny.paths` 共享同一匹配逻辑。
2. 当 `kind === 'workspace-path'` 的目标路径落在 `data/<notebookId>/...`（符合思源 ID 正则）下时，**自动解析出 `notebook`**，使 `readonly.notebooks` / `deny.notebooks` 同样拦截 `file.getFile` / `file.readDir` / `file.putFile` / `file.removeFile` / `file.renameFile` 的绕过访问。
3. 非 `data/<notebookId>/...` 路径（如 `conf/**`、`data/assets/**`、`data/plugins/**`）由 `paths` / `workspacePath` 匹配。

### 6.2 Tool 入口统一鉴权
- `runTool` 在 `run()` 之前，基于工具自身的 `operation` + `guard.payloadTargets` 一次性完成权限与 `confirm` 评估并触发审批（不再丢弃 `needsApproval`）。
- 仅当工具已完成权威检查（含复杂 JSON 内部引用的 `checkContentRef`）时，内部才允许 `bypassPermission: true`。
- 修复 `insert-asset`（消费 `confirm` 并触发审批）与 `update-block`（用受控 `callEndpoint` 替代 `callEndpointRaw('/api/attr/batchSetBlockAttrs')`）。

---

## 7. 严格校验、配套命令与 `1 → 2` 迁移

### 7.1 严格校验与配套
- **严格校验**：枚举校验 `baseActions.*`、`approval.mode`、`overrides[].effect`、`overrides[].when.operation`；校验未知顶层 / `workspaces.<name>` / `patch` / `readonly` / `deny` / `overrides[]` / `when` 键（捕获 `url`、`rule` 等拼写错误）；禁止冲突的 `token` 形式；校验 `allowRawApi` 为字符串数组。
- **`siyuan-cli config explain`**：打印合成后的有效策略、全部 `builtin-default` 条目、每项来源（`defaults` / `workspaces.<name>` / `project.patch` / `builtin-default`），并显式标注 `[relaxed]` 项。
- **JSON Schema**：随包发布 `config.schema.json`，供编辑器补全与实时校验。

### 7.2 运行时内存兼容（`1 → 2`）
- `loadConfig()` / `loadProjectConfig()` 识别 `schemaVersion: 1` 后，在内存中调用 `migrateV1ToV2(raw)` 执行。
- **不自动改盘**；向 stderr 输出一次 `CONFIG_SCHEMA_LEGACY` 提示，引导运行 `siyuan-cli config migrate`。

### 7.3 `siyuan-cli config migrate`
- 支持 `--global`、`--project`、`--file <path>`（默认检查全局与当前项目）。
- **`--dry-run`**：输出 v1 → v2 diff 及逐项报告（`[folded]` / `[kept-as-override]` / `[semantic-note]` / `[manual-review]`）。
- 写入前自动生成 `*.v1.bak`（保留 `0600` 权限），写入后立即跑 v2 严格校验自检。
- **折叠规则**：
  - `tokenSource: { type: env|file|command, value: X }` → `token: "@env:X"` / `"@file:X"` / `"@cmd:X"`
  - `behavior.rawApi: { enabled: false, allow: [...] }` → `allowRawApi: []`（报告中列出旧 `allow`）
  - `behavior.rawApi: { enabled: true, allow: [...] }` → `allowRawApi: [...]`
  - `behavior.allowYes` → `approval.allowBypass`
  - 成对 `root_id: X` + `path: "/X/**"` → `deny.docs: [X]` 或 `readonly.docs: [X]`
  - `permission.default` + `rules` 中可折叠的全局动作规则 → 映射进 `baseActions`（默认不擅自放宽，例如 v1 `workspace add` 默认 `[write -> approval, invoke -> approval]` 等价迁移，并在报告提示可收敛为 `delete: confirm`）
  - v1 `.siyuan-cli.yaml` 的 `permission: { default: allow, rules: [] }` → 输出 `[semantic-note]`，说明 v1 实际并未清空全局规则，迁移后保持等价语义
  - 无法折叠的交叉条件 → 原样迁入 `overrides:` 并标 `[kept-as-override]`
  - **不**往迁移后的 YAML 里写入 `builtin-default` 条目

---

## 8. 文档同步范围

开发文档与用户/Agent 文档必须在同一 change 内同步更新（见 [PLAN](config-schema-v2.PLAN.md) Phase 6）：
- `.dev/docs/permission-model.md`
- `.dev/docs/endpoint-schema.md`
- `.dev/docs/error-model.md`
- `.dev/docs/contributing/endpoints.md`、`.dev/docs/contributing/tools.md`
- `src/workspace/workspace-resolution.SPEC.md`
- `skills/siyuan-cli/cli-usage/workspace-config.md`、`permission.md`、`extension.md`、`cli-overview.md`
- `.siyuan-cli.yaml.example`
- `README.md`
