---
status: poc
owner: Atlas
last_verified: 2026-12-08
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

本报告汇总 Worker、维护者 Mac 复测和真实向量对照证据。真实 Cloudflare 推理及 Mac 索引/检索已完成（第 16 节）；直接 live adapter、Windows、打包、生产规模、账单及 Rerank 仍未验证。合成哈希向量仅用于协议与行为验证。Issue #580 记录验收决定。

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
- 单次查询同 fingerprint 只生成一次查询向量，后续缓存命中跨进程重启复用；不同进程并发冷缓存仍可能重复请求；检索
  元数据显式标记 `rerank: not_configured`、`generation.calls = 0`。
- 两个 MCP 客户端进程 + 一个独立管理写入进程共享同一数据库；写入后两个客户端
  都可见；重启后新数据仍可见；写入进程被 `SIGKILL` 后部分写入回滚，数据库
  `integrity_check = ok`。
- 模型指纹 / 语料版本不匹配时明确报错（`INDEX_FINGERPRINT_MISMATCH` /
  `INDEX_STALE`），不会把失效索引冒充为有效结果。

尚未证明（详见第 12 节）：

- Worker 阶段没有获授权凭证；维护者随后通过独立 Cloudflare 授权通道取得两款真实模型向量，并在 Mac 完成真实向量索引/检索（第 16 节）。
- OpenCode、Qwen3、Atlas 直接 live adapter、Windows 运行与打包未验证。
- 未启用 rerank，未验证生成式调用为零之外的成本事实。
- 语料仅 12 篇固定合成文档 / 36 个分片 / 13 条查询，不能代表规模、真实资料或
  真实中文语料分布。

## 2. 交付物

| 路径 | 内容 |
|---|---|
| `experiments/atlas-poc/` | 隔离 POC（不在 workspace、不改根构建/CI/依赖），自带 `package.json`、`package-lock.json` |
| `experiments/atlas-poc/src/` | MCP stdio server/client、SQLite 存储、FTS5/Orama 词法索引、sqlite-vec 向量索引、RRF、Embedding adapter、admin/probe/benchmark CLI |
| `experiments/atlas-poc/fixtures/` | 固定中英混合语料、查询与相关性标注 |
| `experiments/atlas-poc/test/` | 24 个自动化测试（协议、scope、指纹、失败、重导入、快照、并发/重启/崩溃、模型响应合同） |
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
  向量、融合和结果组装），Worker 历史数据先对每条查询的 4 次重复取均值，再计算分位数；Mac 复测修正为所有单次请求耗时的真实分位数；
- 构建耗时包含切片、Embedding（确定性 provider）和索引写入；
- 占用为 `wal_checkpoint(TRUNCATE)` 后的 SQLite 主文件大小（Orama 额外记录快照大小）。

**重要限制**：离线 benchmark 使用 `deterministic/hash-token-v1` 哈希向量，它只证明
协议、索引、融合、缓存和可重复性，不代表语义质量。真实模型对照见第 16 节；本报告不会把合成指标写成模型结论。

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

以下历史 Worker 数据保留于恢复提交 `e8427c4` 中的 `evidence/benchmark.json` 与摘要；当前文件已更新为 Mac 复测数据（见第 15 节）。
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

1. 在本语料上 FTS5 的 hybrid Recall@10 与 nDCG@10 略高于 Orama；FTS5 的
   lexical-only nDCG@5 也较高，但 hybrid 未超过 FTS5。差异幅度不足以据此锁定最终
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
- Mac 接管后禁止返回远端错误响应体；不记录 Authorization header，OpenAI-compatible 指纹增加 endpoint identity，响应向量按 index 对齐并验证数值及维度。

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
变化，旧索引不会被当作有效索引。POC 禁止非空库切换模型或物理布局后增量导入；对每种配置使用独立的可丢弃数据库，正式原地重建由 ATLAS-02 决定。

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
  过期或不同数据库身份的快照不加载（测试断言 `snapshotLoads`）。FTS5 与 chunk 行同事务，无需重建。
- 导入失败：Embedding 在写事务前执行；首次导入失败记录 `index_state.status = failed`；增量失败保留完整 ready 索引，单独记录 `last_import_failure`，文档/分片不写入，允许重试（回归测试）。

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
   保留 Orama 作为对照/回退选项。维护者 Mac 的真实向量复核见第 16 节；生产规模仍须后续验证。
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
| 真实 Cloudflare Embedding | BGE-M3 / BGE-Small-EN 推理、维度及固定语料质量已验证；Qwen3 未测 | Atlas 直接 live adapter、计费及限流仍待验证 |
| OpenCode Embedding | 未执行（无凭证/entitlement） | 仅实现 adapter 与 probe，未证明可用性 |
| 维护者 Mac 真实索引/查询 | 两款模型的真实记录向量已完成四组索引/检索对照 | 本地耗时不含外部推理；live MCP 链路未验 |
| macOS/Windows POC 运行与打包 | Mac 确定性运行已通过；Windows/打包未执行 | sqlite-vec 二进制、bundled Node、路径与签名成本未知 |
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
npm ci
npm run typecheck
npm test                 # 24 tests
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


## 15. 维护者 Mac 接管及复测（2026-12-08）

- 原 Worker 运行：[47797771094](https://github.com/uichat-mira/mira-desktop/actions/runs/47797771094)，在最后 Web Search 交互时退出失败；候选补丁已保存。SHA256 `2cb65cb41d1e23d832aca552527cc078a8626910fc6e170c13fea2b99929b350` 与运行记录一致，恢复 Git tree `c3aff5f3818eded626a40dbd1b08bf45ea0c697e`，原始候选提交 `e8427c4`。

- 在原生 Issue 关联分支 `feat/580-atlas-poc` 隔离复测。修正 Orama 快照路径/数据库身份、非空库模型或布局不兼容时的导入保护、异步 Embedding 后重新校验 scope 与索引状态、读事务一致性、模型响应索引顺序/数值/错误保密、测试环境与凭证隔离。没有修改产品 workspace、Agent、旧知识库或 CI。

- 代码提交 `f2044825435e24ffedebfaca19ba0d1bf94adce7`，Mac Apple Silicon，Node 26.13.1，SQLite 3.54.1，sqlite-vec 0.1.9；`npm ci --ignore-scripts`（锁文件无 install scripts）成功，`npm run typecheck` 通过，`npm test` 21/21 通过，`npm run benchmark` 成功，四个数据库 integrity_check 均 ok；确定性 probe 256 维，未配置 Cloudflare probe 按预期拒绝（EMBEDDING_NOT_CONFIGURED）。

- 该次历史 `evidence/benchmark.json` 及摘要归属该 Mac 代码提交（现文件已刷新至最终 b6b3f70d 复测），P50/P95 采用每种配置 13 条查询 × 4 次独立耗时样本。固定合成语料与确定性哈希向量不代表真实模型语义质量。

| 引擎（shared） | 模式 | Recall@10 | nDCG@10 | P50 ms | P95 ms | 样本数 |
|---|---|---:|---:|---:|---:|---:|
| fts5 | hybrid | 1.0000 | 0.8597 | 0.686 | 1.310 | 52 |
| fts5 | lexical | 1.0000 | 0.9298 | 0.337 | 0.526 | 52 |
| orama | hybrid | 0.9231 | 0.8323 | 0.584 | 2.324 | 52 |
| orama | lexical | 1.0000 | 0.9135 | 0.208 | 0.300 | 52 |

结论：离线合成证据仍支持以 FTS5 + sqlite-vec 共享布局 / prefilter + RRF 为下一轮候选；不作为正式选型定论。真实模型通过明确配置后，`ATLAS_BENCH_REAL=1 npm run benchmark` 仅外发固定合成语料与查询，四种配置复用相同真实向量，真实结果输出到独立 `.test-artifact/atlas-poc/benchmark-real-*/evidence`。第 15 节为离线历史复测；后续真实模型对照见第 16 节，账单、Windows 和生产规模仍未验证。

并发冷缓存不保证跨进程 single-flight；POC 访问范围是单一本地数据实例内的 active 集合，不代表生产级多用户 ACL。停用文档查询后验避免泄漏，但可能挤占有限候选；正式引擎需验证高比例停用数据下的召回与访问策略。首次失败导入 fail-closed；增量失败保持上次有效索引可检索可重试。完整恢复/重建和用户级权限属于后续正式实现。


## 16. 真实向量对照补验（2026-12-08）

维护者授权使用已连接的 Cloudflare 账号执行固定合成语料的推理。与原 Mira 配置的 Cloudflare account 匹配；不读取或解密应用内凭证、不读取旧知识库。使用独立的 Cloudflare connector 授权调用，不是通过 Mira 本地 API（该接口仍返回 HTTP 401，不能认定 Mira 内保存的 API Token 已通过推理验证）。当前默认 bge-small-en-v1.5 的实际返回为 384 维，旧设置记录为 768；BGE-M3 为 1024 维。未修改 Mira 的模型设置。

两模型分别取得同一 36 个分片及 13 条查询的全部 49 个真实向量；small-en 4 批，BGE-M3 5 批。原始 Float32 向量最初保存在 Mac 的 git-ignore 测试目录；收口时逐条与固定合成语料核对、校验字段及 SHA256 后冻结为 `fixtures/recordings/` 中的可复现实验样本（不含账号、凭证或业务资料）。数据库等运行产物仍不提交。新增显式 benchmark-only recorded provider，对固定文本、维度、有限数值、完整性与重复输入做校验；不允许缺失时回退到模型或假向量。四组本地真实向量检索结果如下。延迟只包括 Mac 上的本地检索，Cloudflare 批次耗时单独记录。

| 模型 | 引擎（shared） | 模式 | Recall@5 | Recall@10 | nDCG@10 | P50 ms | P95 ms |
|---|---|---|---:|---:|---:|---:|---:|
| bge-small-en | fts5 | hybrid | 1.0000 | 1.0000 | 0.8162 | 0.902 | 2.076 |
| bge-small-en | fts5 | lexical | 1.0000 | 1.0000 | 0.9298 | 0.355 | 0.502 |
| bge-small-en | fts5 | vector | 0.7308 | 1.0000 | 0.7167 | 0.577 | 1.348 |
| bge-small-en | orama | hybrid | 1.0000 | 1.0000 | 0.8061 | 1.010 | 3.616 |
| bge-small-en | orama | lexical | 0.9231 | 1.0000 | 0.9135 | 0.188 | 0.314 |
| bge-small-en | orama | vector | 0.7308 | 1.0000 | 0.7167 | 0.666 | 1.279 |
| bge-m3 | fts5 | hybrid | 1.0000 | 1.0000 | 0.9398 | 2.079 | 6.154 |
| bge-m3 | fts5 | lexical | 1.0000 | 1.0000 | 0.9298 | 0.348 | 0.504 |
| bge-m3 | fts5 | vector | 1.0000 | 1.0000 | 0.8732 | 1.462 | 5.535 |
| bge-m3 | orama | hybrid | 1.0000 | 1.0000 | 0.8927 | 1.525 | 4.112 |
| bge-m3 | orama | lexical | 0.9231 | 1.0000 | 0.9135 | 0.182 | 0.292 |
| bge-m3 | orama | vector | 1.0000 | 1.0000 | 0.8732 | 1.022 | 3.356 |

两模型的四种配置 integrity_check 均为 ok。BGE-M3 + FTS5 hybrid 的 nDCG@10 为 0.940，优于 FTS5 lexical 的 0.930 和 BGE-M3 vector 的 0.873；small-en hybrid 仅 0.816。推荐 BGE-M3 + FTS5 + sqlite-vec 共享布局 + prefilter + RRF 作为 ATLAS-02 首选，保留可更换模型的合同。13 条查询仅为固定合成小样本，不能外推真实生产语料；Windows、规模、生产级 ACL、计费账单及 Atlas 直接 live adapter 调用仍未验证。

最终代码提交：b6b3f70d；Mac Apple Silicon / Node 26.13.1。TypeScript 通过；自动化测试 24/24；离线及两次 recorded benchmark 成功。量化证据：

- `experiments/atlas-poc/evidence/benchmark-real-bge-small-en.json`

- `experiments/atlas-poc/evidence/benchmark-real-bge-m3.json`

实际模型推理与 Mac 真实向量索引/检索均已完成；MCP stdio 的协议与独立进程测试仍使用确定性向量，不能冒称实时云端 MCP 端到端调用已验证。本轮无生成式 LLM 调用，Rerank 未配置。


## 17. 收口补验与复现

增量 Embedding 失败不得破坏已有完整索引：同事务检查当前 ready 版本并记录最后失败，回归测试证明旧库仍可检索且可重试。修复 CRLF 源文偏移，保留原始字符位置。FTS5 unicode61 可能额外拆分含标点英文词，Orama 不一定拆分，不能声称所有 lexical token 完全等价；现有评测为实际两种词法引擎表现。

在 `experiments/atlas-poc` 中运行：

```bash
npm ci
npm run typecheck
npm test
npm run benchmark
ATLAS_BENCH_RECORDED_FILE="$PWD/fixtures/recordings/bge-m3.jsonl" npm run benchmark
ATLAS_BENCH_RECORDED_FILE="$PWD/fixtures/recordings/bge-small-en.jsonl" npm run benchmark
```

真实记录向量的复现不需要密钥。输出位于根 `.test-artifact/atlas-poc/benchmark-real-*/evidence/`；版本化 JSON 是对应输出的快照，耗时会随机器与运行变化。基准报告记录录制 SHA256；仅保留固定合成输入及模型向量，未提交运行数据库。

本阶段技术建议：FTS5 + sqlite-vec 共享索引 / prefilter + RRF，BGE-M3 优先，独立 MCP stdio + 串行管理写入。正式存储实现、驱动与打包、实际凭证注入及实时推理、生产规模评测由后续卡负责。
