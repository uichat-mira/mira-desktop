---
status: current
owner: project-owner
last_verified: 2026-07-31
freshness_audited: 2026-09-19
layer: wiki
module: Project
feature: ProductTruth
doc_type: current-snapshot
canonical: true
related:
  - ENGINEERING_MEMORY.md
  - LANGUAGE_MODELS_CURRENT_TRUTH.md
  - ATLAS_CURRENT_TRUTH.md
  - AGENT_CURRENT_TRUTH.md
  - TOOL_CURRENT_TRUTH.md
  - harness/agentgraph-harness-protocol.md
  - skill/README.md
  - atlas/README.md
  - provider/README.md
---

# UIChat Mira 当前产品真相

> 这页只记录当前已经成立的产品事实、能力边界和阶段重点。愿景、POC、路线图和施工过程不能覆盖这里。

## 当前阶段

从 **2026 年 8 月**开始，UIChat Mira 进入功能稳定迭代阶段。

当前优先级：

1. 真实可用性与失败恢复；
2. 已有能力的回归测试；
3. 当前契约一致；
4. 可观测性、诊断与 Evidence；
5. 文档与实现保持同一份真相；
6. 小步、可验证、可回退的增量。

这不等于停止开发，而是停止用新功能掩盖旧能力没有站稳的问题。

## 产品定位

UIChat Mira 是一个 **本地优先、桌面优先、多 Provider 的个人 AI 工作台**。

产品主线不是 OpenAI-only，也不是单一聊天壳。当前工程同时容纳：

- Chat；
- 语言模型 / 模型接入；
- Atlas（知屿）/ 本地知识；
- Agent；
- Harness 与 Tool Runtime；
- MCP Host；
- Skill / SubAgent；
- 连接器、技能、渠道与独立运行时。

## 当前已经成立的能力

### 桌面运行与发布

- Electron 是唯一受支持的桌面壳层，Browser Preview 保留；
- 主项目提供统一开发、构建、校验和发布脚本；
- 桌面端是当前主要产品形态。

### Workbench 与原生 Browser（局部事实核对：2026-12-21）

- Workbench 已有 Thread 关联的 Surface/Tab、Main-owned Electron WebContentsView Browser Host 和 Browser Chrome（P3）；Browser Preview 不提供原生网页替身。
- P4.1 按本地账号实例隔离并持久保存 Browser Profile 的 Cookie/站点数据；P4.2 保存 Tab 的 URL/标题与布局 checkpoint；P4.3 提供导航/Native Carrier 失败恢复。网站登录期限不保证，恢复 Tab 不等于恢复 DOM、表单、JS heap 或 Agent 任务。
- 本地授权任务支持内置触界观察、交互与逐标签页人机接管。外接 Chrome 控制已退役。详见 [[architecture/README]]。

### 语言模型与模型接入

完整事实见 [[LANGUAGE_MODELS_CURRENT_TRUTH]]。

当前已经成立：

- 语言模型使用独立 `language-models` 域：账户级 `language_model_providers` 与 `main/utility` 绑定；不读取旧 Provider/ModelRoleConfig 语言角色；
- 支持 `openai-completions`、`openai-responses`、`anthropic-messages` 三种协议，底层使用 Pi AI 原生协议适配；
- Cloudflare Workers AI 是设置预设（Account ID 生成规范 endpoint），模型目录来自 Pi 内置目录；通用 OpenAI 协议从 `/models` 发现，Claude 从 `/v1/models` 分页发现；
- 接入商保存 endpoint、协议、加密 API Key 与模型目录；API Key 采用 AES-256-GCM，读取只返回 `hasApiKey`；修改 endpoint 或 protocol 必须显式处理密钥；
- 模型条目支持手工能力、Pi 能力模板、发现值与 `thinkingLevelMap`；能力解析按手工 > Pi 模板 > 发现 > Pi 目录；
- 设置 → 语言模型管理接入商与模型目录；设置 → 智能体管理 `main`/`utility` 两个独立绑定；未配置时不回退旧角色；
- 对话统一由 Durable Main/Child 使用 `main`；标题、记忆整理、显式线程摘要等辅助任务使用 `utility`；
- 模型发现、模型测试与视觉测试均为显式操作；测试只证明本次调用，不自动写入视觉能力；
- 旧 `/providers` / `/models` 等非语言 Provider API 仍保留，但当前有效角色仅 `voice`；旧六角色、旧 Provider 导出/导入不再适用于语言模型。

新安装的第一验收不是“接入商卡片出现”或“目录同步成功”，而是按 [[provider/FIRST_MODEL_SETUP]] 在设置 → 语言模型中保存接入商与模型、在设置 → 智能体绑定 `main`，并得到一条真实 Chat 回复。

当前已知边界：

- 当前 Pi 语言模型协议要求已保存 API Key；本地 Ollama / LM Studio 也不能留空；
- 没有隐式回退：`main/utility` 未绑定即明确失败，旧 `agentTask` / `task` 不再是回退路径；
- 模型目录同步、模型测试、视觉测试与真实业务调用是不同证据；模板与目录不是所有网关的完整能力证明；
- 当前模型选择是账户级 `main/utility`，不是 per-thread 模型绑定；
- 没有旧 Provider Proxy 的统一持久化调用 Observation 或成本汇总；测试返回 usage 不等于账单；
- 旧 `/providers/model-settings` 备份只包含遗留非语言（voice）配置，可能包含明文 API Key，不包含新语言模型配置；
- 真实商用网关、Windows、正式打包与长期稳定性仍需单独验证。

### Atlas（知屿）与本地知识

完整事实见 [[ATLAS_CURRENT_TRUTH]]。

当前已经成立：

- Atlas 是独立知识域与独立 SQLite 数据库（`atlas.sqlite`），不依赖旧 Knowledge Base/RAG，也不在 Atlas 内生成答案；
- 桌面 `/atlas` 工作台提供资料管理、检索和设置；连接器目录可进入知屿；
- 支持 Collection、Document、不可变 DocumentVersion、文档启停/删除与游标分页；系统「未分类」集合不可删除或禁用；
- 文档导入只接受用户提供的 Markdown / TXT 文本，管理 API 有批量、大小与字符数上限；不支持 PDF/Office 或任意格式解析；
- 索引使用 FTS5（CJK bigram）与 sqlite-vec，支持 `hybrid / lexical / vector` 检索与加权 RRF；默认等权 50/50、`k=60`、每路候选 40、默认返回 5、最大 20；
- 索引任务由 Pi Durable 1.8.0 原生任务驱动，宿主单 driver + worker thread，支持启动恢复与显式 rebuild/resume/cancel/retry；业务 `index_requests` 与原生任务状态分别保留；
- Atlas 使用独立的加密 Embedding 模型设置与显式云端文本外发授权，不读取全局语言模型绑定；纯 `lexical` 检索不需要模型；
- Agent 通过内置 MCP `builtin~atlas` 访问只读工具 `atlas_list / atlas_search / atlas_read`；还需本机账号显式授权、模型验证、非空集合与索引就绪；
- 独立 stdio MCP `atlas-mcp` 使用显式数据库路径，只读，不依赖桌面进程；
- 旧 Knowledge Base 绑定、旧 RAG Chat 和旧知识库工作台已退役；旧表只作历史保留，不迁移到 Atlas。

当前已知边界：

- 没有多用户 ACL，访问边界是当前本地数据库中的 active collection/document；
- 一个数据库同一时刻只服务一个活动 Embedding fingerprint，切换模型需要完整重建；
- 中文词法为 CJK bigram；Rerank 当前固定为 `not_configured`，Atlas 不调用生成模型；
- 旧 Knowledge Base 不迁移，也没有兼容层；
- Windows、正式打包、真实云端模型与生产规模尚未作为当前验收结论；
- Atlas 管理 API 只允许本机 fresh login，不开放远程设备或 Cloud；独立 stdio MCP 需自行配置数据库、Embedding 与外发授权。

### Evaluation（已退役）

Evaluation 已于 2026-12-09 随旧 RAG 与冗余工具工作台一起退役（提交 `03581bd20`）。当前没有评测中心、评测工作台、评测包、Run、指标或报告能力；旧路由、service、数据库初始化与桌面工作台均已删除，只保留历史文档与少量历史枚举/i18n 残留。

当前边界：

- 不再有 `evaluation` 语言模型角色或评测包生成入口；语言模型设置见 [[LANGUAGE_MODELS_CURRENT_TRUTH]]；
- 旧评测包、Run、指标、Markdown 报告与恢复合同均不是当前产品能力；
- 历史资料见 [[evaluation/README]]（退役说明）与 [[archive/evaluation/README]]；
- 当前知识资产与检索由 [[ATLAS_CURRENT_TRUTH]] 承担，不依赖旧评测或旧 RAG。

### Agent

完整事实见 [[AGENT_CURRENT_TRUTH]]。

当前已经成立：

- `AgentRun` 是产品运行真相；
- `AgentGraph` 是稳定门面；
- Pi Loop 是应用默认 Main Agent Runtime；
- LangGraph 是显式兼容与测试对照 Runtime；
- Main Planner 维护 global goal 与下一步；
- concrete tool 经过 Normalize / Policy / Harness / Evidence；
- bounded multi-step work package 可以通过 `delegate_task` 交给 Generic SubAgent；
- 任务型 Skill 可以把领域施工交给 Skill-owned SubAgent 或 deterministic Skill Flow；
- Parent 保留 approval、recovery、terminal contract 与最终交付；
- SubAgent 是单层、受控、task-local execution，不是开放式多 Agent 系统。

当前已知偏差：recoverable recovery exhausted 被 `dev` 实现为 terminal error，和 settled guarded-answer C contract 不一致；该问题尚未在本轮文档整理中修复。

### Harness / Tool / MCP

完整工具事实见 [[TOOL_CURRENT_TRUTH]]。

当前已经成立：

- Harness 是 registry、公共面、暴露、边界、审批、执行、结果和审计控制平面；
- 公共 Read 面是 `read / list / glob / grep`；
- 公共 Edit 面是 canonical `write / edit / delete / move`，四者统一经过 File Mutation Runtime；旧本地 mutation wrapper/runtime 已退出可执行 registry；
- Search 使用公共互联网 `web_search`；本地观澜已退役；
- `terminal` 是完整 host shell / PTY runtime，不是强隔离 sandbox；
- Managed Browser、内置触界和 External MCP 可以按真实 availability 进入工具面；
- Harness authority+readiness envelope 在 <=20 时全部作为 compact metadata catalog discoverable（无需 Tool Search），Planner 只对 Progressive Resolution 选中的 capability 的 Tool 披露 full schema，并受默认 8 步 disclosure budget 约束；<=20 与 >20 都运行 exact/structural/lexical 的确定性 selection，只有 genuine ambiguity 才复用一次 bounded cheap semantic Resolver，候选列表只保留给 trace/metadata，metadata-only Tool 不作为 callable Planner Tool；
- Mira 以 MCP Host 为主，external MCP 必须 connected、discovered、显式 Agent Access、approval 后执行；
- `delegate_task` 属于 Agent Runtime，不是普通 Harness Tool；
- Skill-private Runtime 不暴露给 Main Planner，也不能凭声明获得可用性。

当前已知 Tool 偏差：settled exact-invocation 审批口径包含 `toolCallId`，但 core matcher 当前只使用 `toolId + inputHash`；该问题本轮只记录，未修改 Runtime。

连接器入口为 `/extensions/connectors`。内置连接器展示知屿的自检状态与本机当前账号授权。我的连接器读取后端保存的 stdio 与 Streamable HTTP 服务，包括此前从市场添加的记录。配置保存、连接、能力发现、智能体授权分别判断。新导入服务默认未授权。GitHub 和 Notion 均从这里接入。桌面端不再同步第三方市场。Mira ID 云连接器仅有协议草案，见 [连接器契约](architecture/external-mcp-marketplace.md)。

### Skill

- Skill 是渐进式披露的领域能力包；
- SkillContext、ExecutionProfile、ToolExposure、Runtime readiness 与 Approval 是独立真相源；
- Context-only Skill 可以增强 Main Planner；
- Task Skill 可以使用 forked SubAgent；
- Stateful Skill Flow 是可选确定性 controller；
- V1 禁止 nested SubAgent 与 recursive delegation。

### Forge / 淬行

截至 2026-09-06，Forge 已作为 Mira 内部一级工程执行域接入，而不是独立 control-plane：

- Mira Server 在 `server/src/forge/**` 拥有 Forge runtime lifecycle、persistence、startup reconcile、Main Thread、Builder dispatch、Review 和 API routes；
- Desktop 产品入口为 **淬行**（`/forge`），标准 UI 与 Terminal View 共用同一份 `ForgeWorkspaceSnapshot`、typed API 和 orchestration；
- Forge Project Task Source 与 Forge Runtime Truth 分离；Mira 工程 work-item contract / outcome 由 GitHub Issue 持有，repository-native Task Card 只在 Forge 注册项目显式选择对应 task source 时作为领域输入，runtime 只保存执行引用与证据；
- Dispatch 是显式动作，当前保持全局单 active Builder；绑定 source Main Thread 时必须属于同一 project；
- Builder 正常完成只把 runtime task 推进到 `reviewing`，不等于 Repository PASS；
- Review 继续按 concrete SHA 绑定，只有当前 SHA 与 reviewed SHA 一致时才能执行 integration；
- terminal Builder result 会以 dispatch identity 幂等写入显式相关 Main Thread；下一次用户 turn 可消费新到达的 bounded handoff，Builder prose 不覆盖 authoritative runtime state；
- 当前 Mira runtime 不依赖旧 `:47831` standalone Forge server，也不需要 Forge 独立 package / lockfile / Vite build。

旧 T010、T015-T018 与固定源 work ledger 只作为 Forge 迁移时期的实现/验收证据追溯；它们不拥有当前 Mira Organization 的 work-item 状态或结果。Forge 当前 authority 与 Task Source 边界以 `forge/FORGE_CURRENT_CONTRACT.md` 和 Organization governance 为准。

### 独立能力与连接器

- 图像生成由能力页配置，仅通过智能体工具 `generate_image` 执行。
- 「洞见」智识进化库与剪藏已退役，升级时清除专属历史数据，保留共享附件文件。
- Computer Use 已有 managed browser、持久任务与 Evidence、模型执行器、审批和 Browser tools；
- 桌面朗读由「设置 → 语音」独立管理，macOS 和 Windows 支持系统语音及 OpenAI 兼容服务，Windows 另有 Piper；
- 文枢通过内置 MCP 提供文档能力，授权和依赖由「连接器 → 内置 → 文枢」管理。
- GitHub、Notion 通过[外部 MCP](architecture/external-mcp-marketplace.md)接入。企微智能机器人使用 Pi Channel，群 Webhook 单独配置。

## 当前不能这样宣传

以下说法不属于当前真相：

- “添加了语言模型接入商就一定可以聊天”；
- “模型目录同步成功就是完整健康检查”；
- “所有 OpenAI-compatible 服务行为完全一致”；
- “所有模型都天然支持 vision、image、tool 等全部能力”；
- “全局语言模型角色已经统一管理 Chat、Image 和 TTS”；
- “所有语言模型调用都可以准确显示 Token 与成本”；
- “`main` 未配置时会自动回退到 `utility` 或旧角色”；
- “模型测试通过就代表长期可用且账单准确”；
- “评测中心、评测工作台、评测包和评测 Run 仍是当前产品能力”；
- “评测模型仍在生成评测样本或承担 Judge”；
- “Evaluation 指标、报告或恢复合同仍是当前合同”；
- “旧评测 Run 可以恢复、取消或重跑”；
- “评测分数仍是上线 Gate 或专业正确性证明”；
- “Atlas 会生成答案或管理对话”；
- “Atlas 支持任意文档格式自动解析”；
- “导入成功就代表索引和检索已经可用”；
- “Atlas 的 Rerank 已经实现”；
- “Atlas 已经具备多用户 ACL 或远程访问”；
- “旧 Knowledge Base 会自动迁移到 Atlas”；
- “Atlas 索引任务在任何失败后都会自动恢复或重试”；
- “Atlas 就是 Mira 的长期记忆”；
- “Mira 已经是完整自主软件工厂”；
- “已经是成熟开放式多 Agent 平台”；
- “已经有 Agent V2、DAG scheduler 或并发 Agent 编排”；
- “所有 Skill 和 SubAgent 都可以获得任意工具”；
- “所有 Studio 都可以被企业接入点或 Agent 自动调用”；
- “已经完成通用长期记忆系统”；
- “已经完成强隔离 Sandbox”；
- “Terminal 只能在 workspace 内执行”；
- “external MCP 安装后自动获得 Agent Access”；
- “手机端、服务器端和网页端已经是正式交付形态”；
- “文档里写过的计划就是产品承诺”。

## 稳定迭代的判断标准

一个功能只有同时满足以下条件，才适合进入当前真相：

- 有真实产品入口；
- 有明确边界与失败语义；
- 有代码锚点；
- 有可重复验证；
- 有回归保护；
- 文档写清已实现和尚未实现；
- 不依赖施工线程口头结论。

语言模型还必须额外说明：

- 是接入商、模型条目还是 `main/utility` 绑定；
- 使用的协议、endpoint 与 API Key 是否已保存（不回显）；
- 模型能力来自手工、Pi 模板、发现值还是 Pi 目录；
- 当前账号的 `main` / `utility` 是否绑定，是否处于未配置状态；
- 目录同步、模型测试与真实业务调用分别证明了什么；
- 是否属于遗留非语言 Provider API（当前仅 `voice`）；
- 凭据与旧备份如何处理。

Atlas（知屿）还必须额外说明：

- 是 `/atlas` 工作台、本地管理 API、内置 MCP 还是独立 stdio MCP；
- Collection / Document / DocumentVersion 的状态，文档是否 active/enabled；
- 当前活动索引代与目标 fingerprint 是否一致；
- Embedding 身份、维度、外发授权与连接测试是否通过；
- 检索模式、权重、Rerank 状态与是否真实命中；
- 当前本地账号是否显式开启 Agent Access；
- 旧 Knowledge Base 仅作历史保留，不存在迁移或兼容执行。

Evaluation（已退役）还必须说明：

- 当前没有评测工作台、评测包、Run、指标或报告能力；
- 不得把旧评测文档、旧指标公式或旧模型角色作为当前实现依据；
- 历史资料只用于追溯，见 [[archive/evaluation/README]]。

## 真相优先级

1. 当前代码与可重复验证；
2. current-contract / current-snapshot；
3. 工程共同记忆；
4. 历史 task / review / project-control evidence；
5. design / plan / research / POC；
6. historical / superseded / archive。

代码和 settled contract 冲突时，必须同时公开当前行为与目标合同，不能用其中一个偷偷抹掉另一个。

## 维护规则

- 产品能力变化时先更新对应 current-contract，再更新这页；
- 新功能验证前只能进入 GitHub work-item 流程、验证证据或方案与实验；
- 当前文档超过 90 天未核验应显示过期；
- 无状态、无核验信息的文档进入待核验；
- 已知实现偏差必须写明影响与修复状态。
