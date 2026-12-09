---
status: current
owner: agent-runtime
last_verified: 2026-07-30
layer: wiki
module: Agent
feature: AgentRuntime
doc_type: current-snapshot
canonical: true
related:
  - CURRENT_PRODUCT_TRUTH.md
  - ENGINEERING_MEMORY.md
  - harness/agentgraph-harness-protocol.md
  - harness/README.md
  - skill/README.md
  - skill/pi-skill-agent-execution.md
  - development/agent-observability.md
---

# UIChat Mira Agent 当前真相

> 这页记录 `dev` 分支当前真实存在的 Agent 主线、执行分工、终止语义和已知实现偏差。它不是 Agent V2 设计稿，也不授权重开已经稳定的运行时合同。

## 1. 先说结论

正式 Agent 新任务与恢复只由 Pi Durable 执行。AGT-088 第一轮已经切断 Host 到旧 Pi Loop / LangGraph 的启动、审批和恢复分支。当前仍有旧状态与工具节点适配依赖，后续切片负责解耦和物理删除；不能将入口退役等同于整个旧引擎已删除。本文后续涉及旧 Planner 的状态/节点说明仅为待退役依赖与历史兼容背景，不是现行执行器选择合同。

## 2. 产品运行真相是 AgentRun 与 Pi 原生执行记录

应用 AgentRun 持有账号、线程、消息绑定、准入预算及公开状态；Pi Durable 持有原生执行、工具任务、审批与恢复事实。正式入口为 `server/src/routes/proxy-provider/chat.routes.ts` 和 `server/src/agent/durable-runtime/chat-transport.ts`；`server/src/index.ts` 初始化应用 Run 持久化，正式路由不再静态导入旧 `agent/index.ts` 或 `resume.ts`。旧 Graph/Planner 依赖尚未全部迁出。

## 3. 唯一正式运行时（AGT-088 第一轮）

| 条件 | Host Agent 准入 |
| --- | --- |
| 未设置 MIRA_AGENT_RUNTIME 或显式 durable | Pi Durable |
| pi_loop、langgraph 或其他非法值（含空字符串） | 配置错误，消息持久化和模型请求前拒绝 |

普通聊天不读取该设置，保持直答路径。历史 Run 的 GET 只读，旧未结算 Run 的 approve/reject/cancel 不再改变记录，recover/events 不启动旧执行器；已终态的旧操作保持幂等读回。旧等待记录不再取得 Agent Run 准入所有权，现行 Durable Run 的占用与 canonical append 防重放合同继续生效。旧历史仅有未配对用户消息的情况仍受原 tail 保护，历史数据处理方案需另行批准，不批量修改用户数据库。旧 facade 与直接测试仍保留到依赖剥离/删除切片，不是 Host 可选执行器。未完成的 Agent 标题生成等产品联合验收仍归 AGT-094；不宣称旧引擎退役整体完成。

### AGT-088 第二轮：原生宿主上下文与模型绑定解耦

Main/Child 使用 `durable-runtime/host-context.ts` 的显式宿主请求事实，不再构造 LangGraph Annotation、CurrentTaskFrame 或保存 Planner 的下一步、迭代计数、旧 checkpoint。现行工具授权范围与兼容证据投影仍保留；Pi Tasks/Entries 持有实际执行状态。第三轮已经删除单次调用的旧节点适配；见下文。

模型连接、有效参数、身份指纹统一从 `services/configured-pi-model.ts` 获取，不加载旧 Skill Agent 来解析模型。会话窗口沿用 `agent/configured-context-window.ts` 的既有截取规则，直接由 Durable 生成 Pi AI 1.8 历史消息；原生执行不再通过旧 Pi Core 消息类型转换。不改变模型参数默认值、权限/审批合同或原生持久化格式。

### AGT-088 第三轮：原生工具调用脱离旧节点

`durable-runtime/invocation.ts` 直接使用 Harness 执行与证据、参数验证和现有权限函数，`approval-gate.ts` 保留原生 ToolTask memo/signal 及精确授权关联。新冻结调用使用 native 身份，历史 planner 身份仅作为既有原生 memo 的编码读取。Main/Child 不再合成 Planner nextAction 或调用 Normalize/Policy/Tool/Evidence 节点。普通参数错误返回实际 ToolResult，不再经旧 terminal 失败分类终止 Run；确定性真实 Pi+grep 回归已验证 Child 错参、纠正、Main 完成。未新增重试器、预算或调度器。

AGT-088 第四轮首片：Harness completed 与工具 isError 分离；调用返回显式携带 toolIsError，原生 ToolResult、执行证据、公开 Activity 与 Child 交接均保留真实失败，普通失败不新增终止条件。旧运行器专属 smoke 入口及无生产消费者的 task-intent/coverage-state 已移除；保留现行 Durable smoke 与真实能力验证，修复其旧导入。现有治理拦截的自主性问题另行审议。旧引擎源码、依赖、旧测试和命令尚待第四轮清除；完整真实模型交付和包装验收尚未完成。具体巡检证据与剩余项记录于 AGT-088 #573。

### Durable 渐进式披露（AGT-098）

Main 通过既有 Harness exposure policy 解析实际就绪及 Agent Access 范围；Child 使用父级授权上限及原有恢复 scope。两者共用 `agent/durable-runtime/capability-projection.ts`，由 Pi 原生 `environment` / `capabilities` PromptSection 披露环境、能力摘要，Skill 仍通过原生 Section。Capability Profiles 和工具定义仍由 Mira 所有；当前作用域外或不可用的工具不进入能力摘要。 目录参数使用既有 workspace 相对路径合同；用户显式选中的工具包偏好通过同一 Workbench 分组事实源进入 Main Section，不改变准入或初始工具集合。工具注册、按需加载和后续可见性由 Pi Registry / deferred / tool_search / modelTools 管理，不额外做 Planner 候选匹配、Schema promotion、二次排序或披露预算。既有整体任务预算、实际调用治理、冻结审批/恢复合同不变。旧 Planner 仍有消费者的 Progressive Resolution 随 AGT-088 退役；下文涉及 Planner 的说明仅为待退役内部依赖与历史背景。

### Durable 原生截断终态（AGT-099）

Pi Submission 的 `done` 表示生成已结算，不代表回答完整。Main 与 Child 从实际 answer Entry 读取原生 `stopReason`；`length` 不执行截断工具参数、不追加宿主生成循环。Main 保留已提交的部分正文，以既有 `unanswered` 状态及可选 `reason: output_limit` 投影到公开终态与持久化 Run 的 `terminalReason`，Desktop 明确显示单次输出上限；Child 不将截断回答标为完整返回，向 Main 保留真实已完成工具证据及截断原因。现有整体预算与审批合同不变。2026-12-09 维护者批准现场 Main llm maxTokens 从 2048 调整为 12288，仍使用原模型和连接；这不是产品硬编码默认值。远程旧消费者仍可按既有 failed/unanswered 状态显示失败，不把新增原因视为成功。

### Durable 不确定副作用核对（AGT-099）

未确认副作用不自动重放。可信内部工具可通过现有失败回执声明一个已知目标的精确只读核对调用；原生 ToolResult Entry 只保存获准工具 ID 与参数哈希，Pi 原生 `control.addTools` 披露该观察工具，Main/Child 通过原有 scope、readiness、冻结参数及审批合同核验。未知目标、失联、原生中断/restart-limit、权限撤销或不匹配的调用仍然拒绝。核对期间禁止其他工具调用和委派；观察结果不会自动清除原不确定副作用或授权重试。原始不确定结果保留，任务最终 blocked 时可展示真实核对回答，不能因模型文本或新的观察就宣称原操作成功。当前触界仅对 Main IPC 返回明确 occurrence ID 的 uncertain 结果提供 `chujie_look` page 同目标核对；不跨 Tab、不绕过 Human 控制。没有独立调度器或预算。

### Durable 候选任务预算

设置 → 智能体：当前 Host 本地账号配置每个新 Durable Run 的最大模型请求次数（默认 128，上限 256）与最长墙钟时间（默认 1800 秒，上限 1800 秒，包含审批等待）。配置在 Host SQLite 持久化，新 Run 准入时绑定预算快照；Main/Child 共享既有原生预算治理。恢复沿用原快照，旧候选 Run 无快照时保留原 256/300 秒合同。 AGT-099 推荐默认值升级仅作用于新准入与恢复默认，既有账号保存值不自动覆盖。Main/Child 新模型绑定及模型恢复默认均推荐 maxTokens=32768；Child 单次输出可编辑且启动/导入保留自定义值，其他托管采样参数不变。上下文窗口继续由实际模型参数约束，不统一假定所有模型具有相同容量。普通问答不受此限制；新 Agent Run 默认 Durable。设置接口仅本地认证账号可读写，不扩大远程 scope。

## 4. Main Planner 当前职责

Main Planner 是 task-model 驱动的下一步决策器。

它负责：

- 维护完整用户目标；
- 维护 `currentTaskFrame` 与轻量 `planList`；
- 区分 evidence answerable 与 task completable；
- 选择直接回答、询问用户、检索、具体工具或委派工作包；
- 接受 SubAgent 返回的结构化 Evidence；
- 判断用户全局目标是否完成；
- 冻结最终 `finalizationPacket`。

允许的动作仍是：

- `answer`
- `ask_user`
- `retrieve`
- `use_tool`
- `error`

`planList` 只表达任务方向与完成状态，不保存工具结果、事实、Evidence 或推理。

Pi Loop 没有全局 iteration cap。`maxIterations = 0` 只保留兼容和诊断语义；schema replan 与 recoverable failure 仍有局部预算。

## 5. 当前有三类执行路径

### 5.1 Main Agent 直接路径

纯回答或一个具体调用即可完成的简单动作，由 Main Planner 直接处理：

```text
answer
  -> Generate
  -> Finalize

retrieve
  -> Retrieve
  -> Evidence
  -> Planner

use_tool(concrete tool)
  -> Normalize
  -> Policy
  -> Tool
  -> Evidence
  -> Planner
```

具体 Harness 工具执行必须从 frozen `pendingToolCall` 开始。

### 5.2 通用工作包委派：delegate_task

`delegate_task` 是 Main Planner 可见的 **运行时委派协议**，不是普通 Harness invocation。

它用于一个边界清楚、可独立验收、通常需要多次顺序工具调用、执行后验证或局部恢复的工作包。

```text
Main Planner
  -> use_tool(delegate_task)
  -> Generic Task SubAgent
  -> child-local plan / act / observe / recover
  -> structured observation / Evidence
  -> Main Planner acceptance
  -> next decision
```

当前硬边界：

- 委派参数必须包含完整 `goal` 与 1–8 条 `acceptanceCriteria`；
- Child 只拥有这个局部工作包；
- Child 只看见当前实际暴露且允许的工具；
- `delegate_task` 不进入 Child 工具面，V1 禁止递归委派；
- Child 的 concrete tool 调用仍受工具绑定、Policy、approval 与运行环境约束；
- Child completed 只表示局部工作包完成；
- 用户全局目标是否完成仍由 Main Planner 判断；
- needs_input 由 Parent 向用户提问；
- approval 由 Parent 持有并恢复 exact checkpoint；
- terminal child failure 进入 Main Agent terminal failure。

代码入口：

- `server/src/agent/delegation/contract.ts`
- `server/src/agent/nodes/generic-task-subagent.ts`
- `server/src/agent/nodes/prepare-context-with-delegation.ts`

### 5.3 Skill-owned SubAgent

命中的任务型 Skill 可以声明 `execution.context = fork`，把领域施工交给一个隔离的 SubAgent。

```text
Skill match / continuation
  -> SkillContext + ExecutionProfile
  -> forked SubAgent
  -> Skill-scoped Harness tools
  -> optional Skill-private Runtime
  -> Evidence / Artifact / Requirement
  -> Parent governance and delivery
```

Parent 保留：

- 用户对话；
- 全局目标；
- Policy 与审批；
- 恢复和终止治理；
- Evidence 接收；
- 最终 Generate 与交付。

Skill-owned SubAgent 负责：

- 领域任务的局部规划；
- 工具循环；
- 结果观察与局部修复；
- 专业 Runtime 调用；
- Artifact 构造；
- task-local completion。

当前返回边界：

| SubAgent 结果 | Parent 行为 |
| --- | --- |
| `completed` | Evidence 提交后冻结 Parent finalization packet，直接进入 Generate，不让 Main Planner重做施工 |
| `needs_input` | Parent 按结构化 requirement 向用户提问，不重新解释领域施工 |
| `insufficient_evidence` / recoverable failure | 回 Parent 恢复，但工具面收窄到 active Skill 声明的能力 |
| approval required | 保存 transcript checkpoint 与 exact invocation，由 Parent 等待审批 |
| terminal failure | Main Agent failed，Generate 不运行 |

Stateful Skill 可以使用确定性的 Flow / Reducer 作为该 Skill 的单一 SubAgent controller；不会在它上面再叠加第二条自由模型循环。

Skill-private Runtime 不等于全局 Harness Tool。它不能凭 Skill 声明自动获得可用性或权限，也不能绕过 Parent 治理、审批和可观测合同。

代码入口：

- `server/src/agent/nodes/prepare-context-with-forked-skill.ts`
- `server/src/agent/nodes/forked-skill-agent.ts`
- `server/src/skills/agent/profiles.ts`
- `server/src/skills/agent/subagent-runtime.ts`

## 6. 不可破坏的具体工具调用合同

对普通 concrete tool invocation：

1. Planner 只输出 `nextAction.use_tool`；
2. Normalize 校验 schema 并冻结 `pendingToolCall`；
3. Policy 只判断 frozen invocation；
4. Tool 只执行与 Policy 一致的 `toolId / toolCallId / inputHash`；
5. Tool / Retrieve 先产生 pending facts；
6. Evidence 是累计证据的单一写入者；
7. Evidence 完成后才允许回 Planner 或进入冻结交付；
8. `selectedToolId` 只服务 UI、trace、diagnostics 与兼容读取；
9. capability match、embedding、rerank 或 UI 选中状态不得成为 invocation；
10. Generate 只能消费 finalization packet 引用到的真实 Evidence。

## 7. Approval 与 Resume

审批授权绑定：

- `toolId`
- `toolCallId`
- `inputHash`

命令、参数、cwd、env、timeout 或目标资源变化后，必须重新判断。

恢复流程使用持久化 checkpoint 和原 frozen invocation，不根据审批消息重新猜参数。

SubAgent approval 额外保存 transcript checkpoint。只有当前被冻结的 invocation 可以回放，旧批准不能变成可复用权限。

## 8. Generate 与完成判断

`answer` 是 Main Planner 的终止动作，必须带可验证的 `completionProof`。

Generate：

- 不再决定任务是否完成；
- 不重新选择工具；
- 只组织 frozen finalization packet 引用的 Evidence；
- 对 `ask_user` 使用确定性交付，不调用回答模型；
- 无法解析 Evidence ref 时失败；
- 检测到内部工具协议泄漏时阻断交付。

Finalize / Evaluate 只检查 Planner 终止决定是否成功交付，不重新做语义完成判断。

## 9. 终止状态合同

| 情况 | 目标合同 |
| --- | --- |
| 正常回答 | Graph `completed`，回答已交付 |
| 需要用户输入 | Graph `waiting_user`，交付确定性问题 |
| 等待审批 | Graph `waiting_approval`，保存 frozen invocation 与 checkpoint |
| terminal failure | Graph `failed`，Generate 不运行 |
| recoverable failure 仍有预算 | 失败事实进入 Evidence，回 Planner 恢复 |
| recoverable failure 恢复耗尽 | 进入 guarded answer，Graph `completed`，明确报告未完成项与失败影响 |

### dev 已知实现漂移：恢复耗尽被升级为 terminal error

截至 2026-07-30，`dev` 当前实现与上表最后一条不一致：

- `getRecoveryExhaustedPlannerConclusion(...)` 直接返回 `nextAction.type = error`；
- Planner 写入 `errorMessage / blockedReason`；
- Pi Loop 进入 error path；
- `mapGraphStateToOutput(...)` 因 `errorMessage` 输出 `status = failed`；
- Generate 不运行；
- 当前测试明确断言该行为。

代码与测试锚点：

- `server/src/agent/planner/node.ts`
- `server/src/agent/__tests__/next-action-planner.test.ts`
- `server/src/agent/pi-loop/index.ts`
- `server/src/agent/graph/output.ts`

判断：这是 **高优先级合同漂移**，不是新的 C contract。文档不得把当前偏差包装成目标合同已经改变；运行时修复应在独立任务中完成并增加回归验证。

## 10. Tool Exposure 与委派协议必须分开

`state.toolExposure` 是 Main Planner 可见 concrete tools 的运行时真相源。

Harness 候选解析、embedding 和 rerank 只服务工具面压缩，不直接决定 invocation。

`delegate_task` 是运行时额外加入的 Planner-only protocol surface：

- 它不来自 Harness capability ranking；
- 它不代表一个外部工具；
- 它不经过 Main Agent 的普通 Normalize / Policy / ToolNode；
- 它启动受控 Child execution；
- Child 内每个真实 concrete tool 调用仍必须走其受治理执行路径。

不要把 `delegate_task` 写成能够绕过 Harness 或 Policy 的万能工具。

## 11. Observability 当前真相

产品 execution trace 可以看到：

- Prepare Context；
- Planner 公开 `reason`；
- generic task SubAgent；
- Skill-owned SubAgent；
- SubAgent working state 与 task-local trace；
- concrete tool / retrieval / Evidence；
- approval / resume；
- Generate / Finalize；
- completed / waiting / failed。

SubAgent trace 会投影到 Parent run，但 observability 失败不能成为第二控制平面，也不能改变执行语义。

Phoenix / OpenTelemetry 默认关闭，只用于开发诊断。

## 12. 当前明确没有

当前主线不是：

- Agent V2；
- 开放式多 Agent 自治平台；
- nested SubAgent；
- Agent 间自由通信；
- 并发工具 fan-out；
- DAG scheduler；
- 通用 durable workflow engine；
- 自动 sandbox 快照与回滚；
- 长期记忆大系统。

当前 SubAgent 是 **受控、单层、任务局部的执行所有权转移**，不是无限扩张的 Agent 社会。

## 13. 文档引用规则

Agent 相关说明按以下优先级判断：

1. 当前代码与可重复测试；
2. 本页；
3. `harness/agentgraph-harness-protocol.md`；
4. `skill/README.md` 与 SubAgent 当前参考；
5. observability runbook；
6. project-control 施工与验收记录；
7. design、plan、pilot 和历史材料。

发现代码与 settled contract 不一致时，必须同时记录：

- 目标合同；
- 当前实现行为；
- 偏差影响；
- 修复是否已经验证。

不能选择其中一边，把另一边悄悄抹掉。