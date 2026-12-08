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

## 1. 交付范围

| 面 | 位置 | 状态 |
|---|---|---|
| 独立 package 与运行入口 | `packages/atlas/package.json`、`src/cli.ts` | 已实现 |
| 显式数据目录与配置 | `src/config.ts`、`src/runtime.ts` | 已实现；无隐式默认路径 |
| 版本化事务迁移与数据库身份 | `src/db.ts` | `user_version=1`、`application_id=ATLS`、拒绝未知/更新 schema |
| Collection / Document 管理 | `src/store.ts`、`src/manager.ts` | CRUD、状态、统计、MD/TXT、版本历史、停用/删除 |
| FTS5 + sqlite-vec 共享索引代 | `src/store.ts`、`src/tables.ts`、`src/tokenizer.ts`、`src/chunker.ts` | 每代独立虚拟表，原子切换，旧代删除 |
| 持久索引任务 | `src/store.ts`、`src/manager.ts` | 排队、claim/lease、失败、重试、重启恢复、过期提交拒绝 |
| Embedding provider | `src/embeddings.ts` | Cloudflare / OpenAI-compatible、响应校验、无凭证 fail-closed、内容寻址缓存 |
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
