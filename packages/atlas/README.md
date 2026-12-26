# @ui-chat-mira/atlas

Atlas 知屿的数据底座与只读 MCP 实现（ATLAS-02 / ATLAS-03，并由宿主侧 ATLAS-04B 装配）。它在 `mira-desktop` workspace 内独立运行，拥有自己的入口、配置、数据库和测试；不导入 `desktop`、`server`、`core` 或 Agent/Harness，不依赖旧知识库或实验 POC 运行时。生产 schema 校验复用 Pi Schema，Embedding 复用 AI SDK，MCP 传输复用官方 `@modelcontextprotocol/sdk`；索引执行仅由独立 Pi Durable 1.8.0 Harness 原生 Task 承担，不共享 Mira Agent 的 Harness。当前产品事实见 [docs/ATLAS_CURRENT_TRUTH.md](../../docs/ATLAS_CURRENT_TRUTH.md)。

- 工作项：Issue #592 `[DSK-034] 知屿 ATLAS-02 — 独立工程与数据底座`；Issue #596 `[DSK-035] 知屿 ATLAS-03 — 正式混合检索与独立 MCP 服务`
- 交付基线：`e9c7891b76b6361b77549b155a1124e350ec4c0f`（`dev`）
- 状态：current implementation；包内提供独立 stdio 只读 MCP、数据底座与管理接口；宿主侧已接入 `/atlas` 工作台、加密模型设置与内置 MCP。产品打包、真实云端规模与 Windows 验收仍未完成，见 [docs/ATLAS_CURRENT_TRUTH.md](../../docs/ATLAS_CURRENT_TRUTH.md)。

## 1. 边界

本包只负责：

- 版本化、事务化的 SQLite schema、数据库身份和迁移拒绝策略；
- Collection / Document 原始资产管理；
- FTS5（CJK bigram）+ sqlite-vec 共享索引代（generation）；
- 原生 Durable 持久索引任务、失败/取消/重试/重启恢复；
- 只读消费接口与管理写入接口；
- 独立 stdio MCP 服务：`atlas_list` / `atlas_search` / `atlas_read`；
- 显式 Embedding Provider 配置与响应校验。

不负责：MCP 写入/管理工具、Agent 工具装配（由宿主 `server/src/atlas/builtin.ts` 与 Harness 负责）、Rerank 实现、生成模型、Desktop 管理 UI（由 `desktop/src/features/Atlas` 提供）、生产打包、旧知识库迁移、云端知识库。POC `experiments/atlas-poc/` 保留为历史实验基线，本包不导入它。

## 2. 快速开始

要求 Node 与 Desktop 锁定的 runtime 对齐：`>=26.13.1`（`scripts/node-runtime.lock.json`）。本包直接以 Node 的 TypeScript 类型擦除运行 `.ts` 入口。

```bash
# 在仓库根目录
corepack pnpm install --filter @ui-chat-mira/atlas --ignore-scripts
corepack pnpm --filter @ui-chat-mira/atlas typecheck
corepack pnpm --filter @ui-chat-mira/atlas test
corepack pnpm --filter @ui-chat-mira/atlas smoke
```

独立 CLI（所有数据路径必须显式给出）：

```bash
node packages/atlas/src/cli.ts init --db /path/to/atlas.sqlite
node packages/atlas/src/cli.ts collections create --db /path/to/atlas.sqlite --id notes --name Notes
node packages/atlas/src/cli.ts documents import --db /path/to/atlas.sqlite \
  --collection notes --file ./note.md --id note-1 --title "Note"
node packages/atlas/src/cli.ts index request --db /path/to/atlas.sqlite
node packages/atlas/src/cli.ts index run --db /path/to/atlas.sqlite
node packages/atlas/src/cli.ts stats --db /path/to/atlas.sqlite
node packages/atlas/src/cli.ts smoke --db /path/to/.test-artifact/atlas-smoke.sqlite
```

`--db` / `ATLAS_DB_PATH` 优先；否则可用 `--data-dir` / `ATLAS_DATA_DIR` 指向包含 `atlas.sqlite` 的目录。没有隐式默认路径，避免两个进程误用不同数据库。

独立 MCP 服务（stdio；stdout 仅 MCP JSON-RPC，诊断写 stderr）：

```bash
node packages/atlas/src/mcp-bin.ts --db /path/to/atlas.sqlite
# 或
corepack pnpm --filter @ui-chat-mira/atlas mcp -- --db /path/to/atlas.sqlite
```

`atlas_list` / `atlas_read` 不需要模型；`atlas_search` 需要显式 Embedding provider 配置。工具契约、调用示例和错误边界见第 6 节。

## 3. 数据库合同

数据库使用 `node:sqlite`（WAL、`busy_timeout=5000`、`foreign_keys=ON`）并加载 `sqlite-vec`。`PRAGMA application_id` 固定为 `0x41544c53`（`ATLS`），`PRAGMA user_version` 是 schema 版本。当前 schema 版本为 `5`。

| 表 | 作用 |
|---|---|
| `meta` | `database_id`、`corpus_version`、`active_generation`、`retrieval_policy` 等数据库级指针 |
| `schema_migrations` | 已应用的版本化迁移 |
| `collections` | 集合元数据、标签、`active/disabled` 状态 |
| `documents` | 当前原始 UTF-8 内容、规范化文本、来源、媒体类型、内容版本、`active/disabled/deleted` 状态 |
| `document_versions` | 每次内容变更的原始版本快照 |
| `index_generations` | 完整索引代元数据：provider/model/维度/fingerprint/切片策略/文档版本映射 |
| `indexed_sources` | 各集合正在提供检索的文档版本与发布代号 |
| `chunks` | 活动集合的派生片段、来源代号与原始字符区间 |
| `index_fts_rows` | 按集合定位全文索引行 |
| `index_builds`、`index_stage` | 在途请求的批次游标、累计用量和暂存片段 |
| `embedding_cache` | 以 `(fingerprint, sha256(text))` 寻址的向量缓存 |
| index_requests | 业务投递意图、attempt、native task ID、发布/拒绝回执 |
| atlas_pi_* | Pi Durable 原生 SQLite storage，任务、checkpoint、终态及 admission 文档 |

一次发布更新 `active_generation`。同一模型空间内，集合复用 `index_storage` 指向的全局 FTS5 和按集合分区的 sqlite-vec 表。普通变更只替换受影响集合，显式重建或切换模型时整套替换。详见[集合索引与恢复](../../docs/atlas/DSK-048-collection-index.md)。

### 迁移与身份

- 打开数据库时在 `BEGIN IMMEDIATE` 中按版本应用迁移；迁移失败整体回滚。
- `user_version` 高于本包支持版本 → `UNSUPPORTED_SCHEMA_VERSION`。
- 无版本号但已有业务表的数据库、或 `application_id` 不是 Atlas → 拒绝，不尝试“兼容接管”。
- `database_id` 首次创建后保持稳定；重开不改变。

## 4. 资产与索引生命周期

### Collection / Document

- Collection 支持 create / update / disable / enable / delete。删除时若仍有非删除文档则 `CONFLICT`；仅剩 tombstone 时连同 tombstone 一起移除。
- Document 只支持 Markdown / TXT。导入保存原始 UTF-8 `content`、规范化文本、来源路径、媒体类型和 `content_version`。
- 内容变化 → 版本 +1，写入 `document_versions` 并入队索引任务；仅标题/来源变化不重建索引。相同内容重复导入不增加版本。
- 禁用/删除立即影响可访问性：FTS join 与向量候选子查询在 LIMIT/KNN 前按集合/文档状态和当前版本过滤，失效/旧版本分片不会占用 top-k 名额；结果返回前仍再次校验。集合重新启用与文档重新激活触发索引请求。
- 删除会清空原始内容并保留 tombstone；下一个完整代会移除其分片。索引失败不会删除原始资产。

### 索引代与唯一执行路径

1. 资产修改和索引请求在同一业务事务内提交。管理读写不启动 Harness。
2. 显式 index run 打开独立 Pi Durable Harness。数据库真实路径派生的 driver-lock.sqlite 是 OS SQLite 互斥文件，只限制单一 scheduler，不含任务状态、不设租约；进程退出自动释放，不可在运行期间删除。
3. 原生 defineDocFamily 按 request ID + attempt 寻址，与 tx.createTask 同一原生提交写入映射。崩溃重放复用 native Task ID。
4. 原生 defineTask 执行切片、Embedding 与发布；Chord context / AbortSignal 传递取消，Embedding 在业务写事务外执行，不调用生成模型。
5. 发布事务复核 native task ID、attempt、当前目标、源版本和访问状态，原子写新代、切换活动代及保存发布回执。
6. Durable 提交终态。发布后、终态前崩溃，读取已有回执，不重复发布或调用 Embedding。

资产事务与 Durable commit 并非一个事务；通过持久投递意图、原生幂等 admission、业务发布回执衔接崩溃窗口。

### 状态、取消与恢复

- index_requests.status 是业务回执状态：queued、dispatched（待投递或已投递，非 running）、succeeded、failed。实际任务状态与终态由 Durable 独占。
- index status / manager.inspectJobs() 通过公开 native storage API 读取真实 Task 状态、终态、取消标记及重启次数，不启动 Harness。Durable 1.8.0 storage 初始化有幂等元数据写入，因此它是管理观察接口，不是 Reader 只读接口。未链接任务显示 nativeTask=null。
- 单一 scheduler 互斥；第二个 index run 返回 CONFLICT；资产读写仍可并行。切换目标废止旧未完成请求，旧执行退出后驱动新目标。
- index run 恢复未终止 Task；index retry --job <id> 为失败请求创建新 attempt / Task。旧租约、过期回收、owner/lease 参数和 index recover 已退役。
- Ctrl-C / API AbortSignal 原生取消并在发布前 fencing；已发布有效代不因迟到取消回滚，业务与 native outcome 分别呈现。
- Durable 1.8.0 waitForTask 重开偶发提前返回 pending，使用原生 waitForIdle/getTask 有界复核真实 terminal，不伪造成功、不另建调度器。
- v1→v2 保留原始资产、旧活动代、历史回执。旧 running 明确标记 INTERRUPTED；匹配持久目标的 queued 保留。未建立目标的旧请求须显式 requestIndex；升级前必须停止 v1 执行进程，升级后不能再用 v1 运行库。

模型指纹不匹配时索引 driver 与检索均明确报错，不混用向量。

## 5. API

```ts
import { openAtlas } from './src/index.ts';

const atlas = openAtlas({ dbPath: '/data/atlas.sqlite' }); // provider 由显式 env 或注入

atlas.manager.createCollection({ id: 'notes', name: 'Notes' });
atlas.manager.importDocument({
  id: 'note-1',
  collectionId: 'notes',
  title: 'Note',
  sourcePath: '/docs/note.md',
  mediaType: 'text/markdown',
  content: '# Hello\n\n原始内容。',
});

await atlas.manager.runNextJob();
const jobs = await atlas.manager.inspectJobs();

const found = await atlas.reader!.search({ query: '原始内容', limit: 5 });
const read = atlas.reader!.read({ documentId: 'note-1', maxChars: 4000 });
atlas.close();
```

- `AtlasManager` 是唯一管理写入面：collection/document 变更、游标分页轻量摘要列表（默认 50、上限 200、稳定 `(updatedAt DESC, id DESC)` 排序、键集游标绑定筛选）、任务 request/run/retry/inspect、状态统计。
- `AtlasReader` 是只读消费面：`listCollections`、`search`、`read`、`stats`。它使用同一数据库和活动索引代，不修改原始资产；查询向量缓存可产生内部写入。list/read 不要求 Embedding 模型；search 是否需要模型由当前检索模式决定。
- 检索策略全局持久化在共享数据库的 `meta.retrieval_policy`，管理 HTTP 搜索与独立 MCP 读取同一份配置，修改立即跨进程生效，不重建索引、不改模型指纹或语料版本。支持 `hybrid`、`lexical`（纯全文）和 `vector`（纯向量）；混合模式对两路候选做加权 RRF，默认等权 50/50、`k=60`、每路候选 40、默认返回 5。纯全文不请求查询向量且不需要模型；纯向量跳过全文召回。缺少必要依赖（模型授权或活动索引）时明确失败，不静默切换模式。
- 检索结果包含原始字符区间；阅读时再次校验区间与原始内容完全一致，否则 `DATA_INTEGRITY`。`read` 支持 `startOffset` 和 `nextOffset`，用于按字符预算续读长文档。非零 startOffset 必须提供 documentVersion，在同一读取事务内校验当前版本。详见 [DSK-049 检索策略](../../docs/atlas/DSK-049-retrieval-policy.md)。
- 检索 `meta` 保留生效参数：`mode`、`limit`/`limitSource`、`fusion.{rrfK,candidateLimit,weights}`、完整 `policy`、`index`、embedding/timing 统计。`rerank` 明确为 `not_configured`，生成调用为 0。
- MCP 服务只包装 `AtlasReader`，不暴露 `AtlasManager`，因此无法通过协议创建、修改或删除知识。

### 检索策略与优先级

策略字段严格校验：`mode` 为 `hybrid|lexical|vector`；`lexicalWeight`/`vectorWeight` 为 1–99 的整数且合计 100（纯模式保留混合权重，切换回混合时恢复；生效权重固定为 100/0 或 0/100）；`rrfK` 1–1000；`candidateLimit` 1–200 且不小于 `defaultLimit`；`defaultLimit` 1–20。未知字段、非整数、越界和不一致权重返回 `INVALID_ARGUMENT`；持久化值被篡改时返回 `DATA_INTEGRITY`，不静默回退默认值。恢复默认返回等权混合、`k=60`、候选 40、默认返回 5。

- 优先级：调用方显式 `limit` 覆盖策略 `defaultLimit`；省略时使用策略默认。出厂配置沿用 `max(40, 5 × limit)`，自定义配置每路取 `max(policy.candidateLimit, effective limit)`，上限 200。管理搜索与 MCP 均遵循同一规则，MCP `limit` 省略时使用当前持久化默认值。
- 集合规则：本项只有全局策略，不支持按集合覆盖；任何单集合或多集合范围使用同一份策略。跨集合候选在同一个全局 RRF 中排序，分数相同时按 `chunkId` 升序确定次序。
- 模式依赖：`lexical` 只需要活动索引代，不请求查询向量、不要求模型，跳过向量召回；`vector` 要求已授权 provider 与匹配指纹的活动代，跳过全文查询；`hybrid` 要求 provider 与匹配指纹，同时查两路；某一路无命中时另一路结果照常返回但 `mode` 不变。缺少 provider 或索引就绪失败时返回原有错误码（`EMBEDDING_NOT_CONFIGURED`、`INDEX_FINGERPRINT_MISMATCH`、`INDEX_NOT_READY` 等），不切换到纯全文或其它模式。
- MCP 准入：纯全文可在没有 provider / 外发授权配置时执行；`vector`/`hybrid` 仍返回原 provider 准入错误，不绕过授权检查。
- 重建边界：更新/恢复策略只写 `meta.retrieval_policy`，不修改索引目标、活动代、语料版本或任务队列，也不触发重建。

## 6. 独立 MCP 服务（ATLAS-03）

入口：`src/mcp-bin.ts`（bin `atlas-mcp`）。服务只读，复用官方 `@modelcontextprotocol/sdk@1.29.0` 的 `Server` + `StdioServerTransport`，工具输入 schema 直接使用 Pi Schema 1.8.0 生成的 JSON Schema，并用同一 schema 的 `compile().validate()` 做服务端校验；不维护第二套 Zod 工具 schema，也不另造协议。

### 启动与传输

```bash
# 显式数据库路径；也可 --data-dir <dir> / ATLAS_DB_PATH / ATLAS_DATA_DIR
node packages/atlas/src/mcp-bin.ts --db /path/to/atlas.sqlite
```

- 没有隐式数据库默认路径；启动前必须能解析出唯一数据库。
- stdout 只写 MCP JSON-RPC；启动、就绪和错误诊断只写 stderr。
- 管理进程与 MCP 进程使用同一个 SQLite 文件和活动索引代；MCP 不启动索引 scheduler。
- `atlas_list` / `atlas_read` 不要求模型。没有 provider 时服务仍启动：纯全文策略下 `atlas_search` 可执行；`hybrid`/`vector` 返回 `EMBEDDING_NOT_CONFIGURED`。
- provider 配置存在但无效（缺凭证、缺外发授权、非法 URL）时同样只降级 search；纯全文模式不依赖该配置，可继续执行；`hybrid`/`vector` 在调用时明确返回原始配置错误，不替换模型、不静默切换模式。
- 凭证只从进程环境或调用方注入，不写日志、数据库或工具返回。云端文本外发仍要求 `ATLAS_ALLOW_CLOUD_TEXT_EGRESS=1`。

### 工具契约 `atlas-mcp/v1`

| 工具 | 参数 | 返回 |
|---|---|---|
| `atlas_list` | 无（closed object） | active 集合、描述、标签、状态、`documentCount` |
| `atlas_search` | `query`、可选 `scope`、可选 `limit`（默认取共享检索策略的 `defaultLimit`） | 全局/多集合/单集合统一融合结果、来源、版本、区间、生效参数、排序与耗时 |
| `atlas_read` | `document_id`、可选 `document_version`/`chunk_id`/`start_offset`/`max_chars` | 原始内容或当前版本分片、字符区间、截断与续读位置 |

`scope`：

```json
{ "type": "global" }
{ "type": "collections", "ids": ["zh-ops", "en-api"] }
```

- 省略 `scope` 等同全局；全局只搜索 active 集合。
- 显式集合不存在或已停用 → `SCOPE_NOT_ACCESSIBLE`，不会扩大为全局。
- 单集合就是 `ids` 只有一个元素。

边界与预算：

- 每次 search 默认 5 条、最多 20 条；每条片段最多 600 字符。
- `atlas_read` 默认 4000 字符、最多 12000 字符。
- 文档阅读被截断时返回 `range`、`nextOffset` 和 `continuation`；用完整的 `continuation.arguments`（含 `document_version` 与 `start_offset`）继续读取下一段。非零偏移必须绑定版本；内容已改变时返回 `SOURCE_CHANGED`，重新检索/阅读，不返回不同版本片段。`start_offset` 是原始文档的绝对 UTF-16 code unit 位置，不能与 `chunk_id` 同时使用。
- search 结果或 chunk 阅读若被截断，也带版本绑定的 `continuation`（重新读取完整的同版本 chunk，替换原截断预览而不是拼接）；当前片段上限 600 大于默认切片长度，因此正常情况下不会触发。
- search 结果中的 `startOffset` / `endOffset` 始终指向原始文档内容；`documentVersion` 是当前可读版本。
- 分片来自旧文档版本、文档被停用/删除、集合被停用或模型指纹不匹配时，不会作为有效结果返回。

排序与状态（`meta`）：

- `mode` 为当前生效模式；`policy` 是完整持久化策略；`limitSource` 标明 `caller` 或 `setting`。
- `fusion: { method: "rrf", rrfK, candidateLimit, weights: { lexical, vector } }` 报告实际生效的加权 RRF 参数；跨集合统一融合排序。默认等权 50/50、`k=60` 与旧版等权 RRF 排序一致。
- 查询文本只在 `hybrid`/`vector` 模式生成一次查询向量；同一 fingerprint 下按内容哈希复用，`meta.embedding` 报告 `required`、provider 信息和实际 `providerRequests`、`textsSent`、`cacheHits`。纯全文模式 `required: false` 且请求数为 0，provider 可为 `null`。
- `meta.index.stale` 表示当前活动代与原始资产版本不一致；失效/旧版本分片在 FTS/向量候选阶段已被过滤，不会返回或挤占 top-k。
- `meta.rerank` 当前固定为 `{ configured: false, status: "not_configured" }`；没有可验证 rerank provider 时不冒充重排。
- `meta.generation.calls` 固定为 0；`meta.timings` 报告 embedding、lexical、vector、total 毫秒。

成功结果：

```json
{
  "contractVersion": "atlas-mcp/v1",
  "tool": "atlas_search",
  "ok": true,
  "results": [],
  "meta": {}
}
```

错误结果统一为 `isError: true` 和同一 JSON 结构；`details` 只包含有界诊断，不包含凭证：

```json
{
  "contractVersion": "atlas-mcp/v1",
  "tool": "atlas_search",
  "ok": false,
  "error": {
    "code": "SCOPE_NOT_ACCESSIBLE",
    "message": "requested scope contains unavailable collections; scope is not widened",
    "details": { "unavailable": [{ "id": "missing", "reason": "not_found" }] }
  }
}
```

错误码沿用 `AtlasError`：`INVALID_ARGUMENT`、`NOT_FOUND`、`SCOPE_NOT_ACCESSIBLE`、`EMBEDDING_NOT_CONFIGURED`、`EMBEDDING_FAILED`、`INDEX_NOT_READY`、`INDEX_FINGERPRINT_MISMATCH`、`DATA_INTEGRITY` 等。

### 客户端接入示例

```json
{
  "mcpServers": {
    "atlas": {
      "command": "node",
      "args": ["/absolute/path/to/mira-desktop/packages/atlas/src/mcp-bin.ts", "--db", "/absolute/path/to/atlas.sqlite"],
      "env": {
        "ATLAS_EMBED_PROVIDER": "cloudflare",
        "ATLAS_ALLOW_CLOUD_TEXT_EGRESS": "1",
        "ATLAS_CF_ACCOUNT_ID": "<account>",
        "ATLAS_CF_API_TOKEN": "<token>",
        "ATLAS_CF_EMBED_MODEL": "@cf/baai/bge-m3",
        "ATLAS_CF_EMBED_DIM": "1024"
      }
    }
  }
}
```

调用示例（MCP `tools/call` 参数）：

```json
{ "name": "atlas_list", "arguments": {} }
{ "name": "atlas_search", "arguments": { "query": "备份保留多少天", "limit": 5 } }
{ "name": "atlas_search", "arguments": { "query": "rate limit 429", "scope": { "type": "collections", "ids": ["en-api"] } } }
{ "name": "atlas_read", "arguments": { "document_id": "zh-backup", "chunk_id": "zh-backup#v1#c0", "max_chars": 4000 } }
```

安全边界：这是**本地单用户**只读服务，没有多用户 ACL，也不虚构权限模型；可访问范围就是显式数据库中的 active collection/document。若需要多用户隔离、远程暴露或写入工具，属于后续独立设计，不在本包当前合同内。

## 7. Provider 与安全

生产代码没有假模型默认值、mock provider 或静默降级。自动测试的确定性哈希模型只存在于 `test/support/`。

```bash
export ATLAS_EMBED_PROVIDER=cloudflare            # 或 openai-compatible
export ATLAS_ALLOW_CLOUD_TEXT_EGRESS=1            # 明确的云端文本外发授权
export ATLAS_CF_ACCOUNT_ID=...
export ATLAS_CF_API_TOKEN=...
export ATLAS_CF_EMBED_MODEL=@cf/baai/bge-m3
export ATLAS_CF_EMBED_DIM=1024
# 或
export ATLAS_OPENAI_BASE_URL=https://.../v1
export ATLAS_OPENAI_API_KEY=...
export ATLAS_OPENAI_EMBED_MODEL=...
export ATLAS_OPENAI_EMBED_DIM=...
```

- 需要 Embedding 时，缺少 provider / 缺少 egress 授权 / 未知 provider / 非法 URL → `EMBEDDING_NOT_CONFIGURED`，不发起请求。
- 响应必须成功、数量匹配、维度匹配、数值有限且非全零；否则 `EMBEDDING_FAILED`。
- 错误响应体不进入错误信息；消息中的 `Bearer`/`sk-*`/key-token-secret 片段在持久化前脱敏。
- 凭证只从进程环境或调用方注入，不写数据库、不写日志、不进入指纹明文（OpenAI-compatible 仅记录 endpoint 的 SHA-256 身份）。
- 自动化测试不调用真实模型；确定性向量只证明协议、索引、缓存和并发语义，不代表真实语义质量。真实 live 调用需要维护者明确提供授权配置后另补验证。

## 8. 已知限制与未验证项

- 中文词法仍为显式 CJK bigram；单字查询、词典分词、专有名词召回弱于 ICU/词典方案。
- 一个数据库同一时刻只服务一个活动 provider fingerprint；模型切换需要完整重建并原子切换。
- 没有多用户 ACL；访问边界是本地数据库内的 collection/document 状态。
- 独立 CLI/MCP 不启动守护进程，索引任务需显式驱动；Mira 宿主则在启动、资产变更与显式恢复时唤醒同一 `AtlasHost` driver，应用退出后不承诺后台常驻，下一次启动恢复可恢复任务。远程响应返回但缓存未提交时崩溃可能重复实际模型调用，发布回执存在时不会重复发布。
- 第一轮 Linux 验证见技术报告；第三轮在 Mac Apple Silicon、Node 26.13.1、SQLite 3.54.1 上完成 42 项测试、跨进程恢复、v1 迁移和原生扩展 smoke。Windows 与打包产物尚未复验。
- 未执行真实 Cloudflare/OpenAI-compatible live 调用；未验证生产规模、账单、限流、Windows 原生扩展加载和打包成本。
- MCP 自动化证据在 Linux 上使用官方 Node 26.13.1（与 Desktop 锁定 runtime 对齐）和 Node 24.22.3 均通过；Mac Node 26.13.1 已复验独立 stdio 协议；真实模型、Windows 实机与产品包联合验收仍归 ATLAS-05。Rerank 未实现，当前只有 `not_configured` 状态。
- `/atlas` 管理 UI 已由宿主与桌面提供；独立检索测试面板、产品打包与真实规模验收仍未完成，见 [docs/ATLAS_CURRENT_TRUTH.md](../../docs/ATLAS_CURRENT_TRUTH.md)。

## 9. 验证

> 以下保留历史验证记录；2026-12-21 文档审计在 Node 26.13.1 复跑 `pnpm --filter @ui-chat-mira/atlas test`，结果为 **74 tests / 74 pass**。历史数字不代表当前测试总数。

最近一次维护者整改验证（详见 `docs/atlas/ATLAS-03-mcp-service.md`）：

```text
pnpm --filter @ui-chat-mira/atlas typecheck -> exit 0
pnpm --filter @ui-chat-mira/atlas test -> 49 tests / 49 pass
pnpm --filter @ui-chat-mira/atlas smoke -> FTS5/sqlite-vec reopen / integrity ok
```

DSK-049 检索策略变更新增测试后，本地 Atlas 范围验证为 typecheck 通过、73 tests / 73 pass 与 smoke 通过；基准脚本与限制见 `docs/atlas/DSK-049-retrieval-policy.md`。

其中 6 项为真实 stdio 子进程 + 官方 MCP 客户端 + 真实 SQLite 索引的 MCP 协议/边界测试；确定性哈希向量只证明协议与行为，不代表真实语义质量。Worker 初始候选在 Linux Node v26.13.1 与 v24.22.3 报告 48/48；维护者在 Mac Node v26.13.1 原始候选独立复验 48/48，整改后 49/49。完整证据见 `docs/atlas/ATLAS-03-mcp-service.md`。

测试运行产物位于仓库根 `.test-artifact/atlas/`，不进入业务数据或版本控制。

### 第二轮限制

- OpenAI-compatible 使用 AI SDK 7.0.16 / adapter 3.0.5，串行分批最多 32；Cloudflare 原生端点串行分批最多 10。无隐式重试，保留严格响应索引、维度及取消校验。
- 历史探针 test/support/pi-native-task-probe.mjs 保留为选型证据；正式执行路径 src/native-index.ts 已替代旧调度器。Pi Durable、Chord、Pi Schema 1.8.0 与 dev 对齐，Pi AI 使用 pi-ai-durable 1.8.0 alias。
- 首轮候选数据库若缺少 index_target，须显式 requestIndex；已验证 e61a44a9 v1 候选库迁移，不迁移旧 Mira 知识库。
