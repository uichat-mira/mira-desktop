---
status: current
owner: atlas / runtime
last_verified: 2026-12-27
layer: wiki
module: Atlas
feature: AtlasRuntimeTruth
doc_type: current-snapshot
canonical: true
related:
  - atlas/README.md
  - atlas/ATLAS-04B-management-api.md
  - atlas/DSK-048-collection-index.md
  - atlas/DSK-049-retrieval-policy.md
  - architecture/builtin-mcp.md
  - CURRENT_PRODUCT_TRUTH.md
---

# UIChat Mira Atlas（知屿）当前真相

> 本页只记录当前代码可核对的 Atlas 知识资产、索引、检索、模型配置与接入边界。旧 Knowledge Base / RAG 已退役，只作历史参考，不再属于当前知识系统。

## 1. 结论先说

知屿（Atlas）是 Mira 的本地知识管理与检索域：**人类组织知识，Agent 发现、检索并阅读原文**。Atlas 不生成回答，不管理对话，也不绑定特定模型或 Agent 框架。

当前真实链路：

```text
Collection / Document / DocumentVersion
  -> 文本规范化与切片
  -> 已选择的本机模型或已授权的云端模型
  -> FTS5（CJK bigram）+ sqlite-vec 索引代
  -> 加权 RRF 检索
  -> AtlasReader
  -> /atlas 工作台 / 本地管理 API / 内置 MCP / 独立 stdio MCP
```

必须区分：

```text
导入或编辑成功
!= 索引 ready
!= 检索命中
!= Agent 获得可引用的来源

连接器自检成功
!= 当前账号已授权 Agent Access
!= 本轮 Agent 一定发现或调用工具
```

## 2. 数据边界与核心对象

- Atlas 是独立包 `packages/atlas`，拥有自己的 SQLite 数据库与入口；桌面端只通过后端管理 API 或 MCP 消费，不直接读数据库。
- 集成宿主把数据库放在应用数据根下的 `atlas/atlas.sqlite`；独立 CLI / stdio MCP 必须显式提供 `--db` / `--data-dir` 或对应环境变量，没有隐式默认库。
- 数据库使用 `application_id=ATLS` 与版本化 schema（当前 v5），拒绝未知版本、无版本或异源数据库；迁移在事务中执行，失败回滚。
- **Collection**：资料集合；系统集合 `atlas-uncategorized`（未分类）在管理宿主初始化时幂等创建，不可改名、禁用或删除；非空集合删除返回 `CONFLICT`。
- **Document**：当前原文、规范化文本、来源信息、状态与 `contentVersion`；来源可以是用户上传的 Markdown/TXT、粘贴或新建。**DocumentVersion** 保存不可变历史版本。
- **IndexGeneration**：一次完整索引发布；`indexTarget`（当前目标）与 `activeGeneration`（当前生效索引代）分开，模型/指纹/分块策略变化时整套重建并原子切换。
- **index_requests**：业务投递意图与发布回执；原生 Durable 的任务状态通过公开 native storage API 观察，不复制第二套任务账本。
- 管理导入只接受用户提供的 Markdown / TXT 文本：单请求最多 50 项、16 MiB 请求体、单文档 2 MiB 与 1,000,000 字符、标题 300 字符、文件名 255 字符。不扫描服务器文件系统，不支持 PDF/Office 或其他任意格式解析。

## 3. 索引与检索

### 索引

- 索引任务由 Pi Durable 1.8.0 的原生 Task 执行，不共享 Mira Agent 的 Harness，也没有第二个 scheduler、lease 或心跳系统。
- 集成宿主 `AtlasHost` 同一时刻只准入一个 driver；worker thread 负责切片、向量缓存、暂存与发布，网络 I/O 由宿主持有授权后执行。启动、资产变更和显式恢复会唤醒同一 driver。
- 支持显式 `rebuild / resume / cancel / retry`；启动只恢复已持久化工作，不为失败或已取代请求制造新 attempt。取消与恢复的返回值只表示请求已受理，最终以原生任务与业务回执为准。
- 已发布但尚未写回原生终态时读取已提交回执；旧代在无集合引用后清理，向量缓存独立保留。独立 CLI/MCP 不启动常驻守护进程；应用退出后不承诺后台继续运行，下一次启动恢复可恢复任务。
- 详细生命周期与崩溃恢复合同见 [[atlas/DSK-048-collection-index]]。

### 检索

- 词法索引使用 FTS5（CJK bigram），向量索引使用 sqlite-vec；同一数据库同一时刻只服务一个活动 Embedding fingerprint。
- 全局检索策略持久化在共享数据库的 `meta.retrieval_policy`，管理端搜索、设置和 MCP 读取同一份配置，修改立即生效，不触发索引重建或改变模型指纹。
- 支持 `hybrid`、`lexical`、`vector`；混合模式使用加权 RRF，默认等权 50/50、`rrfK=60`、每路候选 40、默认返回 **5** 条（最大 20）。调用方显式 `limit` 覆盖策略默认值；自定义候选数每路取 `max(candidateLimit, effectiveLimit)`，上限 200。
- `lexical` 不需要 Embedding Provider，也不请求查询向量；`hybrid` / `vector` 需要已授权 Provider 与匹配指纹的活动索引代。缺少依赖时明确返回 `EMBEDDING_NOT_CONFIGURED`、`INDEX_FINGERPRINT_MISMATCH` 或 `INDEX_NOT_READY`，不会静默切换模式。
- 搜索范围为全局或显式集合列表；不可用集合返回 `SCOPE_NOT_ACCESSIBLE`，不扩大为全局。结果包含集合、文档 ID、版本、分块 ID、原文 UTF-16 偏移与有界片段；读取来源时续读偏移必须绑定 `documentVersion`，版本变化返回 `SOURCE_CHANGED`。
- Rerank 当前固定为 `not_configured`；Atlas 不调用生成模型，`meta.generation.calls` 为 0。详细策略见 [[atlas/DSK-049-retrieval-policy]]。

## 4. 模型配置与文本外发

- Atlas 使用**独立的加密 Embedding 模型设置**，不读取全局语言模型绑定，也不进入全局模型角色选择器。
- 桌面版可选择本机 BGE-small-zh-v1.5（512 维）。本机无需外发授权或密钥。与记忆共用按需启动的推理子进程，分开维护向量、索引、检索策略和授权。升级时保留原配置，包括未配置、已授权和已撤销状态。只有主动变更模型指纹才会安排换代，原文保留。切到本机会替换原云端配置，再切回需重新填写凭据并授权。
- 云端支持 Cloudflare Workers AI 与 OpenAI-compatible Embedding；配置包含 provider、model、dimensions、endpoint、credential 与显式 `allowCloudTextEgress`。凭据用 AES-256-GCM 加密保存，读取接口不返回明文。
- 保存配置会清除之前的“连接已验证”状态；显式连接测试只向 Provider 发送固定合成测试文本，不代表真实文档质量。启动与「重新自检」只验证本地依赖，不探测云端凭证。
- 授权撤销或配置变更先撤销旧 Provider 的准入，再异步切换；旧请求可能已经到达 Provider，但后续批次会被 fencing。纯 `lexical` 检索不需要模型或外发授权。

## 5. 产品入口与接入面

### 桌面工作台

- `/atlas` 是独立工作台（StandaloneWorkspace），包含「资料 / 检索 / 设置」三个面；连接器目录「内部」可进入知屿。
- 资料管理、文档导入/编辑/版本、集合管理、检索与设置都通过本地管理 API 完成，不直接读取 SQLite。
- 检索来源可从对话中的文档引用打开精确版本；运行中不展示未验证的模型/索引质量承诺。

### 本地管理 HTTP API

- 路由位于 `/atlas/*`（不带 `/api` 前缀），使用统一响应 envelope；所有管理路由要求**当前有效的本机登录浏览器 profile token**，拒绝远程设备、Cloud caller 与普通 JWT。
- 主要分组：`/atlas/collections`、`/atlas/documents`（游标分页、版本、导入、启停、删除）、`/atlas/search`、`/atlas/read`、`/atlas/retrieval`、`/atlas/index`、`/atlas/model`、`/atlas/agent`。
- 详细契约与边界见 [[atlas/ATLAS-04B-management-api]]；该页是 04B.1-C 的实现证据，当前产品状态以本页为准。

### MCP

- **内置 MCP 连接器** `builtin~atlas` 使用进程内传输，向当前本地对话暴露只读工具 `atlas_list / atlas_search / atlas_read`（`atlas-mcp/v1`），不提供写入或管理工具。
- 进入 Agent 工具面需要同时满足：宿主与协议自检成功、Embedding 配置已验证、至少有一个含文档的可用集合、索引检查通过，并且当前本地登录账号显式开启 Agent Access（`GET/PUT /atlas/agent`、`POST /atlas/agent/check`）。连接器存在或自检成功不等于自动授权。
- 内置 MCP 的调用仍需经过 Pi 工具发现、Mira Harness 的授权/审批与工具范围校验；它不能绕过云端的 `settings.allowCloudTextEgress`，也不把资料自动发送给对话模型，除非当前会话拥有该工具并实际调用。
- **独立 stdio MCP** `atlas-mcp` 使用显式数据库路径与独立进程环境，提供同一组只读工具；它不依赖桌面进程，也不共享桌面加密配置。独立客户端必须自行配置 Embedding Provider 与外发授权。

## 6. 与旧 Knowledge Base / RAG 的关系

- 旧 Knowledge Base 的路由、service、桌面工作台与 RAG 执行链已移除；旧表只在后端启动时以 `historicalOnly` 方式保留，用于历史数据与历史来源读取，不提供当前知识能力。
- 带旧 `knowledgeBaseId` 的对话/绑定会被拒绝；旧 RAG Chat、旧企业微信知识问答与旧评测不属 Atlas 当前合同。
- Atlas 不迁移旧知识库数据，也不提供旧检索兼容层。旧文档仅保留为历史参考。

## 7. 已知边界与未验收项

- 当前是**本地单用户**数据边界，没有多用户 ACL、跨设备同步或云端知识库。
- 一个数据库同一时刻只服务一个活动 Embedding fingerprint；模型切换需要完整重建并原子切换。切换/回退前需备份一致快照并遵循 DSK-048 的升级边界。
- 中文词法为显式 CJK bigram，单字查询、词典分词与专有名词召回弱于词典方案。
- Rerank 未实现，当前只有 `not_configured`；Atlas 不生成答案，也不替代对话模型。
- 管理 API 仅限本机 fresh login；内置 MCP 仅限当前本地账号的对话；独立 stdio MCP 需单独安装和配置。
- Windows、正式打包、真实云端模型、生产规模与真实检索质量尚未作为当前验收结论；已有验证以 `packages/atlas`、宿主测试和合成夹具为主，不能替代真实模型/正式包验收。
- 旧 Knowledge Base 的文档、表与历史报告只作追溯，不得作为 Atlas 当前能力证据。

## 8. 代码与验证锚点

- 独立包与数据底座：`packages/atlas/src/`（`store.ts`、`manager.ts`、`reader.ts`、`retrieval-policy.ts`、`mcp.ts`、`mcp-bin.ts`、`native-index.ts`）。
- 宿主与产品装配：`server/src/atlas/`（`host.ts`、`admin-service.ts`、`admin-routes.ts`、`model-config.ts`、`model-routes.ts`、`builtin.ts`）。
- 桌面入口：`desktop/src/features/Atlas/`、`desktop/src/shared/api/atlas.ts`。
- 内置 MCP 装配：`server/src/mcp/builtin.ts`、`server/src/mcp/connector-packages.ts`。
- 回归：`packages/atlas/test/*.test.ts`、`server/src/atlas/*.test.ts`、`desktop/src/features/Atlas/__tests__/*`、`server/src/mcp/builtin.test.ts`。
- 2026-12-21 本次文档审计复跑 `pnpm --filter @ui-chat-mira/atlas test`：74 tests / 74 pass。其他历史验证数字见各实现报告；不得把历史测试数当成当前验收。
