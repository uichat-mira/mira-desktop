---
status: current
owner: chat / runtime
last_verified: 2026-10-01
layer: wiki
module: Chat
feature: ChatRuntimeTruth
doc_type: current-snapshot
canonical: true
related:
  - chat/README.md
  - uchat.md
  - chat/persistence-and-media.md
  - AGENT_CURRENT_TRUTH.md
  - ATLAS_CURRENT_TRUTH.md
  - LANGUAGE_MODELS_CURRENT_TRUTH.md
  - TOOL_CURRENT_TRUTH.md
  - archive/chat/README.md
---

# UIChat Mira Chat 当前真相

> 本页只记录 `dev` 当前可由代码和现有回归核对的 Thread、Message、UChat、普通对话、RAG、Agent、附件与媒体事实。它不把隐藏设计、不可达代码或未来长期记忆插槽写成已经交付的能力。

## 1. 结论先说

Mira 当前 Chat 由桌面 UChat、Thread / Message 持久化、请求上下文装配和Pi Durable 执行路径共同组成：

```text
ChatWorkspace
→ Thread
→ Message Parts / Metadata
→ Request-only Thread Context
→ AgentRun → Pi Durable Main
→ SSE Events
→ UChat Runtime
→ Persisted Assistant Message
→ Optional TTS / Image Media
```

这些状态不能互相替代：

```text
Thread 已创建
!= 已发送过消息

Role 已绑定
!= 绑定了独立模型

Thread.modelName 已保存
!= 本轮真的使用该模型

历史 Knowledge Base 绑定
!= 可重新执行旧 RAG

Stop 前端流
!= backend Provider / Agent 已停止

当前 UI 显示错误
!= 错误 Assistant 已持久化

编辑 / 重新生成
!= 保存了多个可切换分支
```

## 2. 核心对象

### 2.1 `ChatWorkspace`

Chat Workspace 保存数据库 id、userId、名称、rootPath、状态和时间戳。

`workspaceId` 是数据库 id，不是文件系统路径。实际路径在 `chat_workspaces.root_path`。

Agent Thread 可以显式绑定 ChatWorkspace，也可以保持 `workspaceId = null`。

- 有显式 `workspaceId`：Agent / Tool 使用对应 ChatWorkspace 的 `rootPath`；
- 没有显式 `workspaceId`：Agent 使用当前对话自己的私有执行 namespace，不自动绑定共享 `Mira BASE`；
- 私有 namespace 是 Runtime 内部执行空间，不进入 ChatWorkspace 列表、Picker 或侧栏分组。

未绑定 Agent 使用 deterministic private workspace root；`conversation-workdirs` 仅保留为兼容既有本地文件的磁盘目录名，不再存在独立 `Conversation Workdir` 数据库/runtime identity。AgentRun 只冻结 `workspaceRoot`，Artifact 只冻结创建时的 `sourceRootPath + sourceRelativePath`。

未显式绑定 Workspace 时，Agent 使用线程私有工作区。

### 2.2 `Thread`

Thread 是聊天配置与归属真相，保存：

```text
title
modelName
workspaceId
knowledgeBaseId
roleId
imageEnabled
contextSummary
contextSummaryUpdatedAt
status
createdAt
updatedAt
```

字段真实作用：

| 字段 | 当前作用 |
| --- | --- |
| `workspaceId` | 用户显式选择的 ChatWorkspace；Agent 为 null 时改用对话私有执行 namespace |
| `knowledgeBaseId` | 历史只读绑定；禁止新绑定及旧检索执行 |
| `roleId` | 注入 Role prompt；向 Durable 提交角色生成参数 |
| `imageEnabled` | 普通智能体会话允许使用 `generate_image` |
| `contextSummary` | 作为 request-only system context 注入 |
| `modelName` | 当前持久化和显示；不驱动默认 Provider Resolution |

角色提示和模型支持的数值参数由 Durable 主模型处理。

因此当前没有可靠的 per-thread model selection，也没有完全统一的 per-thread generation-parameter contract。

### 2.3 `Message`

Message 表保存：

```text
id
threadId
role
content
partsJson
metadata
createdAt
```

Canonical parts：

```text
text
image
file
data
```

`partsJson` 是富消息真相；`content` 同时承担兼容、标题种子和文本摘要用途。旧消息没有 parts 时，读取层会从 content 构造 text part。

Message 表没有 parentId、status、updatedAt、error 或 version column。

### 2.4 `AgentRun`

AgentRun 与 Message 分开：

- Thread / Message 保存用户可见对话；
- AgentRun 保存 goal、状态、approval、checkpoint、Evidence、trace 和 terminal information；
- Assistant Message 只投影 waiting 状态或最终交付。

Agent 合同见 [[AGENT_CURRENT_TRUTH]]。

## 3. UChat 分层与生命周期

当前 UChat 分为：

```text
shared/uchat/core
→ state, types and orchestration

shared/uchat/ui
→ thread, message, composer and trace rendering

desktop chat integration
→ REST, SSE, attachment, Agent and media adapters
```

Core 不认识 Mira route、Provider、Knowledge Base、Role、TTS、Image 或 Agent backend。

运行时由已登录应用会话持有：

- 普通路由切换不重建；
- Chat View 卸载不丢 Thread、Draft 或当前运行；
- Draft 按 Thread 保存；
- 同一 runtime 同时只允许一个发送；
- 切换 Thread 不改变后台运行归属；
- 登出或 sessionKey 变化时替换 runtime，并 abort 旧客户端发送。

### Welcome 状态

进入新对话时可以保持：

```text
activeThreadId = null
```

进入 Welcome 不创建 Thread。首次发送或显式绑定工作区时，桌面端按当前草稿创建 Thread。历史消息保留，旧知识库会话只读。

## 4. 当前发送路径与退役边界

### 4.1 对话入口

`POST /proxy/chat/default` 只接受有归属的 Thread。桌面提交携带稳定的 `clientRequestId`，远端通过 `appendAtTail` 追加。纯 Chat、无 Thread 直连和模式切换已退役。辅助任务使用独立的 `/proxy/task/default`。

未命名线程首轮绑定事务提交后，`server/src/services/thread-title.service.ts` 独立请求辅助模型生成标题。种子始终取自已持久化的首条用户消息，按 `userMessageId` 回读并校验线程归属与 `user` 角色，不取准入请求的最后一条消息，因此审批占位、恢复轮或其它合成消息都不能成为标题；非 `user` 消息或已被替换的首轮不发起请求。写回前复核线程归属、未命名状态和首条消息 ID。标题不阻塞主回答。

### 4.2 旧 RAG（已退役）

旧知识库、RAG 模式、旧评测与企业微信知识问答停止执行。旧会话与资料保留，历史来源继续可读。新知识由 Atlas 持有，不提供旧检索兼容层。

### 4.3 Agent Chat

```text
Collect request-only context and validate model input
→ Commit User Message and bind AgentRun
→ Pi Durable Main
→ approval / resume / Evidence / finalization
→ project result into Assistant Message
```

Agent Thread 自动确保 Workspace。旧知识库绑定不再接受新执行；Atlas 由现行知识工具提供检索。

## 5. Request-only Thread Context

Thread context 不写成可见 system Message，而是在请求时临时生成 system messages。

当前顺序：

```text
Role
→ Context Summary
→ Memory Slot
→ Agent Execution Context
```

### Role

Role resolver 把 description、worldview、persona、scenario、example dialogues、style 和 constraints 拼成 system prompt。

Durable 请求另外读取 Role LLM profile 的数值参数。

Role 不绑定独立 Provider，也不覆盖全局 `llm` Connection / model id。

### Context Summary

Summary：

- 用户手工生成、编辑、保存或清空；
- 持久化在 Thread；
- 每轮作为 request-only system context；
- 不显示为聊天历史；
- 当前没有 token threshold 自动生成或滚动更新合同。

### Memory Slot

宿主在本人会话按账号与当前授权选取有效记忆，每次发送前复核。V2 支持显式记住、更正和忘记。用户另行开启后，Pi 可在回复完成后异步判断本人表达的偏好。详见[版本化私人记忆](architecture/versioned-memory.md)。

### Agent Execution Context

Agent context 还包含 platform、shell、workspace root、cwd 和可用 Tool ids。这些属于执行环境，不是可见历史。

## 6. 消息持久化

### 6.1 发送开始

UChat 先在内存追加 optimistic User 和 streaming Assistant。

Host 预检通过后，在同一事务中持久化用户消息并绑定 AgentRun。

### 6.2 Assistant 消息

Durable 将可见输出投影到 Assistant Message。桌面端重新读取 Thread，与服务端历史同步。

### 6.3 失败

预检失败不会改写历史。进入执行后的失败由 AgentRun 和已持久化的消息投影记录。

### 6.4 Stop

Stop 当前：

- abort desktop Fetch；
- 移除本地 streaming Assistant；
- runtime status = cancelled；
- 重新读取 persisted Thread。

客户端 AbortSignal 没有形成 backend Provider / RAG / Agent / Tool 的统一 cancellation token。Stop 不证明底层工作停止。

User 已先持久化，因此取消后通常仍保留 User Message。

## 7. Edit、Regenerate 与线性时间线

UChat 支持 regenerate Assistant 和 edit User then resend。

Backend 根据 parent / lineage 找到锚点，删除锚点之后的旧 Message、附件和媒体，再更新或复用 User，生成新 Assistant tail。

重新加载时 desktop 按数据库数组顺序重建线性 parentId。

当前真实语义：

```text
rewrite current timeline
```

不是持久化多个分支并切换版本。内部曾有分支 / 版本思路，但当前 DB 与 UI 合同没有开放。

## 8. 附件

### 上传

当前 Chat Attachment：

- 单文件；
- 最大 8 MB；
- 支持常见图片；
- 支持文本、Markdown、CSV、JSON、YAML、代码、日志、PDF、DOCX、PPTX、XLSX 等白名单；
- 保存到本地 attachment storage；桌面直接上传原始文件，PNG/JPEG/WebP/GIF 按实际编码保存原始字节，原有不支持内联的格式转换仍保留既有兼容范围；
- 非图片在上传阶段先执行结构化解析验证。

### 请求注入

生成前，本地 Reader 只重新解析最新 User Message 的 File parts：

```text
[文件: name]
[类型: mime]
parsed text
[文件结束: name]
```

历史文件不会每轮自动重新提取全文。

Image part 保持图片输入协议；具体模型能否理解图片由 concrete Provider / model 决定。Durable admission 使用 Pi 1.8.0 官方 `fitImage` 和 `createPiImages` 适配模型输入限制；原文件不因模型缩放被修改，变换说明进入原生模型内容。仅当前已上传附件的真实 Host 路径、ID、实际 MIME 随相邻图像进入冻结 Run 的原生用户输入，公开 Thread 保持原始引用，历史像素不自动重注入。Read 的精确外部路径审批及 Terminal 既有审批继续有效；inline data URL 不编造磁盘路径。

### 清理缺口

- 上传完成但未发送或从 Composer 移除：没有 attachment delete API，文件残留；
- Message / Thread 删除 helper 只处理 File part，不处理普通 Image attachment；
- 没有统一 asset reference table、引用计数或周期 GC。

## 8.1 对话输入

所有可发送的对话使用同一个发送按钮、技能和工具包选择器。没有执行模式开关。

Role 手动图片生成入口与自动图片后处理使用同一资格边界：

```text
roleId exists
+ no knowledgeBaseId
```

## 9. 语音与图片

### 语音

「设置 → 语音」按本机账号控制自动朗读，默认关闭。仅当前可见会话的新助手文本回复可触发自动朗读。手动朗读优先回放已有音频，新合成的音频通过 ChatMedia 绑定消息。

听写仅将转写结果插入草稿，录音不进入消息或智能体上下文。详见[桌面语音运行时说明](speech/README.md)。

### Image

普通智能体会话开启生图且配置可用时，Pi 可以选择 `generate_image`。服务端在工具执行时绑定图片，客户端按媒体 ID 预览。角色和知识库会话不提供该工具。

## 10. 删除行为

### Thread

删除 Thread 会清理生成 ChatMedia、清理 File attachments、删除 Thread，并级联 Messages。普通 Image attachment 可能残留。

### Chat Workspace

默认 `Mira BASE` 不可删除。

删除其他 Workspace 时，service 先硬删除所有绑定它的 active Threads；archived Threads 依赖外键 SET NULL 解绑。这是破坏性行为，不是单纯移除入口。

## 11. 已知实现缺陷与漂移

### 11.1 High：删除 Knowledge Base 会级联删除绑定 Thread

当前：

```text
threads.knowledge_base_id
REFERENCES knowledge_bases(id)
ON DELETE CASCADE
```

Knowledge Base service 删除非默认 KB 时直接删除 row，SQLite foreign keys 已开启。

结果：

```text
Delete Knowledge Base
→ delete bound Threads
→ cascade delete Messages
```

这是高严重度数据删除缺陷，不是目标合同。目标应为 `SET NULL`，或在 service 中显式解绑并保留历史 Thread。

### 11.3 `Thread.modelName` 不驱动默认 Chat

Durable 使用账号配置的主模型。

### 11.4 Branch lineage 不持久化为树

Message 表没有 parentId。Edit / Regenerate 删除旧 tail，旧版本不可恢复。

### 11.5 Stop 不保证 backend 停止

Desktop abort 只停止当前 HTTP stream consumption；没有统一 backend cancellation contract。

### 11.7 Attachment storage 缺少完整 GC

Uploaded-but-unsent 和普通 Image attachment 可能成为孤儿文件。

### 11.8 自动记住偏好的范围

此选项默认关闭。只处理获准且已完成的本人回合。辅助模型只判断能否保存本人原句。临时对话、访客、群聊、知识库、子运行、定时任务和未完成的回合均排除。旧档升级前不学习，不补扫过去的聊天。

## 12. 当前非目标

Mira 当前没有承诺：

- Thread modelName 是独立模型绑定；
- Role 数值参数在三条路径完全一致；
- Edit / Regenerate 保留多分支历史；
- Stop 取消所有 backend work；
- 所有失败永久显示在时间线；
- 所有附件有引用计数和自动 GC；
- Summary 自动持续更新；
- 自动从任意历史对话归纳事实与经验。
- 任意模型都理解图片或文件；
- 删除 Knowledge Base 会保留对话——当前实现存在相反缺陷；
- Chat Workspace 是强隔离 Sandbox；
- TTS / Image 开关代表 Provider 原生多模态能力。

## 13. 代码与验证锚点

主要实现：

- `desktop/src/shared/uchat/core/runtime.ts`；
- `desktop/src/features/chat/core/protocol.ts`；
- `desktop/src/features/chat/adapters/chatMediaOrchestration.ts`；
- `desktop/src/features/chat/components/UChatThread.tsx`；
- `server/src/routes/proxy-provider/chat.routes.ts`；
- `server/src/routes/proxy-provider/message-persistence.ts`；
- `server/src/routes/proxy-provider/chat-tool-loop.ts`；
- `server/src/services/thread.service.ts`；
- `server/src/services/chat-file-context.service.ts`；
- `server/src/services/shared-nodes/thread-request-context.node.ts`；
- `server/src/db/thread.db.ts`；
- `server/src/routes/attachments.ts`。

主要回归：

- `desktop/src/shared/uchat/core/runtime.test.ts`；
- `desktop/src/features/chat/core/protocol.test.ts`；
- `desktop/src/features/chat/adapters/chatMediaOrchestration.test.ts`；
- `desktop/src/shared/api/__tests__/thread.test.ts`；
- `server/src/services/thread.service.test.ts`；
- `server/src/routes/thread/threads.routes.test.ts`；
- `server/src/routes/proxy-provider/chat.routes.test.ts`；
- `server/src/services/provider-proxy.service/index.test.ts`。
