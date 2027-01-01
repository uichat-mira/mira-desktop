---
status: current
owner: chat
last_verified: 2026-08-01
layer: wiki
module: Chat
feature: Overview
doc_type: overview
canonical: true
related:
  - ../CHAT_CURRENT_TRUTH.md
  - workspace.md
  - behavior-equivalence-baseline.md
  - ../uchat.md
  - persistence-and-media.md
  - ../AGENT_CURRENT_TRUTH.md
  - ../ATLAS_CURRENT_TRUTH.md
  - ../LANGUAGE_MODELS_CURRENT_TRUTH.md
  - ../TOOL_CURRENT_TRUTH.md
  - ../archive/chat/README.md
---

# Chat 模块总览

> 当前执行合同见 [[CHAT_CURRENT_TRUTH]]。下文提供 Thread、Message 和 UChat 的阅读导航。

## 先读这里

1. [[CHAT_CURRENT_TRUTH]]：Thread、Message、三条发送链、持久化与已知缺陷；
2. [[chat/workspace]]：ChatWorkspace、`Mira BASE`、默认物理目录、Harness root 与受管 staging 合同；
3. [[chat/behavior-equivalence-baseline]]：E02 / #146 的 Normal、RAG、Agent 行为等价矩阵与回归证据；
4. [[uchat]]：桌面 UChat core / ui / integration 合同；
5. [[chat/persistence-and-media]]：消息落库、编辑重跑、附件、TTS、图片与删除行为；
6. [[AGENT_CURRENT_TRUTH]]：AgentRun、审批、恢复与终止语义；
7. [[ATLAS_CURRENT_TRUTH]]：Atlas 知屿与本地知识；
8. [[LANGUAGE_MODELS_CURRENT_TRUTH]]：语言模型、main/utility 绑定与调用解析；
9. [[TOOL_CURRENT_TRUTH]]：Harness Tool 公共面与审批。

## 当前对象链

```text
ChatWorkspace
→ Thread
→ Message Parts / Metadata
→ Request-only Thread Context
→ AgentRun → Pi Durable
→ SSE Events
→ UChat Runtime
→ Persisted Assistant Message
→ Optional TTS / Image Media
```

必须分开：

- `ChatWorkspace`：数据库中的工作空间记录，保存 rootPath；
- `Mira BASE`：默认 ChatWorkspace 的逻辑名称；
- Harness workspace root：Agent / Tool 的默认物理执行根；
- Task staging workspace：建站、构建等任务的受管子目录；
- `Thread`：聊天配置与归属真相；
- `Message`：用户可见历史与 canonical parts；
- `Request Context`：Role、Summary 等请求时临时 system context；
- `AgentRun`：Agent 的运行、审批、Evidence 与 checkpoint 真相；
- `ChatMedia`：成功 Assistant 后附加的音频或图片结果。

默认空间的目录创建及自定义路径缺失语义以 [[chat/workspace]] 为准。

## 发送链路

[跨线程并行](../uchat.md#7-composer)和[同一对话中的团队协作](../uchat.md#智能体团队)分别维护。前者按线程保存发送与恢复状态，后者在原线程可见且空闲后展示成员结果。

桌面和远端使用 `POST /proxy/chat/default`。Host 预检后将用户消息与 AgentRun 一并提交。桌面端只消费绑定到当前会话的 Durable 事件。旧知识库会话只读。

## Thread 当前保存什么

Thread 当前持久化：

```text
title
modelName
workspaceId
knowledgeBaseId
roleId
imageEnabled
contextSummary
status
```

其中：

- `workspaceId` 选择数据库 ChatWorkspace；实际路径来自对应 `rootPath`；
- `knowledgeBaseId` 标记旧知识库历史；
- `roleId` 注入 Role prompt；
- `imageEnabled` 控制会话生图授权，自动朗读由本机账号设置控制；
- `contextSummary` 作为不可见 request-only context；
- `modelName` 当前不驱动默认 Chat Provider Resolution。

## Message 当前保存什么

Message 当前保存：

- role；
- content；
- canonical `partsJson`；
- metadata；
- createdAt。

Canonical parts：

```text
text
image
file
data
```

数据库没有 `parent_id`。编辑与重新生成会裁掉旧尾部并重写当前时间线，不保存可切换分支树。

## UChat 当前责任

UChat 负责：

- Thread 列表和按需 hydration；
- 每个 Thread 的 Composer Draft；
- 附件上传状态；
- 乐观 User / Assistant 消息；
- SSE 文本、Tool Event、Execution Node 和 metadata 映射；
- 按线程管理发送，允许跨线程并行，同一线程内的冲突操作互斥；
- [停止目标操作](../CHAT_CURRENT_TRUTH.md#64-stop)、展示失败与发送后对账；
- 消息正文、Trace、审批与媒体扩展渲染。

UChat 不负责：

- 选择 Provider Connection；
- 决定 Durable 的后端合同；
- 创建默认物理 Workspace 目录；
- 执行 Tool；
- 持有 AgentRun；
- 保存 Knowledge Base；
- 保证客户端 Stop 取消后台工作；
- 判定哪些用户原话可写入长期记忆。

## 当前最重要的缺陷

### High：删除 Knowledge Base 会删除绑定对话

当前外键是：

```text
threads.knowledge_base_id
ON DELETE CASCADE
```

删除非默认 Knowledge Base 会连带删除绑定 Thread，再级联删除 Messages。

这是高严重度数据删除缺陷，不是目标合同。完整原因与影响见 [[CHAT_CURRENT_TRUTH]]。

其他行为与限制：

- 生产 launcher 传入默认 Workspace 路径前未明确创建物理目录；
- `Thread.modelName` 不驱动默认 Chat；
- 停止前台发送不会批量取消后台团队；
- 附件 storage 缺少完整 GC；
- [自动记住偏好](../architecture/versioned-memory.md#自动记住偏好)由用户另行开启，按来源与授权筛选。

默认空间相关缺陷与整改边界见 [[chat/workspace]]。

## 方案与实验

以下内容只作为决策输入，不是当前合同：

- [UChat 前端引擎选型与替换实验](uchat-engine-evaluation-20261226.md)，2026-12-26。对照现有消息行、Virtuoso、assistant-ui 0.16.0 与 AI SDK 的接入成本，供选型参考。
- [[chat/assistant-ui-replacement-evaluation]]，2026-10-31。基于 assistant-ui 0.15.32 的早期评估。

## 历史与施工资料

旧总纲已经保存到 [[archive/chat/README]]。

施工 checklist、设计稿、UChat governance 与 Agent UI 记录可以解释演进，但不能覆盖：

```text
current code
→ CHAT_CURRENT_TRUTH
→ Chat Workspace current contract
→ UChat current contract
→ persistence and media reference
```
