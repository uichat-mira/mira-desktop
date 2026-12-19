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
  - PROVIDER_CURRENT_TRUTH.md
  - KNOWLEDGE_BASE_CURRENT_TRUTH.md
  - EVALUATION_CURRENT_TRUTH.md
  - AGENT_CURRENT_TRUTH.md
  - TOOL_CURRENT_TRUTH.md
  - MICROAPP_CURRENT_TRUTH.md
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

## 先读这九页

1. [[CURRENT_PRODUCT_TRUTH]]：产品能力、边界与稳定迭代阶段；
2. [[PROVIDER_CURRENT_TRUTH]]：首次模型配置、Provider Connection、角色绑定、运行解析与已知漂移；
3. [[KNOWLEDGE_BASE_CURRENT_TRUTH]]：知识库、入库、索引、混合检索、RAG 与接入边界；
4. [[EVALUATION_CURRENT_TRUTH]]：评测包、Dataset、Run、指标、报告与恢复边界；
5. [[AGENT_CURRENT_TRUTH]]：Agent、SubAgent、终止语义与已知漂移；
6. [[TOOL_CURRENT_TRUTH]]：Tool / Harness 公共面、暴露、审批、执行与降级；
7. [[MICROAPP_CURRENT_TRUTH]]：MicroApps Hub、Integration MicroAPP、Studio、Tool / Skill 接入与成熟度；
8. [[ENGINEERING_MEMORY]]：工程共同记忆和不可破坏的合同；
9. [[knowledge-system/DOCUMENTATION_STANDARDS]]：文档如何进入当前、施工、计划或历史区。

新安装首先阅读 [[provider/FIRST_MODEL_SETUP]]，不要先尝试一次配齐所有模型角色。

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

## 当前模块入口

- [[PROVIDER_CURRENT_TRUTH]]：Provider、模型角色与调用总真相；
- [[provider/FIRST_MODEL_SETUP]]：第一次模型配置；
- [[provider/README]]：Provider 模块阅读入口；
- [[KNOWLEDGE_BASE_CURRENT_TRUTH]]：Knowledge Base、索引与 RAG 总真相；
- [[knowledge-base/README]]：Knowledge Base 模块阅读入口；
- [[knowledge-base/rag-runtime]]：RAG Runtime；
- [[EVALUATION_CURRENT_TRUTH]]：Evaluation 总真相；
- [[evaluation/README]]：Evaluation 模块阅读入口；
- [[evaluation/workbench]]：评测工作台与中心；
- [[evaluation/package-format]]：评测 ZIP 合同；
- [[evaluation/runtime]]：Run 生命周期；
- [[evaluation/metrics]]：指标算法语义；
- [[AGENT_CURRENT_TRUTH]]：Agent 总真相；
- [[TOOL_CURRENT_TRUTH]]：Tool / Harness 总真相；
- [[MICROAPP_CURRENT_TRUTH]]：MicroApp 总真相；
- [[harness/agentgraph-harness-protocol]]：AgentGraph、Harness、Evidence 与委派技术协议；
- [[harness/README]]：Harness 控制平面；
- [[tooling-runtime/README]]：Tool 模块阅读入口；
- [[tooling-runtime/tools-protocol]]：Tool 技术协议；
- [[skill/README]]：Skill 当前定义与 SubAgent 执行边界；
- [[skill/pi-skill-agent-execution]]：SubAgent 详细参考；
- [[development/agent-observability]]：Agent / SubAgent 观测与诊断；
- [[development/agent-core-benchmark-v0.1]]：Mira Agent Core Benchmark v0.1 设计合同、评分与记录语义；
- [[development/agent-core-benchmark-v0.1-calibration]]：#220 Core v0.1 交叉校准、alternate-path / replay / Judge handoff 与 Timing gate；
- [[development/agent-core-benchmark-testing-playbook]]：#222 Pilot / Formal 实跑后的 Benchmark Testing Playbook、经验集与下一轮最短启动 checklist；
- [[development/agent-core-benchmark-v0.1-case-set-rc1.json]]：Core v0.1 machine-readable case-set RC（25 题；Timing 尚未冻结，不能当正式 v0.1）；
- [[development/agent-core-benchmark-advanced-cases-v0.1]]：Advanced 候选题包（Proposed；由 #220 校准冻结，不是正式题库）；
- [[development/agent-core-benchmark-beginner-candidates-v0.1]]：Core Benchmark v0.1 Beginner 候选题包（#217，待 #220 校准冻结）；
- [[development/agent-core-benchmark-v0.1-intermediate-candidates]]：#218 Intermediate 候选题包（draft，非冻结正式题库）；
- [[microapp/README]]：MicroApps Hub、Integration binding、Studio 与领域 Runtime 入口；
- [[chat/README]]：Chat 与 Agent UI 入口；
- [[remote-access/desktop-mcp-server-v1]]：Desktop 标准 MCP Server 出口、认证/scope、能力 Resource、审批与 Direct/Relay 传输矩阵；
- [[remote-access/remote-thread-workspace-v1]]：官方 Cloud MCP 线程上下文、按需独立工作空间、稳定审批目标与显式线程结束合同；
- [[remote-access/push-broker-v1]]：Push Broker V1 独立服务、身份授权、event ingest 与 Relay 边界；
- [[remote-access/host-notification-outbox-v1]]：Host canonical notification eligibility、durable outbox、binding 与 Broker delivery；
- [[build/README]]：当前三平台构建、测试报告、正式发布与分发合同；
- [[architecture/README]]：桌面共享运行时与打包态架构。

### 架构方向与调查（Planning）

- [[architecture/builtin-mcp]]：内置 MCP 接入规范，知屿首例，涵盖统一消费、自检、生命周期和验收边界（待实施）。
- [[architecture/capability-mcp-convergence]]：维护者确认的核心能力解耦、Pi 原生运行接入及统一 MCP 客户端方向；源码证据、正反面论证和待验证事项，不代表已实现。

### macOS 平台规划与历史证据

- [[platform/macos-implementation-phases]]：平台分期与验收记录（Proposed；已实现范围与未验收事项分列）；
- [[platform/macos-electron-build-exploration]]：早期 Intel 构建探索（Historical）；
- [[platform/macos-electron-build-plan]]：已被现行构建链替代的 Intel-first 分层计划（Superseded，保留原始实测）。

## Provider 文档引用规则

```text
current code + repeatable tests
  -> PROVIDER_CURRENT_TRUTH
  -> provider/FIRST_MODEL_SETUP（用户首次配置）
  -> provider/README
  -> architecture/provider-api-standards
  -> architecture/provider-proxy-api
  -> project-control evidence
  -> design / optimization note / historical
```

Provider 阅读必须区分：

```text
Provider Template
Provider Connection
ProviderModel Cache
Model Role Assignment
Provider Resolution
Protocol Adapter
Runtime Invocation
```

还必须区分：

```text
已保存模型绑定
!= 最近一次模型目录同步成功
!= 真实业务调用成功
```

## Knowledge Base 文档引用规则

```text
current code + repeatable tests
  -> KNOWLEDGE_BASE_CURRENT_TRUTH
  -> knowledge-base/README
  -> knowledge-base/api
  -> knowledge-base/backend-schema
  -> knowledge-base/rag-runtime
  -> Provider / Agent / Evaluation current contract
  -> project-control evidence
  -> design / historical
```

Knowledge Base 阅读必须区分：

```text
Knowledge Base
Document
Chunk
Vector Index
Lexical Index
RAG Runtime
Evaluation
Agent / Integration Access
```

还必须区分：

```text
上传请求成功
!= 文档索引 ready
!= 真实检索命中
!= 最终回答正确
```

## Evaluation 文档引用规则

```text
current code + repeatable tests
  -> EVALUATION_CURRENT_TRUTH
  -> evaluation/README
  -> evaluation/workbench
  -> evaluation/package-format
  -> evaluation/runtime
  -> evaluation/metrics
  -> Knowledge Base / Provider current contract
  -> project-control evidence
  -> historical
```

Evaluation 阅读必须区分：

```text
Evaluation Package
Evaluation Dataset
Evaluation Run
Sample Result
Attempt
Metric Summary
Client-side Report
```

还必须区分：

```text
评测模型
!= Judge Model

评测包
!= Frozen Knowledge Base Snapshot

Run 已持久化
!= Run 可重启恢复

Metric Label
!= Current Formula
!= Standard Benchmark
!= Release Gate
```

任何指标说明必须以 [[evaluation/metrics]] 中的当前代码公式为准，不能仅凭名称推断标准实现。

## Agent 文档引用规则

```text
current code + repeatable tests
  -> AGENT_CURRENT_TRUTH
  -> agentgraph-harness current contract
  -> Skill / observability current reference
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

## MicroApp 文档引用规则

```text
current code + repeatable tests
  -> MICROAPP_CURRENT_TRUTH
  -> microapp/README
  -> concrete runtime contract / current notes / smoke guide
  -> project-control evidence
  -> proposal / POC / historical
```

MicroApp 阅读必须另外区分：

```text
产品入口
共享 definition
领域 Runtime
Integration invoke
Agent Tool / Skill access
```

其中任一层成立都不能替代其余层。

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

- Provider 历史：[[archive/provider/README]]；
- Knowledge Base 历史：[[archive/knowledge-base/README]]；
- Evaluation 历史：[[archive/evaluation/README]]；
- Agent 历史：[[archive/agent/README]]；
- Tool 历史：[[archive/tool/README]]；
- MicroApp 历史：[[archive/microapp/README]]。
