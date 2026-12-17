---
status: candidate
owner: Atlas
last_verified: 2026-12-08
layer: raw-source
module: Atlas
feature: LocalKnowledgeMCP
doc_type: implementation-report
canonical: false
related:
  - PRD.md
  - ATLAS-01-technical-validation.md
  - ATLAS-02-data-foundation.md
  - ../../packages/atlas/README.md
---

# ATLAS-03 正式混合检索与独立 MCP 服务（候选验证报告）

本报告对应 Issue #596，交付基线 `e9c7891b76b6361b77549b155a1124e350ec4c0f`（`dev`）。实现位于 `packages/atlas`，是候选实现与验证记录，不代表 Issue 已验收，也不包含 ATLAS-04 管理 UI、ATLAS-05 真实规模/跨平台联合验收。

> 第 1–7 节记录 Worker 初始候选；最新维护者整改与协议约束见第 8 节。

## 1. 交付范围

| 面 | 位置 | 状态 |
|---|---|---|
| 独立 stdio MCP 入口 | `src/mcp-bin.ts`、`src/mcp-main.ts`、bin `atlas-mcp` | 已实现；显式 `--db` / `--data-dir`，无隐式默认库 |
| MCP 工具契约 | `src/mcp.ts` | `atlas-mcp/v1`；`atlas_list` / `atlas_search` / `atlas_read` |
| 输入 schema 与服务端校验 | `src/mcp.ts` | Pi Schema 1.8.0 生成 JSON Schema，同一 schema `compile().validate()` 校验 |
| 官方 MCP 传输 | `@modelcontextprotocol/sdk@1.29.0` | 官方 `Server` + `StdioServerTransport`；stdout 仅协议 |
| 检索复用 | `src/reader.ts` | 复用 ATLAS-02 `AtlasReader`、共享 SQLite 与活动索引代 |
| 结果预算/续读 | `src/config.ts`、`src/reader.ts` | 结果上限、片段 600 字符、阅读 4000/12000、`range`/`nextOffset`/`continuation` |
| 失效分片处理 | `src/reader.ts`、`test/rectification.test.ts` | FTS join / 向量候选子查询按当前版本 prefilter；新增 stale 回归测试 |
| 协议与边界测试 | `test/mcp.test.ts`、`test/support/mcp-test-server.ts` | 5 项真实 stdio 子进程测试 |
| 接入文档 | `packages/atlas/README.md` 第 2、6 节 | 启动、工具、错误、安全边界、客户端示例 |

未修改 `desktop`、`server`、`core`、`electron`、Agent/Pi/Harness、旧知识库/RAG、产品构建、CI 或部署流程。MCP 只读面不暴露 `AtlasManager`。

## 2. 依赖与协议兼容性证据

| 依赖 | 版本 | 证据 |
|---|---|---|
| `@modelcontextprotocol/sdk` | `1.29.0` | 已存在于当前 workspace lockfile（Pi AI peer），本次加入 `packages/atlas` importer；`Server` / `StdioServerTransport` / `Client` / `StdioClientTransport` 均来自官方包 |
| `@earendil-works/pi-schema` | `1.8.0` | 与 ATLAS-02 相同；builders 直接返回普通 JSON Schema，`tool.inputSchema` 不需要二次转换 |
| `ai` / `@ai-sdk/openai-compatible` | 7.0.16 / 3.0.5 | 沿用 ATLAS-02 provider 实现，未新增模型协议 |

兼容性说明：

- 官方 SDK 的高层 `McpServer.registerTool()` 只接受 Zod schema；本实现使用官方低层 `Server` + `ListToolsRequestSchema` / `CallToolRequestSchema`。工具声明的 `inputSchema` 是 Pi Schema 生成的普通 JSON Schema，客户端 `tools/list` 可直接读取；服务端用同一 Pi Schema 再做一次严格校验，避免“声明一套、校验另一套”。
- SDK 低层 `Server` 仍会校验 `tools/call` 请求与结果 envelope；业务参数和业务结果由 Atlas 自己校验。没有新增 Zod 工具 schema，也没有复制工具参数定义。
- 独立客户端测试使用官方 `Client` + `StdioClientTransport` 启动真实子进程，完成 `initialize`、`tools/list`、`tools/call`；另有原始 stdio 帧测试证明 stdout 每一行都是 JSON-RPC。

## 3. 工具合同 `atlas-mcp/v1`

| 工具 | 关键参数 | 结果 |
|---|---|---|
| `atlas_list` | 无 | active 集合、`documentCount`、边界说明 |
| `atlas_search` | `query` 1..2000；`scope` 可选；`limit` 1..20 | 融合结果、来源集合/文档、文档版本、绝对字符区间、分数与分项排名、耗时、融合/rerank/生成状态 |
| `atlas_read` | `document_id`；`chunk_id` / `start_offset` / `max_chars` 可选 | 原文或当前版本分片、区间、截断、续读参数 |

- `scope` 支持全局、单集合、多集合；显式不可用集合返回 `SCOPE_NOT_ACCESSIBLE`，不扩大范围。
- `limit` 1..20；省略时使用共享检索策略的 `defaultLimit`（初始默认 8 条；DSK-049 起可配置），每条片段最多 600 字符。
- read 默认 4000 字符、最多 12000；`start_offset` 为原始文档绝对位置，不能和 `chunk_id` 同时使用。
- 成功与失败都带 `contractVersion`、`tool`、`ok`；失败使用 `isError: true` 和 `{ code, message, details }`。
- 初始合同为 `meta.fusion.method = rrf`、`rrfK = 60`；[DSK-049](DSK-049-retrieval-policy.md) 起按共享持久化策略输出模式、加权 RRF/K/候选/返回参数；`meta.rerank = { configured: false, status: "not_configured" }`；`meta.generation.calls = 0`。
- `meta.embedding` 报告 `required`、实际 provider 请求数、发送文本数和缓存命中；同一 fingerprint 的查询文本复用 `embedding_cache`。纯全文模式不需要 provider 且请求数为 0。

## 4. 检索与访问边界

- 复用 ATLAS-02 的 FTS5（CJK bigram）+ sqlite-vec 共享索引、collection prefilter、全局 RRF。
- 结果返回前再次校验：chunk 存在、文档 `active`、集合 `active`、`document.content_version === chunk.document_version`、原文区间与 `documents.content` 完全一致。
- 文档被编辑后，旧代中的旧 chunk 不会返回；旧 chunk id 读取得到 `NOT_FOUND`。重新索引后新版本可检索。
- stale 代（活动代文档版本与原始资产不一致）中的旧版本分片在 FTS join / 向量候选子查询阶段按当前 `content_version` 过滤，不会占用 top-k 名额；本次新增 45 篇 stale + 1 篇 live 的回归测试验证 lexical/vector rank 都为 1。最终结果仍逐条校验。
- 没有模型时 `atlas_list` / `atlas_read` 正常；`atlas_search` 在 `hybrid`/`vector` 下返回 `EMBEDDING_NOT_CONFIGURED`，纯全文模式下可执行（见 [DSK-049](DSK-049-retrieval-policy.md)）。
- provider 配置无效（缺凭证/缺外发授权/非法 URL）时服务仍启动，但 search 返回原始配置错误；不替换 provider、不静默降级。
- `ATLAS_ALLOW_CLOUD_TEXT_EGRESS` 未显式授权时不会发起外发请求；错误消息只保留配置名称，不包含 token 值。
- 当前边界是显式本地数据库内的单用户只读访问；没有多用户 ACL，文档和协议都不虚构权限模型。

## 5. 验证证据

运行环境（本次 Worker）：

| 项 | 值 |
|---|---|
| Runner | GitHub Hosted Runner, linux-x64 |
| Node | `v26.13.1`（官方 Linux runtime，与 Desktop 锁定版本一致）与 `v24.22.3` |
| SQLite | `3.54.1`（`node:sqlite`，FTS5） |
| sqlite-vec | `0.1.9` |
| pnpm | `9.12.0`（corepack） |
| Desktop 锁定 runtime | Node `26.13.1`（已下载官方 Linux runtime 执行测试） |

命令与结果：

```text
corepack pnpm --filter @ui-chat-mira/atlas typecheck
  -> exit 0

corepack pnpm --filter @ui-chat-mira/atlas test
  -> 48 tests, 48 pass, 0 fail
  -> 其中 test/mcp.test.ts: 5 tests, 5 pass

corepack pnpm --filter @ui-chat-mira/atlas smoke
  -> exit 0; fts5 loaded/matched, sqlite-vec loaded/nearest, reopen matched, integrity ok

corepack pnpm install --ignore-scripts --frozen-lockfile
  -> success; lockfile up to date, 7 workspace projects

corepack pnpm -r --workspace-concurrency=1 typecheck
  -> exit 0; 6 of 7 workspace projects (atlas/core/docs-site/desktop/server)

# 官方 Node v26.13.1（Linux x64，下载到 .test-artifact/node26）
NODE26=/path/to/node-v26.13.1-linux-x64/bin/node
$NODE26 ./node_modules/typescript/bin/tsc --noEmit -p packages/atlas/tsconfig.json
  -> exit 0
cd packages/atlas && $NODE26 --import ./test/setup.ts --test --test-concurrency=1 test/*.test.ts
  -> 48 tests, 48 pass, 0 fail（MCP 子进程也由 Node v26.13.1 启动）
$NODE26 src/cli.ts smoke --data-dir ../../.test-artifact/atlas
  -> ok; node v26.13.1; fts5/sqlite-vec reopen, integrity ok
```

`pnpm --filter @ui-chat-mira/atlas check` 脚本本身在本次环境返回 `sh: 1: pnpm: not found`，因为该脚本内部再次调用全局 `pnpm`；已分别执行等价的 typecheck、test、smoke。这是环境 PATH 问题，不是代码失败。

测试覆盖：

- `test/mcp.test.ts` / 独立 stdio 客户端：官方 `Client` + `StdioClientTransport`，真实 server 子进程，真实 SQLite/FTS5/sqlite-vec 索引；完成 initialize、tools/list、三工具调用；中英文/混合资料单/多/全局检索；来源与原始区间断言；查询向量第二次调用 `providerRequests=0`、`cacheHits=1`；`rerank=not_configured`、`generation.calls=0`、耗时可读。
- `test/mcp.test.ts` / 错误与边界：无效集合 scope、空 scope、`limit=0`、多余参数、未知工具、错误文档 ID、停用集合、停用文档、删除文档、旧 chunk、模型指纹不匹配、无 provider、无外发授权。
- `test/mcp.test.ts` / 共享与并发：两个 MCP server 子进程 + 测试管理写入进程共享同一数据库；并发检索；管理面编辑并重建索引后两个客户端都看到新版本；关闭后重开数据库和新 MCP server 仍可读。
- `test/mcp.test.ts` / 传输：原始 stdio 客户端读取的每一行 stdout 都是 JSON-RPC；启动缺数据库时 exit 1、stdout 为空、stderr 包含显式错误。
- `test/rectification.test.ts` / stale prefilter：45 篇编辑后未重建的旧版本 + 1 篇 live，在 stale 活动代上 lexical/vector rank 都为 1，证明旧分片不会占用 top-k。
- 既有 ATLAS-02 测试继续通过：真实 FTS5/sqlite-vec、索引代切换、失败/取消/恢复、停用/删除过滤、编辑后旧分片拒绝、跨进程并发与 smoke。

测试运行产物位于仓库根 `.test-artifact/atlas/`，未进入业务数据或版本控制。

## 6. 对照 #580 记录向量基准

ATLAS-01 / Issue #580 的真实记录向量基线（Mac Apple Silicon，Node 26.13.1，36 分片，13 条固定查询，BGE-M3 + FTS5 shared）：

| 配置 | Recall@5 | Recall@10 | nDCG@10 | P50 ms | P95 ms |
|---|---:|---:|---:|---:|---:|
| BGE-M3 / FTS5 hybrid | 1.0000 | 1.0000 | 0.9398 | 2.079 | 6.154 |
| BGE-M3 / FTS5 lexical | 1.0000 | 1.0000 | 0.9298 | 0.348 | 0.504 |
| BGE-M3 / FTS5 vector | 1.0000 | 1.0000 | 0.8732 | 1.462 | 5.535 |

对照结论与差异：

- ATLAS-03 复用了同一 RRF `k=60`、`max(limit*5, 40)` 候选上限、FTS5 + sqlite-vec 共享布局和 CJK bigram 基线；MCP 测试证明这些机制在新存储实现和 stdio 服务上仍成立。
- 本次 MCP 测试使用 4 篇 ATLAS-02 fixture 文档和确定性哈希向量，**没有重跑 #580 的 12 篇/36 分片记录向量**，因此不把 Recall/nDCG 或耗时与上表作数值等价比；上表只作为历史质量基线保留。
- 真实模型质量、真实语料规模、跨平台和 live Cloudflare/OpenAI-compatible MCP 链路仍归 ATLAS-05；合成向量只证明协议、索引、缓存、排序和错误语义。
- 对照的精确版本：ATLAS-01 最终代码提交 `b6b3f70d976d1829da44dd9b24455c6690001daa`，合并基线 `251c0730e6a10dad9b179b129d90e487d6a88365`。本卡基线 `e9c7891b76b6361b77549b155a1124e350ec4c0f`。

## 7. 已知缺口与风险

- 已在官方 Node `26.13.1` Linux x64 上运行完整 Atlas typecheck、48 项测试和 smoke，MCP 子进程也由 Node 26.13.1 启动；macOS/Windows 原生运行与打包仍未验证。
- 未执行真实 Cloudflare/OpenAI-compatible live 检索；未读取或迁移旧知识库；没有真实业务凭证。
- 未实现 Rerank provider；当前只有 `not_configured`，不报成功。
- 未验证 macOS/Windows、生产规模、账单、限流和打包成本。
- MCP 是只读单用户服务；没有多用户 ACL、远程传输或写入工具。
- 依赖锁文件由 `corepack pnpm install --no-frozen-lockfile` 生成；除新增 `packages/atlas` 的 SDK importer 外，pnpm 还刷新了既有 server 传递依赖的补丁版本元数据。没有修改其他 workspace 的 `package.json` 或源码。


## 8. 技术负责人收尾整改（候选待验收）

原始 Worker head 4a8c4ee9b7ff59abae80afb45331d093f374bc38，tree c438ea42817e09241b88bffdd85c3a34116f7312。Mac Node 26.13.1 实际独立冻结安装及 Atlas check 48/48；候选真实 stdio 复现：先读取 v1 的前 5 字符，管理进程编辑为 v2 后执行原 continuation，错误地返回 v2 后续文本。另核实 lockfile 更改了非 Atlas 的旧 Pi、LangChain 与 cross-spawn 依赖。

整改：
- AtlasReader.read 新增 documentVersion；MCP Pi Schema 新增 document_version，所有生成的 continuation 绑定来源版本，非零 start_offset 必须带版本。校验在读取事务内、通过 active document 权限后进行；版本变化返回 SOURCE_CHANGED（expectedVersion/currentVersion），不返回文本。删除/停用仍为 NOT_FOUND。读取截断 chunk 的 continuation 是完整同版本 chunk 的替换预览而非拼接，文档续读才按 nextOffset 追加；offset 为 JS UTF-16 code units。atlas-mcp/v1 尚未发布，保留 v1，正式合同以 README 与 schema 为准。
- 用独立临时 workspace（.test-artifact）让 pnpm 生成仅 MCP SDK 的依赖闭包，再用 pnpm 自带分支 lockfile 合并和 prefer-frozen-lockfile 与 dev 合并。没有手工编辑 lockfile。相比 dev 仅新增 Atlas SDK 1.29.0 importer 和既有 @cfworker/json-schema 4.1.1 snapshot 的 optional 标记；逐项深比较其他 importer、所有 package 版本、其余 snapshot、settings 一致；旧 Pi、LangChain、cross-spawn 绑定保持。
- Mac Apple Silicon / Node 26.13.1 / pnpm 9.12.0 / SQLite 3.54.1，冻结依赖安装、Atlas check（typecheck、49/49、FTS5/sqlite-vec reopen、integrity ok）全部通过。新增真实 stdio 客户端回归：同版本续读、无版本偏移拒绝、截断 chunk 补全、编辑后版本冲突、删除后不可读；既有 48 项保留。无生成模型或真实云模型调用。原始 Worker 验证/交付通过，trusted_reporter 失败，CodeRabbit 跳过；本轮独立验证不能替代后续全仓 CI。实际 Windows / 真实云端模型 / 生产规模 / 打包产品联合验收仍归 ATLAS-05。未修改 Desktop/Server/Agent/旧 RAG、未重新派工。
