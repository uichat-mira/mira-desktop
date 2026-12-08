# @ui-chat-mira/atlas

Atlas 知屿的数据底座候选实现（ATLAS-02）。它在 `mira-desktop` workspace 内独立运行，拥有自己的入口、配置、数据库和测试；不导入 `desktop`、`server`、`core` 或 Agent/Harness，不依赖旧知识库或实验 POC 运行时。生产 schema 校验复用 Pi Schema，Embedding 复用 AI SDK；Pi Durable 仍处于独立验证阶段。

- 工作项：Issue #592 `[DSK-034] 知屿 ATLAS-02 — 独立工程与数据底座`
- 交付基线：`3ef55ed04aba95688124170ba5fe790358c682f7`（`dev`）
- 状态：candidate implementation，未包含 ATLAS-03/04/05 的检索服务、MCP 发布或 UI。

## 1. 边界

本包只负责：

- 版本化、事务化的 SQLite schema、数据库身份和迁移拒绝策略；
- Collection / Document 原始资产管理；
- FTS5（CJK bigram）+ sqlite-vec 共享索引代（generation）；
- 持久索引任务、claim/lease、失败/重试/重启恢复；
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

数据库使用 `node:sqlite`（WAL、`busy_timeout=5000`、`foreign_keys=ON`）并加载 `sqlite-vec`。`PRAGMA application_id` 固定为 `0x41544c53`（`ATLS`），`PRAGMA user_version` 是 schema 版本。当前 schema 版本为 `1`。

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
| `index_jobs` | 持久索引任务、attempt、claim、失败原因、产物代 |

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

### 索引代

1. 管理写入在**同一写事务**内提交资产变更和 queued job（存在已持久化目标或显式 provider 时）。
2. `index run` claim 一个匹配当前 provider fingerprint 的 queued job；claim 是短写事务。
3. 读取当前可索引文档快照，切片并在**写事务之外**调用 Embedding（内容寻址缓存可跨任务/重启复用）。
4. 提交时在一个写事务中复核：claim 仍属于本 worker 且未过期；job 的 provider/model/维度/fingerprint 与当前 provider 一致；文档集合、每个 `content_version` 与访问状态未变化；每个分片区间可在原始内容中精确切片。
5. 写入新 generation 的 chunks/FTS/vec，原子切换 `active_generation`，删除旧代派生表，标记 job succeeded。
6. 任一步失败：job 记录失败代码/原因（脱敏、截断），最后完整代保持 active；不把旧向量冒充新模型。

模型/维度/端点/切片策略变化都会改变 fingerprint。活动代与当前 provider 不匹配时，检索直接 `INDEX_FINGERPRINT_MISMATCH`，不会回退到旧模型结果。

### 任务并发与恢复

- 同一目标最多一个 running claim 与一个 queued 后继任务；重复管理写入不会产生重复排队。显式 requestIndex 切换持久化 index_target，并废止旧目标未完成任务；提交时再次校验目标与 claim。
- claim 使用 lease。提交超过 lease、或被其他进程恢复后，旧 worker 得到 `JOB_CLAIM_LOST`，不能覆盖新状态。
- 提交发现文档版本/集合状态变化 → `SOURCE_CHANGED`；不会覆盖新版本，并保留/补建 queued job。
- 打开数据库时只恢复**已过期**的 running claim（`INTERRUPTED`）；仍持有有效 lease 的其他进程不会被抢占。失败任务需显式 `index retry`。
- 没有守护进程或通用调度器；执行由显式 `index run`（可 `--all`）驱动。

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

await atlas.manager.runNextJob({ owner: 'worker-1' });

const found = await atlas.reader!.search({ query: '原始内容', limit: 5 });
const read = atlas.reader!.read({ documentId: 'note-1', maxChars: 4000 });
atlas.close();
```

- `AtlasManager` 是唯一管理写入面：collection/document 变更、任务 request/run/retry/recover、状态统计。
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
- claim 恢复依赖 lease 到期，没有进程心跳或守护进程；这是刻意的无守护设计。
- 第一轮 Linux 验证见技术报告；第二轮在 Mac Apple Silicon、Node 26.13.1、SQLite 3.54.1 上完成 40 项测试和原生扩展 smoke。Windows 与打包产物尚未复验。
- 未执行真实 Cloudflare/OpenAI-compatible live 调用；未验证生产规模、账单、限流、Windows 原生扩展加载和打包成本。
- 正式 MCP search/read/list、检索服务全量交付、Rerank、管理 UI 属于 ATLAS-03/04/05。

## 8. 验证

最近一次候选验证（详见 `docs/atlas/ATLAS-02-data-foundation.md`）：

```text
pnpm --filter @ui-chat-mira/atlas check -> typecheck, 40 tests / 40 pass, FTS5/sqlite-vec reopen / integrity ok
```

测试运行产物位于仓库根 `.test-artifact/atlas/`，不进入业务数据或版本控制。

### 第二轮限制

- OpenAI-compatible 使用 AI SDK 7.0.16 / adapter 3.0.5，串行分批最多 32；Cloudflare 原生端点串行分批最多 10。无隐式重试，保留严格响应索引、维度及取消校验。
- Pi Durable 1.8.0 原生任务验证脚本位于 test/support/pi-native-task-probe.mjs；尚未替换生产索引执行路径。恢复期间 waitForTask 曾返回 pending，必须解决原生终态契约与真实资产事务衔接后才能验收。
- 首轮候选数据库若缺少 index_target，须显式 requestIndex；未验旧候选库迁移（无已发布 Atlas 库迁移承诺）。
