# Fix report — document error filtering and read/verify diagnostics

- **状态**：已实现，未提交。
- **分支 / HEAD**：`fix/siyuan-kernel-compatibility`，基线提交 `6735afa`（`doc: update SKILLs`）；本次修改都在工作树中，未 commit。
- **来源**：对当前分支相对 `dev` 的完整审查。审查中拉取了思源 `v3.8.0`、`v3.8.6`、`v3.8.7`、`v3.8.9`、`v3.8.10`、`v3.9.0` 的 kernel 源码逐项核对契约。本轮只修复用户选定的 4 个问题。
- **修改文件**：
  - `src/shared/permission.ts`
  - `src/api/document-errors.ts`
  - `src/tool/builtins/get-block-info.ts`
  - `src/workspace/command.ts`
  - `tests/kernel-response-info.test.ts`
  - `tests/read-tools.test.ts`
  - `tests/current-command.test.ts`

## 范围

本次修复 4 项：

1. **Major**：`filterDocumentError` 在候选 ID 无法从全局 SQL 索引解析时会覆盖原始内核错误。
2. **Minor**：`get-block-info` 大纲回退仍有 `rowid` 排序和默认 64 行截断。
3. **Minor**：大纲文本只解码实体，未剥离内核生成的 HTML 标签。
4. **Minor**：`workspace verify --all` 丢弃新增的结构化诊断字段。

以下先前审查中提到的其他 Minor **不在本次用户选定范围内，未修改**：

- `guard.ts` 对“schema 声明了 payloadTargets、但 payload 实际没有提供任何目标值”的 write 请求仍可能跳过默认拒绝检查（当前内核会拒绝这类无效 `insertBlock` 请求）。
- `kernelCompatibilityWarnings` 遇到无法解析的版本字符串会抛异常，可能影响 resolver/ping。
- `filterDocumentError` 的 `CONTENT_FILTERED` warning 在 `--print json` 错误路径仍不会输出到 stdout/stderr（`candidatesFiltered` 标志仍在 details）。

---

## FIX-1 · Major：`filterDocumentError` 不应覆盖原始内核错误

### 现象

`getIDsByHPath` / `createDocWithMd` 等文档端点由内核返回结构化错误（例如 `code:-1`、`data.reason = pathAmbiguous`、`cleanIDs`/`unsupportedIDs`）时，CLI 会调用 `filterDocumentError` 做字段白名单和读权限过滤。修复前，只要 `cleanIDs` 或 `unsupportedIDs` 中有一个 ID 无法从全局 SQL 索引解析，`PermissionEngine.resolveContentIds` 就会抛 `BlockNotFoundError`，结果用户看到的是：

```json
{"error":"BLOCK_NOT_FOUND","message":"Block id not found: ..."}
```

而不是原始的：

```json
{"error":"KERNEL_ERROR","details":{"kernelCode":-1,"data":{"reason":"pathAmbiguous", ...}}}
```

### 证据

本地修复前代码路径：

- `src/api/document-errors.ts` 对 `cleanIDs`/`unsupportedIDs` 调用：
  ```ts
  await engine.filterItems(ids, id => ({ id }), context.caller, 'read')
  ```
- `src/shared/permission.ts` 的 `PermissionEngine.filterItems` 在只有 `id` 时会调用 `resolveContentIds`；该函数查询全局 `/api/query/sql` 的 `blocks` 表，找不到任何请求 ID 时抛 `BlockNotFoundError`。

上游源码证据：

- 公开 `/api/query/sql` 的 `SQL` handler 调用 `sql.Query`，查询的是全局数据库（`src/shared` 对应的内核 `kernel/api/sql.go` 与 `kernel/sql/database.go`）。
- 思源为加密笔记本维护独立数据库：`kernel/sql/database.go` 中 `queryForBox` / `queryRowForBox` 会根据 box 路由到 `GetEncryptedDB(boxID)`，加密笔记本未解锁时 fail-closed，不回退全局库。因此加密笔记本的文档 ID 不在全局 `blocks` 表中。
- `kernel/api/filetree.go` 的 `getIDsByHPath`、`createDocWithMd` 都调用 `holdEncryptedBoxRequest`，允许在解锁加密笔记本后调用，并在路径歧义时返回 `LegacyPathUnsupported{Reason, CleanIDs, UnsupportedIDs}`。
- 项目已有文档也说明 SQL 索引异步更新；刚创建/移动/改名文档时，`document_metadata` 已有候选 ID，但全局 `blocks` 索引可能尚未追上。

修复前最小复现（用 tsx 直接调用，mock SQL 返回空）：

```ts
const client = { async call(endpoint, payload) {
  if (endpoint === '/api/query/sql') return [];
  return null;
}};
const engine = new PermissionEngine([], 'allow', client);
await filterDocumentError(
  { reason: 'pathAmbiguous', cleanIDs: ['20241220120000-abcdefg'], unsupportedIDs: [] },
  engine,
  { caller: { endpoint: 'filetree.getIDsByHPath' } }
);
```

修复前实际输出：

```text
THREW CliError BLOCK_NOT_FOUND Block id not found: 20241220120000-abcdefg
```

### 推理

- `filterError` 的职责是“过滤并白名单化原始内核错误数据”，**不是**用过滤失败替换内核错误。
- 无法从索引解析的 ID 无法证明用户可读。安全上应把它当作不可见项丢弃；诊断上必须保留原始 `KERNEL_ERROR`、`kernelCode`、`kernelMessage` 和其余可解析的候选信息。
- 批量解析失败可能是单个 ID 缺失导致整批抛错；降级为逐项尝试能尽量保留可见 ID。
- 这个容错也应该用于 `ambiguity.candidates`，避免同类字段导致同样问题。

### 修改

文件：`src/shared/permission.ts`、`src/api/document-errors.ts`

1. `BlockNotFoundError` 暴露 `readonly ids: readonly string[]`，保留批量解析中缺失的 ID 列表。
2. `src/api/document-errors.ts` 新增 `filterVisibleItems` 辅助函数：
   - 先按原方式批量调用 `engine.filterItems(items, extract, context.caller, 'read')`。
   - 仅当捕获到 `BlockNotFoundError` 时，剔除 `error.ids` 对应的未解析项后对剩余可解析项做一次批量过滤（命中 `PermissionEngine.idCache`，不产生额外 SQL 请求）；其他异常（如 SQL 超时/网络故障）直接 fail-closed 返回空列表，避免放大请求。
   - `cleanIDs`、`unsupportedIDs` 和 `ambiguity.candidates` 都通过该辅助函数过滤；其中 `ambiguity.candidates` 继续使用 `removed` 设置 `candidatesFiltered` / `CONTENT_FILTERED` 标志（`cleanIDs`/`unsupportedIDs` 与修复前一致，仅输出过滤后的 ID 列表）。

对应测试：`tests/kernel-response-info.test.ts` 新增 2 项：

- `document error filtering preserves visible IDs without masking the kernel error when another ID cannot be resolved`：构造可见允许 ID、命中 `deny` 规则的可见 ID 和 SQL 查不到的 ID，断言仍抛出 `KERNEL_ERROR`，保留可见允许 ID、过滤掉被拒与不可解析 ID，且不发生逐项 SQL 重查。
- `document error filtering fails closed without retrying per item on SQL transport errors`：断言 SQL 传输/超时失败时直接 fail-closed 且只调用 1 次 SQL，不覆盖原 `KERNEL_ERROR`。

### 验证

- 新测试通过。
- 原有候选权限过滤测试仍通过。

---

## FIX-2 · Minor：`get-block-info` 大纲回退使用文档顺序且不被默认 SQL 行数截断

### 现象

当 `outline.getDocOutline` 调用失败时，`get-block-info` 走 SQL 回退。修复前回退 SQL 为：

```sql
SELECT id, content, subtype FROM blocks
  WHERE root_id = '<doc>' AND type = 'h'
  ORDER BY rowid
```

有两个问题：

1. `rowid` 不是文档顺序。上游 `kernel/sql/upsert.go` 在重索引时会 `deleteBlocksByIDs` 后重新插入变更块，`rowid` 会随重索引变化。
2. 没有外层 `LIMIT`，内核 `/api/query/sql` 会注入默认 `SearchLimit`（项目文档和实测记录为 64 行；上游 `kernel/sql/query_limit.go` 与 `kernel/sql/block_query.go` 的 `queryWithLimitInfo` 在无外层 LIMIT 时按配置上限截断）。大文档标题超过该数量时 TOC 会静默不全。

### 证据

- 上游 `kernel/model/blockinfo.go` 的 `GetDocBlocksOrders(id)` 通过 AST 遍历返回文档内所有块的文档树顺序 ID（排除文档根），v3.8.0/v3.8.10/v3.9.0 都有。
- 上游 `kernel/sql/upsert.go` 旧块被删除后重新插入，证明 `rowid` 会随内容编辑改变。
- 本地修复前查询明确包含 `ORDER BY rowid` 且没有 `LIMIT -1`，位于 `src/tool/builtins/get-block-info.ts` 的 `outline.getDocOutline` catch 分支。

### 推理

- 回退分支不应该继续使用 `rowid`，也不应该继承内核默认行数上限。
- 回退已有 `ctx.callEndpoint`，可以直接调用 `block.getDocBlocksOrders` 取得权威文档顺序，再按标题 ID 的位置排序。
- 如果 `block.getDocBlocksOrders` 也不可用（极旧内核或权限拒绝），保留 SQL 返回顺序作为 best-effort；但 SQL 本身已移除 `ORDER BY rowid` 并添加 `LIMIT -1`。
- `blocks.content` 是内核 `nodeStaticContent` 生成的纯文本内容，不是 `outline.getDocOutline` 的渲染 HTML，因此 flat fallback 分支仍只做 `decodeHtmlEntities`，不剥离尖括号文本，避免误删标题里真实存在的 `<...>`。

### 修改

文件：`src/tool/builtins/get-block-info.ts`

- 回退 SQL 删除 `ORDER BY rowid`，增加 `LIMIT -1`。
- 取得 headers 后尝试调用 `block.getDocBlocksOrders`，用返回顺序重排 headers；顺序不可用时保持原顺序。
- 对应测试：`tests/read-tools.test.ts` 新增：

`get-block-info outline fallback uses document order without the kernel SQL row cap`

测试断言回退 SQL 不包含 `ORDER BY rowid` 且包含 `LIMIT -1`，70 个标题按 `block.getDocBlocksOrders` 给定顺序输出（首尾反转校验，验证没有 64 行截断依赖）。

### 验证

- 新测试通过。
- 原有嵌套标题测试通过。

---

## FIX-3 · Minor：大纲标题文本剥离内核生成的 HTML 标签

### 现象

`get-block-info` 从内核大纲 API 读取的 `Path.name` / `Block.content` 不是纯文本，而是内核渲染后的 HTML。例如带块样式（`style`）的标题会返回：

```html
<span style="color: red;">Top &amp; More</span>
```

修复前 CLI 只调用 `decodeHtmlEntities`，TOC 输出中会残留 `<span style="...">` 标签；同时上游 `renderOutlineWithReader` 对 `NodeTextMark`/`NodeEmoji`/`NodeImage` 也会写入 Lute 渲染的 HTML 片段。

### 证据

上游 `kernel/model/render.go` 的 `renderOutlineWithReader`：

- 对带 `style` 的 `NodeHeading` 写入 `<span style="...">`，退出节点时写入 `</span>`。
- 对文本节点使用 `html.EscapeHTML(n.Tokens)` 并替换空格为 `&nbsp;`。
- 对 `NodeTextMark` / `NodeEmoji` / `NodeImage` 使用 `luteEngine.RenderNodeBlockDOM(node)` 写入 DOM HTML。

因此 `Path.name`/`Block.content` 同时包含 HTML 标签与 HTML 实体；只解码实体不能得到纯文本。

### 推理

- 用户和 Agent 在 TOC 中需要的是标题文本；`get-block-info` 输出应保持纯文本语义。
- 剥离标签必须在实体解码之前：这样内核转义的用户文本（例如 `&lt;keep&gt;`）不会被误当成 HTML 标签删除，解码后仍显示 `<keep>`。
- 该处理只用于 `outline.getDocOutline` 返回的 HTML 文本；SQL fallback 的 `blocks.content` 是纯文本，保持原来的实体解码。

### 修改

文件：`src/tool/builtins/get-block-info.ts`

新增：

```ts
/** Outline heading text is kernel-rendered HTML; convert it to plain text for the CLI TOC. */
function outlineText(input: string): string {
    return decodeHtmlEntities(input.replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, ''))
        .replace(/[\u200b\u2060]/g, '');
}
```

- 使用引号感知的标签匹配避免属性值中的 `>` 提前截断标签，并清除 Lute 行内文本标记注入的 `\u200b`/`\u2060` 零宽边界字符。
- `buildTocFromOutline` 的 `content` 改用 `outlineText(...)`。
- `buildTocFromFlatHeaders` 仍使用 `decodeHtmlEntities(...)`。
- 对应测试：`tests/read-tools.test.ts` 原有嵌套标题测试扩展为：
  - 顶层 `name` 包含 `<span style="color: red;">Top &amp; More</span>` → 期望 `Top & More`
  - 嵌套 `content` 包含 `<span style="font-weight: bold;">Middle</span> \u200b<span data-type="code">\u2060code</span>\u200b` → 期望 `Middle code`
  - 最深 `content` 为 `<span data-type="a" data-title="a > b">Deep</span> &lt;keep&gt;` → 期望 `Deep <keep>`（验证引号内 `>` 不截断标签、先剥离标签再解码不误删转义文本）

### 验证

- 扩展后的嵌套标题测试通过。

---

## FIX-4 · Minor：`workspace verify --all` 保留结构化诊断字段

### 现象

Workspace 目录发现失败时，resolver 已经抛出带 `details.reason` 的 `WORKSPACE_VERIFY_FAILED`（例如 `connection`、`timeout`、`authentication`、`access-denied`、`http-error`、`kernel-error`、`invalid-response`、`workspace-mismatch`，并在可用时附带 `httpStatus` / `kernelCode` / `port` / `url`）。单 workspace verify 会通过 `fatalError` 输出完整 details，但 `workspace verify --all` 的 catch 分支只保留：

```ts
{
  workspace: name,
  ok: false,
  message: err.message,
  error: err.errorType,
  elapsedMs: Date.now() - t0
}
```

导致结构化消费者拿不到 `details.reason` 等信息。

### 证据

- `src/workspace/resolver.ts` 的 `verifyPortMatchesWorkspace` / `postJson` 在失败时抛 `CliError(ExitCode.CONFIG, 'WORKSPACE_VERIFY_FAILED', ..., details)`。
- `src/workspace/command.ts` 的 `verify --all` 循环 catch 构造结果时丢弃 `err.details`。
- `tests/current-command.test.ts` 中新增的 CLI 集成测试通过一个返回 HTTP 401 的假 kernel，验证 `--workspace-dir` 工作区在 `verify --all` 结果中包含 `details.reason: "authentication"` 和 `details.httpStatus: 401`。

### 修改

文件：`src/workspace/command.ts`

catch 结果对象增加：

```ts
...(err.details !== undefined ? { details: err.details } : {}),
```

与该命令其他结果字段并列输出；不改变错误码、退出码或单 workspace verify 行为。

### 验证

- 新增测试 `workspace verify --all preserves structured resolver diagnostics` 通过。

---

## 整体验证结果

本次修复后本机运行：

```text
pnpm run typecheck   通过
pnpm run test        272 项全部通过（原 268 + 新增 4）
pnpm run build       通过
git diff --check     无输出（无空白错误）
```

测试明细：

- `tests/kernel-response-info.test.ts`：新增 2 项，覆盖 FIX-1（含 `deny` 规则与 SQL 传输失败 fail-closed）。
- `tests/read-tools.test.ts`：扩展 1 项、新增 1 项，覆盖 FIX-2/FIX-3。
- `tests/current-command.test.ts`：新增 1 项，覆盖 FIX-4。

没有对本地 `dev` 工作区执行写入；上述测试均使用内存 mock 或临时隔离 fixture。

---

## 给独立审查 Agent 的复核指引

### 需要检查的文件

```text
src/shared/permission.ts
src/api/document-errors.ts
src/tool/builtins/get-block-info.ts
src/workspace/command.ts
tests/kernel-response-info.test.ts
tests/read-tools.test.ts
tests/current-command.test.ts
```

查看工作树相对当前 HEAD 的差异：

```bash
git diff -- src/shared/permission.ts src/api/document-errors.ts src/tool/builtins/get-block-info.ts src/workspace/command.ts tests/
```

运行验证：

```bash
pnpm run typecheck
node --import tsx --test tests/kernel-response-info.test.ts tests/read-tools.test.ts tests/current-command.test.ts
# 或完整套件
pnpm run test
pnpm run build
```

### 建议重点审查的问题

1. **FIX-1**：`filterVisibleItems` 的批量失败回退是否能保证任何权限解析异常都不会替换原 `KernelError`；是否会影响正常候选过滤的权限语义；是否存在泄露不可解析 ID 的风险；测试是否真实覆盖“可见 ID + 缺失 ID 混合”场景。
2. **FIX-2**：`get-block-info` fallback 查询是否彻底移除对 `rowid` 的依赖，是否还有未覆盖的截断路径；使用 `block.getDocBlocksOrders` 排序时，缺失/乱序/接口失败的降级行为是否合理；`LIMIT -1` 是否会被内核正确识别。
3. **FIX-3**：`outlineText` 先剥离 `<[^>]*>` 再解码的顺序是否会把用户转义文本误删或把 HTML 片段残留；是否只影响 outline HTML 而不破坏 flat SQL 纯文本；带 textmark/emoji/image 的标题是否仍有残留标签。
4. **FIX-4**：`workspace verify --all` 输出 `err.details` 是否可能泄露不应输出的字段或破坏原有结果 shape/退出码；catch 分支其他错误类型是否也被安全兼容。
5. **测试质量**：新增测试是否在修复前能失败、是否断言对外行为而非内部实现细节；是否存在过度依赖 mock 而无法证明真实边界的情况。

### 不要求本轮修复的已知遗留项

- `src/api/guard.ts:293`：schema 声明 `payloadTargets` 但 payload 未提供任何目标时的默认拒绝边界。
- `src/shared/kernel-version.ts:7`：`kernelCompatibilityWarnings` 对无法解析版本字符串的异常处理。
- `filterDocumentError` 在 JSON 模式错误路径上的 `CONTENT_FILTERED` warning 展示。
