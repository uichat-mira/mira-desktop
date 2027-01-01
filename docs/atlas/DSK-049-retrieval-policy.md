---
status: historical
owner: Atlas
last_verified: 2026-12-17
layer: raw-source
module: Atlas
feature: AtlasRetrievalPolicy
doc_type: implementation-report
canonical: false
related:
  - ../ATLAS_CURRENT_TRUTH.md
  - README.md
---

# 知屿检索模式与加权 RRF 策略

> 历史实现与验证记录；当前产品事实见 [[ATLAS_CURRENT_TRUTH]]。

[DSK-049 · #660](https://github.com/uichat-mira/mira-desktop/issues/660)。本项在既有等权混合检索与集合索引基础上增加可配置检索模式与加权 RRF；不修改索引构建、分块策略、模型指纹或 Embedding 协议。

## 配置与持久化

共享 SQLite 数据库的 `meta.retrieval_policy` 保存唯一全局策略，管理端搜索、管理端设置与独立 MCP 读取同一份配置，修改后下一次检索立即生效，且不要求重新绑定模型。

| 字段 | 默认 | 约束 |
|---|---|---|
| `mode` | `hybrid` | `hybrid`、`lexical`、`vector` |
| `lexicalWeight` / `vectorWeight` | 50 / 50 | 均为 1–99 的整数且合计 100；混合模式直接使用；纯模式生效权重固定为 100/0 或 0/100，并保留混合权重供切回 |
| `rrfK` | 60 | 整数 1–1000 |
| `candidateLimit` | 40 | 整数 1–200，且不小于 `defaultLimit` |
| `defaultLimit` | 5 | 整数 1–20 |

- 未知字段、非整数、越界、权重不一致或候选数小于返回数均在写入前以 `INVALID_ARGUMENT` 拒绝。
- 恢复默认写回 `hybrid`、50/50、`rrfK=60`、候选 40、返回 5。重启后保留合法配置；若持久化 JSON 被篡改为非法值，读取返回 `DATA_INTEGRITY`，不会静默回退。
- 策略更新与恢复只写 `meta.retrieval_policy`，不改变 `active_generation`、`index_target`、`corpus_version` 或队列，因此不会触发索引重建。

管理接口（与现有 Atlas 管理路由相同的本地登录鉴权、错误脱敏与信封）：

- `GET /atlas/retrieval` → `{ policy, defaults, limits }`
- `PUT /atlas/retrieval` → 校验并保存完整策略，返回同一视图
- `POST /atlas/retrieval/reset` → 恢复默认并返回同一视图

## 优先级与排序规则

- **返回数**：调用方显式 `limit` 优先于策略 `defaultLimit`；省略 `limit` 时使用策略默认值（MCP schema 不再写入静态默认值）。`meta.limitSource` 为 `caller` 或 `setting`。
- **候选数**：出厂配置沿用 `max(40, 5 × limit)`，自定义配置每路取 `max(policy.candidateLimit, effective limit)`，上限 200。显式较大的调用方 `limit` 会抬高候选下限，保证返回数可达。
- **多集合与集合覆盖**：本项只有一份全局策略，不提供按集合覆盖。`global`、显式单集合和多集合均使用同一策略；多个集合的候选进入同一个全局加权 RRF，分数相同按 `chunkId` 升序决定次序，因此重复调用与跨集合次序确定且可解释。`meta.policy` 与 `meta.fusion` 保留全部生效参数。
- **评分**：`score = effectiveLexicalWeight / 100 / (rrfK + lexicalRank) + effectiveVectorWeight / 100 / (rrfK + vectorRank)`（未进入的一路不计）。默认等权 50/50、`k=60` 与旧版等权 RRF 的排序完全一致；分数按权重比例缩放。去重仍以 `chunkId` 为键，两路命中同一片段只保留一条并同时记录两路排名。

## 模式依赖与失败语义

| 模式 | 查询向量/模型 | 全文召回 | 向量召回 | 必要依赖 |
|---|---|---|---|---|
| `lexical` | 不请求，不需要模型 | 执行 | 跳过 | 已发布的活动索引代 |
| `vector` | 请求一次（受缓存复用） | 跳过 | 执行 | 已授权 provider、匹配指纹的活动索引代 |
| `hybrid` | 请求一次（受缓存复用） | 执行 | 执行 | 已授权 provider、匹配指纹的活动索引代 |

- 纯全文模式在 provider 为 `null` 或模型配置无效/未授权时仍可检索；`meta.embedding.required=false`，provider 字段可为 `null`，请求/文本计数为 0，不发出查询向量调用。
- 纯向量与混合模式缺少 provider 返回 `EMBEDDING_NOT_CONFIGURED`；provider 与活动索引不匹配返回 `INDEX_FINGERPRINT_MISMATCH`；没有活动索引代返回 `INDEX_NOT_READY`。任何失败都不静默切换为纯全文或其他模式。
- MCP 仍执行原有准入：provider 配置存在但缺少外发授权等错误在 `vector`/`hybrid` 下返回原始错误信息；纯全文不依赖该准入，但不会扩大到其它模式。管理端搜索与 MCP 使用同一 `AtlasReader` 和同一持久化配置。
- 结果仍校验集合、文档状态、当前版本和原始字符区间；查看来源继续通过 `documentId`、`chunkId`、`documentVersion` 与 `startOffset`/`endOffset` 定位并读取。

## 离线基准

基准脚本：`packages/atlas/test/support/retrieval-benchmark.ts`。默认复用仓库 `experiments/atlas-poc/fixtures` 的固定合成语料与查询（12 篇、36 段、13 题），可用 `--corpus`、`--queries`、`--recordings`、`--repeats` 指定其它离线夹具或录制向量；输出仅写 `.test-artifact/atlas/retrieval-benchmark/`，不提交语料、凭据或缓存。本次不调用任何外网模型。

复跑命令：

```bash
node packages/atlas/test/support/retrieval-benchmark.ts \
  --recordings experiments/atlas-poc/fixtures/recordings/bge-m3.jsonl
```

参数固定为每路候选 50、返回 10、无 rerank、生成调用 0；查询向量先预热一次缓存，P95 为本地 SQLite 检索耗时（不含云端推理）。配置对照：

- `baseline-equal-k60`：混合，50/50，K=60（原版排序）
- `pure-vector`：纯向量，K=60（纯模式权重 0/100）
- `candidate-30-70-k5`：混合，全文 30 / 向量 70，K=5（仅候选，未改默认值）

2026-12-17，Linux x64，Node v24.22.3，基线 `44468d5e`；使用仓库既有 Cloudflare BGE-M3 合成夹具录制向量离线回放（不是真实 pilot 语料）：

| 配置 | Top1 | Top3 | Hit@10 | Recall@10 | MRR | P50 ms | P95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|
| baseline-equal-k60 | 0.846 | 1.000 | 1.000 | 1.0000 | 0.9231 | 2.31 | 4.63 |
| pure-vector | 0.692 | 0.923 | 1.000 | 1.0000 | 0.8269 | 1.98 | 4.43 |
| candidate-30-70-k5 | 0.692 | 1.000 | 1.000 | 1.0000 | 0.8462 | 2.08 | 4.34 |

按语言分组：

| 配置 | 语言 | Top1 | Top3 | Hit@10 | Recall@10 | MRR |
|---|---|---:|---:|---:|---:|---:|
| baseline-equal-k60 | zh | 1.000 | 1.000 | 1.000 | 1.0000 | 1.0000 |
| baseline-equal-k60 | en | 1.000 | 1.000 | 1.000 | 1.0000 | 1.0000 |
| baseline-equal-k60 | mixed | 0.600 | 1.000 | 1.000 | 1.0000 | 0.8000 |
| pure-vector | zh | 1.000 | 1.000 | 1.000 | 1.0000 | 1.0000 |
| pure-vector | en | 0.500 | 1.000 | 1.000 | 1.0000 | 0.7500 |
| pure-vector | mixed | 0.600 | 0.800 | 1.000 | 1.0000 | 0.7500 |
| candidate-30-70-k5 | zh | 1.000 | 1.000 | 1.000 | 1.0000 | 1.0000 |
| candidate-30-70-k5 | en | 0.500 | 1.000 | 1.000 | 1.0000 | 0.7500 |
| candidate-30-70-k5 | mixed | 0.600 | 1.000 | 1.000 | 1.0000 | 0.8000 |

回退样例（相对 baseline 的首个相关片段排名）：

- `pure-vector`：`q-en-rate` 1 → 2；`q-en-webhook` 1 → 2；`q-mixed-scope` 2 → 4。
- `candidate-30-70-k5`：`q-en-rate` 1 → 2；`q-en-webhook` 1 → 2。

### 实现验证

本次工作环境（Linux x64，Node v24.22.3，`better-sqlite3` 本地重建，未执行真实云端调用）：

```text
pnpm --filter @ui-chat-mira/atlas typecheck -> passed
pnpm --filter @ui-chat-mira/atlas test -> 73 tests, 73 pass
  (test/retrieval-policy.test.ts 10 tests, test/mcp.test.ts 7 tests)
pnpm --filter @ui-chat-mira/atlas smoke -> FTS5/sqlite-vec reopen, integrity ok
pnpm --filter @ui-chat-mira/server typecheck -> passed
server vitest src/atlas/{admin,model-config,host}.test.ts -> 27 tests, 27 pass
pnpm --filter @ui-chat-mira/desktop typecheck -> passed
desktop vitest Atlas Search/Settings/Workbench + shared atlas API -> 31 tests, 31 pass
```

渲染层/服务端测试覆盖设置联动、非法值拒绝、持久化/恢复、模型调用计数、单路缺失、并列、空结果、去重、跨集合确定排序、来源区间/版本定位与生效参数。测试使用测试注入或录制向量，不调用收费模型；Electron 实机交互与真实 pilot 回放仍属未测项，需维护者在 pilot 环境补测。

### 抽样限制与结论边界

- **未取得 pilot 缓存**：工作环境没有 #660 描述的 pilot 1,000 段、100 题缓存，本次没有执行该回放；以上是仓库固定合成夹具（36 段、13 题）的离线回放，不能代表 pilot 或真实全库质量。
- 结果使用既有合成语料上的 BGE-M3 录制向量，只证明检索策略实现、参数作用与评估脚本可复跑；样例极小且标签为合成标注，不能据此裁定默认权重或宣称 30/70、K=5 更优。维护者应在 pilot 缓存上复跑后再决定默认值；本项默认与恢复默认保持等权 50/50、K=60。
- 查询向量缓存已预热，P95 仅代表本地检索与 SQLite 访问，不代表真实模型或生产数据规模；没有执行真实云端调用、Windows 或 Electron 打包验收。
