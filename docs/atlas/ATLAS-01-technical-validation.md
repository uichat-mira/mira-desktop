---
status: poc
owner: Atlas
last_verified: 2026-12-07
layer: raw-source
module: Atlas
feature: LocalKnowledgeMCP
doc_type: poc-report
canonical: false
related:
  - PRD.md
  - ../../experiments/atlas-poc/README.md
---

# ATLAS-01 独立 MCP 检索技术验证报告

状态：**实验候选，未验收**。本报告记录 Worker 在隔离 POC 中实际执行过的证据。
真实 Embedding、维护者 Mac 实测、rerank、打包与规模验证尚未完成，不能据此关闭
ATLAS-01，也不能把其中任何合成指标解释为真实模型质量。

## 1. 结论摘要

已经由可重复证据证明：

- 标准 MCP stdio client 无需启动 Mira Desktop、Backend 或 Agent，即可完成
  `initialize`、`tools/list`、`tools/call`（`atlas_list`、`atlas_search`、
  `atlas_read`）。
- 同一份 SQLite 数据上完成单集合、多集合、全局检索；显式 scope 不可用时返回
  `SCOPE_NOT_ACCESSIBLE`，不会隐式扩大；停用文档、停用集合、删除状态不会泄漏；
  读取接口对停用文档返回 `NOT_FOUND`。
- 同一切片、token、向量和查询下对比 `SQLite + sqlite-vec + FTS5` 与
  `SQLite + sqlite-vec + Orama`，记录 Recall@k、nDCG@k、P50/P95、构建耗时与占用。
- 共享/分集合物理索引与候选过滤时机（prefilter / postfilter）均有可重复数据。
- 同 fingerprint 同文本的查询向量只调用一次模型，并跨进程重启复用缓存；检索
  元数据显式标记 `rerank: not_configured`、`generation.calls = 0`。
- 两个 MCP 客户端进程 + 一个独立管理写入进程共享同一数据库；写入后两个客户端
  都可见；重启后新数据仍可见；写入进程被 `SIGKILL` 后部分写入回滚，数据库
  `integrity_check = ok`。
- 模型指纹 / 语料版本不匹配时明确报错（`INDEX_FINGERPRINT_MISMATCH` /
  `INDEX_STALE`），不会把失效索引冒充为有效结果。

尚未证明（详见第 10 节）：

- 未执行任何真实 Cloudflare / OpenCode Embedding。Worker 没有获授权凭证，只交付
  可执行 probe 和离线确定性证据。
- 未执行维护者 Mac 上的真实模型索引/查询、macOS/Windows 运行与打包验证。
- 未启用 rerank，未验证生成式调用为零之外的成本事实。
- 语料仅 12 篇固定合成文档 / 36 个分片 / 13 条查询，不能代表规模、真实资料或
  真实中文语料分布。

## 2. 交付物

| 路径 | 内容 |
|---|---|
| `experiments/atlas-poc/` | 隔离 POC（不在 workspace、不改根构建/CI/依赖），自带 `package.json`、`package-lock.json` |
| `experiments/atlas-poc/src/` | MCP stdio server/client、SQLite 存储、FTS5/Orama 词法索引、sqlite-vec 向量索引、RRF、Embedding adapter、admin/probe/benchmark CLI |
| `experiments/atlas-poc/fixtures/` | 固定中英混合语料、查询与相关性标注 |
| `experiments/atlas-poc/test/` | 15 个自动化测试（协议、scope、指纹、失败、重导入、快照、并发/重启/崩溃） |
| `experiments/atlas-poc/evidence/` | 原始指标 JSON、benchmark 摘要、MCP 调用日志、稳定性证据、probe 输出 |
| `docs/atlas/ATLAS-01-technical-validation.md` | 本报告 |

POC 数据统一落在仓库根 `.test-artifact/atlas-poc/`（已 git-ignore），没有写入业务数据目录，
没有读取旧知识库或旧用户资料，没有修改 Agent / Pi / Harness / 旧 RAG / UI / 根工作区。

## 3. 基线与环境

| 项 | 值 |
|---|---|
| 交付基线 | `28675549e7da10f390269e888b690a6f5f4f56cc`（dev） |
| Worker 分支 | `feat/worker-580-47797771094-1`（候选，未提交/未推送） |
| 运行平台 | GitHub Hosted Runner，`linux-x64` |
| Node | `v24.22.3` |
| SQLite | `3.54.1`（`node:sqlite` 内置 FTS5） |
| sqlite-vec | `v0.1.9` |
| `@modelcontextprotocol/sdk` | `1.32.2` |
| `@orama/orama` | `3.1.18` |
| `zod` | `4.6.7` |
| Chunk 策略 | `sentence-window-v1`，max 240 字符，overlap 48 |
| 融合 | RRF，`k = 60`，候选上限 40（实际取 `max(limit*5, 40)`，上限 200） |
| Rerank | 未配置（`not_configured`），未模拟 |
| 生成调用 | 0 |

驱动说明：POC 使用 Node 内置 `node:sqlite` + 原生 sqlite-vec 扩展，而不是产品的
`better-sqlite3`，以避免在 Worker 环境编译原生模块。这不改变 sqlite-vec/FTS5 的
检索语义，但生产选型必须在 ATLAS-02 重新验证 bundled Node/Electron 运行时下的
驱动、扩展二进制与打包成本。

## 4. 数据与评测口径

固定语料位于 `experiments/atlas-poc/fixtures/corpus.json`，包含 3 个集合：

- `zh-ops`：4 篇中文运维文档；
- `en-api`：4 篇英文 API 文档；
- `mixed-product`：4 篇中英混合产品文档。

共 12 篇文档、36 个分片。`fixtures/queries.json` 定义 13 条查询（中文 4、英文 4、
混合 5），覆盖单集合、多集合、全局 scope，共 14 个标注（其中 1 条多集合查询有 2 个
相关标注）。相关性按“文档 + 原始文本 snippet”定位到分片，评测时自动把 snippet 映射到
命中的 chunk id，避免直接以切片边界作为标签。

指标定义：

- Recall@k = 命中相关分片数 / 全部标注相关分片数，再对查询取均值；
- nDCG@k 使用标注 grade（2 / 1），`gain = 2^grade - 1`，按查询取均值；
- P50/P95 为端到端 `atlas_search` 服务耗时（含缓存命中的 embedding lookup、词法、
  向量、融合和结果组装），每条查询重复 4 次后统计；
- 构建耗时包含切片、Embedding（确定性 provider）和索引写入；
- 占用为 `wal_checkpoint(TRUNCATE)` 后的 SQLite 主文件大小（Orama 额外记录快照大小）。

**重要限制**：离线 benchmark 使用 `deterministic/hash-token-v1` 哈希向量，它只证明
协议、索引、融合、缓存和可重复性，不代表语义质量。真实模型质量必须在维护者 Mac 上
用授权凭证重跑；本报告不会把合成指标写成模型结论。

## 5. MCP 契约结果

自动化测试 `test/protocol.test.ts` 使用 SDK 标准 `Client` + `StdioClientTransport`
启动独立 server 进程，结果：

- `initialize` 返回 `atlas-poc@0.1.0`，具备 `tools` capability；
- `tools/list` 仅包含 `atlas_list`、`atlas_search`、`atlas_read`；
- `atlas_list` 只返回 active 集合及 `documentCount`；
- `atlas_search` 返回 `chunkId / documentId / collectionId / documentTitle /
  collectionName / ordinal / startOffset / endOffset / text / truncated / score /
  ranks`，片段上限 600 字符；
- `atlas_read` 返回文档元数据、精确字符区间和原文；分片 `startOffset/endOffset`
  切片与原文完全一致（测试断言）；默认 4000 字符、硬上限 12000 字符，超出标记
  `truncated: true`；
- `limit > 20`、空 `document_id` 被 MCP schema 拒绝；
- 响应 meta 显式包含 `resolvedScope`、`fusion.method=rrf`、`rerank.status=
  not_configured`、`generation.calls=0`、Embedding fingerprint、请求计数和分项耗时。

调用日志：`experiments/atlas-poc/evidence/mcp-call-log.jsonl`（仅合成查询与计数，
不含凭证）。

## 6. 检索引擎对比（确定性向量）

原始数据：`evidence/benchmark.json`；摘要：`evidence/benchmark-summary.md`。
下表为 `shared` 物理索引布局（每种配置 13 条查询 × 4 次重复）：

| engine | mode | R@5 | R@10 | nDCG@5 | nDCG@10 | P50 ms | P95 ms |
|---|---|---|---|---|---|---|---|
| FTS5 | hybrid | 0.9231 | **1.0000** | 0.8323 | **0.8597** | 1.05 | 2.40 |
| Orama | hybrid | 0.9231 | 0.9231 | 0.8323 | 0.8323 | 0.88 | 1.65 |
| FTS5 | lexical | **1.0000** | **1.0000** | **0.9298** | **0.9298** | 0.44 | 1.00 |
| Orama | lexical | 0.9231 | **1.0000** | 0.8913 | 0.9135 | 0.26 | 1.14 |
| 共用向量（shared） | vector | 0.8077 | 0.8846 | 0.7182 | 0.7405 | 0.68 | 1.55–1.56 |

Hybrid 分语言结果：

| engine | 中文 R@5 / R@10 / nDCG@10 | 英文 R@5 / R@10 / nDCG@10 | 混合 R@5 / R@10 / nDCG@10 |
|---|---|---|---|
| FTS5 | 1.000 / 1.000 / 1.000 | 0.750 / 1.000 / 0.622 | 1.000 / 1.000 / 0.938 |
| Orama | 1.000 / 1.000 / 1.000 | 0.750 / 0.750 / 0.533 | 1.000 / 1.000 / 0.938 |

观察：

1. 在本语料上 FTS5 的 hybrid Recall@10 与 nDCG@10 略高于 Orama；Orama 的
   lexical-only nDCG@5 略高，但 hybrid 未超过 FTS5。差异幅度不足以据此锁定最终
   引擎。
2. 两种引擎在中文查询上表现一致，说明统一 CJK bigram token 方案本身可工作；
   英文 hybrid 的 nDCG 偏低来自分片级标注和排序位置，而非零召回。
3. 纯向量（共用向量）明显弱于 hybrid，RRF 融合有效；但这只是哈希向量，不能
   据此判断真实 Embedding + RRF 的最终质量。
4. 构建耗时（含 36 个分片 Embedding）：FTS5 16.3–19.5 ms，Orama 11.5–13.9 ms
   （单次、小语料，仅供相对参考）。
5. SQLite 文件：shared 3,428,352 bytes；per-collection 3,485,696 bytes（+1.7%）。
   Orama 快照 136,318 bytes（仅内存索引的持久化缓存，不是数据源）。
6. 本语料下 warm benchmark 的模型请求数为 **0**（全部命中 SQLite 缓存），
   生成调用为 **0**；冷启动 13 条查询共 13 次 provider 请求（每条查询一次）。

## 7. 物理索引与候选过滤时机

两种 sqlite-vec 布局（shared 单表 + collection partition key / per-collection 每集合
一表）在本语料上质量完全一致（同向量、同候选），差异只体现在查询路径与存储：

| 布局 | 查询方式 | 结果质量 | 观察 |
|---|---|---|---|
| shared | 单表，按 collection 分区键过滤；或先 KNN 后过滤 | 一致 | 表数量少，DDL/迁移简单；分集合 scope 需 fanout 或后过滤 |
| per-collection | 每集合独立 vec0 表，逐表 KNN 后合并 | 一致 | 天然隔离，但表数量随集合增长，跨集合查询有 fanout 开销 |

候选过滤时机（hybrid，shared，13 条查询单次）：

| engine | prefilter P50 / P95 ms | postfilter P50 / P95 ms |
|---|---|---|
| FTS5 | **1.00 / 1.86** | 1.88 / 2.07 |
| Orama | **0.89 / 1.61** | 1.66 / 4.81 |

prefilter 在本语料约快 1.7–1.9 倍（P50），因为候选集不再包含范围外分片。重复运行时
P50/P95 有毫秒级波动；P95 在小样本上尤其不稳定（per-collection 与 Orama postfilter
曾出现 4–6 ms 级），不能当作稳定 SLA。

## 8. Embedding adapter、指纹与缓存

实现：

- `EmbeddingProvider` 统一接口，包含 `id / model / dimensions / fingerprint / stats /
  embed(texts)`；
- `CachedEmbeddingProvider` 在 SQLite `embedding_cache` 中按
  `(fingerprint, sha256(text))` 缓存向量，key 包含 fingerprint，模型或切片策略变化
  后不会误用旧向量；
- deterministic provider：CJK bigram / Latin token 哈希到 256 维并 L2 归一化，仅用于
  离线协议与索引证据；
- Cloudflare provider：`/accounts/{id}/ai/run/{model}`，BGE-M3 默认 1024 维，可切
  Qwen3；响应维度与配置不一致时显式失败；
- OpenAI-compatible（OpenCode）provider：`{base}/embeddings`，维度由
  `ATLAS_OPENCODE_EMBED_DIM` 显式声明；请求失败、形状错误、维度不匹配都返回
  `EMBEDDING_FAILED`，无备用 provider、无静默降级；
- 错误信息过滤已出现的 token 字符串，不记录 Authorization header 或响应体中的敏感
  内容。

离线 probe 证据：

- `evidence/probe-deterministic.json`：`ok: true`，配置/观测 256 维，2 条示例文本，
  向量范数 1.0，2 次调用；
- `evidence/probe-cloudflare-unconfigured.json`：无凭证时
  `EMBEDDING_NOT_CONFIGURED`，说明失败诊断可用。

真实模型 probe 命令（维护者 Mac）：

```bash
cd experiments/atlas-poc
ATLAS_POC_EMBED_PROVIDER=cloudflare \
ATLAS_CF_ACCOUNT_ID=... ATLAS_CF_API_TOKEN=... \
ATLAS_CF_EMBED_MODEL=@cf/baai/bge-m3 ATLAS_CF_EMBED_DIM=1024 \
npm run probe -- --out evidence/probe-cloudflare.json
```

同一组变量可让 `admin seed`、MCP server/client 使用真实向量。切换模型后 fingerprint
变化，旧索引不会被当作有效索引；需重建并记录新的 probe 输出。

## 9. 进程生命周期、并发与异常退出

证据：`evidence/stability.json` + 自动化测试 `test/stability.test.ts`。

- 两个 MCP stdio client（两个 server 进程）同时对同一 SQLite 数据库发起 12 次并发
  查询，0 错误，结果与串行一致（总计约 39 ms）。
- 独立 `node src/cli/admin.ts import` 进程写入一篇新文档（corpus version 1 → 2），
  两个已连接客户端在约 24 ms 内都检索到新文档。
- 客户端 A 关闭并重建 server 进程后，新文档仍可见（索引/缓存持久在 SQLite）。
- 写入进程在 `BEGIN IMMEDIATE` 事务中插入文档后立即 `SIGKILL`：部分文档与分片均
  不可见，`PRAGMA integrity_check = ok`，其他客户端继续检索成功。
- Orama 版本一致性：每次查询检查 SQLite `corpus_version`；版本不匹配时重建，
  过期快照不加载（测试断言 `snapshotLoads`）。FTS5 与 chunk 行同事务，无需重建。
- 导入失败：Embedding 在写事务前执行；失败时记录 `index_state.status = failed`
  与原因，文档/分片不写入（测试断言）。

方案比较与建议：

| 方案 | 观察 | 结论 |
|---|---|---|
| 每个 MCP client 一个 stdio server，read-mostly 连接 + 独立串行管理写入 | 本 POC 已复现并发、可见性、重启、崩溃回滚 | **建议作为 ATLAS-02 起点**，不先造守护服务 |
| 单一长期守护进程 + 客户端连接 | 可减少重复初始化；但引入进程监督、端口/生命周期、跨平台崩溃恢复 | 暂不采用；若写竞争或启动成本成为实测问题再评估 |
| MCP server 直接承担写入 | 多客户端会形成多写者，Orama/FTS 重建与事务边界复杂，易产生索引不一致 | 拒绝（当前证据不支持） |

SQLite 侧规则：WAL、`busy_timeout = 5000`、写事务 `BEGIN IMMEDIATE`；读取在事务内
完成 scope 校验与结果后验；删除/停用通过状态位和查询后验保证不泄漏，而不是依赖
各引擎的过滤语义。

## 10. QMD 对照（参考，未运行）

QMD（`tobi/qmd`，MIT，README 于 2026-12-07 查阅）是面向本地 Markdown 的搜索 CLI /
MCP server：BM25（FTS5）+ 向量 + LLM rerank，默认通过 `node-llama-cpp` 下载并使用
三个本地 GGUF 模型（embedding ~300MB、reranker ~640MB、query expansion ~1.1GB），
并支持 stdio 与 HTTP MCP transport。

未在本 POC 安装/运行 QMD，原因：

- 需要下载并运行本地大模型（约 2GB 级），违反本卡“不新增本地大型模型推理服务”的
  约束，也会让对比混入模型差异而非引擎差异；
- QMD 的输入是 Markdown 文件树，索引/切片/上下文模型与知屿的 collection/document/
  chunk 数据模型不同，直接比较 Recall 不具备同一切片、同一语料、同一向量前提；
- QMD 默认启用 query expansion + LLM rerank，本卡明确不配置 rerank，不可比。

可借鉴的实践：FTS5 BM25 + 向量 + RRF 的组合方向、候选上限、文档级 context 元数据、
MCP 只读工具面。不可比之处：本地 GGUF 模型、query expansion、LLM rerank、文件树
而非数据库、无多集合共享索引语义。若后续要实测 QMD，应单独设卡并明确其模型下载与
资源预算。

## 11. 建议（供 ATLAS-02 决策，不锁定最终架构）

1. **检索引擎**：本语料上 FTS5 hybrid 的 Recall@10/nDCG@10 不低于 Orama，且少一个
   进程内索引、版本重载和快照一致性问题；建议将 FTS5 作为 ATLAS-02 的默认候选，
   保留 Orama 作为对照/回退选项。最终决定须在真实 Embedding、更大真实语料和维护者
   Mac 上复核。
2. **物理索引**：暂用单个 sqlite-vec 表 + collection partition key + prefilter。
   per-collection 在本语料无质量收益，且增加表数量与 fanout；共享索引的规模上限
   和迁移成本留到真实数据量测试。
3. **中文 tokenization**：继续采用显式 CJK bigram（可解释、跨平台、无 ICU 依赖）；
   对单字查询、词典分词与长词召回建立专门回归集，再决定是否引入 ICU/词典。
4. **Embedding**：保留 provider adapter + 模型 fingerprint + SQLite 内容寻址缓存；
   默认候选 BGE-M3，Qwen3/OpenCode 作为真实 probe 对照；维度必须显式声明，禁止
   维度不匹配时自动适配。
5. **生命周期**：ATLAS-02 先实现“MCP 只读 stdio server + 单一串行管理写入”模型，
   共享 WAL 数据库；不提前建设守护服务。若后续出现多写者竞争或启动延迟，再以实测
   数据评估常驻进程。
6. **契约**：继续使用 `atlas_list / atlas_search / atlas_read` 三工具；scope 错误、
   停用/删除过滤、原文定位、大小上限、`not_configured` rerank 状态都应进入正式
   MCP schema，而不是仅停留在 POC。
7. **评测**：把本 POC 的 fixture/指标脚本带到 ATLAS-02，但必须换成真实模型向量、
   更大中英混合语料和独立相关性标注；合成哈希指标只能作为回归哨兵。

## 12. 未验证项与风险

| 项 | 状态 | 影响 |
|---|---|---|
| 真实 Cloudflare BGE-M3 / Qwen3 Embedding | 未执行（无授权凭证） | 模型质量、维度、费用、限流、失败模式未知；最终验收必须补验 |
| OpenCode Embedding | 未执行（无凭证/entitlement） | 仅实现 adapter 与 probe，未证明可用性 |
| 维护者 Mac 真实索引/查询 | 未执行 | 本报告不能替代 ATLAS-01 要求的 Mac 真实模型验收 |
| macOS/Windows POC 运行与打包 | 未执行 | sqlite-vec 二进制、bundled Node、路径与签名成本未知 |
| Rerank | 未配置且未模拟 | 无 rerank 质量结论；正式能力需单独验证 |
| 真实语料与规模 | 未执行（仅 12 篇合成文档） | 召回、延迟、存储、并发结论不能外推到生产 |
| 中文分词质量 | 仅 bigram 基线 | 单字查询、词典词、专有名词可能弱于 ICU/词典方案 |
| 费用依据 | 未取得 | 仅记录请求/文本计数；真实价格需授权账号账单或公开价格核验 |
| 驱动/扩展打包 | 未验证 | `node:sqlite` 与产品 `better-sqlite3` 不同；sqlite-vec 打包需在 ATLAS-02 复测 |

其他风险：确定性哈希向量可能掩盖真实语义排序问题；小语料 nDCG 对单条查询敏感；
Orama 进程内索引在真实并发写/大语料下的重建成本未测；SQLite 单写者模型在 UI 与
MCP 同时写入时需要明确队列与失败语义；真实云端 Embedding 会引入文本外发披露、
凭证保管、超时/重试策略和费用上限问题。

## 13. 复现命令

```bash
cd experiments/atlas-poc
npm install
npm run typecheck
npm test                 # 15 tests
npm run benchmark        # 生成 evidence/benchmark.json + benchmark-summary.md
npm run admin -- seed --reset
npm run client -- tools
npm run client -- search --query "备份保留多少天" --scope zh-ops --limit 3
npm run client -- read --document zh-ops-backup --max 4000
npm run probe -- --out evidence/probe-deterministic.json
```

真实模型 probe / 索引：

```bash
ATLAS_POC_EMBED_PROVIDER=cloudflare \
ATLAS_CF_ACCOUNT_ID=... ATLAS_CF_API_TOKEN=... \
ATLAS_CF_EMBED_MODEL=@cf/baai/bge-m3 ATLAS_CF_EMBED_DIM=1024 \
npm run probe -- --out evidence/probe-cloudflare.json
```

## 14. 证据索引

| 文件 | 说明 |
|---|---|
| `evidence/benchmark.json` | 基线 SHA、环境、构建/占用、所有引擎/布局/模式指标、逐查询结果、过滤时机、完整性检查 |
| `evidence/benchmark-summary.md` | 可由脚本再生成的指标摘要表 |
| `evidence/mcp-call-log.jsonl` | 标准 MCP 调用日志（无凭证） |
| `evidence/stability.json` | 两客户端并发、管理写入可见性、重启、SIGKILL 回滚 |
| `evidence/probe-deterministic.json` | 离线确定性 Embedding probe |
| `evidence/probe-cloudflare-unconfigured.json` | 无凭证时的显式失败诊断 |

测试结果（本次 Worker 运行）：

```text
npm run typecheck  -> exit 0
npm test           -> 15 tests, 15 pass, 0 fail
npm run benchmark  -> exit 0, wrote evidence/benchmark.json
```

未运行：`pnpm check`、`pnpm build`、任何桌面/后端/打包/CI 命令。原因是 POC 不在
workspace、未修改根构建/CI/生产依赖，按 AGENTS.md 不需要也不应触发产品级验证；
产品侧验证仍由维护者在候选 PR 上执行。
