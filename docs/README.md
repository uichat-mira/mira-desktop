---
status: current
owner: docs
last_verified: 2026-09-19
layer: schema
module: Docs
feature: DocsSystem
doc_type: current-contract
canonical: true
related:
  - CURRENT_PRODUCT_TRUTH.md
  - LANGUAGE_MODELS_CURRENT_TRUTH.md
  - ATLAS_CURRENT_TRUTH.md
  - atlas/README.md
  - AGENT_CURRENT_TRUTH.md
  - TOOL_CURRENT_TRUTH.md
  - ENGINEERING_MEMORY.md
  - VAULT_HOME.md
  - archive/README.md
  - knowledge-system/DOCUMENTATION_STANDARDS.md
---

# UIChat Mira 项目文档入口

工程文档直接维护在主仓库 `docs/`，以 GitHub 的 Markdown 文件为阅读入口。独立文档站及其派生索引已经退役，不再进入开发、检查与包装链路。面向用户的公开资料由 [Mira 官网](https://mira.tomz.io) 承载。

它的首要职责不是展示“写了多少文档”，而是让人快速判断：

- 什么是当前真实能力；
- 什么仍在施工；
- 什么只是方案或 POC；
- 什么已经归档；
- 什么尚未核验；
- 当前代码是否偏离 settled contract。

## 先读这几页

1. [[CURRENT_PRODUCT_TRUTH]]：产品能力、边界与稳定迭代阶段；
2. [[LANGUAGE_MODELS_CURRENT_TRUTH]]：语言模型接入商、模型目录、main/utility 绑定、运行解析与已知边界；
3. [[ATLAS_CURRENT_TRUTH]]：Atlas（知屿）知识资产、索引、检索与接入边界；
4. [[AGENT_CURRENT_TRUTH]]：Agent、SubAgent、终止语义与已知漂移；
5. [[TOOL_CURRENT_TRUTH]]：Tool / Harness 公共面、暴露、审批、执行与降级；
6. [[architecture/external-mcp-marketplace]] 记录连接器与 GitHub、Notion 授权；
7. [[ENGINEERING_MEMORY]]：工程共同记忆和不可破坏的合同；
8. [[knowledge-system/DOCUMENTATION_STANDARDS]]：文档如何进入当前、施工、计划或历史区。

新安装首先阅读 [[provider/FIRST_MODEL_SETUP]]，先完成主模型；再按需绑定辅助模型。

## 五类文档

### 当前真相

已经核验的 current-contract、current-snapshot、总纲和稳定参考。

当前真相必须：

- 明确 Owner；
- 有 Last verified；
- 有代码或验证依据；
- 区分 settled contract 与已知实现偏差。

### 历史施工与验证证据

旧 checklist、task card、workboard、ledger、review 与验收记录作为工程历史和证据保留。

它们不再拥有当前 work-item 状态；当前任务契约与结果以 GitHub Issue 为准，管理位置以 Project Status 为准。

### 方案与实验

design、plan、research、roadmap、draft、POC。

它们保留思路和决策输入，不能被首页、搜索或 Agent 当成当前事实优先使用。

### 历史归档

Historical、Archived、Superseded、Deprecated、Completed，以及 `archive/` 内容。

它们只用于追溯背景。

### 待核验

缺少可信状态、文档类型或核验信息的页面。

待核验不是“默认当前”，而是明确不确定区。

## 从桌面对话查实现

| 要核对的行为 | 先看哪里 | 继续追查 |
| --- | --- | --- |
| 同时聊几个话题，切走后继续接收 | [UChat 的线程与草稿](uchat.md#7-composer) | [聊天状态和历史](CHAT_CURRENT_TRUTH.md) |
| Mira 在后台分工，前台继续聊天 | [团队面板与回报](uchat.md#智能体团队) | [Pi Durable 单层派工](AGENT_CURRENT_TRUTH.md#4-现行执行合同) · [本机 CLI 和三种交接](forge/FORGE_CURRENT_CONTRACT.md#uchat-主会话调用本机-cli) |
| 编辑、试聊、发布人格，固定到对话 | [人格工作室](role/page.md) | [人格的版本与作用范围](ROLE_CURRENT_TRUTH.md) |
| 找回或撤销一条私人记忆 | [版本、原话与撤销](architecture/versioned-memory.md) | [表达偏好](architecture/persona-expression.md) · [知屿](ATLAS_CURRENT_TRUTH.md) |
| 确认模型实际读到了什么 | [每轮上下文分配](architecture/context-budget-runtime.md) | [上下文设置](architecture/context-preferences.md) |
| 按时间执行计划或监测文件 | [桌面定时计划](architecture/desktop-schedules.md) | [计划执行记录与追问](architecture/desktop-schedules.md#逐期历史与追问) |

[工作项](https://github.com/uichat-mira/mira-desktop/issues)记录目标与验收结论。[合并记录](https://github.com/uichat-mira/mira-desktop/pulls?q=is%3Apr+is%3Amerged+base%3Adev)用于核对代码进入 `dev` 的时间和验证证据。历史施工台账仅用于追溯。

## 当前模块入口

- [[LANGUAGE_MODELS_CURRENT_TRUTH]]：语言模型、模型目录与 main/utility 绑定总真相；
- [[provider/FIRST_MODEL_SETUP]]：第一次语言模型配置；
- [[provider/README]]：语言模型（原 Provider）模块阅读入口；
- [[ATLAS_CURRENT_TRUTH]]：Atlas（知屿）知识资产、索引、检索与 MCP 总真相；
- [[atlas/README]]：Atlas 模块阅读入口；
- [[AGENT_CURRENT_TRUTH]]：Agent 总真相；
- [[TOOL_CURRENT_TRUTH]]：Tool / Harness 总真相；
- [工具接入与执行](tooling-runtime/tools-protocol.md) 涵盖 Harness 和工具协议，旧 AgentGraph 资料只用于追溯。
- [[harness/README]]：Harness 控制平面；
- [[tooling-runtime/README]]：Tool 模块阅读入口；
- [[skill/README]]：Skill 当前定义与 SubAgent 执行边界；
- [原生成员协作实验](agent/native-team-pi-research-2026-12-31.md) 记录早期方案取舍，现行派工见 [Agent 执行合同](AGENT_CURRENT_TRUTH.md#4-现行执行合同)。
- [[development/agent-observability]] 保留旧版 Phoenix 观测约定，当前运行时见 [[AGENT_CURRENT_TRUTH]]。
- [[development/agent-core-benchmark-v0.1]]：Mira Agent Core Benchmark v0.1 设计合同、评分与记录语义；
- [[development/agent-core-benchmark-v0.1-calibration]]：#220 Core v0.1 交叉校准、alternate-path / replay / Judge handoff 与 Timing gate；
- [[development/agent-core-benchmark-testing-playbook]]：#222 Pilot / Formal 实跑后的 Benchmark Testing Playbook、经验集与下一轮最短启动 checklist；
- [[development/agent-core-benchmark-v0.1-case-set-rc1.json]]：Core v0.1 machine-readable case-set RC（25 题；Timing 尚未冻结，不能当正式 v0.1）；
- [[development/agent-core-benchmark-advanced-cases-v0.1]]：Advanced 候选题包（Proposed；由 #220 校准冻结，不是正式题库）；
- [[development/agent-core-benchmark-beginner-candidates-v0.1]]：Core Benchmark v0.1 Beginner 候选题包（#217，待 #220 校准冻结）；
- [[development/agent-core-benchmark-v0.1-intermediate-candidates]]：#218 Intermediate 候选题包（draft，非冻结正式题库）；
- [[chat/README]]：Chat 与 Agent UI 入口；
- [[remote-access/desktop-mcp-server-v1]]：Desktop 标准 MCP Server 出口、认证/scope、能力 Resource、审批与 Direct/Relay 传输矩阵；
- [[remote-access/remote-thread-workspace-v1]]：官方 Cloud MCP 线程上下文、按需独立工作空间、稳定审批目标与显式线程结束合同；
- [[remote-access/push-broker-v1]]：Push Broker V1 独立服务、身份授权、event ingest 与 Relay 边界；
- [[remote-access/host-notification-outbox-v1]]：Host canonical notification eligibility、durable outbox、binding 与 Broker delivery；
- [[build/README]]：当前三平台构建、测试报告、正式发布与分发合同；
- [[architecture/README]]：桌面共享运行时与打包态架构。

### 架构方向与调查（Planning）

- [[architecture/builtin-mcp]]：内置 MCP 接入规范，知屿首例，涵盖统一消费、自检、生命周期和验收边界（已实现，2026-12-17）。
- [[architecture/capability-mcp-convergence]]：维护者确认的核心能力解耦、Pi 原生运行接入及统一 MCP 客户端方向；源码证据、正反面论证和待验证事项，不代表已实现。

### macOS 平台规划与历史证据

- [[platform/macos-implementation-phases]]：平台分期与验收记录（Proposed；已实现范围与未验收事项分列）；
- [[platform/macos-electron-build-exploration]]：早期 Intel 构建探索（Historical）；
- [[platform/macos-electron-build-plan]]：已被现行构建链替代的 Intel-first 分层计划（Superseded，保留原始实测）。

## 语言模型文档引用规则

```text
current code + repeatable tests
  -> LANGUAGE_MODELS_CURRENT_TRUTH
  -> provider/FIRST_MODEL_SETUP（用户首次配置）
  -> provider/README
  -> architecture/language-model-settings-api
  -> architecture/provider-proxy-api
  -> architecture/model-config-api（遗留非语言 API）
  -> project-control evidence
  -> design / historical
```

语言模型阅读必须区分：

```text
LanguageModelProvider
Model Catalog / Capability
AgentLanguageModelBinding (main | utility)
Provider Resolution
Pi AI Protocol Adapter
Runtime Invocation / Test
Legacy non-language Provider API (voice only)
```

还必须区分：

```text
接入商已保存
!= 已绑定 main/utility
!= 目录同步或模型测试成功
!= 真实业务调用成功
```

## Atlas / 知识库文档引用规则

```text
current code + repeatable tests
  -> ATLAS_CURRENT_TRUTH
  -> atlas/README
  -> atlas/ATLAS-04B-management-api
  -> atlas/DSK-048-collection-index
  -> atlas/DSK-049-retrieval-policy
  -> architecture/builtin-mcp
  -> project-control / implementation evidence
  -> design / historical
```

Atlas 阅读必须区分：

```text
Collection
Document / DocumentVersion
Chunk
Index Generation / active generation
Embedding Provider / fingerprint
Retrieval Policy
AtlasReader
Management API / Built-in MCP / Independent stdio MCP
```

还必须区分：

```text
导入成功
!= 索引 ready
!= 检索命中
!= Agent 获得可引用的知识来源

连接器已安装或自检成功
!= 当前账号已授权 Agent Access
!= 本轮 Agent 一定发现或调用工具
```

旧 Knowledge Base / RAG 文档只作历史参考，不再是当前知识系统真相；历史入口见 [[archive/knowledge-base/README]]。

## Evaluation（已退役）

Evaluation 已于 2026-12-09 随旧 RAG 与冗余工具工作台退役（提交 `03581bd20`）。当前没有评测中心、评测工作台、评测包、Run、指标或报告能力；旧文档仅作历史参考，见 [[evaluation/README]] 与 [[archive/evaluation/README]]。

## Agent 文档引用规则

```text
current code + repeatable tests
  -> AGENT_CURRENT_TRUTH
  -> UChat team and CLI handoff contracts
  -> Skill / tool implementation references
  -> workboard / checklist / review
  -> design / plan / historical
```

## Tool 文档引用规则

```text
current code + repeatable tests
  -> TOOL_CURRENT_TRUTH
  -> harness current overview / Agent-Harness protocol
  -> tooling-runtime/tools-protocol
  -> capability detail / runbook
  -> project-control evidence
  -> design / plan / historical
```

发现代码与 settled contract 不一致时，必须写清：

- 目标合同；
- 当前实现；
- 用户影响；
- 修复是否完成。

不得把实现回归包装成新合同，也不得用目标合同假装代码已经正确。

## 工程工作区

[[VAULT_HOME]] 是 Obsidian / 工程资料工作区入口。

它包含地图、概念、施工记录和项目控制资料，因此不等于产品真相首页。进入工作区后仍要遵守生命周期标记。

## 文档站规则

- YAML frontmatter 与旧式 `Status:` 头部都可识别；
- 状态冲突时 Historical / Superseded 优先于 current doc type；
- 缺状态不会自动进入“先读这里”；
- 当前文档超过 90 天未核验会被标记；
- `project-control/` 是历史施工、决策与验收证据区，不是当前项目管理台账，也不是产品说明书；
- 文档路径不代表可信度，生命周期与验证证据才代表可信度；
- Current 文档发现实现漂移时，必须显式记录，而不是静默改写合同。

## 归档

归档规则见 [[archive/README]]。

- 旧 Provider / 模型设置历史：[[archive/provider/README]]；
- 旧 Knowledge Base / RAG 历史：[[archive/knowledge-base/README]]；
- Evaluation（已退役）历史：[[archive/evaluation/README]]；
- Agent 历史：[[archive/agent/README]]；
- Tool 历史：[[archive/tool/README]]；
- MicroApp 历史：[[archive/microapp/README]]。
