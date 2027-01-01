---
status: current
owner: chat
last_verified: 2026-10-01
layer: raw-source
module: Chat
feature: UChat
doc_type: current-contract
canonical: true
related:
  - CHAT_CURRENT_TRUTH.md
  - chat/README.md
  - chat/persistence-and-media.md
  - uchat-internal-maintenance.md
  - chat/uchat-application-state-lifecycle-design.md
---

# UChat 当前合同

> UChat 是桌面端聊天状态与交互的主运行时。它不是完整 Chat backend，也不重新定义 Provider、RAG、AgentRun、Harness 或持久化数据库。

## 1. 分层

当前 UChat 分为三层：

```text
shared/uchat/core
→ protocol-agnostic state, types and orchestration

shared/uchat/ui
→ thread, message, composer and trace rendering

desktop chat integration
→ Mira REST, SSE, attachment, Agent and media adapters
```

边界：

- core 不依赖 React 页面、Fastify route 或 Provider code；
- ui 不直接请求 backend；
- integration 负责把 Mira Thread / Message / SSE 投影成 canonical UChat 对象；
- backend 继续持有 Thread、Message、AgentRun、Knowledge Base 与 Tool 真相。

## 2. Canonical Thread

旧知识库绑定只作为历史元数据读取，不能再创建或执行 RAG；绑定的旧会话只读。设置 → 工具已退役，统一使用扩展 → 能力。


UChat Thread 包含：

- id / title；
- createdAt / updatedAt；
- messages；
- metadata。

桌面 adapter 把 backend Thread 字段放入 metadata：

```text
workspaceId
modelName
knowledgeBaseId
roleId
imageEnabled
contextSummary
contextSummaryUpdatedAt
status
messageCount
lastMessage
```

UChat 不解释这些字段的业务真实性。它只保存并传递。实际语义见 [[CHAT_CURRENT_TRUTH]]。

## 3. Canonical Message

Canonical Message 包含：

- id / threadId；
- role；
- parts；
- parentId；
- status；
- optional toolTrace / metadata / errorMessage。

Parts：

```text
text
image
file
data
```

`data` part 当前用于 execution node 等运行时展示信息。

### Durable 事件合同（AGT-085）

事件的共享合同位于 `@ui-chat-mira/core/durable-events`。Server 原生投影与 Desktop adapter 使用同一类型和归并器；SSE envelope 为 `data-durable-public`。AGT-088 使 Pi Durable 成为唯一正式 Host Agent 入口，退役分支已物理移除旧引擎及依赖，未设置 MIRA_AGENT_RUNTIME 或显式 durable 均走原生运行时，旧值 pi_loop/langgraph 与其他非法值在 Agent 准入前拒绝。旧历史 Run 保持只读，不再恢复执行；旧未结算记录不取得新 Run 的准入所有权。Desktop 不再选择执行器，通过 x-mira-agent-runtime 响应头识别 native SSE。配对设备与 Cloud Remote 共用入口，沿用 canonical append、已有 scope 及线程所有权；本地触界授权独立。普通问答保持直达模型。支持当前原生文本与图像边界，不兼容旧知识库；知语 ATLAS 宿主管理和独立 MCP 已有实现；实际 Agent 可达的授权绑定与联合检索仍需验证。AGT-083 A/B/C 候选以账号级原生自动压缩、最大执行轮次替代自研请求预算；新 Run 冻结 nativeExecution，恢复不重新读取当前配置。旧未完成 Run 不恢复，历史记录保留。Effort 选项由当前模型支持的原生档位生成，线程和账号偏好只在受支持时生效；Main/Child 按角色模型独立冻结 nativeEffort，不再影响执行预算。不可调模型隐藏 Effort，不隐藏审批。真实网关仍待验证，候选尚未发布。

093.2 正式入口以 Desktop 的 clientRequestId 区分一次发送与主动重新生成，Remote 使用原有 canonical append 的 messageId / expectedTailMessageId。原生 binding 与 public frames 是实际运行的权威；同时投影已提交文本和真实终态 finish 供现有 Remote Host V1 客户端消费，不合成旧 Planner 活动。Mobile PR #476 已合入 dev（ea33a9e）：复用既有 Remote Host adapter 与 canonical history/state polling，approve/reject 提交界面实际展示的 approvalId，显式 recover 校验原 Run binding，恢复确认超时仅断开接收而不取消 Host，禁止重发已接收的 user message。Mobile 直接呈现 durable-activity 持久部件，不复制 Pi 状态机。真实 Android/iOS、Direct/Relay 联调仍由 AGT-094 验证，不能把 Host 路由和客户端测试视为实机通过。

归并器按账号、Thread、Run、Stream 身份拒绝串线，使用原生提交序号拒绝重复和过时的增量，断流后以新 stream 的 snapshot 替换旧投影。Text part 可携带可选的原生块身份 `id`，活动使用 `durable-activity` data part；历史只持久化已提交文本，按相同顺序读回现有 partsJson，不追加旧活动状态。旧消息不需要 text id。

SSE 先绑定服务端 Run/Thread/Message 身份，断流后通过已认证的 `GET /agent/runs/:runId/events` 重新订阅。收到 404 时通过 `POST /agent/runs/:runId/recover` 恢复原运行，不重发聊天请求。已终结的 Run 从原有消息 partsJson 读取安全快照；审批和取消使用原有 Agent API，转交精确的 native handle，不调用旧恢复器。原生提交前的文本末尾 ASCII 词片段暂缓公开，已知凭据格式过滤回归通过；不承诺识别任意未标记正文中的秘密。原生候选与应用消息投影仍分别拥有执行与展示真相。

当前已通过真实 Durable + 确定性模型的 transport/审批/持久化联调与 DOM 顺序测试。Mac Electron 使用显式 loopback 模型 fixture 走实际 HTTP/SSE、真实 read、切 Thread、运行中刷新及原 Run 自动重订阅，历史读回一致且没有重复 POST。另在同一候选代码上验证真实模型 Main/Child/Skill 与原生事件出口。两项证据分别成立，并非真实模型与 Electron 联合纵切；真实模型自主工具前发言、Electron 取消/审批联合场景、独立进程恢复仍需在 087 默认切换验收前核实。该段为迁移期测试证据，现行正式入口已唯一使用 Durable。

### Durable 切换记录（AGT-087 至 AGT-089）

维护者裁决：按新项目切换，不迁移旧 Planner 执行现场、待审批任务及 checkpoint，不建双引擎兼容层；保留历史消息读合同与 Git 回滚锚点。后续 AGT-088 已移除旧执行器，正式运行时见 [Agent 当前合同](AGENT_CURRENT_TRUTH.md)。

Durable 聊天的持久 AgentRun 所有权阻止同线程未结算任务被新请求覆盖。GET `/agent/runs/:runId/events` 仍是只读订阅；本地已认证用户在订阅不可用时可以 POST `/agent/runs/:runId/recover`，重新打开原有原生 Submission。校验原 Run、Thread、账号、assistant message 与 user parent 的身份；原生层复核原请求、模型、原生执行配置、能力范围及 driver lock。重新挂接失败不创建新任务、不删除或重写原历史、不伪造终态。候选开发态已接入该恢复入口；尚未切换默认入口。新消息显式保存 lineage。无需为此前无真实用户的旧候选记录增加兼容迁移。

AGT-089：应用 Run 与 assistant 占位绑定通过同一个 SQLite 事务提交；绑定失败则一起回滚，原生驱动尚未启动。开始失败或显式恢复时，在 driver lock 内使用原生 `submissionByRequest` 核实原输入是否准入。仅成功查询证明未准入且应用仍是原始空占位时，以应用层 `durable_not_admitted` 失败或已确认取消结算；不制造原生终态。查询失败、锁竞争、已观察历史矛盾或持久化失败均保留保护。原生已终结且任务树已空闲时直接从持久 Submission、Entry、Task receipts 和预算恢复结算，不重新准备能力、不重复生成。应用结算持久化失败时清除旧内存缓存，保留数据库准入，允许恢复同一 Run。晚到取消不能把已完成的原生结果重标为取消。

Durable 准备阶段使用现有确定性能力匹配预算（maxSemanticCalls=0），模型语义选择归入原生 Main 请求；既有默认执行器不受影响。模型配置备份导入与数据库初始化使用相同的受管 Task/AgentTask 参数，避免未发生实际配置变更却在重启时触发模型身份漂移；真实配置变更仍拒绝恢复。

验收证据分层：同进程 transport 与数据库故障注入回归、真实 Native Main/Child 跨进程批准/取消与预算/用量、独立 Server 进程实际 HTTP/SSE 恢复（loopback model fixture）。后者经原账号恢复原审批、异账号拒绝、只读订阅拒绝未附着任务、批准一次/取消零副作用并读取原消息终态。完整真实模型 + Electron 联合纵切仍属于 094/087；候选不切默认。多模态、知识库、Mobile/远程合同、触界本地授权及配置模型兼容仍须完成验证.

AGT-090 历史模型绑定（已由下文的 main 与 utility 取代）。Main 使用当前 llm 配置和原 Run 持久化的线程角色 LLM 参数，Child 独立使用 agentTask 配置，不回退 task。Pi AI 1.8.0 的 Model.samplingParams 传递现有 OpenAI-compatible 聊天适配器已支持的采样参数，maxTokens 由原生传输映射至协议字段。身份指纹包含实际采样参数，拒绝用不同绑定恢复；不改普通问答、旧执行器和准入策略。topK 不是现有 OpenAI-compatible 参数合同中的字段。

AGT-090 第二段：Durable 复用现有九类 Provider 连接与端点规范化（含 Ark coding/plan、Google、Cloudflare）。Pi AI 原生 OpenAI-compatible 传输保持既有 API 形态；Ollama 使用其文档化的 /v1/chat/completions，max_tokens、reasoning_effort 及 usage 由 Pi 传输，原生 topK 与无法等价映射的 think 值明确拒绝，不回退 /api/chat。Ollama 文档：https://docs.ollama.com/api/openai-compatibility；实际本地 Ollama 服务尚未验证。

图像能力以连接同步的输入模态声明优先，缺失时仅采用 Pi 1.8.0 精确 ID 一致的模型目录证据；未知/冲突模型不声明视觉，不按模型名称模糊猜测。候选仅限既有本地认证准入：当前用户图片支持上传得到的 UUID 相对地址或有效 inline data URL，沿用上传大小上限、校验 MIME/编码，拒绝任意网络 URL、路径穿越、文件和符号链接；不扩大原附件存储权限。既有上传存储没有账号级附件所有权台账，本次不新增 ACL，不能据此宣称账号级附件隔离。原用户消息保留引用，Run 固化当前图片字节，Pi 原生 input/Session 持有实际图文，不从历史图片或恢复路径重新读取本地文件。历史附件按现有 Provider 剪裁规则移除，保留文本；无视觉 Main 在写入会话前明确拒绝。KB、非图像文档、远程入口及默认运行时保持原边界。

当前 Main/Child 共用账号的 `main` 绑定。正式聊天经 Host 进入 Pi Durable，辅助调用走 `utility`。Durable 不引入额外语义模型调用，旧 agentTask→task 回退及聊天适配器已退役。

OpenAI-compatible 原生 Provider 通过 Pi AI 1.8.0 ProviderRequestOptions.fetch 注入现有 createProxyAwareFetch 网络设置。候选使用严格配置读取与流式 Node→Web Response，不在 SOCKS5 代理失败后直连，不等待完整 SSE 结束才交付增量；普通路径保留既有行为。Ollama 继续保持原本的本地直连语义。当前真实 Provider 验证使用已授权自定义连接 deepseek-v4.1-flash，九类配置及代理是独立协议/运行合同验证，不等于全部真实 Provider 可用。真实模型与 Electron/远程入口联合验收留给 AGT-094 等既定任务。

### Durable Activity 候选表达（AGT-086）

UChat UI 只消费现有 canonical parts 的公开安全合同。Main 的每个公开正文块是顺序边界；连续真实 tool/child anchor 组成可折叠的紧凑 Activity 段，不跨正文移动活动。Child 只将连续、身份匹配的自有工具缩进；被其他活动或正文打断的后续工具保持原位置，并标注已知归属。状态直接映射 native anchor；折叠摘要仅统计可观察状态，不推断任务进展。已完成的 Child 默认收起，进行中或具有异常/待审批后代时默认展开。现有精确审批入口独立保留；普通成功问答不增加 Activity 或结算装饰。仅原生可公开的结果身份可用，目前没有安全结果 URL 合同，不制造链接、不展示调用参数、JSON、签名或 Child 私有正文。默认运行时及权限未改变。

Mac 实机可通过 `pnpm smoke:electron:chat:mac --durable-fixture --durable-child` 重现实际 native Child/read、折叠、Thread 切换与运行中刷新；该模式使用 loopback 协议 fixture 而非真实模型。真实模型后端烟测独立验证原生事件；真实模型与 Electron 联合验证和维护者视觉验收仍需完成。单独的 renderer 回归覆盖审批可达、等待/恢复、失败/取消、顺序和无活动问答。

### UChat 表达层专项 · R01（流式正文）

维护者授权按四轮施工与一轮联合验收推进；本轮只处理正文渲染及其显示生命周期，保持 Pi 执行、审批、持久化、Trajectory 精确定位和触界合同不变。后续 R02 整轮过程边界、R03 折叠动效与滚动、R04 性能和联合整改、R05 联合验收。

- 普通问答的活跃输出及 Durable 的临时 `partial:` 文本块使用 Streamdown streaming 模式；提交后的 `entry:` 文本与历史正文使用 static 模式。旧历史无原生块 ID 仍按普通消息状态渲染。直接传递 canonical 文本，不截取前缀，不保留动画积压。
- Thread 切换允许 DOM 重挂载以维持隔离，已接收正文必须立即完整可见。历史 Markdown 解析成本另由 R04 验证，不保留所有线程的 DOM 作为修复。执行提示的正文可见性来自同一消息，移除旧全局可见性广播。
- 本机 Streamdown 2.5.0 原生动画实验：两段文字首次挂载及重挂载时所有字符均为 150ms 动画；追加时尾部既有字符变为 0ms，新字符为 150ms。故本轮采用原生增量渲染，不直接开启词/字符动画；维护者真人体验后明确取消正文动效：直接表达模型增量，不为动画重新引入字符队列。R03 只处理过程区域折叠及滚动。
- 参考 DSH AssistantNodeView、AssistantMarkdown 和 flow-motion 的稳定消息身份及分层表达原则；不移植 DSH 执行机制，不暴露内部推理。

R01 回归证据（2026-12-12，Mac）：真实 Streamdown DOM 新增回归验证首批完整文字、运行中切回、原生提交、结束与独立消息可见性。旧实现红灯，修复后聊天/UChat/Trajectory/Markdown 45 文件 304 项通过，root pnpm check exit 0。旧字符播放测试随组件退役，行为覆盖由实际 Markdown 回归接替；视觉动效与真实 Electron 联合验收留后续轮次。日志 .test-artifact/uchat-presentation/r01-{before,regression,check}.log。

### UChat 表达层专项 · R02（整轮表达与实时观察）

- 终态以原生 `run_outcome.answerEntryId` 与精确的 `entry:<id>:<block>` 后缀识别最终答案；仅有明确答案且正常完成的过程可自动折叠。多块最终答案全部保留；失败、取消、不确定或缺少可信边界的历史保持可见，不猜测答案。
- 过程和答案保留原有 keyed seat，收起不重挂载正文；Trajectory 反向定位以原始 activity/text ID 展开对应过程及嵌套活动。不移动审批控件、不改执行与授权。
- R01 真人反馈发现成行/成段输出。SDK 实际默认 `progress.partialIntervalMs=100`、`persistWithinMs=1000`，旧 Chat 使用 `observeCommits()` 只能收到已落盘发布。改用原生 `observeDoc(LiveDoc)` 获取内存进度；存储提交仍负责工具/Child/Entry/结算顺序与 native seq。新 `live` 帧只承载根会话的临时文字/生成状态，不改已提交事实、不存入历史；同一会话流有序送达，最终 Entry 原子替换临时内容。保留现有安全过滤、owner/stream 隔离、SDK 写盘策略及普通 Remote Host committed-text 合同。无新增依赖或模型调用。
- 正常生成统一使用三点等待动画（状态文字仅供辅助技术读取），重试等待和模型延迟仍显示真实状态；用户及助手气泡占满现有内容容器可用宽度，保留头像、角色对齐和外层最大宽度；没有原生状态不伪造，私有上下文和工具参数不转发，主模型思考展示见下文。正文不加淡入、逐字动画或人为缓冲；原生节流、模型分块、Markdown 渲染以及现有未完成凭据片段过滤仍可能影响实际可见粒度。
- Mac 回归：服务端真实 Pi + faux provider 81 项通过（含安全片段、临时转提交、断线/恢复、审批及 Trajectory HTTP）；桌面端 51 项通过（含实时状态、历史折叠、原生 ID 双向定位、无重播）；root pnpm check exit 0。HTTP 测试本次用 NO_PROXY/no_proxy=127.0.0.1,localhost 排除本地代理误路由，未改全局配置。日志 .test-artifact/uchat-presentation/r02-live-{server-retry,desktop,check-retry}.log。
- 缺口：未进行改后真实供应商/现场 Electron 复验；尚无完整的可信耗时展示，R03 过程动效、滚动锚定及线程恢复尚未施工。此轮仅施工与工程验证，不代替维护者验收。

### UChat 表达层专项 · R03（过程动效与滚动）

- 仅 UChat 过程区域使用原生 Web Animations：收起淡出 70ms、高度延迟 50ms 后收缩 110ms；展开高度 160ms、淡入 110ms，箭头转动 100ms。组件初次挂载与减少动态效果时不播放折叠动画。快速反向操作从当前高度继续，旧动画取消不得覆盖新状态。关闭时立即禁用交互及焦点，动画结束后隐藏。
- 原生 DOM 座位保留；整轮、活动组及 Child 的手动展开选择以 thread/run（旧历史使用 message）和精确活动 ID 隔离，在当前 UChatThreadView 生命周期内跨线程恢复，最多保留 4096 项选择；不写业务历史，不承诺应用重启后恢复。Trajectory 精确反向定位立即展开对应层级。
- 移动中的过程区域暂不参与 Chromium 原生滚动锚定；ResizeObserver 跟随既有贴底策略，阅读历史时不主动抢滚动位置。正文继续原样呈现，不添加字符/词/段动画、不调整 Pi 或 Markdown 增量机制。
- Mac 工程验证：聊天/UChat/Trajectory/Markdown 回归 45 文件 311 项通过；独立 Chrome 158.0.8127.108 使用真实 UChatThreadView 与项目 CSS，过程高度 636px 收缩至 0、展开过程实测中间高度约 342px；贴底距离 0，历史正文锚点折叠前后均 120px，快速反向操作、减少动态效果、线程切换恢复及原生 inert 通过。最终 inert 修订后四个针对性测试文件 48 项通过，root pnpm check exit 0。浏览器实验使用本机隔离 Vite 与测试消息，不接入真实模型/业务线程；日志和独立实验脚本在 .test-artifact/uchat-presentation/r03-*。
- 尚待 R04 性能检查及 R05 真实 Electron/模型联合验收。Chrome 独立布局实验不代替桌面端现场验收。

### UChat 表达层专项 · R04（渲染更新边界与代码卫生）

- 以 store 保留的未变更 message 引用为基础，消息行采用 React 浅比较 memo 边界，稳定其 disclosure provider 与 UI 回调；编辑状态只传对应行，运行提示只传当前活动行，审批 controller 仍传等待审批的消息。不使用忽略回调、权限或定位变化的自定义比较器。
- 桌面线程组件订阅当前线程而非整个线程数组，后台线程消息更新不应使当前消息列表因该订阅而刷新。移除无消费者的运行状态 ref。保留原生 Markdown memo、实时文本及原生 ID 定位；不引入虚拟列表、不重建运行时、不调整编译目标。
- Mac Chrome 158 独立测试：40 条已完成 Durable 历史消息，30 次实时增量，历史行函数执行 1200→0，当前行执行 30→30，MarkdownText 执行 30→30；同步更新耗时合计约 229.7→39.7ms，中位数 7.5→1.2ms（开发环境单次对照，不是端到端模型延迟或生产性能指标）。10 次草稿更新历史行执行 400→0。最终增量可见。此前历史 Markdown 已被 memo 保护，未替换库。
- 45 文件 311 项回归通过；新增更新边界测试后 UChatThreadView 31 项通过（真实 DOM、当前审批回调、再生成回调、历史行不重渲染）；R03 浏览器折叠和滚动复验、root pnpm check 均通过。日志和独立实验脚本在 .test-artifact/uchat-presentation/r04-*。
- 仍需 R05 真实 Electron/模型联合验收，尚未证明极长会话初次加载、媒体 context 更新或真实后台并发场景的全部性能。

### UChat 表达层专项 · R05（真实模型与 Electron 联合验收）

2026-12-13，Mac，候选 R04 commit 81af7d3d。使用隔离 Electron、独立数据库、工作区及实际远端 deepseek-v4.1-flash（mira-ai.tomzlab.cn），无模型桩、无工具模拟，不触碰业务线程。

- 首次普通问答真实烟测失败：persisted default route 固定以 agentEnabled=false 调用旧工具循环，返回 null 后 generateTextForRole 收集完整文本，createPersistedChatStream 再发单个 delta。R05 移除该无效调用，复用原有角色模型、附件预处理、参数与流式 provider adapter；标题等内部用途现已改用独立辅助模型，旧 generateTextForRole 聚合入口已删除。保留普通聊天历史保存与原生 Agent 路径，不调整 Pi、审批策略、运行状态或持久化合同。路由回归明确检查普通聊天不安装 full-answer callback、两段独立 SSE 增量以及完整历史。
- 修复后真实 Electron 普通问答：47 次可见文本长度变化、观测跨度 5458ms，最后标记可见且保存成功。不是 token 间隔测量，不承诺每 token 单独绘制。两个真实 Durable 任务同时 running；切线程回到 B 时保留 27 字已有前缀，停止 B 后 A 仍 running。共 3 个用户聊天 POST，无重复发送。日志 r05-real-retry.log（后续测试曾误要求窄栏隐藏列表的选中行可见，导致整次脚本退出非零）。
- 独立补验：Trajectory 窄栏按现有 container query 在选中详情后隐藏列表。改正烟测断言为精确选中行 attached、真实文件回执 visible、返回聊天 exact message/activity focus；不改产品布局。A run 52565a3a-63bc-4b1e-9c2b-f03cdff8fd32，Child child:16，真实 read tool:29，观察 33 次正文/状态变化，其中 23 次临时正文采样、26 次生成状态采样，最终正文与真实回执一致；正常过程自动收起、手动展开、跨线程选择恢复、最终历史 reload 后 parts 完全一致且默认收起；双向定位无额外聊天 POST。
- 审批：P run 83b24766-994d-439c-a35a-c9960ed5c1ff，隔离工作区 write 进入实际等待审批，批准前目标文件不存在，界面点击批准后同一消息完成且实际文件内容精确匹配。补验脚本 2 个 POST、exit 0。截图已查看（任务过程、Trajectory 实际工具内容、审批）。所有独立应用、临时数据库及工作区由原 smoke harness 清理；保留匿名合成任务截图与测试日志。
- 服务端普通聊天、provider、附件上下文回归 3 文件 39 项通过；root pnpm check exit 0。R05 证据见 .test-artifact/uchat-presentation/r05-{real,real-retry,rest,direct-regression,check}.log 与 r05-*.png；独立烟测脚本 r05-runner.mjs、r05-real-flow.mjs 存于同目录。旧通用 smoke 脚本并未作为本轮通过证据。
- 本次维护者授权的自验收，非独立评审：Mac 上普通/Agent 自然增量、真实 Main/Child、并发切线程与取消、成功折叠与恢复、审批、终态历史、Trajectory 双向定位均有实际证据。未验证 Windows 打包、极长历史初次加载、进行中整页 reload 后重连（本轮 subscriptions=0）；任务完成可信总耗时显示仍未交付，主观视觉体验不作验收替代。不得据此自动合并 dev 或发布。

### UChat 表达层收尾（AGT-084 / AGT-086，2026-12-14）

- 基线：dev 2f326ba9（PR #651 合并后），独立工作树 feat/uchat-finalization。不另建运行、恢复、审批机制。
- 原生耗时：从本 Run 的根会话、非后台、conversation-owned pi.generation 任务原生 startedAt/endedAt 取最早起点至最晚终点的 wall span；包含其等待与恢复跨度，不累加并行 Child 或工具时长，不计入 Host 准备、标题生成与渲染。仅当根生成记录均已终结且时间字段完整合法才投影可选 run_outcome.elapsedMs，终态与历史沿用同一既有 parts 保存/订阅合同。旧历史缺失值时不显示时间，不从消息时间猜测，不另存数据库。普通无活动直答仍不额外制造状态行。
- 首次订阅网络异常：原 consumeDurableRun 将已绑定 Run 首次 GET /events 放在现有 retry catch 之外，失败后跳过重试。纳入同一重试边界，保持原有所有者、stream、次数限制、404 恢复语义及取消策略。绝不重发聊天 POST 或新增执行请求。
- 实际 Mac Electron/Host/Pi/SQLite，命令 node scripts/smoke-electron-chat.mjs --durable-fixture --uchat-finalization，隔离 loopback 模型与文件读取。首次旧代码实验因尾部 ASCII 词片段过滤未匹配标记，修正为实际公开前缀后复现首次订阅失败、仍 running 且恢复超时。修复后主动失败一次 GET、第二次订阅恢复完全相同的原生 partial ID 和 14 字符公开正文、生成状态；实际 native model requests=2，chat POST=1，recover POST=0；终态 elapsedMs=3830，历史刷新后 parts 完全一致且耗时不变，exit 0。真实 Pi 与 Electron，模型使用确定性协议 fixture，不宣称真实付费模型复验。
- 服务端 delegation / trajectory integration 65 项通过，原生 scanTasks 独立核实终态毫秒值；初次取证 inspect 只包含活动任务，已改为实际持久记录。桌面 5 文件 95 项通过；root pnpm check exit 0；日志 .test-artifact/uchat-finalization/{reconnect-before-retry,reconnect-after,server-retry,desktop,check}.log。
- 边界：已验证活跃 Run 的整页 reload 和首次订阅失败；不保证无限断网、所有后端重启场景及 Windows 打包表现。未执行本轮真实供应商再烟测，不把施工验证等同于独立产品验收。不关闭 Issue、不合并 dev、不发布。

### DSK-046 · UChat 过程表达

- 消息、公开正文和活动的原生 ID 定位保留程序化 focus 与必要展开，不再为这些非交互容器绘制定位描边；按钮键盘焦点仍保留。
- 明确 answered 且存在可信原生答案边界时，已完成/已失败的局部活动允许整轮默认收起；失败事实仍可展开，未结算、取消、不确定、审批等待不自动收起。耗时使用既有 elapsedMs 以本地化时分秒呈现，历史缺值不推测。
- 每轮最多一个过程滚动区，按原顺序展示思考、中途发言和工具调用。公开发言仍分隔工具组，组内不单独滚动。短过程保持自然高度，上限为 min(400px, 50vh)。运行时跟随底部，上翻暂停，回到底部恢复，精确定位优先。生成中暂将最后一个活动之后的正文留在窗口外，出现后续活动时将中途发言纳入过程。完成后按 answerEntryId 划分最终答案，答案独立展示。
- 本节只描述 UChat 过程表达，不涉及 Pi、审批、工具能力、预算或持久化。Trajectory 连续滚动见 [Trajectory Workbench](architecture/trajectory-workbench.md#dsk-046-continuous-event-browsing)，标题见下文。工程证据不代替维护者验收。

### DSK-074 · 长会话渲染与轨迹回跳

- `UChatThreadView` 保留宿主接口、弹层和线程内的编辑状态。`UChatComposer` 处理输入及原有插槽，`UChatMessageRow` 展示消息，`UChatMessageList` 管理可见窗口、滚动和定位。规范消息、草稿及运行归属仍由原有 Runtime 维护。
- 40 条以内按原生列表渲染，超过 40 条使用项目已有的 React Virtuoso。阈值是本轮工程选择，按完整消息计数，不拆分单条消息中的活动。两种列表共用同一消息行、展示键和列宽。长会话只挂载视口附近的行，浏览器原生页面查找和跨行选区仅能覆盖已挂载内容。
- 距底部 48px 以内跟随输出和动态行高。上滚后记录首个可见消息的 ID 和偏移，切回会话时以其恢复阅读位置，短列表保留原生滚动值。记录仅保存在当前视图内。手动发送重新跟随，不在重挂载时触发发送或播放文本。
- Trajectory 按线程、请求和消息 ID 定位。离屏时先按索引让消息进入窗口，再由该行精确聚焦活动或文字。活动消失时仅退到原消息。切换线程或更新请求取消待执行的聚焦。编辑内容与删除的附件随编辑会话保存，行重挂载不应夺走输入焦点。
- 历史正文及已提交的公开发言使用 Streamdown 2.8.4 静态模式，实时文本使用流式模式。保留工作区链接、代码、数学公式与 Mermaid。取消正文动画的约定继续生效。
- `core/reconcileThread.ts` 直接匹配相同 ID 的前缀，只为分歧部分建立索引。按顺序优先消耗确切 ID，找不到时按角色与父消息匹配首条未使用的非错误记录。Durable 快照仍具有最终决定权。未修改审批、取消、恢复及持久化协议。

工程复测（2026-12-26 · Mac mini）

- Electron 45.1.0，800 × 680 窗口、600px 消息视口。生产构建的完整线程视图使用合成的 500 条历史及 1 条流式回复。预热后每版挂载 3 次，首次末条就位按连续两帧显示指定尾段且距底部小于 3px 计。基线为 0a559316，首屏挂载 501 条、视口内 6,565 个元素，耗时中位数 139.8ms。改后挂载 6 条、93 个元素，耗时中位数 52.0ms。此数据限于该样本，不含网络、真实推理和应用启动耗时。
- 同环境仅升级 Streamdown 的对照组依然挂载 501 条，但能正确替换等长的上一段并追加新段。改造后手动上滚再追加消息保留同一行，切回会话误差 1px。初次打开即定位、连续定位、工具缺失、编辑回收及 Markdown 代码、数学、图表单独复测。
- 对账逻辑与旧实现的 5,000 组固定种子输入结果相同。桌面端 211 个文件、1,359 项测试和根目录 `pnpm check` 通过。独立 Electron 不连接外部网络，未向真实供应商发送消息或提交审批，未覆盖 Windows。工程验证不替代维护者体验验收。
- 本地证据保存在 `.test-artifact/frontend-perf-1226/dsk-074/`。`before2.json`、`upgraded.json`、`isolated.json` 对应上述三组，`extrasFinal.json` 记录扩展用例，`node verify.cjs isolated` 可复核断言。与全量测试并行时，`proof.json` 有 1 次正文焦点采样为空。后续带事件记录的 12 次、独立对照 3 次和压力复测 24 次都命中，详见 `trace.json`、`isolated.json` 和 `stress.json`。该次原因尚未确定，保留为复核项。

### 持久化边界

Backend Message 表没有 `parent_id`。桌面按返回顺序重建线性 parentId，分页时首条消息使用服务端提供的前驱 ID。

因此 UChat 的 parentId 是当前运行时和编辑操作需要的 canonical linkage，不代表 backend 已持久化完整分支树。

## 4. 应用级 Runtime 生命周期

UChat runtime 由已登录应用会话持有：

- 同一 `sessionKey` 内路由切换不重建；
- Chat View 卸载不清空 Thread、Draft 或当前 Run；
- 登出或身份变化时替换 runtime；
- 替换 runtime 时停止旧客户端发送；
- 页面和设置不应订阅完整消息数组，只读取所需 slice。

## 5. Thread 加载

### 列表

`loadThreads` 只加载轻量摘要，用于 Sidebar。

### [DSK-085 · 线程历史与回收](https://github.com/uichat-mira/mira-desktop/issues/754)

首次进入读取最近 60 条消息。同一线程的重叠选择共享在途请求，失败后可以重试。切换线程时，后台读取只能更新所属线程。归档、删除或列表确认移除后，一并释放加载标记、草稿、附件引用和运行状态，旧请求失效。恢复归档后重新读取。

- 接口 `GET /threads/:id` 不带参数仍返回完整历史。分页传 `limit`（1 至 500），上翻额外传 `beforeMessageId`，值为当前已加载的第一条消息 ID，不含该条。游标限定在当前用户的当前线程内，按 `created_at`、SQLite `rowid` 排序。总条数和末条预览属于整个线程。`historyPage.previousMessageId` 用于首条消息的父子关系和接页校验。
- 首屏用总条数减去已加载条数计算更早的消息数，前插时按实际读回条数递减。Virtuoso 以此稳定绝对行号。上翻到顶部自动读取一页，失败保留现有内容并提供手动重试。显式轨迹回跳按页找目标，找到即停，重新校验消息与运行身份。切换线程或关闭明细会撤销旧定位意图。
- 最多保留最近访问的 8 个闲置线程的历史，前台、运行中和待审批的线程单独保留。淘汰已加载的历史不影响摘要或未发送草稿。此上限按线程数计算，单个线程可继续上翻至完整历史。
- 发送、编辑或重新生成时，若仍有未加载历史，先读取完整上下文。失败不提交截断的请求。普通发送不把完整历史写入显示窗口。结束后用近期页对账，只有接页边界一致才保留此前上翻的部分。分页详情已有侧栏所需信息，省去重复刷新整张列表。未分页的仓库仍使用原对账路径。

#### 本机验证

Mac mini 合成数据，基线 82cc4d0e。3,000 条摘要在同一进程预热 4 次后交替测量 15 次，`setThreads` 耗时中位数从 10.414 ms 降至 0.376 ms。SQLite 与 Fastify 对 1,000 条同时间戳消息（每条正文 1,024 字节）的未压缩响应为 2,227,419 字节，首屏 60 条为 134,195 字节。该对比仅针对响应体，未测模型推理或网络延迟。

隔离 Electron 45.1 以 150 和 151 条变高消息验证，首屏传入 60 条，各挂载 6 行。上翻、失败重试、流式追加、切回线程和工具定位可用。前插后锚点最终偏差小于 0.1 px。极长行测量时仍可能短暂跳动 1 至 3 帧。测试未连接外部模型。

### DSK-046 · 首轮标题提前

- 服务端标题触发及写回边界见 [CHAT_CURRENT_TRUTH · 对话入口](CHAT_CURRENT_TRUTH.md#41-对话入口)。
- Desktop 只对刚发送首轮的未命名线程观察摘要：共享单次在途读取，1 秒间隔、30 秒观察窗口、5 秒请求超时，命名或线程删除后停止，应用会话卸载时取消。只合并标题，不替换消息或触发主任务恢复；超出观察窗口时仍由正常历史刷新读取持久化标题。
- Mac 实际 Electron + Host + Pi/SQLite + loopback 模型协议实验：普通问答和 Durable 均在 running 时显示新标题，Durable 主回复先结束后标题仍可独立显示；三次聊天 POST、三次主模型请求、三次标题请求，无重复。服务端相关回归 105/105，Desktop 相关回归 31/31，全仓 pnpm check exit 0。首次服务端测试失败原因为新增测试消息缺少 canonical text part，补齐后重跑通过。日志 .test-artifact/dsk-046/title-{server-r2,ui,electron,check}.log。Windows、真实模型和超过观察窗口的主会场体验未复验。
- 收尾卫生复验：过期摘要不写回，流式增量不重复检查首轮命名资格；Desktop 76/76、Server 105/105、标题 Electron 三场景再次通过，root pnpm check exit 0。日志 .test-artifact/dsk-046/hygiene-{desktop,server,title-electron,check}.log。


## 6. Welcome 与 Thread 创建

进入“新对话”时：

```text
activeThreadId = null
composer draft exists
no database Thread yet
```

单纯进入 Welcome 不会预创建数据库 Thread。首次发送会通过 Repository 按当前 draft metadata创建 Thread；若用户在发送前执行需要持久 Thread 的显式操作（例如绑定 Workspace），Thread 可以由该操作提前创建。Sidebar 的“新对话”会 reset draft。

这避免仅打开 Welcome 页面就制造空历史记录。已有 Thread hydration 后继续使用自己的持久化 metadata；Welcome 默认值不会改写历史 Thread。

## 7. Composer

Composer state 按 Thread 保存：

```text
text
attachments[]
```

切换 Thread 时：

- 当前 Draft 保存在该 Thread key 下；
- 目标 Thread 恢复自己的 Draft；
- Welcome Draft 使用独立 key。

[DSK-040](https://github.com/uichat-mira/mira-desktop/issues/637) 的跨线程并行实现随 [#639](https://github.com/uichat-mira/mira-desktop/pull/639) 合入 `dev`。应用共享同一个聊天运行时，各线程分别持有操作控制器，状态按线程写入 `runStatuses`。切换视图保留其他线程的执行；停止只针对目标操作。同一线程中互相冲突的前台操作仍互斥。

Welcome 在准入前独立保存首次输入和创建配置，准入后移交新线程。历史恢复按线程订阅原有 Durable Run，迟到回调必须匹配原操作。不同线程仍可能竞争相同的文件、终端或浏览器资源。

2026-12-11 候选验证：Mac Node 26.13.1 / Electron 45.1.0，聊天相关 40 文件 276 测试通过；实际 Electron + Host + Pi Durable 使用隔离 loopback 模型协议夹具，两个 Durable 线程和一个普通问答线程的三次模型请求同时在途，刷新后逐线程重新订阅两个 Durable Run，取消其中一个不影响另一个完成，三次 POST 无重复提交、每线程一条 user/assistant、内容不串线。复现命令：`pnpm smoke:electron:chat:mac --durable-fixture --thread-concurrency`（仅测试进程 NO_PROXY 包含 localhost/127.0.0.1）。该次夹具仅验证以上路径，未覆盖真实供应商、跨平台、并行审批或共享工具竞争。

### Mira ID 云连接器（AGT-203）

只有从本机登录会话主动发送的普通主对话能使用云连接器。临时对话、Host 追加、远程请求、渠道、子任务和定时任务均不继承。已启用且允许智能体使用的服务进入现有 MCP 目录，Pi 的 `tool_search` 按需加载具体工具。

UChat 在原有审批栏展示本次操作、参数、授权范围和接收模型。工具执行沿用现有风险策略。敏感或未分类结果发给模型需要本人许可，和操作审批合并在同一次确认中。只读提示只描述操作风险。账号、授权、工具定义或接收模型变更后，旧许可失效。

Pi Durable 继续驱动多步操作。比如查邮件时，搜索结果只交给本次获准的模型请求。需要读正文时，Pi 通过 `control.addTools` 提供同一连接器的工具，下一次操作按实际参数单独确认。来自上一份结果的调用参数只在当前运行内存中保留，原生记录只保存调用标识、工具名、空参数和校验摘要。进程中断后不得凭空参数恢复该调用。后续请求不会自动重复附带搜索结果。

原本机登录会话通过聊天连接中的 `data-local-answer` 增量查看回答，重新订阅时取回当前草稿。草稿独立于公共消息和运行轨迹，生成结束即清除。完成的回答随原消息保存在本机，按账号读取和复制，随消息或对话删除。生成和回看均无额外倒计时。停用服务、退出云账号不影响已有记录。后续模型请求、摘要、压缩、记忆、自动朗读和远端历史只看到本机可见提示。

验证见 `cloud-turn.integration.test.ts`、`protocol.test.ts` 和 `DesktopChatMessageExtensions.test.tsx`。

### 7.0.1 智能体自动审批设置（SMOKE-04）

Desktop integration 在现有模型/执行强度菜单增加 Thread 自动审批选择；Welcome draft 在创建 Thread 时一并提交，切换视图不改变其他线程配置。Thread metadata `toolApprovalThreshold` 仅传递 off/low/medium/high/null（null 继承）。账号默认由 Host /agent-approval-settings 持有，Composer 在保存期间仅禁止当前线程发送及冲突设置。普通审批由现有工具执行合同及 Pi Durable 所有；UChat 不自行审批、不复制评级或权限规则。具体规则与验收边界见 TOOL_CURRENT_TRUTH §0.18 SMOKE-04。

### 7.1 统一发送

新建对话、续聊、编辑与重新生成统一使用 Pi Durable。输入框直接提供 Skill 和 Toolkit 候选，发送按钮不切换执行模式。旧知识库会话保持只读。角色对话不提供生图工具和手动配图入口。

## 8. 附件上传

Attachment Driver 负责：

```text
File
→ /attachments
→ canonical image or file part
```

Core 只管理：

```text
idle
uploading
uploaded
error
```

上传成功但发送前移除的远端文件，目前没有由 UChat 调用的删除 API。Core 注释明确把远端清理留作后续 backend capability。

## 9. 发送生命周期

### 9.1 乐观状态

发送开始时，runtime 先追加：

```text
User Message: complete
Assistant Message: streaming
```

然后调用 Run Driver。

### 9.2 SSE 映射

Desktop Run Driver 当前映射：

- `text-delta` → `message:part`；
- RAG sources → `message:metadata`；
- execution node / rag node → data part；
- tool event → `message:tool`；
- error → `run:error`；
- finish → `message:finish`；
- stream close → `run:finish`。

### 9.3 成功

成功后：

1. Assistant status 变为 complete；
2. 执行 afterSendSuccess；
3. 桌面端仅在本机账号启用自动朗读时，为当前可见线程的新助手文本回复启动朗读；
4. 重新读取 Thread 和列表。

### 9.4 流错误

若 backend 通过 SSE 返回 error：

- 当前 Assistant 变为 error；
- UChat 尝试重新读取 backend；
- 若 backend 没有持久化错误 Assistant，当前错误气泡可能只存在于本次内存状态。

### 9.5 Transport 异常

若 Fetch / Driver 直接抛错：

- 移除乐观 Assistant；
- 保留 User Message；
- 尝试重新读取 backend；
- 继续向调用者抛出原始错误。

## 10. Stop

[运行时](../desktop/src/shared/uchat/core/runtime.ts)按线程持有操作。`cancelSend(threadId)` 只中断目标线程尚未进入结算的操作，直到传输与对账结束才释放占用。退出应用会话时才会统一中止该会话的所有本地操作。

[桌面协议适配器](../desktop/src/features/chat/core/protocol.ts)只接受 Durable 聊天响应。主动停止已绑定的运行时，取消请求独立于已中止的流。断线重连时先订阅原运行，订阅返回 404 才请求恢复，不重新提交用户消息。旧版非 Durable 普通问答只有客户端中止传输的保证。详见[停止与终态](CHAT_CURRENT_TRUTH.md#64-stop)。

## 11. Edit 与 Regenerate

### Regenerate

- 目标必须是 Assistant；
- 找到前一个 User；
- 本地历史截断到该 User；
- 使用同一 User id 重新发送。

### Edit User

- 更新原 User Message id 和 parts；
- 本地裁掉后续消息；
- Repository 写回；
- 重新发送。

Backend 随后删除旧 tail，因此当前语义是替换线性时间线，不是保留多个版本。

## 12. Runtime State 合并

发送后 backend truth 与当前 runtime state 合并时，会尽量保留：

- runtime-only data parts；
- toolTrace；
- streamed error；
- 尚未持久化但有内容的 Assistant tail。

这用于避免 refresh 立即抹掉 execution node 或当前错误展示，但不改变 backend persistence 真相。

## 13. Slots 与扩展

### Thread Slots

UChat 提供：

- message content；
- message actions；
- ComposerTools（发送按钮左侧的应用扩展控件；能力与 Agent 开关仍在左侧）；
- optional composer suggestion；
- optional editor replacement。

助手消息操作栏使用既有 Message status、当前 Thread Run 和持久化 Agent metadata：未结算的当前回复（pending / streaming / running / waiting_approval）不展示操作栏；已结算及历史消息保持原有操作合同。不得依据单个工具是否完成判断整轮结束。

### Message Extensions

Desktop integration 使用扩展渲染：

- TTS；
- 智能体工具和历史消息的图片状态与预览
- 原回复下的记忆确认和回执。

记忆操作通过 `MessageExtensions` 的 `content` 插槽展示，任务过程折叠后仍可操作。Desktop 从当前持久化助手消息中读取已完成的根级 `memory` 活动，用线程、运行、任务与调用标识向宿主 `POST /memory/chat/open` 查询状态。模型正文、工具参数和普通文本不生成按钮。流式投影早于消息落库时，在本轮结束后补查一次。历史重载只查询，不重放写入。

目标选择、长期范围、忘记预览、重试和撤销均以宿主回执为准。一次操作只提交当前令牌和所选目标，影响范围变化后重新确认。响应丢失时先重新查询结果。查看原话前再次校验来源，用现有线程分页和消息聚焦能力定位用户原句。离开会话、切换账号或来源失效时取消过期定位，保留当前草稿。

UChat core 不直接调用 TTS、Image 或 Memory API。

### Agent UI

UChat 提供统一发送入口、审批和状态展示。服务端持有运行绑定，Pi Durable 负责执行和恢复。详见 [Agent 执行合同](AGENT_CURRENT_TRUTH.md#4-现行执行合同)。

### 智能体团队

当前对话的团队侧栏按实际任务展示成员、交接资料范围、进度和结果。关闭侧栏不会停止工作。

| 操作 | 发生什么 |
| --- | --- |
| 手动邀请原生成员 | 邀请内容追加到当前草稿，保留已有输入。发送后由 Mira 委派 |
| 手动邀请本机 CLI | 选适配器后直接发给独立的 CLI 会话。追问沿用原会话 |
| 请 Mira 自行分工 | 可在前台等结果，也可提交后台批次。以工具受理回执判断是否已启动 |
| 成员需要补充 | 后台报告或侧栏可补充给原成员。前台已结束的委派只把用户确认的补充写回主聊天草稿 |

邀请面板默认选择独立盲读。完整对话、指定资料、独立盲读的取材规则见[交接方式](forge/FORGE_CURRENT_CONTRACT.md#交接方式)。后台成员只获得受理时确定的材料，之后的插话不会自动送给成员。

**为什么完成了还没在聊天中看到报告？** 团队通过 SSE 通知客户端。原对话需要可见且加载完毕，输入框没有文字或附件，前台没有执行或审批，末条助手消息已结束。满足条件后，报告才会挂到该消息之后。切走时不会把结果投到另一段对话，也不会抢占用户草稿。重新打开时从服务端读取报告及展示位置，避免重复展示。

实现入口见 [邀请](../desktop/src/features/chat/team/Invite.tsx)、[回报展示](../desktop/src/features/chat/team/BackgroundTeams.tsx)和[团队控制接口](../server/src/agent/durable-runtime/team/routes.ts)。

## 14. 当前能力与非目标

UChat 当前已经成立：

- app-level runtime；
- Thread list / hydration；
- per-thread drafts；
- attachments；
- optimistic streaming；
- SSE event mapping；
- edit / regenerate；
- rename / archive / delete；
- execution trace；
- Agent UI control、团队成员与后台报告；
- application media extensions。

UChat 当前能力缺口与非目标（区分已确认待修复缺陷和明确的非目标）：

- backend Message 分支树；
- 同一 Thread 的冲突发送不在并发目标内；跨 Thread 并发见 §7 与 [#637](https://github.com/uichat-mira/mira-desktop/issues/637)，不可将历史全局锁当作产品约束；
- Stop 取消全部 backend work；
- 所有错误永久持久化；
- 自动清理 uploaded-but-unsent attachment；
- Provider / Knowledge Base / Agent 的业务选择；
- 通用长期记忆；
- 跨设备同步。

## 15. 代码锚点

- `desktop/src/shared/uchat/core/runtime.ts`；
- `desktop/src/shared/uchat/core/store.ts`；
- `desktop/src/shared/uchat/core/types.ts`；
- `desktop/src/shared/uchat/ui/`；
- `desktop/src/features/chat/core/protocol.ts`；
- `desktop/src/features/chat/core/runtime.tsx`；
- `desktop/src/features/chat/core/runtimePolicies.ts`；
- `desktop/src/features/chat/components/UChatThread.tsx`；
- `desktop/src/features/chat/adapters/chatMediaOrchestration.ts`。


### 桌面端思考展示

主模型返回的可读 thinking 与正文中的 `<think>` 内容按生成轮次归入独立的 `model_thinking` 活动，在对应工具调用之前显示，思考不会拆分滚动窗口。未完成的流式片段只在内存中保留，提交后写入消息 parts，不混入答案、标题或兼容文本流。有明确最终答案时，思考与工具过程随整轮默认收起，保留耗时摘要、答案、手动展开和轨迹定位。未回答、失败或等待审批时不自动收起。已脱敏标记的块、签名和子智能体私有内容不展示。远程设备和云端调用的历史与流式响应不包含该活动。已保存的旧消息不会自动回填。

### 临时对话

从侧栏开启临时对话时，宿主新建独立线程并持久化只读的 temporary 标记。空白输入框和工作区不会沿用原草稿。退出时回到原线程或欢迎页，切到其他线程也会结束临时模式。运行取消和归档只作用于临时线程。

临时线程沿用 Pi 的历史和运行存储，以便本次多轮对话。宿主从线程记录判断模式，禁止私人记忆读写、摘要回填、任务提议和渠道绑定。列表在分页之前排除临时线程，重开后不会作为普通历史恢复。正常退出后本地记录归档，崩溃可能留下未归档的临时记录。该模式不保证清除本地数据或模型供应商零留存。

### 重启后恢复原任务

恢复时按原任务准入时记录的工具范围校验技能包和已读资源。执行时仅保留原先获准、当前仍可用且指纹相同的工具，按交集重新确定可见技能。连接器临时离线不应导致无关任务恢复失败。技能内容变更、已读资源变更和请求身份不符仍拒绝恢复。

存在未结算 Durable 任务时，独立的消息写入接口在修改会话历史前返回 409，避免重试覆盖用户消息并截断原助手绑定。任务结束后恢复普通写入。
