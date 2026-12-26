---
status: planned
owner: runtime
last_verified: 2026-12-09
layer: raw-source
module: Agent / MCP / Harness
feature: CapabilityMcpConvergence
doc_type: research
canonical: false
related:
  - ../TOOL_CURRENT_TRUTH.md
  - ../AGENT_CURRENT_TRUTH.md
  - durable-main-governance-candidate.md
  - external-mcp-marketplace.md
  - ../atlas/PRD.md
  - ../remote-access/desktop-mcp-server-v1.md
---

# Mira 能力与 MCP 架构收敛：维护者方向与调查

> 历史研究说明（2026-12-21）：本文是 2026-12-09 的方向与调查记录，其中部分后续工作已经落地（Atlas 宿主、内置 MCP、统一客户端等）；当前事实见 [[ATLAS_CURRENT_TRUTH]]、[[TOOL_CURRENT_TRUTH]] 与 [[AGENT_CURRENT_TRUTH]]。本文不再代表当前实现状态。

2026-12-09。维护者已确认以下三个方向，本文为决策记录及后续工程调查入口，不是当前实现真相、施工授权、任务台账或验收结论。调查基线为 Desktop dev `c18abc294580375240297a4b48f3adf57e28d36e`（本机工作树与远端 dev 当时一致）；Pi 安装版本 1.8.0。组织规范 main revision 2026-09-16.2。

## 1. 已确认的三大方向

1. **核心能力独立于 MCP。** Mira 自己定义产品能力与工具集（Workspace、Terminal、Web、Browser 等），保留有价值的现有实现、工具语义与体验。逻辑上能力不是 MCP Server；物理上原生工具无需依赖 MCP client/server、协议握手或额外进程。MCP 工具可以成为能力的组成部分，但不把能力强制等同于协议服务。
2. **Mira 工具接入 Pi 原生运行体系。** Mira 定义工具合同、领域实现与产品治理，优先使用 Pi 的 Extension、Registry、ToolTask、原生工具披露和持久化执行。不是要求用 Pi 自带 CodingTools 替换 Mira 工具，也不是新建一套工具运行引擎。Pi 负责运行，Mira 负责治理，UChat 负责表达。
3. **统一 MCP 客户端，主智能体支持最新正式 MCP 协议。** 当前正式标准为 2026-07-28；内部标准 MCP 连接器与外部 MCP 共享一套消费实现。知屿（Atlas，部分工程文档称知语）作为首个验证对象，内部能力集合为另一首批受益者（受益于解耦和原生接入，而非强制 MCP 化）。Pi MCP 是优先候选，官方 TypeScript SDK V2 为对照；尚未裁决最终 SDK/transport。保留经证据证明仍有消费需求的旧版协议兼容。

维护者补充：已发出调用、结果不确定时不自动重试是治理愿景，而非不可改变的架构规则。尊重标准协议及 SDK 原生续步、明确执行前的协议恢复；实际副作用与不确定结果处理按风险和实验决定。此方向不自行修改既有批准的审批、权限或恢复合同。

**暂不做**：Child 专业角色/按任务能力配置、完整 DAG、额外工具调度器、全面替换业务工具、重新设计连接器页面、扩大远程权限、变更部署/发布。Child 沿用现行授权范围与原生发现机制。普通问答保持轻路径。

## 2. 产品概念与现状

| 概念 | 产品含义 | 现行证据 / 目标 |
| --- | --- | --- |
| Environment | 能力运行位置与环境边界 | 保留；Pi ExecutionEnv 可作为底层机制，不等于整个 Mira 环境 |
| Capability | 智能体能做什么；语义工具集合 | 保留独立定义，不作为 MCP Server |
| Tool | 具体操作及 schema/结果合同 | Mira 定义，Pi 原生运行；可由 Native 或 MCP 提供 |
| Connector | 管理外部或内部服务的连接、配置和授权 | 内部导航与真实连接记录现状不同；有真实 MCP 服务的连接器统一消费 |
| MCP | 标准模型上下文协议 | 只负责协议相关连接、发现、调用与服务出口，不是整个工具基础设施的代称 |

建议保留现有产品入口：连接器回答「连接了什么」，能力回答「能够做什么」。能力目录/就绪状态来自 Backend 的同一权威投影，不由 UI 重造准入逻辑。此为设计方向，不是批准的界面改稿。

## 3. 代码调查证据

以下路径相对于仓库根，均可在 [调查基线](https://github.com/uichat-mira/mira-desktop/tree/c18abc294580375240297a4b48f3adf57e28d36e) 核对。

> 实施注记（2026-12-09）：AGT-095 已把中立 tool core、内部工具实现及其领域实现从 `server/src/mcp/` 迁至 `server/src/tools/`；本节路径保留调查基线原貌，当前归属以代码为准。

| 代码锚点 | 观察 |
| --- | --- |
| [server/src/harness/registry.ts](../../server/src/harness/registry.ts) / [mcp/core/registry.ts](../../server/src/mcp/core/registry.ts) | Harness Registry 包装 MCP Core 的 toolMap/resourceMap；依赖方向反了。核心工具注册实际不需要标准 MCP。 |
| [harness/runtime.ts](../../server/src/harness/runtime.ts) | list/glob/grep/read、write/edit/move/delete/apply_patch、Web、Terminal、GitHub、触界等直接 registerTool；外部 MCP 动态注册。 |
| [harness/profiles/resolver.ts](../../server/src/harness/profiles/resolver.ts) | 已有 authored capability profiles 与 supportingToolIds。核心为 workspace_lookup(4)、workspace_edit(5)、web(2)、browser(12)、terminal_execution(1)；数字是蓝图成员数，不代表当前所有工具已就绪。 |
| [mcp/core/definitions.ts](../../server/src/mcp/core/definitions.ts) / [harness/invocations.ts](../../server/src/harness/invocations.ts) | 中立业务工具合同、权限、调用生命周期仍依赖 MCP 目录；仅搬目录不足以完成解耦。 |
| [mcp/external-tool-adapter.ts](../../server/src/mcp/external-tool-adapter.ts) | 协议工具投影为 Mira ToolDefinition，再进入 Registry；canonical ID 为 mcp:<serverId>:tool:<slug>。当前外部投影一律标 network/approval/longRunning；来源、transport、业务风险应分辨，不自动信任远端 annotations。仅 tool 被投影，resources/prompts 不等于工具。 |
| [mcp/external.ts](../../server/src/mcp/external.ts) | 已用 Pi MCP McpClient、StdioTransport、StreamableHttpTransport。协议由 Pi 自动协商。已验证 2025-06-18、2025-11-25 与 2026-07-28，连接详情显示实际版本。连接、发现、Agent Access、readiness 与实际调用分别校验。 |
| [agent/durable-runtime/governance.ts](../../server/src/agent/durable-runtime/governance.ts) | 已通过 defineExtension/defineTool 创建 run-local 原生注册与 deferred/tool_search；现有执行仍进入 Mira 治理/Harness，不能宣称全部原生化。 |
| [连接器](../../desktop/src/features/Extensions/Connectors/index.tsx) | Notion 通过外部 MCP 连接。连接状态和 Agent 使用权限分别记录。 |
| [useCapabilities.ts](../../desktop/src/features/Extensions/Capabilities/hooks/useCapabilities.ts) / [utils.ts](../../desktop/src/features/Extensions/Capabilities/utils.ts) | 内外工具数据在前端拼接，外部 readiness 部分在前端再推导；统一后台投影有实际产品价值。 |
| [mcp/routes.ts](../../server/src/mcp/routes.ts) / [routes/remote-mcp.ts](../../server/src/routes/remote-mcp.ts) | GET /mcp/tools、POST /mcp/invocations、/mcp/external/servers/* 是产品 API；POST /mcp 才是标准远程协议出口。不要因为路径同名而混淆。 |
| [remote-tool-gateway.service.ts](../../server/src/services/remote-tool-gateway.service.ts) | 远程出口消费同一 authored core scope，但仅准入 internal 且满足现有条件的工具。解耦可反转依赖，不能自动将所有内部/外部 MCP 暴露给 Mobile/Relay。 |

基线工作树 git ls-files 粗查（排除名称含 test / __tests__ 的文件）：mcp/tools 38、terminal 11、core 11、read 9、file-mutation 9、web 4。数字用于说明现有组织边界，不是可删除代码量或性能证据。

### 3.1 Child 当前边界（不扩大本轮）

[agent/delegation/contract.ts](../../server/src/agent/delegation/contract.ts) 的 resolveGenericChildCapabilityView 以父 Agent eligibleTools 为上限、父 exposedTools 仅作为初始披露参考；Child 可以发现父已授权但尚未披露的工具，排除通用委派工具本身。[durable-runtime/delegation.ts](../../server/src/agent/durable-runtime/delegation.ts) 已创建 task-local governed extension、绑定恢复指纹并动态检查父级权限。不是按具体任务组装专业能力的完整机制。

Pi 1.8.0 AgentState.extensions / tools / modelTools 可供将来使用，但本轮保留现状，不另建 Child 配置系统。modelTools 只约束模型可见范围，不是执行权限；tools 和治理仍需配合。

### 3.2 Atlas 首个真实验证对象

[Atlas PRD](../atlas/PRD.md) 要求独立知识领域、标准 MCP 消费、同一数据与索引，不依赖 Agent 或旧 RAG。现有 [packages/atlas/src/mcp.ts](../../packages/atlas/src/mcp.ts) 用官方 SDK v1 定义 atlas_list/search/read；[mcp-main.ts](../../packages/atlas/src/mcp-main.ts) 提供 stdio 入口；[server/src/atlas/host.ts](../../server/src/atlas/host.ts) 负责实际宿主配置、生命周期与 scoped access。当前 server factory 捕获 runtime，若简单长期绑定到可重配/关闭的 Host runtime 会有失效风险；需验证每次调用的有效 runtime 生命周期。

04B 真人体验/真实向量配置验证仍有缺口；05 独立打包及产品联合验证按原卡处理。不能为 Agent 接入随意读取用户凭据、改数据库、开放资料外发或造第二套知识服务。保留独立 stdio 的既有产品合同；同进程/HTTP/stdio 具体接入方式待 POC。

## 4. Pi 及业界实践：正反证据

本机已阅读实际安装的 `@earendil-works/pi-durable@1.8.0` 的 dist/harness/types.d.ts、define.d.ts、registry.d.ts、tools/index.d.ts、env/index.d.ts，以及 `pi-mcp@1.8.0` 的 client.js/client.d.ts。现有仓库还使用官方 `@modelcontextprotocol/sdk@1.29.0`，该版本 LATEST_PROTOCOL_VERSION 为 2025-11-25；不能替代 V2 的真实互操作验证。

- [Pi Durable 官方 README](https://github.com/earendil-works/pi/blob/main/packages/durable/README.md)：Extension/Registry/defineTool、deferred/tool_search/control.addTools、modelTools/callers、hooks/wrapTool 等原生机制可共同承接 Mira 工具。Namespace 是 Code Mode 工具组织机制，不等于 Mira 产品 Capability 或授权。原生 CodingTools 自身就是 Extension，无需 MCP。
- [Pi Durable CHANGELOG](https://github.com/earendil-works/pi/blob/main/packages/durable/CHANGELOG.md)：namespace discovery 与 Child 配置的上游演进；不是锁定版本已经接通 Mira 的证明。
- [Pi Durable MCP extension 上游讨论 #10837](https://github.com/earendil-works/pi/issues/10837)：存在针对 Harness host 的原生 MCP extension 需求。不能把 Coding Agent 的 MCP extension 直接假定为 Durable 已有同等入口；施工前检查发布版本及实际 API。
- [OpenClaw tool policy](https://docs.openclaw.ai/gateway/config-tools/tool-policy)：内置工具、tool groups 和 MCP/plugin 工具可进入共同 policy/profile，不要求核心工具协议化。这支持能力与 MCP 分层，但不证明适配器零成本或治理可以删除。
- [MCP 2026-07-28 正式发布](https://blog.modelcontextprotocol.io/posts/2026-07-28/)；[TypeScript SDK V2 协议迁移](https://ts.sdk.modelcontextprotocol.io/v2/migration/support-2026-07-28)；[协议版本矩阵](https://ts.sdk.modelcontextprotocol.io/v2/protocol-versions)：stateless core、server/discover、MRTR、订阅、兼容旧版。新版协议并非仅版本号变化。

### 正反面判断

| 方向 | 正面 | 反面/待证 |
| --- | --- | --- |
| 核心能力解除 MCP 依赖 | 当前执行本就直接注册；业务语义与协议分离；降低不必要耦合 | 中立 registry/types/permissions/invocations 被多域依赖；远程出口仍真实消费，需要反转依赖而非破坏消费者 |
| Mira 自有工具 + Pi runtime | Pi 已有 registry、extension、hooks、ToolTask、deferred、持久化机制 | 不能丢掉 read 的 skill://、Terminal 持久 PTY、workspace/浏览器上下文及现行产品功能；Pi 自带工具不是等价替代 |
| 单一 MCP client | Pi 1.8.0 已经用于外部连接器，避免长期双 SDK 消费栈 | 必须实测新版互操作、发现、续步、取消、授权、旧版服务；Pi 1.8.0 有 tools/resources，未见专用 prompts list/get 公共方法，是否构成缺口尚待验证 |
| 官方协议恢复机制 | Pi client 支持 MRTR 及 HeaderMismatch 重新发现后重发 | 一次业务调用可能对应多个协议请求；需要区分合法续步、明确执行前拒绝、传输不确定与业务重复副作用，不把旧禁止重试愿景变成绝对规则，也不宣称 exactly-once |

## 5. 目标依赖方向与最小调查范围

```text
Mira 产品能力 / 工具合同（单一真相源）
   ├─ Native 工具实现 ────────────┐
   └─ 标准 MCP 服务 → 统一 client ─┤
                                 ↓
                      Pi Extension / Registry / ToolTask
                      Mira 必要治理与 UChat 表达

Remote MCP Server adapter → 获准的核心工具（单向依赖）
```

这是职责示意，不规定调用顺序，不新增统一调度器。旧内部管理 API 名称可在实际消费者调查后处理，不能为了目录整齐破坏合同。

优先调查与最小验证（非实施卡，不提前排期）：

1. 核心工具从 MCP 解耦的最小依赖切口；保留工具 ID、schema、领域实现及现有消费者，明确能删除的重复基础设施。
2. Pi 原生注册、运行、披露与现有治理的边界；以一条真实核心工具纵切验证无 MCP 依赖，并核查 Main/Child 现有权限及恢复不退化。
3. 最新正式 MCP 与必要旧版的真实 stdio/HTTP 互操作；比较 Pi MCP 与官方 SDK V2，覆盖发现、tool call、取消、合法续步、异常、资源/提示词、认证及副作用可观测性。先用隔离合成数据，避免真实用户资料/凭据。
4. Atlas 同一宿主/数据源的 list/search/read 纵切，验证生命周期、无模型/无外发授权行为、重配、调用取消、独立客户端合同与打包可达性；不建设第二个知识引擎。
5. 只在真实消费链路成立后核查 UI 能力目录投影和旧路径可删除性。对外 MCP 官方化、远程披露规则、Relay/Mobile 合同分别裁决，不自动扩大范围。

验收应以实际可达性、能力不缩水、协议互操作、资源/延迟、模型成本和安全语义的证据为准；不以目录移动或 CI 绿灯充当产品验收。无需预先为所有未来 Child/DAG 用例设计。

## 6. 关联工作项及证据状态

- [#588 AGT-092](https://github.com/uichat-mira/mira-desktop/issues/588)：已完成 Pi MCP 和原生工具搜索前期工作；原合同包含新版不确定结果限制，本文记录后续维护者方向，不追溯改写已关闭任务结果。
- [#590 AGT-094](https://github.com/uichat-mira/mira-desktop/issues/590)：原主线联合验收，当前新版协议不准入；新研究不能当作默认切换已通过。
- [#596 Atlas MCP](https://github.com/uichat-mira/mira-desktop/issues/596)、[#598 ATLAS-04B](https://github.com/uichat-mira/mira-desktop/issues/598)、[#599 ATLAS-05](https://github.com/uichat-mira/mira-desktop/issues/599)：独立知识产品与验收边界，Agent 接入不混入原卡。

本轮已取得代码、锁定依赖类型及上游文档证据；**尚未执行新版 SDK 互操作 POC、性能对照、核心能力解耦施工、Atlas Agent 纵切或新打包验证**。没有改变运行时、配置、审批、远程披露或生产代码。后续实际实施应按批准的小切片 Issue 合同推进，并在验证完成后更新对应 current-contract，避免把本研究文档当成永久的第二真相源。
