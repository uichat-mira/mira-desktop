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
  - ../../packages/atlas/README.md
---

# ATLAS-02 独立工程与数据底座（候选验证报告）

本报告对应 Issue #592，交付基线 `251c0730e6a10dad9b179b129d90e487d6a88365`（`dev`）。实现位于 `packages/atlas`，是候选实现与验证记录，不代表 Issue 已验收，也不包含 ATLAS-03 的 MCP/检索服务发布。

> 以下首轮、第二轮内容为历史候选证据；当前合同以第三轮记录、packages/atlas/README.md 和代码为准。

## 1. 交付范围

| 面 | 位置 | 状态 |
|---|---|---|
| 独立 package 与运行入口 | `packages/atlas/package.json`、`src/cli.ts` | 已实现 |
| 显式数据目录与配置 | `src/config.ts`、`src/runtime.ts` | 已实现；无隐式默认路径 |
| 版本化事务迁移与数据库身份 | `src/db.ts` | `user_version=1`、`application_id=ATLS`、拒绝未知/更新 schema |
| Collection / Document 管理 | `src/store.ts`、`src/manager.ts` | CRUD、状态、统计、MD/TXT、版本历史、停用/删除 |
| FTS5 + sqlite-vec 共享索引代 | `src/store.ts`、`src/tables.ts`、`packages/vector/src/tokenizer.ts`、`src/chunker.ts` | 每代独立虚拟表，原子切换，旧代删除 |
| 持久索引任务 | `src/store.ts`、`src/manager.ts` | 排队、claim/lease、失败、重试、重启恢复、过期提交拒绝 |
| Embedding provider | `src/embeddings.ts`、`packages/vector/src/cloud.ts` | Cloudflare / OpenAI-compatible、响应校验、无凭证 fail-closed、内容寻址缓存 |
| 只读消费接口 | `src/reader.ts` | `listCollections/search/read/stats`，供 ATLAS-03 使用同一数据库 |
| 真实 runtime smoke | `src/smoke.ts`、CLI `smoke` | FTS5/sqlite-vec 加载、写入、重开、integrity |
| 自动化测试 | `test/` | 32 个测试 |
| 文档 | `packages/atlas/README.md`、本报告 | API/schema/生命周期/限制 |

未修改 `desktop`、`server`、`core`、`electron`、Agent/Pi/Harness、旧知识库/RAG、产品构建、CI 或部署流程。根 `pnpm-workspace.yaml` 无需修改（`packages/*` 已包含本包）；`pnpm-lock.yaml` 仅由 `pnpm install` 生成新增 importer。

## 2. 关键合同

### 2.1 Schema

- `schema_migrations` + `PRAGMA user_version` 是迁移真相；`application_id` 与 `meta.database_id` 是数据库身份。
- 原始资产（`collections/documents/document_versions`）与派生索引（`index_generations/chunks/fts_g_*/vec_g_*`）分表；失败任务不删除原始资产。
- `chunks.start_offset/end_offset` 始终指向**原始 `documents.content`**；测试覆盖 CRLF、中英文混排，并断言 `content.slice(start,end) === chunk.text`。

### 2.2 索引代与写一致性

- 管理写入使用 `BEGIN IMMEDIATE`；资产变更与 queued job 在同一事务。
- Embedding 在写事务外执行；提交事务复核 claim、lease、provider fingerprint/model/维度、文档集合、每个 `content_version` 与访问状态。
- 成功后写入新代的 chunks/FTS/vec，原子切换 `active_generation`，删除旧代派生表。
- 失败（provider、source 变化、claim 过期）保留最后完整代；检索对 chunk 再校验当前文档版本与状态。
- 模型切换要求新 fingerprint 完整重建；切换完成前旧模型索引不被新模型使用，旧模型 fingerprint 的读取在切换后得到 `INDEX_FINGERPRINT_MISMATCH`。

### 2.3 任务生命周期

- 状态：`queued → running → succeeded | failed`；失败任务可显式 `retry` 回到 queued。
- 同一 fingerprint 最多一个 queued job；claim 使用短事务 + lease。
- 过期 running claim 在打开数据库/显式 recover 时标记 `INTERRUPTED`；有效 lease 的其他进程不被抢占。
- 过期或已被恢复的 worker 提交得到 `JOB_CLAIM_LOST`；文档版本竞争得到 `SOURCE_CHANGED`，不会覆盖更新版本。

## 3. Provider 与安全

- `createEmbeddingFromEnv` 只接受显式 `ATLAS_EMBED_PROVIDER=cloudflare|openai-compatible`；必须同时 `ATLAS_ALLOW_CLOUD_TEXT_EGRESS=1` 才允许云端文本外发。
- 缺配置/缺凭证/未知 provider → `EMBEDDING_NOT_CONFIGURED`，不发起网络请求；响应数量/维度/数值/索引顺序不合法 → `EMBEDDING_FAILED`。
- 错误响应体不进入异常；持久化失败原因截断到 500 字符并脱敏 `sk-*`、Bearer、key/token/secret 片段。
- 测试用确定性哈希 provider 位于 `test/support/`，生产 `src/` 无假模型、mock 默认或 silent fallback。
- 未提供真实凭证，未执行 live Cloudflare/OpenAI-compatible 调用；本报告不把合成向量当作真实语义质量。

## 4. 验证证据

运行环境（本次 Worker）：

| 项 | 值 |
|---|---|
| Runner | GitHub Hosted Runner, linux-x64 |
| Node | `v24.22.3` |
| SQLite | `3.54.1`（`node:sqlite`，内置 FTS5） |
| sqlite-vec | `0.1.9` |
| Desktop 锁定 runtime | Node `26.13.1`（未在本机执行） |
| pnpm | `9.12.0`（corepack） |

命令与结果：

```text
corepack pnpm install --filter @ui-chat-mira/atlas --ignore-scripts --no-frozen-lockfile
  -> success; 新增 packages/atlas importer

corepack pnpm install --ignore-scripts --frozen-lockfile
  -> success; lockfile up to date, 7 workspace projects

corepack pnpm -r --workspace-concurrency=1 typecheck
  -> exit 0; 6 of 7 workspace projects (atlas/core/docs-site/desktop/server)

corepack pnpm --filter @ui-chat-mira/atlas typecheck
  -> exit 0

corepack pnpm --filter @ui-chat-mira/atlas test
  -> 32 tests, 32 pass, 0 fail

corepack pnpm --filter @ui-chat-mira/atlas smoke
  -> exit 0; fts5 loaded/matched, sqlite-vec loaded/nearest, reopen matched, integrity ok
```

未运行完整 `pnpm check`：它包含与本包无关的 Electron/browser-host、原生 `better-sqlite3` 和产品运行时检查；本次使用 `--ignore-scripts` 安装依赖且未修改产品运行时、打包或 CI，因此这些检查不在本卡证据范围内。根 workspace 的 TypeScript 递归检查已通过。

测试覆盖：

- `contracts.test.ts`：CJK bigram、CRLF 原文偏移、fingerprint 组成、无配置 fail-closed、两种 provider 的非成功响应/错误响应/顺序/维度/非零校验；
- `schema.test.ts`：初始化、重开身份稳定、迁移不重复、更新 schema/外库/异 application id 拒绝；
- `management.test.ts`：集合 CRUD/状态/统计/安全删除、MD/TXT 原文与来源、版本历史、元数据更新不重建、停用/删除；
- `indexing.test.ts`：真实 FTS5/sqlite-vec 建代、两个集合检索、原文偏移、重开、禁用/删除过滤、增量编辑与缓存、失败保留旧代并可重试、失败模型切换保留旧代、成功模型切换与旧指纹拒绝；
- `concurrency.test.ts`：两个独立 CLI 进程写同一 DB、版本竞争下 `SOURCE_CHANGED`、过期 claim 跨进程恢复后旧 worker 提交失败、重启后 `INTERRUPTED` 可重试；
- `smoke.test.ts`：真实 runtime smoke、CLI init 身份稳定、CLI smoke、拒绝覆盖非 smoke 数据库。

测试运行产物在仓库根 `.test-artifact/atlas/tests/`，未提交数据库及 WAL/SHM 文件。

## 5. 已知缺口与未验证项

| 项 | 状态 | 影响 |
|---|---|---|
| Node `26.13.1` 实际运行 | 未执行（Runner 为 24.22.3） | 需在 CI/Desktop runtime 复验；API 使用 `node:sqlite`/类型擦除入口 |
| macOS / Windows 实机 | 未执行 | sqlite-vec 二进制、路径、打包成本未知 |
| 打包产物 | 未执行 | 本卡不接产品打包；需要后续把 runtime/扩展纳入打包设计 |
| 真实 provider live 调用 | 未执行（无授权凭证） | adapter 合同已测，真实延迟/限流/账单/质量未验 |
| 生产规模 / 真实语料 | 未执行 | 仅两个测试集合、固定 fixture |
| 中文分词质量 | 仅 bigram 基线 | 单字、词典词、专有名词可能弱于 ICU/词典 |
| 多用户 ACL / 权限模型 | 未实现 | 当前是本地单实例 collection/document 访问状态 |
| ATLAS-03 MCP / 全量检索服务 | 不在本卡 | 只读 API 与共享 DB 已就绪，MCP 工具与发布未实现 |
| 产品级 `pnpm check` | 未执行 | 本包独立于产品构建；根检查需完整 desktop/server 依赖与既有环境 |

## 6. 后续接入建议

1. ATLAS-03 直接使用 `AtlasReader` 或同一 schema 实现 MCP `list/search/read`，不复制数据库。
2. ATLAS-04 通过 `AtlasManager`/CLI 相同语义实现管理界面；索引任务由显式 worker 驱动，不新增守护服务。
3. ATLAS-05 在维护者提供授权配置后补真实 provider、macOS/Windows、真实语料与打包验证。


## 第二轮整改证据（候选，未验收）

基线 dev 3ef55ed04aba95688124170ba5fe790358c682f7；第一轮整合提交 e914e9624251b657354f64de3e34801585e8aa6f。
Mac Apple Silicon，Node 26.13.1，pnpm 9.12.0，SQLite 3.54.1。

- 持久化 index_target / claim 双重 fencing，A→B→A 不复活旧执行；旧目标编辑只入队当前目标。集合恢复与文档重新激活触发重建。Reader 的 list/read 不依赖模型。
- FTS 与向量查询在候选数量限制之前过滤失效文档、集合及版本；并发冷库初始化和单目标单 claim 验证通过。
- 复用 Pi Schema 1.8.0 验证持久化目标及 embedding 响应。OpenAI-compatible 复用 AI SDK 7.0.16 与 adapter 3.0.5 的 embedMany，32 条串行批次；Cloudflare 保留原生端点，10 条串行批次。严格排序、完整性、维度、取消、错误脱敏及请求预算不被 SDK 替代。未调用真实云模型。
- 曾尝试直接固定 Zod 3，但 pnpm 会改动其他包的绑定，已撤销；最终 lockfile 由 pnpm 生成，相对于 dev 只新增 Atlas importer 及其 SDK peer snapshots。

### 原生 Durable 决策门

使用已安装的 Pi Durable / Chord / Pi AI 1.8.0，零生成模型；独立 SQLite 测试库前缀隔离；业务意图落库后、native admission 后、业务发布后均模拟进程退出。defineDoc 与 createTask 同一 native commit 记录映射，恢复复用同一 native task ID（实测 ID 8），幂等发布只有一条记录；竞争 driver mutex、取消、失败与 integrity 均通过。脚本 test/support/pi-native-task-probe.mjs，须显式指定 PI_PROBE_PACKAGE_JSON 指向已安装 Pi 依赖的 server/package.json，仅写 .test-artifact/atlas/。

两次观察到恢复期间 waitForTask 返回 pending；随后读到 completed。当前 scheduler 在恢复尚未载入 live map 时可直接返回持久化记录，故不能将 waitForTask 返回值无条件视作终态。探针有有界观测轮询，仅用于验证，不作为生产补丁。共用物理 SQLite 文件不意味着两套事务原子；原生任务接入仍须真实 Atlas 事务中的意图、native admission、发布回执与恢复不变量验证。当前生产候选保留唯一既有索引执行路径，没有并行第二套调度器，不宣称 Pi Durable 已接入或已获例外批准。

### 验证与缺口

- 冻结依赖安装、Atlas check：40/40，typecheck 通过，FTS5 与 sqlite-vec 匹配为 true，integrity ok（.test-artifact/atlas/round2-check-final.log）。
- 根 pnpm check 已尝试（此前 lockfile / ignore-scripts 安装环境），触界 observation suite 因 better-sqlite3 原生绑定未构建失败，未获得全仓通过证据；最终 lockfile 尚未完成全仓 check。
- Windows、真实云端 embedding、生产规模、首轮候选库迁移未验证。缺少 index_target 的首轮候选库需显式 requestIndex。
- 本轮修复提交是可复审候选，不代表 #592 已验收。禁止自动合并或关闭。


## 第三轮：Pi Durable 正式接管（候选未验收）

- 基线 e61a44a962760860357eb1f11b2017e7b6f9356b；正式唯一索引路径为 AtlasManager.runNextJob → src/native-index.ts → Pi Durable 1.8.0 Harness / defineTask / defineDocFamily / SQLite storage。旧 claim、lease、超时回收和 CLI recover 已移除。v2 将 index_jobs 替换为业务投递意图与发布回执 index_requests。
- OS SQLite driver mutex 仅约束单 active scheduler；原生 admission 文档按 requestId + attempt 寻址，与 createTask 同一 native commit。资产发布事务校验 nativeTaskId、attempt、target、源版本并保存回执；两次提交之间靠持久意图和幂等回执恢复，不宣称跨事务原子。
- 原生管理观察读取真实 Task 状态；storage read-only 模式因幂等迁移元数据写入而失败，管理接口使用 native storage，不启动 Harness。waitForTask 的提前 pending 返回使用原生 waitForIdle/getTask 有界复核，不另建调度器。
- Mac Apple Silicon / Node 26.13.1 / SQLite 3.54.1 / sqlite-vec 0.1.9 / pnpm 9.12.0，冻结安装、Atlas check：42/42、typecheck、FTS5/vec reopen、integrity ok。
- 真实子进程在 outbox 冻结、native admission、embedding 中、业务发布后四处退出并恢复；每个请求仅一个 native Task，真实 terminal completed。发布后恢复同一 generation ID，providerRequests=0。并发子进程返回 CONFLICT；运行中取消得到原生 aborted，重试新 attempt 和新 Task；崩溃后切换模型，旧 Task failed，不调用旧模型，新代成功发布。
- schema-v1.sql 历史 fixture 回归；另用 git archive e61a44a9 旧生产代码生成真实 v1 库，升级 v2 后身份、原文和原有效索引保持，旧 running 标 INTERRUPTED，queued 原生完成，integrity ok。
- lockfile 由 pnpm install、官方分支 lockfile merge、prefer-frozen-lockfile 生成；深比较确认其他 importer、既有 package/snapshot/settings 完全不变，含工具生成额外未引用 peer snapshots；全仓冻结安装通过。
- 全仓 pnpm check 初次在 better-sqlite3 原生绑定缺失处失败，另尝试 server scope 重建；Server 范围 rebuild 后实际加载 SQLite 3.53.1，重跑根 check 已通过此前触界失败位置，但 Cloud Account 测试进程长时间未退出，主动终止本次验证，未获全仓通过证据。最终 Atlas check 仍 42/42。Windows、打包、真实云端模型、生产规模未验证；无生成模型调用。未改 Agent、旧 RAG、CI、产品构建。
