# @ui-chat-mira/atlas

Atlas 知屿的数据底座候选实现（ATLAS-02）。它在 `mira-desktop` workspace 内独立运行，拥有自己的入口、配置、数据库和测试；不导入 `desktop`、`server`、`core` 或 Agent/Harness，不依赖旧知识库或实验 POC 运行时。生产 schema 校验复用 Pi Schema，Embedding 复用 AI SDK；索引执行仅由独立 Pi Durable 1.8.0 Harness 原生 Task 承担，不共享 Mira Agent 的 Harness。

- 工作项：Issue #592 `[DSK-034] 知屿 ATLAS-02 — 独立工程与数据底座`
- 交付基线：`3ef55ed04aba95688124170ba5fe790358c682f7`（`dev`）
- 状态：candidate implementation，未包含 ATLAS-03/04/05 的检索服务、MCP 发布或 UI。

## 1. 边界

本包只负责：

- 版本化、事务化的 SQLite schema、数据库身份和迁移拒绝策略；
- Collection / Document 原始资产管理；
- FTS5（CJK bigram）+ sqlite-vec 共享索引代（generation）；
- 原生 Durable 持久索引任务、失败/取消/重试/重启恢复；
- 只读消费接口与管理写入接口；
- 显式 Embedding Provider 配置与响应校验。

不负责：MCP tools、Agent 接入、Rerank、生成模型、Desktop 管理 UI、生产打包、旧知识库迁移、云端知识库。POC `experiments/atlas-poc/` 保留为历史实验基线，本包不导入它。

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

## 3. 数据库合同

数据库使用 `node:sqlite`（WAL、`busy_timeout=5000`、`foreign_keys=ON`）并加载 `sqlite-vec`。`PRAGMA application_id` 固定为 `0x41544c53`（`ATLS`），`PRAGMA user_version` 是 schema 版本。当前 schema 版本为 `2`。

| 表 | 作用 |
|---|---|
| `meta` | `database_id`、`corpus_version`、`active_generation` 等数据库级指针 |
| `schema_migrations` | 已应用的版本化迁移 |
| `collections` | 集合元数据、标签、`active/disabled` 状态 |
| `documents` | 当前原始 UTF-8 内容、规范化文本、来源、媒体类型、内容版本、`active/disabled/deleted` 状态 |
| `document_versions` | 每次内容变更的原始版本快照 |
| `index_generations` | 完整索引代元数据：provider/model/维度/fingerprint/切片策略/文档版本映射 |
| `chunks` | 某一代的派生分片与原始字符区间（generation 外键级联删除） |
| `embedding_cache` | 以 `(fingerprint, sha256(text))` 寻址的向量缓存 |
| index_requests | 业务投递意图、attempt、native task ID、发布/拒绝回执 |
| atlas_pi_* | Pi Durable 原生 SQLite storage，任务、checkpoint、终态及 admission 文档 |

每个 generation 还拥有两张物理虚拟表：`fts_g_<hash>`（FTS5）与 `vec_g_<hash>`（sqlite-vec，共享布局 + collection partition key）。切换成功后旧代的虚拟表与 `chunks` 行被删除，因此同一数据库同一时刻只有一个可访问的完整代。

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
- 禁用/删除立即影响可访问性：FTS 与向量候选在 LIMIT/KNN 前过滤文档及集合状态和当前版本，结果仍再次校验。集合重新启用与文档重新激活触发索引请求。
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

- `AtlasManager` 是唯一管理写入面：collection/document 变更、任务 request/run/retry/inspect、状态统计。
- `AtlasReader` 是 ATLAS-03 可直接复用的只读消费面：`listCollections`、`search`、`read`、`stats`。它使用同一数据库和活动索引代，不修改原始资产；查询向量缓存可产生内部写入。list/read 不要求 Embedding 模型，只有 search 要求模型。
- 检索为 ATLAS-01 已验证基线：FTS5 + sqlite-vec 共享索引、collection prefilter、RRF（k=60）；`rerank` 明确为 `not_configured`，生成调用为 0。
- 检索结果包含原始字符区间；阅读时再次校验区间与原始内容完全一致，否则 `DATA_INTEGRITY`。

## 6. Provider 与安全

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

## 7. 已知限制与未验证项

- 中文词法仍为显式 CJK bigram；单字查询、词典分词、专有名词召回弱于 ICU/词典方案。
- 一个数据库同一时刻只服务一个活动 provider fingerprint；模型切换需要完整重建并原子切换。
- 没有多用户 ACL；访问边界是本地数据库内的 collection/document 状态。
- 原生任务由显式 index run 驱动，无守护进程；远程响应返回但缓存未提交时崩溃可能重复实际模型调用，发布回执存在时不会重复发布。
- 第一轮 Linux 验证见技术报告；第三轮在 Mac Apple Silicon、Node 26.13.1、SQLite 3.54.1 上完成 42 项测试、跨进程恢复、v1 迁移和原生扩展 smoke。Windows 与打包产物尚未复验。
- 未执行真实 Cloudflare/OpenAI-compatible live 调用；未验证生产规模、账单、限流、Windows 原生扩展加载和打包成本。
- 正式 MCP search/read/list、检索服务全量交付、Rerank、管理 UI 属于 ATLAS-03/04/05。

## 8. 验证

最近一次候选验证（详见 `docs/atlas/ATLAS-02-data-foundation.md`）：

```text
pnpm --filter @ui-chat-mira/atlas check -> typecheck, 42 tests / 42 pass, FTS5/sqlite-vec reopen / integrity ok
```

测试运行产物位于仓库根 `.test-artifact/atlas/`，不进入业务数据或版本控制。

### 第二轮限制

- OpenAI-compatible 使用 AI SDK 7.0.16 / adapter 3.0.5，串行分批最多 32；Cloudflare 原生端点串行分批最多 10。无隐式重试，保留严格响应索引、维度及取消校验。
- 历史探针 test/support/pi-native-task-probe.mjs 保留为选型证据；正式执行路径 src/native-index.ts 已替代旧调度器。Pi Durable、Chord、Pi Schema 1.8.0 与 dev 对齐，Pi AI 使用 pi-ai-durable 1.8.0 alias。
- 首轮候选数据库若缺少 index_target，须显式 requestIndex；已验证 e61a44a9 v1 候选库迁移，不迁移旧 Mira 知识库。
