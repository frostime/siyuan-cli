# siyuan-cli

[English](README.md) · [简体中文](README.zh-CN.md)

面向 AI Agent（Claude Code、Codex、OpenCode、Pi Coding Agent 等）的 [思源笔记](https://b3log.org/siyuan/) 命令行工具。

`siyuan-cli` 在思源内核 API 之上构建 Agent 工作流基础设施：多工作空间管理（本地与远端）、权限拦截与人工确认、凭证分离存储、响应过滤、按需加载文档，以及 TypeScript 扩展机制。

> **Beta** · Node.js ≥ 20 · [GPL-3.0](LICENSE)

---

## 快速开始

### 1. 安装

```bash
npm install -g @frostime/siyuan-cli
# 或
pnpm add -g @frostime/siyuan-cli
```

请统一使用 `siyuan-cli` 作为命令名。思源 3.7.0 起自带原生 `siyuan` 命令，直接运行裸 `siyuan` 会取决于 `PATH` 顺序。

### 2. 连接工作空间

在思源 **设置 → 关于** 中获取 API Token，然后添加工作空间：

```bash
siyuan-cli workspace add local --url http://127.0.0.1:6806 --token <your-token>
siyuan-cli workspace verify local
```

如果是本地工作空间且端口不固定，可以用目录自动发现替代 `--url`：

```bash
siyuan-cli workspace add dev --workspace-dir /path/to/SiYuanDevSpace --token <your-token>
```

想从环境变量读取 Token 时，使用 `--token-env`：

```bash
siyuan-cli workspace add ci --url http://ci-host:6806 --token-env SIYUAN_TOKEN
```

通过 `--token` 传入的明文 Token 会写入同目录的 `auth.json`（POSIX 下权限为 `0600`），让 `config.yaml` 保持零明文凭证，便于备份分享，也方便放心交给 Agent 协助修改权限。

### 3. 安装 Agent Skill

```bash
siyuan-cli skill install                       # 默认安装到 ~/.agents/skills/
siyuan-cli skill install --agent claude-code   # 或 pi、codex 等
```

运行 `siyuan-cli skill targets` 可查看全部支持的工具路径。升级 CLI 后重新运行一次 `siyuan-cli skill install` 即可同步更新。

### 4. 发一条查询验证

```bash
siyuan-cli api query.sql "SELECT id, hpath FROM blocks WHERE type='d' LIMIT 5" --workspace local
```

---

## 日常怎么用（交给 Agent 操作）

平时基本不需要你手敲 `siyuan-cli api` 或 `siyuan-cli tool`。打开具备终端和文件读写能力的 Agent，直接指定 Skill 和工作空间即可：

> “使用 `siyuan-cli` skill，操作工作空间 `local`，帮我找出关于 X 的笔记并总结未完成事项。”

即使本机没安装 Skill，Agent 也可以直接运行 `siyuan-cli skill read` 按需加载。

### 配置和修改权限，同样可以交给 Agent

需要设置或调整权限时，直接让 Agent 按内置的 `recipes/configure-policy.md` 处理：

> “参考 `recipes/configure-policy.md` 帮我调整 `local` 工作空间的权限：禁读写笔记本 `<id>`，修改已有内容前需要确认，不要碰 `auth.json`。”

Agent 会先跑 `siyuan-cli config explain`（遇到旧版 v1 配置先跑 `siyuan-cli config migrate --dry-run`），确认你的意图后再改动，过程中不读取也不打印凭证，改完立刻再跑一次 `config explain` 核对最终效果。

### 基于它构建专用 Skill

`siyuan-cli` 只负责底层接入与安全护栏。高频个人工作流建议在上层另写专用 Skill，例如：

- 文献笔记入库与整理
- 日记回顾与汇总
- 项目知识库维护
- 标签与块属性批量治理
- 文档导出与发布准备
- Issue / 待办同步进思源

全局安装路径会被记住，升级后执行一次裸 `siyuan-cli skill install` 即可刷新全部已安装副本；`--project` 只装到当前目录 `./.agents/skills/`。

---

## 按需文档与上下文控制

`siyuan-cli` 不会在启动时把整套接口目录塞进 Agent 上下文，而是通过 `--help`、`api list`、`tool list`、`skill read` 按需披露。

| 层级 | 目录 | 内容 |
|---|---|---|
| 思源领域知识 | `siyuan-guide/` | 块与数据模型、Markdown 语法、每日笔记模型 |
| CLI 参考 | `cli-usage/` | 全局参数、输入源、v2 配置与权限规则、扩展开发、错误码 |
| 任务指南 | `recipes/` | 连接工作空间、定位目标、读取、安全编辑、配置权限 |

```bash
siyuan-cli skill read                              # 读取入口 Skill 与资源清单
siyuan-cli skill read recipes/configure-policy.md  # 读取指定资源
siyuan-cli skill list                              # 查看资源列表与摘要
```

---

## 参考文档（面向开发、脚本与排障）

下面的章节介绍底层命令与配置细节，方便编写脚本、调试或开发扩展。

### 调用内核 API

每个已注册的思源接口都挂载在 `siyuan-cli api` 下，ID 格式为 `<group>.<name>`（对应 `/api/<group>/<name>`）：

```bash
siyuan-cli api list --group block
siyuan-cli api block.updateBlock --help
```

![API Help](asset/20260501162353.png)

![Update Block](asset/20260501162444.png)

#### 常用传参方式

```bash
# 位置参数（主字段）
siyuan-cli api query.sql "SELECT id, hpath FROM blocks WHERE type='d' LIMIT 5"

# 具名参数
siyuan-cli api block.getBlockKramdown --id 20260425162235-pnpy21c

# 行内 JSON / 文件 / 标准输入
siyuan-cli api attr.setBlockAttrs -j '{"id":"...","attrs":{"custom-key":"value"}}'
siyuan-cli api attr.setBlockAttrs -f payload.json
cat payload.json | siyuan-cli api attr.setBlockAttrs -f -
```

![Invoke Demo](asset/20260501162653.png)

#### 字段输入源

当 `<command> --help` 的 `INPUT SOURCES` 标明支持时，可直接从外部读取字段内容，避开 shell 转义：

| 语法 | 含义 |
|---|---|
| `"plain text"` | 字面量 |
| `@file:./path` | 从文件读取（相对 cwd） |
| `@stdin` | 从标准输入读取（单次命令仅限使用一次） |
| `@env:VAR_NAME` | 从环境变量读取 |
| `@@file:...` | 转义，传入字面量 `@file:...` |

```bash
siyuan-cli tool update-block --blocks @file:./updates.json --yes
echo "SELECT id FROM blocks WHERE type='d' LIMIT 3" | siyuan-cli api query.sql @stdin
```

#### 输出与调试

```bash
siyuan-cli api query.sql "SELECT id, hpath FROM blocks LIMIT 5" --print json
siyuan-cli api block.deleteBlock --id <id> --dry-run
siyuan-cli api attr.setBlockAttrs --id <id> --attrs '{"custom-key":"val"}' --debug
```

写操作与传输类接口的 `--dry-run` 会返回 `{ dryRun, endpoint, payload, wouldRequestApproval, decisionSource?, decisionRuleId? }`，不会真的发出写入请求。

### 高层工作流 Tool

Tool 将多步调用、安全检查和有界输出封装成单条命令。运行 `siyuan-cli tool list` 查看完整列表。

```bash
# 查看文档树（按读取权限逐篇过滤）
siyuan-cli tool list-doc-tree --entry <notebook-id> --depth 2

# 有界读取；--edit true 查看带真实块 ID 与可编辑源码的物理块树
siyuan-cli tool get-block-content <doc-id> --edit true --limit 30
siyuan-cli tool locate-block "%keyword%" --id <doc-id>

# 准备批量修改（只生成计划），再按计划 ID 确认执行
siyuan-cli tool patch <doc-id> --patch @stdin <<'EOF'
@@ text
<<<
旧状态
===
新状态
>>>
EOF
siyuan-cli tool patch --confirm <plan-id>

# 重写一段连续同级块（区间内旧块 ID 会重建）
siyuan-cli tool patch <doc-id> --patch @stdin <<'EOF'
@@ replace <start-id>..<end-id>
修改后的整节内容。
EOF

# 直接替换整个叶子块（保留 custom-* 与内置块属性）
siyuan-cli tool update-block --blocks @stdin --yes <<'EOF'
[{"id":"<leaf-id>","data":"..."}]
EOF

# 受保护的整篇重写：先检查 → 建检查点 → 预览
siyuan-cli tool brute-edit <doc-id> --check true
siyuan-cli tool checkpoint-doc <doc-id>
siyuan-cli tool brute-edit <doc-id> --overwrite @file:/tmp/doc.md --dry-run
```

![Tool Demo](asset/20260501162956.png)

### 工作空间与策略配置（`schemaVersion: 2`）

配置文件位于 `~/.config/siyuan-cli/config.yaml`（同时遵循 `$XDG_CONFIG_HOME` 与 `$SIYUAN_CLI_CONFIG`）。Token 可存放在同目录 `auth.json`（`{ "<workspace>": "<token>" }`），或在 `config.yaml` 中写 `token: "@env:VAR"` / `"@file:PATH"` / `"@cmd:CMD"`。

#### 选择优先级

```text
--baseUrl  →  --workspace  →  $SIYUAN_CLI_WORKSPACE  →  .siyuan-cli.yaml / 进程绑定  →  config.current
```

随时可用 `siyuan-cli current which` 查看当前目录解析出的工作空间与来源（不访问内核）。无项目文件但需要长期固定会话时，参见实验性进程绑定文档：`siyuan-cli skill read cli-usage/process-binding.md`。

#### 全局配置与策略阶梯

`defaults`、`workspaces.<name>` 与项目 `.siyuan-cli.yaml` 的 `patch` 共享同一套平铺字段。**从上到下，越靠下越具体、优先级越高**：

```text
baseActions  <  builtin-default  <  readonly  <  deny  <  overrides
```

```yaml
schemaVersion: 2
current: home

defaults:
  baseActions:
    read: allow          # allow | confirm | deny
    add: allow
    edit: allow
    delete: confirm
  readonly:
    notebooks: []
    docs: []             # 文档 ID 自动包含全部子文档
    paths: []            # 工作空间相对路径 glob，如 data/assets/**
  deny:
    notebooks: ["20220305173526-4yjl33h"]
    docs: ["20260107143325-zbrtqup"]
    paths: ["conf/**"]
    endpoints: []
  overrides: []
    # - when: { endpoint: "system.getConf" }
    #   effect: allow
  allowRawApi: []        # `siyuan-cli api raw` 的独立白名单
  approval:
    mode: broker         # broker | exit | off
    allowBypass: true    # 是否允许 --yes 跳过确认

workspaces:
  home:
    baseUrl: http://127.0.0.1:6806
  prod:
    baseUrl: http://192.168.1.100:6806
    token: "@env:SIYUAN_TOKEN"
```

项目级 `.siyuan-cli.yaml` 可安全提交到仓库（硬禁连接与凭证字段）：

```yaml
schemaVersion: 2
workspace: prod

patch:
  baseActions:
    add: deny
    edit: deny
    delete: deny
  deny:
    docs: ["20260201000000-xyz9876"]
```

合并规则：`baseActions.*`、`approval.*`、`allowRawApi` 逐字段就近覆盖（允许项目 `patch` 放宽，`config explain` 会标出 `[relaxed]`）；`readonly.*` 与 `deny.*` 跨层取并集；`overrides` 按 `defaults → workspace → project.patch` 拼接，后者优先。

#### 内置默认保护与检查

8 个高影响或敏感接口（`system.exit`、`system.logoutAuth`、`system.getConf`、`network.forwardProxy`、`notebook.closeNotebook`、`sqlite.flushTransaction`、`block.transferBlockRef`、非只读 `query.sql`）由源码中的 `builtin-default` 模块统一管控，不随 `baseActions` 自动放宽；需要放行时在 `overrides` 中显式写出。

```bash
siyuan-cli config explain
```

```text
Workspace: demo (source: global-current)
Precedence: baseActions < builtin-default < readonly < deny < overrides

baseActions:
  read=allow add=allow edit=allow delete=confirm

builtin-default:
  - default:system-exit: deny [active] — Shuts down the SiYuan kernel process.
  - default:system-logout: confirm [active] — Logs out the current SiYuan authentication session.
  - default:system-get-conf: confirm [active] — Returns system configuration which may contain tokens and sync secrets.
  ...
```

命中内置禁令时退出码为 `5`，并标明规则来源：

```text
$ siyuan-cli api system.exit

{"error":"ENDPOINT_DENIED","message":"endpoint \"system.exit\" denied: default:system-exit: Shuts down the SiYuan kernel process.","details":{"source":"builtin-default","ruleId":"default:system-exit"}}
```

读取结果（如 `notebook.lsNotebooks`、`query.sql`、`tool list-doc-tree`）会自动剔除受限条目并输出 `CONTENT_FILTERED` 警告，且不在警告中暴露被禁文档或笔记本 ID。

命中 `confirm` 时按 `approval.mode` 处理：
- `broker`（默认）：启动本地回环 WebUI 审批中心，并在 stderr 打印 `APPROVAL_PENDING`（支持 `approval list | approve <id> | reject <id>`）。
- `exit`：不启动审批服务，直接以退出码 `5` 返回 `CONFIRMATION_REQUIRED`，交由宿主或用户确认后带 `--yes` 重跑。
- `off`：关闭确认提示。

![Approval Center](asset/approval-center.png)

#### 从 `schemaVersion: 1` 迁移

旧版 `schemaVersion: 1` 配置仍可在内存中自动兼容运行（输出一次性 `CONFIG_SCHEMA_LEGACY` 提示，不改写磁盘）。显式升级命令：

```bash
siyuan-cli config migrate --dry-run   # 脱敏预览与转换报告
siyuan-cli config migrate             # 自动生成 *.v1.bak（0600）并校验输出
```

### 用户扩展

可在 `~/.config/siyuan-cli/extensions/` 下用 TypeScript 扩展未内置的内核接口或自定义 Tool（运行时通过 `jiti` 加载）：

```bash
siyuan-cli extension init
siyuan-cli extension list
siyuan-cli extension cache
```

#### API 扩展示例

创建 `~/.config/siyuan-cli/extensions/apis/copyStdMarkdown.ts`：

```ts
import type { EndpointSchema } from "@frostime/siyuan-cli/schema";

export const schema: EndpointSchema = {
  endpoint: "/api/lute/copyStdMarkdown",
  summary: "Get standard Markdown content of a block",
  operation: "read",
  payload: {
    type: "object",
    properties: {
      id: { type: "string", description: "Block ID" }
    },
    required: ["id"]
  }
};
```

```bash
siyuan-cli extension cache
siyuan-cli api lute.copyStdMarkdown --id 20240401175210-c2iabsn
```

#### Tool 扩展示例

创建 `~/.config/siyuan-cli/extensions/tools/hello.ts`：

```ts
import type { ToolSchema } from "@frostime/siyuan-cli/schema";

export const tool: ToolSchema = {
  id: "hello-ext",
  summary: "Greet someone",
  operation: "read",
  input: {
    type: "object",
    properties: { name: { type: "string", description: "Name to greet" } }
  },
  async run(_ctx, input) {
    const { name = "world" } = input as { name?: string };
    return { content: `Hello, ${name}!` };
  }
};
```

```bash
siyuan-cli extension cache
siyuan-cli tool hello-ext --name Alice
```

完整开发指南见 `siyuan-cli skill read cli-usage/extension.md`。上游路由真相源：[kernel/api/router.go](https://github.com/siyuan-note/siyuan/blob/master/kernel/api/router.go)。

---

## 常见问题

- **Windows Git Bash / MSYS 路径改写**：以 `/` 开头的参数（如 `--path "/TestDoc"`）可能被 shell 改成 Windows 路径，可加 `MSYS_NO_PATHCONV=1` 或双写斜杠（`--path //TestDoc`）。
- **认证失败**：运行 `siyuan-cli workspace verify <name>` 或 `siyuan-cli current verify`，确认思源正在运行，并检查 `token: "@env:VAR"`（或旧 `tokenSource: env`）引用的环境变量已设置。
- **连错工作空间**：运行 `siyuan-cli current which` 查看解析来源，或显式传 `--workspace <name>`。
- **权限被拒**：运行 `siyuan-cli api <id> --dry-run` 和 `siyuan-cli config explain` 查看最终策略、`builtin-default` 状态及 `[relaxed]` 项，再按需调整 `config.yaml` 或 `.siyuan-cli.yaml` 的 `patch:`。

---

## 许可证

[GPL-3.0](LICENSE) · GitHub: https://github.com/frostime/siyuan-cli
