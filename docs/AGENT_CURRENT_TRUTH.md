---
status: current
owner: agent-runtime
last_verified: 2026-12-09
layer: wiki
module: Agent
feature: AgentRuntime
doc_type: current-snapshot
canonical: true
related:
  - CURRENT_PRODUCT_TRUTH.md
  - ENGINEERING_MEMORY.md
  - harness/README.md
  - skill/README.md
  - development/agent-observability.md
---

# UIChat Mira Agent 当前真相

> 这页记录 `dev` 分支当前真实存在的 Agent 主线、执行分工、终止语义和已知实现偏差。它不是 Agent V2 设计稿，也不授权重开已经稳定的运行时合同。

## 1. 先说结论

正式 Agent 新任务与恢复只由 Pi Durable 执行。AGT-088 退役分支已删除旧 JSON Planner、LangGraph、Pi Loop、迁移期 Native Loop、旧工具节点及 Skill Agent 执行源码，卸载五项 LangChain/LangGraph 依赖及 Pi Agent Core/Pi AI 1.0.2。当前实际 Pi 生态统一为 1.8.0；保留历史只读数据合同与现行工具。旧执行器退役已通过 #625 合并 dev；工作项的验收范围分别见原始记录。团队功能的真实模型及桌面复验见 [#844](https://github.com/uichat-mira/mira-desktop/pull/844)。

## 2. 产品运行真相是 AgentRun 与 Pi 原生执行记录

应用 AgentRun 持有账号、线程、消息绑定、准入预算及公开状态；Pi Durable 持有原生执行、工具任务、审批与恢复事实。正式入口为 `server/src/routes/proxy-provider/chat.routes.ts` 和 `server/src/agent/durable-runtime/chat-transport.ts`；`server/src/index.ts` 初始化应用 Run 持久化，正式路由不再静态导入旧 `agent/index.ts` 或 `resume.ts`。旧 Graph/Planner 执行依赖已物理删除。

## 3. 唯一正式运行时（AGT-088 第一轮）

| 条件 | Host Agent 准入 |
| --- | --- |
| 未设置 MIRA_AGENT_RUNTIME 或显式 durable | Pi Durable |
| pi_loop、langgraph 或其他非法值（含空字符串） | 配置错误，消息持久化和模型请求前拒绝 |

主对话经 [Host 聊天入口](../server/src/routes/proxy-provider/chat.routes.ts) 提交，辅助请求单独使用 `utility`。历史 Run 的 GET 只读，旧未结算 Run 的 approve/reject/cancel 不再改变记录，recover/events 不启动旧执行器；已终态的旧操作保持幂等读回。旧等待记录不再取得 Agent Run 准入所有权，现行 Durable Run 的占用与 canonical append 防重放合同继续生效。旧历史仅有未配对用户消息的情况仍受原 tail 保护，历史数据处理方案需另行批准，不批量修改用户数据库。旧 facade 与执行器专属测试已退役。未完成的 Agent 标题生成等产品联合验收仍归 AGT-094；不宣称旧引擎退役整体完成。

### AGT-088 第二轮：原生宿主上下文与模型绑定解耦

Main/Child 使用 `durable-runtime/host-context.ts` 的显式宿主请求事实，不再构造 LangGraph Annotation、CurrentTaskFrame 或保存 Planner 的下一步、迭代计数、旧 checkpoint。现行工具授权范围与兼容证据投影仍保留；Pi Tasks/Entries 持有实际执行状态。第三轮已经删除单次调用的旧节点适配；见下文。

模型连接、有效参数、身份指纹统一从 `language-models/main-model.ts` 获取，当前账户的主模型为唯一配置来源，不加载旧 Skill Agent 来解析模型。会话窗口沿用 `agent/configured-context-window.ts` 的既有截取规则，直接由 Durable 生成 Pi AI 1.8 历史消息；原生执行不再通过旧 Pi Core 消息类型转换。不改变权限/审批合同或原生持久化格式。

### AGT-088 第三轮：原生工具调用脱离旧节点

`durable-runtime/invocation.ts` 直接使用 Harness 执行与证据、参数验证和现有权限函数，`approval-gate.ts` 保留原生 ToolTask memo/signal 及精确授权关联。新冻结调用使用 native 身份，历史 planner 身份仅作为既有原生 memo 的编码读取。Main/Child 不再合成 Planner nextAction 或调用 Normalize/Policy/Tool/Evidence 节点。普通参数错误返回实际 ToolResult，不再经旧 terminal 失败分类终止 Run；确定性真实 Pi+grep 回归已验证 Child 错参、纠正、Main 完成。未新增重试器、预算或调度器。

AGT-088 第四轮首片：Harness completed 与工具 isError 分离；调用返回显式携带 toolIsError，原生 ToolResult、执行证据、公开 Activity 与 Child 交接均保留真实失败，普通失败不新增终止条件。旧运行器专属 smoke 入口及无生产消费者的 task-intent/coverage-state 已移除；保留现行 Durable smoke 与真实能力验证，修复其旧导入。现有治理拦截的自主性问题另行审议。旧引擎源码和依赖已经清除，旧测试的独立产品行为迁移至现行合同测试；完整真实模型交付和桌面包装验收尚未完成。具体巡检证据与剩余项记录于 AGT-088 #573。

### Durable 渐进式披露（AGT-098）

Main 通过既有 Harness exposure policy 解析实际就绪及 Agent Access 范围；Child 使用父级授权上限及原有恢复 scope。两者共用 `agent/durable-runtime/capability-projection.ts`，由 Pi 原生 `environment` / `capabilities` PromptSection 披露环境、能力摘要，Skill 仍通过原生 Section。Capability Profiles 和工具定义仍由 Mira 所有；当前作用域外或不可用的工具不进入能力摘要。 目录参数使用既有 workspace 相对路径合同；用户显式选中的工具包偏好通过同一 Workbench 分组事实源进入 Main Section，不改变准入或初始工具集合。工具注册、按需加载和后续可见性由 Pi Registry / deferred / tool_search / modelTools 管理，不额外做 Planner 候选匹配、Schema promotion、二次排序或披露预算。既有整体任务预算、实际调用治理、冻结审批/恢复合同不变。AGT-088 残留卫生：旧 Progressive Resolution state、预算、Capability View 与 Schema Promotion 已物理删除。`AgentRunRuntimeInput` 直接描述持久化 Run 输入，不再依赖旧 Graph 请求/输出类型；历史 JSON 原样读回，旧执行字段只供历史兼容，不取得执行权。旧意图候选类型仅剩 MCP 诊断消费者，响应类型归属诊断模块，诊断排序行为不变。现行 Pi 披露、权限与执行连续性治理不在本次卫生范围内。

### Durable 原生截断终态（AGT-099）

Pi Submission 的 `done` 表示生成已结算，不代表回答完整。Main 与 Child 从实际 answer Entry 读取原生 `stopReason`；`length` 不执行截断工具参数、不追加宿主生成循环。Main 保留已提交的部分正文，以既有 `unanswered` 状态及可选 `reason: output_limit` 投影到公开终态与持久化 Run 的 `terminalReason`，Desktop 明确显示单次输出上限；Child 不将截断回答标为完整返回，向 Main 保留真实已完成工具证据及截断原因。现有整体预算与审批合同不变。2026-12-09 维护者批准现场 Main llm maxTokens 从 2048 调整为 12288，仍使用原模型和连接；这不是产品硬编码默认值。远程旧消费者仍可按既有 failed/unanswered 状态显示失败，不把新增原因视为成功。

### Durable 不确定副作用核对（AGT-099）

未确认副作用不自动重放。可信内部工具可通过现有失败回执声明一个已知目标的精确只读核对调用；原生 ToolResult Entry 只保存获准工具 ID 与参数哈希，Pi 原生 `control.addTools` 披露该观察工具，Main/Child 通过原有 scope、readiness、冻结参数及审批合同核验。未知目标、失联、原生中断/restart-limit、权限撤销或不匹配的调用仍然拒绝。核对期间禁止其他工具调用和委派；观察结果不会自动清除原不确定副作用或授权重试。原始不确定结果保留，任务最终 blocked 时可展示真实核对回答，不能因模型文本或新的观察就宣称原操作成功。当前触界仅对 Main IPC 返回明确 occurrence ID 的 uncertain 结果提供 `chujie_look` page 同目标核对；不跨 Tab、不绕过 Human 控制。没有独立调度器或预算。

### Durable 原生执行设置（AGT-083 A/B/C 候选）

维护者于 2026-12-15 决定退役 G09 自研请求次数额度。当时的隔离候选通过现有账号设置保存 autoCompaction（默认 true）和 maxTurns；新 Run 准入冻结 nativeExecution，Main 与其 Child 按同一原生配置执行，恢复读取原快照。没有线程级压缩或轮次配置。maxTurns 是每 Conversation 的工具轮次，不是模型请求、时间、token、金额或全树共享上限；最后一轮工具正常执行，原生 turn_limit 投影为任务未完成，保留已有公开文本和证据。候选 256 仅供实验，默认值待维护者确认，不作为已验收产品值。Pi 负责原生压缩、重试、取消及 usage；原始历史用于 scope、receipt 和答案恢复，模型可见压缩窗口不承担此职责。删除私有预算 Doc、许可代理、临界报告及撤工具逻辑。旧已终结消息的预算状态仅作为历史读合同；无 nativeExecution 的旧 Run 不恢复或取得新任务准入所有权，不改写历史。账号/线程审批和普通直答保持原合同；C 候选从 Pi 原生模型目录映射 Effort 档位；精确端点匹配使用原生协议配置，通用 OpenAI 网关仅采用已声明协议与精确模型 ID 的共同档位。账号默认未设置时使用模型默认；线程偏好、账号偏好须属于当前角色模型支持的档位方可生效。新 Run 冻结 Main/Child nativeEffort，恢复不重读当前偏好。无可调档位时隐藏 Effort，不影响审批和运行设置。已有偏好原值保留，不再关联旧额度。真实 Pi 与本地 HTTP 模型协议联调通过；真实网关支持情况仍待验证，候选不发布。现行决策见 [AGT-083](https://github.com/uichat-mira/mira-desktop/issues/568)。

## 4. 现行执行合同

前台委派在本轮取回结果，后台团队在受理后允许主对话继续。两条路径复用 Pi，成员均只能工作一层。桌面操作见 [UChat 团队面板](uchat.md#智能体团队)，取材范围见 [上下文交接](forge/FORGE_CURRENT_CONTRACT.md#交接方式)。

### 派工与回报

- `durable-runtime/candidate.ts` 以 Pi 原生任务和 Entries 持有 Main 执行；`delegation.ts` 以 native Child owner、submission 与 scope 持有单层委派。`delegate_task` 是运行时协议，非普通 Harness invocation。保持既有参数合同：goal、1–8 条 acceptanceCriteria、可选 includeImageEvidence；Child 不再委派 Child。
- 本机持久 Agent 对话可用 `delegate_task(background=true)` 交接独立文本分析或已开放的网页读取。Mira 在主会话的 Pi Section 中判断是否需要分工。用户要求亲自处理、简单直答、需要立即使用结果的任务继续走原路径。临时、远程、渠道和定时运行不提供后台入口。
- `durable-runtime/team/` 在工具受理时固定原请求、模型和交接正文。主任务和 `parallel` 中的附加任务共用交接资料，整组校验后一次受理。同一轮最多三项，Pi 的 `afterTools` 收齐后启动。每个账号按批次排队，批内最多两名成员并行。成员与汇总使用独立于前台的 Pi 存储、原生 Conversation、Submission、请求 ID 和终态回执。成员不能派工或执行写操作，汇总不加载工具，不读之后的聊天。[执行时限](../server/src/agent/durable-runtime/team/host.ts)为 15 分钟，首次按批次创建时间计算，续办按恢复时间计算。
- `chat_team_reports` 保存待执行输入与展示结果。登录或重新打开对话时核对未完批次，再用 Pi 已提交的记录恢复。回报通过本机 SSE 通知 UChat 刷新，在前台回复、审批和草稿结束后定位到原对话的助手消息，仅展示一次。后续本机请求将已交付文字作为助手历史纳入原上下文预算。团队侧栏显示每位成员的任务、交接方式、状态和正文。关闭侧栏不影响回报。
- 仅交任务或交完整对话时，后台原生成员可通过 `ask_parent` 交回问题。指定资料和独立盲读只做文本分析，不提供反问和网页读取。用户可在报告或团队侧栏补充，内容进入原成员的 Pi Conversation，保留已展示的问答与其他成员的结果。整组停止先写入新版本，再中断本轮执行。恢复只处理未完成项，整理失败可单独重试汇总。旧版本的执行回执和展示确认不会覆盖后续操作。
- 默认派给原生成员。用户在本轮点名 OpenCode 时，Mira 可通过原有 `forge_cli` 审批入口发起 `adapter=opencode, background=true`，用 `parallel` 同时交给原生成员。基础 CLI 直聊保留。混合团队使用同一份冻结材料和同一个报告，不依赖 Forge 项目。外派使用本机只读 CLI，禁止再派工。只有同一外部会话的有效终态、可见正文和正常退出才能作为回执。已经启动但失去回执的任务标为结果未确认，恢复时不自动重发。
- 本机普通 Agent 对话的原生 Child 可以用 `notify_parent` 回报重要发现并继续工作，或单独用 `ask_parent` 结束本次委托并交回问题。问题回执为 `needs_input`，通信不算业务动作证据。主会话在原委托结算时读取，结合已有信息决定是否询问用户。指定资料、盲读、临时及渠道会话不开放这两个工具。
- 前台委派的公共活动流只提供通信动作和状态。UChat 在当前成员的回复页按原运行及子会话身份读取本地轨迹结果；补充内容由用户确认后追加到主会话草稿。不会自动发送、恢复已结束的 Child 或启动另一个后台驱动。

### 复核入口

- [后台准入与材料截点](../server/src/agent/durable-runtime/team/admission.ts)、[成员执行与汇总](../server/src/agent/durable-runtime/team/execution.ts)、[停止与续办](../server/src/agent/durable-runtime/team/control.ts)。
- [后台团队回归](../server/src/agent/durable-runtime/team/team.test.ts)、[OpenCode 回执测试](../server/src/agent/durable-runtime/team/opencode.test.ts)、[前台空闲与报告展示](../desktop/src/features/chat/team/BackgroundTeams.test.tsx)。外部 CLI 的真实安装、登录和模型可用性需另行核验。

### 工具、审批与结果

- `durable-runtime/skill.ts` 发现已安装标准 Skill，以原生 Section 呈现目录并按真实授权读取 `skill://`；Skill 不自动授予工具。旧 forked Skill Agent 与私有 runtime adapter 已删除，实际 Office 能力使用已注册的 Harness 工具。历史 Skill Flow 和报告资料仍保留读取，不激活旧 controller。
- `invocation.ts` 从实际 Pi ToolTask 参数归一化、schema 校验、冻结及调用现有权限函数，再进入真实 Harness。`approval-gate.ts` 通过原生 memo/signal 维持 exact-input 授权、账号/线程/调用身份与原生恢复；旧 planner discriminator 仅用于既有原生 memo 身份读取。
- Harness 调用生命周期与工具实际 isError 是不同事实，原生 ToolResult、Child 交接、公开 Activity 和证据保持错误状态；结构化工具错误的 code、retryable、suggestedAction 从现有回执保留，不增加失败推理器。普通错误由原生模型循环处理。真实授权、撤销、取消与不确定副作用保护不因退役而改变。
- `public-events.ts` 将原生 Entries 投影成公开活动；应用 AgentRun、线程消息与客户端归并器持有业务绑定与表达。不得把旧 Planner 决策、Graph 终态或原始内部推理当现行事实。主模型可以在本轮直接答复，无需派工。

## 5. 物理退役与验收边界

使用 pnpm 卸载旧执行依赖后，旧源码编译失败；删除无现行消费者的执行模块，Server 类型检查及生产 bundle 构建恢复通过。保留历史 Run/报告读取、实际工具、授权、文件与证据基础设施；显式产物登记 helper 的原子性、冻结工作区和历史读回仍有独立测试，但不能据此断言当前 native 自动产物登记已验收。无新执行器、重试器、调度器或替代 Planner。全量测试、真实模型 SVG/非 SVG 交付、目标桌面包装启动与跨版本存续审批验收仍以 #573 的实测证据为准。

## 6. 文档引用规则

Agent 相关说明按以下优先级判断：

1. 当前代码与可重复测试；
2. 本页；
3. `TOOL_CURRENT_TRUTH.md` 与 `uchat.md`；
4. 标准 Skill 与原生委派的现行代码参考；
5. observability runbook；
6. project-control 施工与验收记录；
7. design、plan、pilot 和历史材料。

发现代码与 settled contract 不一致时，必须同时记录：

- 目标合同；
- 当前实现行为；
- 偏差影响；
- 修复是否已经验证。

不能选择其中一边，把另一边悄悄抹掉。
