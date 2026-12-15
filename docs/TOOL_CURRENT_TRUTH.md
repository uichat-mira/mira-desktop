---
status: current
owner: runtime
last_verified: 2026-11-24
last_governance_investigation: 2026-12-10
layer: wiki
module: Tool
feature: ToolRuntime
Doc Type: current-snapshot
canonical: true
related:
  - AGENT_CURRENT_TRUTH.md
  - harness/README.md
  - harness/agentgraph-harness-protocol.md
  - tooling-runtime/README.md
  - tooling-runtime/tools-protocol.md
  - skill/README.md
---

# UIChat Mira Tool 当前真相

> 这页记录 `dev` 分支当前真实存在的 Tool / Harness 工具面、暴露规则、审批、执行、结果与降级语义。第 0 节记录现行工具治理专项的原则、调查基线与待验证设计，后续章节记录既有能力合同；以实际代码为当前事实，不把未实施方案包装成现状。

## 0. 工具线治理：设计裁决与调查基线（2026-12-10）

本节是 Desktop 能力/工具线治理的唯一设计与调查入口。以下明确区分 **已裁决原则、现行代码事实、待验证方案**。后续施工按实际代码和运行证据更新本页，不另建一份竞争性设计/调查文档；具体任务范围、验收与结项仍由对应 Issue 承担。AGT-088 #573 的旧引擎退役与本次治理专项不同，不混同验收。调查基线：dev `9cfbd2da`，Pi Durable 1.8.0，Mac 主工作树 `feat/live-remediation-20261210`。初始调查时治理代码未施工；后续已实施切片及验证见 0.7–0.11。

### 0.1 已裁决的最高原则

**治理层不替智能体思考哪些该做、不该做。它负责靠谱地供给能力、靠谱地反馈执行事实、靠谱地将过程和成果交付用户。**

- 智能体拥有任务理解、工具选择、行动组织、自主纠错、成果质量判断与完成决策；不以宿主分类、任务特判或额外评估循环接管这些职责。
- Pi 负责运行：优先采用原生 Registry、Extension、ToolTask、Schema、工具发现、调度、持久化、恢复及结算。使用官方接口不是充分条件，必须真正归还执行权。保留 Mira 自有产品能力，不要求用 Pi 内置 read/write/bash 替换它们。
- Mira 负责治理：环境、能力、工具三级披露；真实可用性、可靠工具实现、准确输入合同、真实授权与撤销、资源边界及外部副作用保护；执行结果、错误和产物的可靠传递。可用性、可见性与执行权限不是同一概念；授权不是认知决策。
- UChat 负责表达：按真实发生顺序呈现公开文本、工具/Child 活动、状态和成果。任务结算状态不等于成果状态，不虚报成功，不凭中止否定已提交成果。
- **减少智能体不必要的思考，而非压制智能体自主思考。** 降低工具选择、参数理解、结果解释、故障纠错及行政审批造成的认知成本。保留模型主动观察、验证和改进的生产价值。不得按某种模型或某一任务定制通用治理策略。
- 单一职责与事实来源：同一执行事实不得由多个层重新推断；不同消费者可有投影，但语义一致。禁止新建 Planner、第二执行循环、调度器、恢复循环、替代终止决策器或重复披露/授权预算。

### 0.2 调查基线运行链与 Pi 1.8.0 差距

基线调用链（实际源码）：`harness/runtime.ts` 注册自有 ToolDefinition → `capability-projection.ts` 基于 readiness、公开面、授权范围生成 initial/deferred → `governance.ts` 映射 Pi `defineTool`、发布 Registry/Extension → Pi ToolTask 校验及 Hook → `approval-gate.ts` memo/signal → `invocation.ts` 参数冻结与自有策略 → `harness/invocations.ts` → `tools/core/invocations.ts` 校验、授权、实际 ToolImplementation → Harness LLM content / Evidence → 原生 ToolResult / public events → UChat。

依据本机安装的 `@earendil-works/pi-durable@1.8.0` README（Tools、Hooks、Who may call a tool、Compaction）及 `dist/harness/types.d.ts`，而非未来版本假设。上游仓库：[earendil-works/pi](https://github.com/earendil-works/pi)。

| 职责 | 现行事实 | 目标或待验证方向 |
| --- | --- | --- |
| 工具注册 | 原生 Registry 已接通；普通工具仍经重型治理适配 | 自有定义保持唯一，薄适配到 defineTool；适当使用 Extension/Hook |
| 参数 | Pi Schema 校验，freezeNativeCall 校验 exposure 与实际 schema，executeInvocation 再校验实际 schema | 调研纯 prepareArguments；保留跨入口真实执行边界校验，去除无独立价值的重复校验，审批绑定最终实际参数 |
| 调度 | 普通工具统一 sequential；一个 sequential 工具使整轮串行 | 按真实工具契约评估执行模式；验证并行读、共享状态、写冲突、会话与预算，不全局改为 parallel |
| 恢复 | 普通工具统一 replay: unsafe | 按真实副作用和幂等性评估 safe/unsafe；unsafe 中断不重放，不能把所有只读声明当安全证明 |
| 调用者 | 普通工具 callers: [model] | 评估原生 executeTool、structuredOutput、Code Mode；嵌套调用不能绕过原授权、撤销、预算和资源隔离 |
| 披露 | native deferred/tool_search 已接通，搜索输入由宿主缩小到合法范围 | 保留 native 按需发现；高频基础工具及用户选择能力的可见性需实测，禁止另造候选排序、披露预算 |
| 审批 | native ToolTask hook + memo + signal sleep，另有 Agent MVP 和执行端权限策略 | 单一权限决策来源；等待和执行前复核仍是不同必要阶段；具体授权粒度须维护者裁决 |
| 错误及结算 | 普通工具错误已可回到模型；仍有全局 stopped、历史扫描和终态扫描 | 真实错误回模型，Pi 决定正常运行结算；把安全拦截限定在真实操作/权限范围，不放开未确认副作用 |
| 结果 | Invocation、Evidence、LLM content、native details 多重投影 | 真实执行事实一个来源；原生 output 给模型，structuredOutput 给程序，details 给 UI；保留必要截断、隐私与真实错误 |
| 上下文 | candidate.ts 配置 compaction.enabled=false；历史输入、图像、schema 和回执不断增长 | 调研 Pi 原生 Compaction、输出边界与图像拟合；验证模型能力、缓存、恢复和 UI 历史，不能未经验证直接启用或自研压缩 |

注意：Pi 的原生 `control.terminate` 语义是本轮所有结果均要求 terminate 时结束运行，而非任意工具曾返回 terminate 就必然判定整次任务失败。`beforeTool` 在唤醒后从头复核，审批必须绑定实际参数；`afterTool` 在某些 restart limit 情形不会被调用。削薄治理必须处理这些真实合同，不能删除安全边界换取简单。

### 0.3 真人运行证据：鹈鹕骑单车（仅诊断，不作为特定任务设计）

2026-12-10 09:30:11—10:00:11（UTC+8），DeepSeek V4.1 Flash，真实 Desktop Main，无 Child。通过 SQLite read-only 读取原生 entries、tasks、budget doc 与应用 Run；未修改现场、未代模型修产物、未批准调用。出于隐私不提交原始数据库、会话路径、ID 或完整模型数据。

- 25 次已提交模型响应、25 次工具结果（其中最终一个 abort）、4 个 error（写入已存在 1、浏览器序列化 2、deadline abort 1）。工具分布：terminal 8、read 5、write 3、edit 3、tool_search 3、browser_navigate 2、list 1。
- 累计 provider usage 706,091 tokens = input 75,215 + output 21,724 + cacheRead 609,152；不是非缓存计费量，不能据此推断所有 token 均无效。请求预算 128，墙钟预算 1800s；实际 budget doc stop=deadline，native input submission unanswered，应用 Run blocked。最终 Terminal 在 09:57:18 开始等待，10:00:11 被中止。等待与执行时长未完整拆分，不武断将全部 30 分钟归因于审批。
- list 返回空，但既有 SVG 确实存在；write 明确拒绝覆盖。模型自己读取并建立新文件，XML 校验成功；两次 browser_navigate 返回通用结果序列化错误，模型自主改用本地 HTTP、Terminal/qlmanage 和 read image，迭代腿、踏板、翅膀与车把等画面缺陷。普通错误未终止循环，也未启动外部评估器。最终 SVG 仍存在（13,992 bytes），最新渲染及用户可达性未验收；不把文件存在等同完整交付或动画正确。
- 真正的产品损耗在于能力误报、失真错误、重复审批和无效信息，而不是模型有质量追求。现场只是探针，修复必须面向通用能力合同。

### 0.4 治理清单（基线事实与治理目标，实施进度见 0.7–0.11）

P0/P1 表达本次技术调查建议的施工顺序，不是 GitHub Issue Field，不代表已经建卡或完成验收。

| ID | 优先 | 已发现的源码事实 / 风险 | 治理目标与验证依据 |
| --- | --- | --- | --- |
| G01 | P0 | `agent/policy.ts` 保留 SAFE_AUTO_DOMAINS(read/web_search) 与 Agent MVP 策略；`durable-runtime/invocation.ts:41–49` 叠加 `tools/core/permissions.ts`；gate 与 execute 再评估 | 权限单一事实源；现行显式拒绝、账号、工作区、浏览器策略、参数绑定与外部副作用保护不退化；具体授权范围另裁决 |
| G02 | P0 | `governance.ts:89,111–115,195–199,254–279` 全局 stopped/stop→terminate；`candidate.ts:231–245` 扫描全部终态 tool task 后决定 blocked；Child 也检查 stopped | 普通失败、拒绝、取消、授权撤销和不确定效果分别建模为真实事实，不由宿主替模型决定整体完成；恢复和真实安全边界须专项验证 |
| G03 | P0 | `governance.ts:169–186` 每次工具前分页扫描全部历史（每页128），历史不确定记录未有显式核对消解逻辑 | 验证恢复及特定效果保护，不把全历史扫描变成所有工具的必经行政成本；优先原生现行状态/回执，不新增调度/状态机；核对成功后的权限语义需裁决 |
| G04 | P0 | `harness/llm-content.ts:104–105` 在 undefined 分支之前比较 value===primaryArray；两者均 undefined 时访问 length 异常，序列化错误替代实际浏览器结果；`harness/invocations.ts` 再包装 | 通用结果投影不应破坏真实输出；覆盖 undefined、嵌套对象、空结果、图片和真实 error；真实 Browser 调用证明错误原因可达模型，不只修某个 SVG |
| G05 | P0 | `tools/read/path-policy.ts:95–103` git check-ignore 从逻辑工作区向上识别宿主 Git；真实工作区 check-ignore 命中宿主 .gitignore 的 data/ | 在逻辑工作区隔离 ignore 语义，保留实际仓库自身规则与 symlink/路径授权；联合 list/glob/grep 两类 provider 验证，不允许空列表冒充无文件 |
| G06 | P1 | `capability-projection.ts` / governance.allowed / native search wrapper / runtime readiness 多处投影与检查；本次 3 次搜索分别为写入/Terminal/Browser | 区分注册、可发现、就绪、授权；评估核心初始工具、用户选择与低频 MCP deferred；避免同质选择和重复发现成本 |
| G07 | P1 | `invocation.ts:78–100` 生成 Evidence、包装 Evidence ref；`llm-content.ts` 常态返回截断计数和 JSON；governance 再构建 details | 唯一执行事实、明确三通道；保留正文、退出码、实际错误、资源 ID、必要截断和可继续读取提示；内部追踪统计归宿主/UI，不要求模型阅读行政报表 |
| G08 | P1 | `agent/workspace-artifact-registration.ts` 无现行生产调用者；`chat-transport.ts:218–222` 结算 Run/消息，未接通该登记 helper | 文件资源表达与交付（见 0.15）：原生 Presentation Section、可操作文件引用、Workbench 文件面板、系统定位/另存为；与任务结算解耦，不自动发布所有文件，不扩大写入/外传权限 |
| G09 | P1 | `budget.ts:77–124` 绝对 deadline 在 native Signal sleep 时继续计时，到期 abort；本次审批等待期间耗尽墙钟时间 | 维护者已裁决取消全局时间预算，并改采 OMP 式独立软请求预算、临界提醒、收尾宽限与低耦合设计；A/H/B/C/D 均已实施；2026-12-11 维护者裁决功能验收通过、产品未知，G09 收卡；实施合同及验收记录见 0.23–0.28 |

### 0.5 施工路线（建议，尚未执行）

1. 治理权归位：维护者已启动第一轮，并明确裁决 G01：审批随工具自身定义，Agent 治理不得额外推断；GitHub 当前不做兼容。G02 已获维护者施工授权并完成本地验证（见 0.8）；G03 已取消逐次全历史扫描及无副作用本地读取/原生发现的历史拦截；尚待明确未确认效果下其他副作用操作的资源级合同（见 0.9）。G01–G03 明确每个拦截的真实目的、必要性和原生替代；权限与副作用保护以现行消费者为准。
2. 结果事实合同：G04 已修复通用序列化异常并验证真实 Chromium 与 Pi ToolResult（见 0.10）；G07 已收口本轮模型可见结果合同、删除无价值包装、明确 Terminal 工具自己的输出并修复错误投影边界（见 0.11–0.12）；Pi structuredOutput 的程序调用通道与全部工具结果事实合同仍待原生纵切。
3. 真实工具可靠性：G05 已经维护者验收收口（见 0.13），File/Terminal/Browser/MCP 的环境、参数、反馈和可组合性；修复通用根因，保持各工具真实语义，不让模型为宿主错误兜底。
4. 能力供给与认知成本：G06 已经维护者验收收口（见 0.14）；基础工具可见性、按需披露、Schema 易用性、工具间资源标识一致；避免新增搜索/决策层。
5. Pi 原生能力纵切：逐工具 replay/executionMode/callers，prepareArguments，structuredOutput、原生 Compaction、图片与工具输出限制、executeTool/Code Mode。每项先调查 1.8.0 能力与真实风险，后以最小改动接入；不是全部同时启用。
6. 成果与生命周期：G08 已更新为文件资源表达与交付的小规划（见 0.15），A 已完成本地实现及真实模型表达烟测（见 0.16），B 已实现文件工作台与原生操作（见 0.17），C 已退役无消费者的旧运行时登记链并完成联合回归（见 0.19），G08 已经维护者验收收口；G09-A 取消全局时间预算已实施待验收；维护者授权先执行 0.24 卫生轮、完全退役旧共享硬预算，再按 0.23 依次实施 B 独立预算、C 渐进收尾、D 线程执行强度。保持既有历史/跨端读取合同，单独验证失败/取消/超时/恢复。各阶段按必要依赖交叉验证，不以文档顺序强制模型行动。

### 0.6 验证标准与非目标

- 在同一真实 Pi Runtime 中证明工具普通错误可自主恢复；实测授权拒绝、参数变化、撤销、原生睡眠/恢复、取消、未确认副作用防重放、Main/Child 和远程现有入口。单一权限决策不等于不校验。
- 复用通用测试夹具验证可靠性；实际 Desktop 真实模型至少一项 SVG 及一项不同能力组合任务，对比工具调用、错误/纠错、搜索次数、审批次数及等待、模型请求、usage（分缓存与非缓存）、上下文增长、真实工具耗时与最终交付；不硬设每个任务请求次数或替模型评价画得够不够好。
- 验证实际文件、退出码、页面与产物可达性；UChat 如实表达原生执行，既不显示私有推理，也不漏报真实结果。保留有效测试，删除旧实现时迁移真实保护，不依赖 CI 或行数宣称产品验收。
- 不为减少请求而缩减工具能力、不强迫模型选定某个工具、不新增自动重试/任务质量评估器、不为本次任务写特判、不为追求 Pi 名称而替换成熟产品工具。普通聊天保留轻路径。
- 本节记录设计与调查，不是代码完成或验收声明。每轮以实际 diff、原生记录及最小充分测试更新对应现状和未决项；高风险审批、终止/恢复、Terminal、文件写入/外传语义仍需维护者明确裁决。原生工具/权限/产物的细部保留现有合同，直至有验证证据和已批准变更。

### 0.7 第一轮实施：G01 审批权归还工具（2026-12-10）

维护者明确裁决：**GitHub 现阶段不需要兼容；审批策略随工具自己的定义，不需要在治理层做。** Agent 不再依据 domain、network sideEffect 或 MVP 白名单推断额外审批。`agent/policy.ts` 与专属旧测试已物理删除；`nativeInvocationPolicy` 仅将唯一 `tools/core/permissions.ts:evaluateInvocationApproval` 的决策投影到原生审批 Hook，执行端复核同一合同。工具自身 `requiresApproval`、真实账号级浏览器策略、工作区边界、精确授权和撤销保留；未新增兼容映射或默认批准。GitHub 定义当前不要求前置审批，读取不再被 Agent MVP 强制审批；内部写操作仍可要求授权，当前不补运行中动态审批链，不伪造批准、不绕过 installation 权限。若工具内部提出审批要求而无法继续，现行执行链报告该阻断；这是明确接受的阶段性缺口，不宣称 GitHub 写能力已验收。

证据：实际 Pi Runtime + faux provider 的新回归先红（旧逻辑对 `requiresApproval:false` 的网络工具发起审批，实际待批工具不是 edit），修改后通过（网络调用无批准执行一次，edit 精确审批前文件不变，批准后执行并 answered）。9 个测试文件 144/144，`pnpm check` 退出 0；触界 confirm/observe、拒绝、恢复、参数绑定、Child 与未确认副作用现有回归通过。未改变 `governance.ts`、`approval-gate.ts`、`candidate.ts`、`delegation.ts`、实际工具实现及核心权限函数；该切片未施工 G02/G03（G02 后续证据见 0.8）。未调用真实外部服务或真实模型，未重启真人现场。日志在 `.test-artifact/tool-governance/g01-{red,regression,check}.log`。

### 0.8 第一轮实施：G02 工具失败不再决定整个运行（2026-12-10）

维护者批准 G02 并要求保持 Mac 主现场 `feat/live-remediation-20261210` 提交连续性。`invocation.ts` 删除 NativeInvocationResult.stop；`approval-gate.ts` 的执行前拒绝只产生当前调用的 blocked 结果；`governance.ts` 删除全局 stopped、stop/stopped API、afterTools 的全局停止判断和自动 control.terminate。`candidate.ts` 删除对全部历史终态 ToolTask 的二次 terminate 扫描；`delegation.ts` 不再因 Child 的不确定结果生成 terminate，返回真实错误与证据。普通工具拒绝或失败不污染后续合法调用，模型可以继续选择工具并作答。最终回答取自原生 settlement 的真实答案；仅无答案且效果不确定时生成明确的宿主状态说明。

保留真实授权、冻结参数、账号/线程/工作区边界、取消与预算；已中断的 unsafe Child owner 在原生 abort cascade 期间不可执行，使用恢复时已核实的 ownerInterrupted 事实而非运行级可变 stopped。未确认效果仍通过原生 ToolResultEntry（包括未经过 afterTool 的 restart_limit）限制工具准入，已知目标只允许原先的精确授权只读核对；不阻断模型生成。该检查现在在所有原生适配路径一致执行。若存在不确定效果，仍对外报告 blocked + effectsUncertain，不因模型回答就宣称副作用已确认。G02 当时尚未处理逐次全历史查询及核对后如何解除隔离；后续 G03 见 0.9；不得把保留的保守准入规则当作最终治理方案。未更改核心权限函数、实际工具实现、审批 signal/memo 身份、预算语义、Pi 包版本或 UI 协议。

证据（Mac Node 26.13.1，真实 Pi Runtime + 确定性模型夹具）：旧代码的同批未授权 edit + 合法 read 红测为 blocked；新代码读成功、edit 零效果并 answered。真实原生审批拒绝后同批 read 与模型回答正常；Main/Child restart_limit、触界已知/未知/撤销目标、精确授权、取消均通过。最终行为回归 10 文件 153/153；随后将 afterTools 显式返回 undefined 修正类型合同，pnpm check 退出 0。独立 Node 进程 start → crash（SIGKILL 137，真实 edit 已写入）→ recover，恢复通过、attemptCount=effectCount=1、status=blocked、effectsUncertain=true、真实 Main 回答保留、无额外审批。日志 `.test-artifact/tool-governance/g02-{red,final-regression,check-final,crash-start,crash-effect,crash-recover}.log`。没有真实模型/外网副作用、全量套件或 Desktop 包装验收；未手动重启现场应用，未改现场业务数据库。

### 0.9 第一轮实施：G03 取消无关历史拦截与逐次全量读取（2026-12-10）

基线 `fa550f52`，维护者授权在同一真人验收分支继续施工。Pi 1.8.0 README Tools/Hooks 明确：`replay: unsafe` 防止中断的同一 ToolTask 自动重放，原生 interrupted/restart_limit 是模型可见事实；不等于禁止模型发起新的调用。Native `HookApi.entries` 支持 Entry ID 区间，SQLite 实现按 ID 排序查询。Mira 不另建执行账本、调度器或持久化 checkpoint。

- `governance.ts:beforeTool`：原生 tool_search 及明确声明 internal + readOnly=true + openWorld=false + sideEffect=none 的本地工具不执行不确定效果历史查询；保留原有实时 scope、readiness、Skill、预算和自身审批合同。不以工具名字或 domain 猜测副作用；不扩张外部工具/浏览器授权。
- 其余工具第一次需要检查时读取原生历史；同一 conversation 后续只查询 `minEntryId=lastCheckedEntry+1` 的新增记录，缓存仅为进程内不确定原生回执投影，重开 Session 从真实记录重建。当前 Main/Child 每个扩展独立、原生工具声明 sequential，前一调用提交后下一 gate 才运行；并行或嵌套调用机制改造前须重新验证该前提。包括 afterTool 被跳过的 restart_limit，不能只依赖 Hook 内存回调。
- 已知目标的外部观察仍只允许工具自身提供的精确授权核对；未知效果下其他潜在副作用操作仍保守拒绝，避免跨工具重复产生不可确认效果。成功观察不等同原操作效果已确认。此为明确保留的安全缺口/后续产品合同，非最终资源级治理；不得宣称完全移除所有历史查询或所有跨工具限制。G03 的性能及无关本地读取阻断切片已实现；对剩余潜在副作用的资源级隔离、核对后释放，需具体工具提供可靠事实和维护者裁决。

证据：真实 Pi Runtime 中旧实现阻止重开后本地 read，红测失败；触界四种目标用例均补实际 read、原生搜索并调用 deferred list，修复未知目标夹具错误要求已知 tabId 的断言（此前可能提前终止模型而未实际覆盖后续调用）。Native SQLite scanEntries spy 转发真实存储调用，验证本地 read 零额外 gate 查询、后续 effect gate 使用正向 minEntryId；restart_limit 后追加 140 条原生记录跨页恢复，仍拒绝 edit 且 read 成功。联合回归 10 文件 154/154，pnpm check 退出 0。独立 Node 进程 start→实际 Child edit 后 SIGKILL 137→recover，attemptCount=effectCount=1、blocked、真实回答保留，未重放。日志 `.test-artifact/tool-governance/g03-{red,green,approval,regression,check,crash-start,crash-effect,crash-recover}.log`。不改权限核心、工具执行实现、原生审批身份、预算与 UI；未执行真实模型、全量测试或打包，未手动重启应用或修改业务数据库。

### 0.10 第二阶段实施：G04 通用工具结果可靠性（2026-12-10）

基线 `d24fe34f`，继续同一真人验收分支。已确认 `harness/llm-content.ts:projectValue` 比较 value===primaryArray 时两者可能同为 undefined，随后读取 primaryArray.length 抛异常；通用 catch 将原始成功/错误内容替换为 serialization failed。真实 Managed Browser 的 failure 返回可选 assertion=undefined，observe 在 includeVisibleText=false 时返回 visibleText=undefined，并非非法工具结果。修复仅在 primaryArray 确实存在时进行集合替换，保留原有 undefined/null/空值投影、集合分配、图片通道、截断和外部工具脱敏，不加 Browser 特判、不改工具定义、审批、执行或 UI。G07 的结果事实源和三通道收敛尚未施工。

证据：新增普通/嵌套可选字段、集合项目和空值回归；原生 ToolResult 错误测试改用含可选字段的结构化失败，同时检查真实错误码/消息、后续读取、最终回答、Evidence 和公开事件。修复前 3 红、1 绿；修复后定向 5/5（含真实 Chromium Managed Browser + Harness：成功导航、visibleText 省略的观察、mailto scheme 拒绝，保留真实 navigation_blocked 与原始 message，未伪造结果）。11 文件 164/164 联合回归，现有图像、多模态、截断、审批和恢复合同通过；pnpm check 退出 0。日志 `.test-artifact/tool-governance/g04-{red,green,regression,check}.log`。真实 Chromium 使用本机隔离 fixture，不等同 Electron 真人会话或外网模型验收；未跑全量套件、未手动重启现场、未改业务数据库。通用包装和其他投影边界仍待 G07 审查，不把这一缺陷修复宣称为整个结果架构收敛。

### 0.11 第二阶段实施：G07 结果事实与模型可见内容收敛（2026-12-10）

基线 `24fae5c6`，继续同一真人验收分支。模型应取得工具实际内容而非宿主管理报表。`harness/llm-content.ts` 正常结果直接输出原始文本或投影 JSON，不再追加常态截断统计与 result 外壳；单个 JSON content block 不再包数组；字符串不再依据外观推断并重新解析 JSON。保留实际截断标记、诊断计数属性、集合公平截断（仅超出预算时使用），取消公平集合重复序列化计数；末尾截断标记纳入字符限制。`durable-runtime/invocation.ts` 删除模型文本 Evidence ref 与无内容时的 Evidence summary 兜底，真实空内容/仅图片明确表达。Evidence、Invocation、原生 details 及 UChat 活动身份保留为执行与展示消费者的数据，不修改历史记录或 UI 协议。

Terminal 自身提供模型 content 与真实 structuredContent：合流只给一次 output，分流保留 stdout/stderr，真实退出码、会话标识、续读 ID 和偏移位于正文前。模型可见页截断时，Schema 明确可用原 outputOffset 与较小 outputLimitBytes 重新读取；实际 PTY 执行、原始结构化回执、续读语义、权限与审批均未改。`toolOutcome=error` 仍有 Remote Gateway/普通聊天及 OpenAI-compatible 文本消费者（Pi 1.8.0 OpenAI wire 不额外发送 isError 字段），故保留真实错误标记，非无价值行政统计。当前普通注册仍仅允许 model 调用，Pi structuredOutputSchema 与嵌套调用待原生能力纵切；不虚构已实现程序调用通道，不另造结果协议。一般大型对象/双流同时超长时仍可能发生现有有损截断，后续按实际工具内容合同验证，不能声称所有输出无损或全部结果架构已收敛。

证据：正常 JSON 可直接解析、原生模型无 Evidence 包装、文本预算三个红测失败，修复后通过；JSON 样式原始文本保真红测失败后通过。真实 Pi + faux provider 验证模型直接读取结果、原生 details 保留调用身份、应用 Evidence 保留真实结果、公开 Tool Activity 正常；真实 Remote Gateway + PTY 测试验证短输出合流只传一次，原始 stdout/stderr 仍存在，并在大于 24,000 字符的真实输出中保留退出码、续读 ID、outputOffset 和 nextOutputOffset，模型投影不超过 24,000 字符，真实进程退出/清理正常。最终 14 文件 186/186，pnpm check 退出 0。日志 `.test-artifact/tool-governance/g07-{red,green,string-red,string-terminal,final-regression,final-check}.log`。未使用真实外网模型、未全量测试/打包或重启真人现场，未改业务数据库；未量化真实任务 token 节省，不能把减少包装等同实际计费降低。G07 第一轮已落地，完整三通道与其余真实工具合同仍待后续验证。

### 0.12 G07 收口复核（2026-12-10）

基线 `f63df043`，原真人验收分支。复核确认直接文本、完整 JSON、图片、执行回执及 Terminal 续读身份保持分层。发现两个可复现的 Harness 结果合同缺口：仅图片的工具失败缺少文本错误标记；超长错误结果在投影完成后附加 `toolOutcome=error` 导致 24,018 字符，突破 24,000 字符上限。现将真实错误标记纳入投影预算，图片型失败明确提供文本错误事实，保留原图片通道及原始执行回执，更新文本诊断计数。未改变工具执行、权限、图片准入、恢复或 Terminal 续读语义。

证据：新增两项红测均失败，修复后 invocation 定向 19/19；首轮联合回归 185/188，失败集中在 configured-model 的三个回环 HTTP 测试。DC 进程存在环境代理变量，仅对测试命令设置回环地址 NO_PROXY/no_proxy（不改产品或系统代理配置），独立模型连接测试 18/18，完整联合回归 14 文件 188/188（含真实 Remote Gateway + PTY、Pi 原生运行时、OpenAI-compatible HTTP 夹具及显式 SOCKS5 合同）；pnpm check 退出 0。日志 `.test-artifact/tool-governance/g07-close-{red,green,regression,check,model-loopback,final}.log`。

本轮 G07 模型结果合同整改收口；执行事实仍由现有回执承担，模型收到必要任务信息与真实错误。Pi structuredOutput、程序调用、其余工具逐项合同与原生上下文治理仍由原路线后续纵切负责，不宣称已全部完成。未重启真人现场、未运行外网真实模型或完整 Electron 验收，未量化实际 token 变化。

### 0.13 G05 第一轮实施：逻辑工作区文件发现合同（2026-12-10）

基线 `08f028a7`，继续同一真人验收分支。参考 VS Code 对父级 ignore/config 的隔离及 Pi 对成熟搜索工具的复用，实际 Mac Git/ripgrep 实验确认：宿主 data/ 规则污染 Git post-filter；正向 rg --glob 可重新纳入忽略文件；搜索子目录时直接禁用父级规则可能丢失工作区根规则。额外复现 fast-glob 在 followSymbolicLinks=false 时，显式 alias/* 仍可能遍历外部符号链接目录。不是模型决策问题。

- 退役 `git check-ignore` 后过滤，`path-policy.ts` 以已授权且解析后的逻辑工作区为根；fast-glob 负责候选遍历，成熟 `ignore@7.0.8` 负责规则匹配，不自研 Git pattern parser。每次调用缓存目录规则；默认忽略在遍历前生效，工作区内 .gitignore、.ignore、.rgignore 分层匹配，支持目录作用域/否定、正常嵌套仓库 Git 规则重置、工作区内实际 .git/info/exclude。使用明确的大小写敏感搜索规则；不继承外部仓库、全局 ignore 或外部 rg 配置。工作区外 linked-worktree Git 管理目录的 info/exclude 不主动读取，待后续核定此边界；不宣称复刻全部 Git config 语义。
- list/glob/grep 共用同一候选集合同，grep 的 ripgrep 与既有 Node fallback 不再各自决定文件可见性。rg 只搜索已确认的文件，使用 --no-config/--no-ignore，按平台命令行预算分批，共享原有 deadline/取消和剩余分页额度，验证返回路径属于当前批次；统一 grep 的相对路径和字典序分页。include 与 glob 使用同一相对路径 glob 语义，*.ts 只匹配直接文件，**/*.ts 递归；Schema 明确说明，不用 include 绕过 ignores。
- 默认忽略不是权限。includeIgnored 仅关闭过滤，仍校验静态 glob base 和候选父目录，不遍历符号链接；已存在的工作区授权/realpath 边界不改。不可读规则或遍历错误不能伪装为空结果；list/glob 传递取消信号。未改 Terminal、写入、审批、Pi 循环或 UI。

验证（Mac Node 26.13.1，真实 Git 与 ripgrep 15.2.0）：初始专项 4 红/1 绿；统一候选后全部通过。最终 25 文件 262/262（含新增 11 项 G05 合同测试、真实 rg/Node 双 provider、嵌套 repo、忽略规则优先级、静态 symlink 越界、取消、配置隔离、1,100 文件跨批次分页、真实 PTY 与 Pi 运行时等既有回归）；pnpm check 退出 0。联合回归只在测试命令保留回环地址 NO_PROXY/no_proxy，不改产品代理；capability-diagnostics 夹具仍记录既有 model_configs 缺表警告，测试通过，不将其视为本轮已治理。日志 `.test-artifact/tool-governance/g05-{red,green,extended,batch-final,final-regression,final-check,bench-final}.log`。

性能样本：隔离夹具 7,500 文件，其中 5,000 被工作区规则排除，最终 2,500 个可见 txt；三次测量候选枚举 15–47ms，首 100 匹配 25–48ms，无匹配 63–146ms。纯 rg 文件枚举（含 .gitignore，共 2,501 个路径）7–10ms，不是同一端到端指标；共享候选的固定额外成本明确存在。扩大 POSIX 批次后减少了初版多进程启动成本，Windows 保留较小命令行预算。不是大仓库全规模基准。

维护者于 2026-12-10 明确裁决“G05可收”，据此对实现提交 `e29d1153` 收口 G05；上述 Mac 回归证据及核心合同为本次交付依据。工作区外 linked-worktree 元数据语义、Windows 真机/junction、极大仓库性能及真实模型/Electron 使用验证作为已知非阻塞后续验证边界保留，不宣称已验证。未手动重启真人现场或变更业务数据库；未推送、未晋级。本次为维护者裁决的专项收口，不是独立全平台产品验收。

### 0.14 G06 第一轮实施：核心能力完整供给，披露归 Pi（2026-12-10）

基线 `68005d9c`，同一真人验收分支。维护者明确裁决：不维护逐工具初始披露白名单；内部核心能力的所有当前作用域内工具直接披露；用户主动选择能力只表达任务意图，不新增优先加载程序，不以应用程序替代原生机制。

Pi Durable 1.8.0 本机实际实现：Agent.tools 是已提供的模型工具，Agent.deferred 是已启用但尚未提供的模型可调用工具；原生 tool_search 使用 BM25 匹配名称、描述、参数说明，control.addTools 加入持久化的 modelTools，后续请求与恢复由 Pi 管理。应用负责注册范围与真实权限，不再创建披露状态。

- 退役 `nativeInitialToolIds` 及已无生产消费者的旧 Planner `disclosureToolIds`（类型、Profile 声明、映射一并删除）。初始披露直接复用现行 `resolveCoreCapabilityToolIds`，与注册、可用性、公有面、既有 edit facade 及 Run/Child scope 取交集，不加第二张名单；用户选择不参与工具加载。非核心扩展与外部 MCP 继续使用原生 deferred；只在有 deferred 时注册原生搜索。
- 保持当前已定义的产品核心能力归属，不擅自将非核心扩展（含触界、attached browser）提升为 core；现有 core scope 同时用于远程 MCP 目录，未经裁决不改变该准入边界。实际 bootstrap 未注册旧 managed Playwright browser 工具，不能仅凭 Profile 蓝图认为它在默认模型请求中存在。
- Main 初次准入使用已通过 readiness/public surface 的 definitions，不再紧接着重复 readiness；曝光 resolver 一次取拒绝原因，不再为同一事实重复查询。模型能力 Section 根据 Pi Agent.tools + Agent.deferred 的已发布范围组织说明，不再为提示词逐项重复 live authorization/readiness。静态 Run scope 成员使用 Set，native search 对 Run 活动状态只查一次而非逐候选查询。
- 保留必要边界：工具指纹、当前账户/浏览器绑定、readiness、撤销、Parent 权限、真实操作前及执行时授权；原生搜索 wrapper 仅在搜索发生时过滤实时已撤销/不可用候选（原有回归验证首个模型请求之后、首次 tool_search 之前撤销的情形），未替代上游排名、addTools 或恢复。Registry 发布仍根据真实缩减的作用域更新，不用提示词事实替代实际执行边界。Main/Child 恢复保留已持久化初始 offer，不把新策略倒灌到正在恢复的运行。未改审批、Terminal、写入、预算、Pi 循环、SDK 依赖及 UI。

验证：将 core Profile 全体直接提供和真实 Pi 首次请求/用户选择非核心扩展仍原生 deferred 两项合同测试先行，旧实现 2 红；修改后定向 4 文件 41/41，完整联合回归 32 文件 312/312，含真实 Pi Main/Child（58 项 delegation）、原生搜索/撤销与审批恢复（17 项 approval-gate）、remote MCP 路由（20 项）、既有 G05/G07、真实 PTY 与 OpenAI-compatible 回环夹具。pnpm check 退出 0。联合回归仅测试命令设置回环 NO_PROXY/no_proxy；既有 capability-diagnostics 夹具 model_configs 缺表警告仍出现，不作为本轮已修复项。日志 `.test-artifact/tool-governance/g06-{red,green,regression,check}.log`。

补充真实模型烟测（实施提交 `a818db16`，Mac，2026-12-10）：经现有配置解析器与原生 Durable Runtime 调用本机已配置的 `deepseek-v4.1-flash`，使用隔离测试库、合成工作区及随机标记，无真实用户对话或文件、无伪造模型响应。首次模型工具清单：tool_search、list、glob、grep、read、write、edit、move、delete、web_fetch、terminal。实际调用 glob → grep → read，全部成功，零次 tool_search；3 次模型请求，返回真实随机文件标记，原生结算 answered，耗时 13,671ms，进程退出 0。Pi usage：input 3,807、cacheRead 6,272、output 309、totalTokens 10,388；无可比旧版同任务基线，不宣称整体成本下降。证据 `.test-artifact/tool-governance/g06-real-smoke.log`、`.test-artifact/g06-real-xUw8Gn/receipt.json`。测试库仅复制已有加密模型配置，完成后已删除测试应用库及 WAL/SHM，保留合成证据；未修改真人配置或业务数据。此烟测证明真实模型与核心读取链，编辑及 Terminal 首次可见但未实际执行；真实扩展发现、Child、撤销及审批恢复仍以原联合运行时测试为证据，未重启 Electron 或做完整 UI 真人验收。维护者于 2026-12-10 明确裁决收口 G06，接受实现提交 `a818db16` 与烟测证据提交 `9cc1fb78`；不再补做旧版本同任务对照。未验证的实际编辑/Terminal 执行、完整 Electron UI 与真实模型扩展发现等证据边界如上保留，不冒充全链路产品验收。

### 0.15 G08 小规划：文件资源表达与交付（2026-12-10）

维护者方向：参考 Codex 的可操作文件链接、侧边栏预览、系统文件管理器定位及另存为；探索 Intelligent UI，但极度克制。AI 必须知道自己可以怎样表达文件，由 AI 自主选择表达，UChat 负责呈现；不让治理层推断哪些文件是成果，不将文件交付绑在任务成功结算上。

调研依据：Codex 官方开源提示词的 File References 约定与 Desktop 文件链接操作实践；Pi Durable 1.8.0 原生 Prompt Section、已提交 Entry 及消息回放；A2UI 的模型可见表达合同与可信客户端组件分离原则（仅借鉴，不引入框架）。本机代码确认：`createDurableCapabilitySections` 已有 environment/capabilities，UChat 现有 canonical text/image/file/data parts 及原生提交顺序，Workbench 已有 `registerSurface`、provider-owned `resourceAddress` 和恢复合同；Electron 的现有 desktopShell 只支持 HTTP(S) 外链。旧 `registerAgentWorkspaceOutputs` 和 `readConversationArtifact` 没有现行生产调用者；现有上传附件会限制类型、大小并可能转换图片，不宜直接用于原始文件交付。

目标体验：模型完成文件后，自然输出可点击的文件链接；用户点击即在右侧 Workbench 查看文件/目录，Ctrl+Click（Windows）或 Cmd+Click（macOS）打开系统另存为对话框，右键菜单可在 Explorer/Finder 定位、用系统默认应用打开、另存为、复制路径。目录只提供目录适用操作，不默认打包下载。文件预览失败不妨碍定位、打开或另存为。另存为由用户选定目的地，原文件字节不经附件上传转换。

**三步实施，逐步验证，不拆成独立平台：**

| 子阶段 | 工作 | 最低验收 |
| --- | --- | --- |
| G08-A 表达与资源合同 | 原生 `presentation` Section；简短说明已存在的文件/目录应使用明确 Markdown 引用、相对路径及实际可用动作。UChat 解析明确语法，不猜测普通路径文本，不让任意模型 URL 触发系统操作。共享同一个受约束资源身份；服务端由原始消息/Run、用户、Thread 与冻结 workspaceRoot 解析，拒绝越界/符号链接逃逸、错误归属及不存在资源。第一阶段仅 Desktop 可操作；已有远端/历史协议不破坏，不承诺新增跨端读取授权。 | 真实模型自然交付文件（用户不指定语法）；合法引用可解析；普通 Markdown/外部链接不受影响；切换 workspace 后历史引用仍指向原根；非法引用明确失败。 |
| G08-B 文件侧栏与原生动作 | 复用 Workbench 注册 File Surface；当前授权工作区目录树按需展开、刷新、定位文件；有限只读预览，不能预览仍可使用系统动作。新增窄 IPC/native capability 而非通用 filesystem/shell；Electron 主进程使用已授权资源、系统 shell.showItemInFolder/openPath、dialog.showSaveDialog，另存为保持字节一致并处理取消/覆盖确认。普通点击在侧栏打开，Ctrl/Cmd+Click 另存为，右键菜单作为可发现入口。 | Mac 真机文件/目录点击、定位、系统打开、另存为与取消；验证路径 containment、权限、不可读/删除、预览失败、原始文件哈希一致；Windows Explorer/快捷键另作真机验收，不以 Mac 结果冒充。 |
| G08-C 端到端与旧机制收尾 | 实际模型 → 真实工作区文件 → 原生已提交消息 → UChat 引用 → Workbench/系统操作；同一事实不另建成果台账。检查旧 helper、数据迁移与历史消费者，只有确证无使用或有明确保留合同才退役死代码，不擅删历史数据。 | Electron 实际烟测：自然交付 SVG/普通文件，正常/取消/预算耗尽后已提交引用仍可按权限读取；没有提交引用的文件仍可从授权目录树手动找到，不伪造已交付。刷新/重连/切换对话、工作区切换、普通问答不受影响；pnpm check。 |

**表达合同边界：** 初版以标准 Markdown 链接为载体；A 已确认并实现明确的 Markdown 片段目标 `[pelican.svg](#mira-workspace/pelican.svg)`（见 0.16），不是可导航 URL。文件链接优先，卡片只作为同一资源身份的可选呈现，不要求模型生成额外结构或在本轮建设另一套组件协议。Presentation 仅声明当前产品实际支持的表达，使用 Pi 原生 Section，不重复注入、不新增模型调用或强制收尾。普通问答保持轻路径。不要把提示词当权限。已提交表达与文件存在是两种事实，点击时须复核；默认引用原始文件，不做不可变版本/副本管理，文件变化反映当前内容、丢失明确提示；不将原文件引用冒充历史内容快照。

**非目标：** 新增 send_file、通用 Generative UI DSL、Artifact 管理系统、自动扫描/发布所有生成文件、文件编辑器、在线 Office、云盘、跨端自动同步、扩大 Remote MCP/云授权、任意路径 IPC、自动打开或执行文件。SVG/HTML 等主动内容仅允许隔离安全预览或交由用户明确选择系统打开，不作为可信 UI 注入。文件树不是全盘资源管理器；忽略规则不是权限。不得借此修改 G09 预算语义、审批、写入策略或 Pi 执行循环。

本轮为设计更新，不代表施工/验收。允许修改本唯一真相文档；实际实施需按阶段确认范围，特别是资源读取、系统动作及另存为的权限合同；未决定的跨端授权、具体 URI、旧历史数据处置与预览格式名单不得凭假设实现。

### 0.16 G08-A 第一轮实施：模型表达与资源解析（2026-12-10）

基线 379f1692；维护者授权第一轮，严格限制在 A，不施工 B/C。

- Core 共享 workspace-reference 合同：明确 Markdown fragment #mira-workspace/<workspace-relative-path>，例如 [pelican.svg](#mira-workspace/pelican.svg)，各段按 URI 编码，根目录使用 #mira-workspace/.。不引入可执行 URL scheme；实际 Streamdown SSR 实验表明 workspace: 自定义 scheme 被默认 sanitizer 阻止、fragment 可保留。Pi 原生 presentation Section 仅在有 workspaceRoot 时声明文件/目录链接表达，用户无需指定语法，无新工具、额外模型调用或强制结束流程。
- UChat 复用 Streamdown 默认 raw/sanitize/harden 及 AST，在原安全处理之后仅将明确的 workspace fragment 交给 app-owned WorkspaceReferenceLink slot；不覆盖默认链接组件，不猜测普通路径，不把代码块文字转成操作。仅 Durable assistant 内容启用该渲染；浏览器预览模式及非法引用不派发资源动作。当前 Desktop 点击只解析并提示已定位，不宣称已实现打开/预览/另存为。中英文提示已提供；文件卡片、侧栏、原生动作留 B。
- 新增受限 GET /threads/:id/messages/:messageId/workspace-reference?href=...，只返回文件/目录相对路径、种类、文件大小及原消息/线程身份，不返回绝对路径、文件内容或下载 URL。沿用现有 password-local JWT 身份证明（当前 verifier 名为 verifyLocalBrowserProfileToken，仅复用 local-login 证明，不授予浏览器能力）；未扩大 Direct/Cloud/Remote MCP scope。现有非 local-login JWT 不具备该入口资格。通过 DB 的原 assistant message/Run/Thread/用户绑定与已提交 text part 明确引用校验，使用 Run 冻结根而非当前 Thread workspace；路径按相同相对段规范解码，防止绝对路径、父级、Windows 特殊设备路径、符号链接/junction 和 escape；不存在或非法资源明确失败。服务端核对的是已提交文本中的显式目的地（不是另一个完整 Markdown parser），访问权限来自拥有的 Run；客户端使用真实 AST 识别。该阶段只提供 metadata，后续 B 的实际读取/导出必须在执行时重新校验资源，不能把此次解析结果当永久权限或字节快照。
- 中文路径实验：Streamdown 将原始中文自动百分号编码；服务器比较解码后资源路径而非原始字符串，并有中文、空格、根目录、跨账号、错误 Thread、无 local-login、未提交/前缀、文件删除、symlink escape、工作区切换及取消/数据库 reload 合同测试。未改变原文件写入、审批、预算、历史数据、MCP 权限、普通问答或 Pi 循环；不复活旧 artifact helper，不迁移旧数据，不使用附件上传转换。

本地验证：原生 presentation 及路由专项 20/20；服务端联合回归 34 文件 323/323（随后中文 URI 修订的路由专项 3/3）；最终 Desktop 6 文件 48/48，包含真实 Streamdown DOM 链接/普通外链/行内代码、app adapter 原始消息 ID 调用、非 Desktop 与非法引用不派发、原生活动/流式回归；最终 pnpm check 退出 0。联合服务器测试仅命令设置回环 NO_PROXY/no_proxy；既有 capability-diagnostics 缺 model_configs 夹具警告、Browserslist 数据陈旧警告仍在。日志 .test-artifact/tool-governance/g08a-{server,ui,regression-server,regression-ui,unicode-server,final-ui,final-check}.log。

真实模型表达烟测：基线 379f1692 上的 A 实施工作树（原生 presentation 代码与最终版本一致），本机配置 deepseek-v4.1-flash，隔离测试库及合成工作区。用户自然请求找到含标记的报告、核实内容并交付文件，未告知链接语法。模型 grep/read/list/list 均成功，4 次模型请求，0 次工具搜索，25.410s，原生 answered，准确返回实际随机标记，自主输出两次 [src/note.txt](#mira-workspace/src/note.txt)。模型指出 fixture 是文本文件而非正式报告，未将其冒充完整报告。Pi usage input 4,018/cacheRead 10,112/output 540/totalTokens 14,670；无旧版同任务对照，不宣称成本收益。证据 .test-artifact/tool-governance/g08a-real-smoke.log 与 .test-artifact/g08a-readonly-Yiky2t/receipt.json。测试数据库已删除，未改真人模型配置或会话。真实写入审批/创建 SVG 的烟测尝试被工具安全检查拦截、未执行，因此本轮真实烟测为已有文件的自主表达，不是实际生成文件后交付或 Electron 联合烟测。

以上为 A 阶段验收证据的历史记录；B 已接入预览、目录树及系统动作，现行合同见 0.17。Windows 真机、跨端授权及真实外网模型生成文件后的 Electron 联合验证仍未覆盖。

### 0.17 G08-B 第二轮：文件 Workbench 与 Native 操作（2026-12-10）

基线 9c56c565。维护者授权 B，并强调克制功能而不降低标准接入。继续同一真人验收分支；不施工 C，不变更 Pi 循环、审批、预算、工具写入权限、跨端 scope 或旧 Artifact 数据。

**现行产品链路：** Pi 原生 presentation 说明文件表达；UChat 的原 Markdown AST slot 识别 #mira-workspace/ 引用；用户单击通过受限 HTTP 解析资源，再打开正式 workspace-files Workbench Surface。手动从「开始」页进入则读取当前 Thread 已存在的有效工作区（不代用户创建工作区）。历史链接使用原 assistant message/Run 冻结的 root；当前工作区改变不会把历史链接转向新根。目录树按需展开和刷新；链接目标定位并展开祖先，目录链接展开目标，后续人工折叠保留；只读文本/图片预览，SVG 仅通过 img 的 data image 载体而非 inline HTML/iframe，HTML 作为纯文本，非 UTF-8、超限或其他二进制明确不能预览。文本上限 256 KiB、图片 2 MiB，目录最多扫描 1000 项并明确提示截断；无全盘扫描、文件编辑、自动执行、云盘或批量打包。预览失败不妨碍系统操作。

**标准接入：** WorkspaceFilesRegistration 位于 ChatApplicationStateBoundary，与 Browser 注册并列；Workbench Runtime 仍唯一拥有 Session/Tab/occurrence/布局。Files Provider 自有 opaque resourceAddress（Thread、原消息引用或当前工作区、scopeKey、相对路径），checkpoint 仅资源身份不保存文件字节、绝对路径或 token，手动恢复后重新验证；owner-scoped updateSurfaceMetadata 更新当前资源，异步结果不跨线程打开 Tab。Home launcher 由 Registry 动态投影；复用既有 Workbench tabs/maximize/close 和共享 Radix DropdownMenu（新增通用受控 open/onOpenChange，默认行为不变），没有平行侧栏或全局 UI store。

**资源与授权：** A 临时 GET /threads/:id/messages/:messageId/workspace-reference 已被唯一正式 GET /threads/:id/workspace-files?messageId&href&scopeKey&relativePath&view 取代，旧 A 测试迁入现行合同，无生产调用者需兼容。初次解析只能从明确引用或当前根开始；后续路径须持有 scopeKey（root/user/thread/run 与当前目录身份的摘要，不是授权 token）。每次后端重新验证本地登录、线程拥有者、原 Run 和已提交文本引用、路径规范、根目录实际身份、符号链接/junction 及 containment；当前工作区更换后旧 scope 明确拒绝，可重新打开当前根。普通 metadata/children/preview 不返回绝对路径；native-target 为同一 local-login 授权下的 Main 消费入口，返回经授权的实际路径与文件身份，不加入 Direct/Cloud scope；它并非仅 Main 能调用的私有 HTTP 凭据入口，授权依赖当前本地账号及资源合同。后端使用既有 auth/routeHandler/success envelope，renderer 经 shared request adapter，Main 通过固定 loopback endpoint + 当前本地登录 token 重查，不能由 renderer 传绝对路径或目的地。Main 对 sender/mainFrame、scope、realpath、文件类型与 dev/ino 复核；Save As 原生对话框选目标后再次验证，既有目标须再次确认，不覆盖源文件自身、符号链接或非普通文件。真实文件句柄有界复制，先写临时文件，既有目标确认后替换、新目标 COPYFILE_EXCL，字节不转换；取消不写文件。路径型系统 shell 仍存在 OS 并发替换的固有限制，不宣称绝对消除所有 TOCTOU。系统打开只在用户明确选择时派发。

**操作：** 单击打开右侧文件面板；Ctrl/Cmd+Click 文件进入系统另存为；右键或可见菜单复用同一项：工作台打开、Finder/Explorer 定位、默认应用打开、文件另存为、复制完整路径。目录不提供另存为。Electron workspace-files.cjs 具名 capability 仅主实例注册，preload desktopWorkspaceFiles.perform + shared platform adapter + Window 声明；不暴露任意 shell/fs/invoke。进入 electron-builder.yml 共享 staging allowlist、preload contract 与 pnpm check；浏览器和 Cloud 原有启动边界保持不变。架构接入见 architecture/ipc-and-preload.md。

**验证证据（Mac，Node 26.13.1 / Electron 45.1.0）：** 最终服务端 3 文件 28/28；Desktop 联合 17 文件 115/115，最终目录展开与资源身份修订后专项 2 文件 7/7（有重叠，不合计）；Native/preload/staging 7/7，主实例注册合同纳入最终 pnpm check，退出 0。标准隔离 Electron 烟测 pnpm smoke:electron:chat:mac --workspace-files 最终退出 0（39.94s），真实 Renderer/preload/IPC/后端/Pi 读取及提交，验证文件链接、中文目录树、SVG 预览、右键菜单和 Cmd+Click 另存为字节一致；模型为 loopback fixture，仅系统保存对话框返回值在隔离测试中替换，未人工操作 Finder、默认应用或真实系统对话框；Windows 真机、打包安装及真实模型生成文件后的完整交付未在本轮验证。证据日志位于 .test-artifact/tool-governance/g08b-{server-final,ui-final,ui-scope-final,native-final,final-check,electron-final}.log，截图 .test-artifact/g08b-workspace-files-038c6c00.png。C 仍负责真实模型生产 → 已提交表达 → 完整交付、取消/超时和重连的联合验收及旧 Artifact 消费者核实；本轮无数据库迁移、不删除历史成果。

**真人验收分支补充实验（2026-12-11，基线 53eefd1a）：** 维护者授权尝试 Shiki 且禁止幽灵依赖。确认现有 @streamdown/code 间接依赖 shiki 3.23.0，Desktop 使用 pnpm 显式声明相同版本（锁文件仅增加 importer 绑定，无新增版本）；文件预览的 WorkspaceTextPreview 使用 Shiki core + JavaScript regex engine，按扩展名懒加载 16 种语法，GitHub light/dark token 配色随现有 dark class 切换。React 文本节点保留源码及原始换行，不注入 HTML、不执行代码、不改后端权限、文件字节、图片预览或 Workbench 注册。64 Ki 字符、1500 行、单行 2000 字符以内尝试高亮，未知或超限文本仍按现行纯文本合同展示；高亮失败保留原文并记录警告。实际 Shiki token/HTML 安全/CRLF/边界和已有文件工作台测试共 6/6，16 种代表性语法样例通过；Desktop typecheck 及 Vite 生产构建通过（构建有大 chunk 提示，尚未做基线体积差值、真实 Electron 大文件性能或维护者视觉验收）。日志 .test-artifact/tool-governance/shiki-{install,tests,types,build}.log。仅本地试验，不推送、不合并、不收卡。

**配色裁决（2026-12-11）：** 维护者查看实际 Shiki 浏览器对比截图后授权将文件预览改为 Gruvbox Light Soft / Dark Soft，替代上段实验中的 GitHub 配色；背景仍由 Mira 主题系统控制。不改变聊天代码块、不新增设置或依赖。新增实际 token 色值断言，文件预览联合回归 7/7、Desktop typecheck 通过；真人现场最终视觉待确认。

### 0.18 G08 真人烟测问题清单（2026-12-10，进行中）

现场：维护者在 Mac 当前验收分支进行鹈鹕骑单车 SVG 动画真人烟测，B 实现基线 dd165f0b；任务请求为制作有趣的鹈鹕骑自行车动画、车轮转动与自然骑行动作，完成后交付作品。截图 image(20261210-072246).png（维护者提供）显示任务仍处于思考状态、停止按钮仍在、已有工具活动显示完成，而助手消息底部已出现操作按钮。截图中模型发现了已有 pelican-bicycle.svg，正在检查现有内容；此轮不是空工作区基准对照。

| 编号 | 真人反馈 / 观察事实 | 初步严重性 | 后续调查与验收 |
| --- | --- | --- | --- |
| SMOKE-01 | 任务未结束，助手消息下方朗读、复制、重新生成按钮已出现；与 Composer 的思考中/停止状态不一致（截图可见） | P1 | 查 UChat 消息操作组显示条件及 Run/流式状态归属；在任务仍运行、最终提交、取消及失败等状态下验证正确的操作可用性，不造第二套任务状态 |
| SMOKE-02 | 维护者报告对话标题未生成 | P1 | 查现行标题生成触发条件、配置模型、持久化及 UI 更新链路；确定是未触发、生成失败、未落库或未呈现；验证正常对话及 Durable 对话 |
| SMOKE-03 | 维护者报告应用挂起，挂起期间被计入预算并最终耗尽 | P0（初判） | 纳入 G09 预算与生命周期调查；先区分系统休眠、应用挂起、模型请求或其他阻塞，核实 Run 时间线及预算计算，再由维护者裁决工作时间、等待时间、硬截止策略；不可把挂起原因或预算根因当作已证实 |

**SMOKE-01/02 修复候选（2026-12-11）：** 维护者明确授权仅修此二项，标题使用 `llm`，不用编排/小模型。独立工作树以 #634 合并提交 e958c5da 为基线；UI 与标题合同分别见 [UChat 当前合同](uchat.md) §13 和 [Chat 当前真相](CHAT_CURRENT_TRUTH.md) §4.1。Desktop DOM 回归 29/29；Server 五文件 109/109，含真实 Pi Native + HTTP loopback fixture：Main 与 Child 配置不同模型 ID，实际标题请求仅一次且为主模型 gpt-4o、不带工具；覆盖普通问答/图片标题、LLM 失败确定性标题、手动改名竞争、审批后完成和历史回放。初次 Host 联调用例在未修改 e958c5da 亦失败；Node 环境代理无 loopback 豁免，仅给本次测试进程配置 NO_PROXY/no_proxy=127.0.0.1,localhost 后整组通过，不改产品代理或测试断言。真实外部模型时延、真人 Electron 与 Windows 未验收；不修改 SMOKE-03~07、运行时预算、审批、记忆整理或模型角色配置。不收卡、不发布。

**SMOKE-04 · 跨端审批策略统一（维护者新增治理建议，待调研、未定级）**

- 维护者建议优先实现统一审批策略。现状线索：桌面向手机端暴露 MCP 相关字段，手机端已有简易风险等级计算引擎（维护者报告，尚未核对 Desktop/Mobile 当前代码与字段合同）。
- 后续调研须读取两端当前 AGENTS.md 与真实实现，核对 MCP 元数据、风险等级计算、审批阈值/用户策略、原生 Pi 审批请求与最终执行端复核的关系；明确风险事实、用户策略、审批执行及客户端呈现各自的权威来源。优先复用已有可靠机制，避免各端独立推断形成两套冲突策略。
- 延续 §0.7 的已裁决边界：审批依据工具自身定义及真实权限合同，不恢复 Agent MVP 自研审批决策层，不让治理层代替智能体思考，不以客户端风险估算替代执行端权限校验。统一策略的具体归属、字段、计算规则、跨端同步及迁移方式仍需调研与维护者确认；本条不授权改变审批规则或扩大自动放行权限。

**SMOKE-04 补充真人反馈：** 鹈鹕 SVG 烟测因审批过于频繁，维护者主动停止继续验收，转为个人网站多文件场景。审批疲劳已经实际影响任务完成与产品使用意愿；尚未统计审批次数或核实具体触发规则，不据此直接取消审批。

**SMOKE-04 维护者裁决与 Desktop 实施（2026-12-12）：** 维护者明确要求内置、第一方、第三方工具无条件使用同一声明风险规则，智能体全局配置与线程独立覆盖均支持分级自动审批。选定规则与 Mobile MOB-122/123 一致（除不按来源/信任名单区分风险评级）：只读 low；明确非破坏且封闭写入 medium；破坏或开放环境写入 high；缺失、不完整、无效 unknown；幂等不降级。关闭（默认）/低/中/高累积放行普通需要审批的已知风险，unknown 不自动通过。声明并非实际权限或数据披露许可。Desktop `@ui-chat-mira/core/tool-risk` 是本仓库纯规则入口；工具自有 behavior 与外部 MCP 发现注解经同一投影，保存有效标准字段，不以 sideEffect 猜风险。外部声明变化纳入已有绑定指纹，旧无声明记录保持 unknown，需重新发现。未建立来源白名单。

Desktop 候选在现有 agent_execution_settings 表增加 account approval_threshold（原 strength 不变）、Thread 增加 nullable toolApprovalThreshold（null 继承，off 显式关闭）；新增本地认证 GET/PUT /agent-approval-settings，沿用 Thread CRUD 与 Welcome draft capture，设置 → 智能体及现有 Composer 菜单。远程配对/Cloud caller 不获新增修改权限。Host-owned Pi Durable Main/Child 的既有 evaluateInvocationApproval 和最终 Harness 执行复核读取当前账号/Thread 有效策略，不建新的审批引擎/Signal/模型/授权。已经停泊的人工审批不因提高档位被自动提交；策略收紧可阻止尚未执行的调用，不自动重放。已存在无需审批的工具不因此新增审批。工作区边界、工具权限、精确审批、浏览器专属策略不变；未绑定 Host Agent Thread 的 Tool Lab、Standalone Remote MCP 仍按其原合同执行。Write/Edit 工具的整个 schema 仍声明 high，不擅自将覆盖或局部编辑降为 medium。

本轮 Desktop 的原生候选与实际 HTTP MCP fixture 证明配置读取、三档累计、已知/未知声明、scope 和文件编辑的行为，尚未发布或获得全量验收；Mobile 源码 81bbce7c 的 Local Provider 风险评级仍存在独立信任判定，且生产普通自动审批对象尚未打通。Mobile source-neutral 评级/线程策略接入需独立施工与验证，不得宣称两端均已上线。现有私密结果披露许可、Remote Host 权威和触界独立策略不退役。未运行外部付费模型或真实第三方写操作。

**SMOKE-05 · 智能体反复返工、难以收敛（维护者现场反馈，待调查、未定级）**

- 维护者观察到 AI「不知疲倦的返工」。需区分必要的错误修复/验证与任务目标已经满足后的低价值重复修改、检查及重新验证；实际发生次数、任务阶段、触发原因尚未采集，不预判模型或运行时存在确定缺陷。
- 后续结合真实 Run 的工具调用序列、模型输入输出、工具结果、提交与失败/重试记录、任务目标及预算消耗调查，重点检查是否存在反馈缺失、重复上下文、工具错误诱发重试、模型无法识别完成状态等问题；以证据区分模型行为、工具合同、运行时生命周期或提示词因素。
- 治理目标是减少无效认知与重复劳动，促进智能体自主收敛和交付；不由治理层代替智能体判断成果质量，不另建 Planner、强制停止或固定返工次数机制，不擅改原生 Pi 执行语义。具体措施待调研及维护者裁决。

**SMOKE-05 补充观察（个人网站开放式任务，非 G08 受控烟测）：** 维护者提供的个人网站预算耗尽截图显示助手报告三个文件通过 HTTP 访问均返回 200，滚动后入场动画、导航高亮及内容显示已验证；随后继续截图（其中两次显示失败）、导航、读取，并计划验证窄屏移动端菜单，最后一项终端操作显示「结果未确认」，Run 以「任务预算已用尽，部分执行结果尚未确认」结束。当前截图未见正常最终交付或文件链接，不能判定生成物本身无效。用户明确反馈「做不完，做不完」。维护者指出原用例设计不合格，创作、浏览器验证、交互测试与文件交付混在一起，未控制变量；撤回对 G08 的失败判定。此处只保留任务未正常收敛的现场观察，关联 G09 但不等同于 SMOKE-03 的挂起计时原因。待核查完整 Run、工具反馈、实际文件与预算明细，尤其区分截图工具可靠性和模型自行扩大验证范围；不以单纯增加预算或治理层强制收工代替根因调查。

**SMOKE-06 · Trace 完整交互参考 DSH（维护者新增设计建议，待调研、未定级）**

- 维护者建议 Trace 参考 DSH 的完整交互，而非仅展示当前活动摘要。证据截图 image(20261210-092636).png：个人网站任务中，助手过程文字与工具活动交错出现；部分活动折叠，部分展开为工具名称与完成/失败状态。截图显示 browser_screenshot 完成后读取文件失败，助手解释截图位于工作区外，随后尝试本地服务器；仅记录可见行为及助手陈述，不据此认定底层根因。
- 后续调研 DSH 的实际完整交互与现行 UChat Trace 数据、事件和呈现合同，重点对照工具调用与返回、错误、参数及结果的可检查性，活动折叠/展开、时间顺序、流式更新和历史回放；明确哪些信息默认显示、哪些按需展开，避免把内部推理或敏感信息无条件公开。
- 目标是让用户能够理解智能体实际做了什么、为何发生工具失败并怎样继续，而非增设自研运行时或让治理层推断模型思考。DSH 的具体实现、交互差异及最终设计尚待调查和维护者裁决，本条仅登记参考方向。

以上为真人验收过程中的开放问题，严重性暂定；SMOKE-01/05/06 有截图支持相应界面观察，SMOKE-02/03 及审批疲劳为维护者现场报告，SMOKE-04/06 包含维护者提出的治理或设计建议，尚未开展根因调查、独立复现、DSH 实际对照或两端代码核查。本节保留真人烟测观察及独立治理建议；G08 已按 0.19 收口，不关闭 SMOKE-01~06，不改变 G09 预算策略或当前真人验收运行环境。

**SMOKE-07 · 模型角色与智能体自主执行边界（2026-12-11，维护者真人审查提问引出的源码调查，开放、待裁决）**

审查基线 7faad44a，Mac 主验收工作树。维护者询问现行智能体是否仍使用「编排模型」或「小模型」，要求记录到本账本。以下为技术负责人源码调查，不是已获真人运行验证或产品整改授权。

- **现行事实：** `agent/durable-runtime/configured-model.ts` 的 `resolveDurableMainModel` 显式绑定 llm（Main）和 agentTask（Child）；`candidate.ts` / `delegation.ts` 使用 Pi 原生 Conversation，Main 主动调用 delegate_task 才启动 Child。没有独立意图识别、规划或工具选择模型；Skill/能力目录、权限、工具检索与上下文窗口由原生机制及确定性代码处理；Main/Child 的 compaction 均关闭。Child 不等于小模型，能力由实际配置决定。尚未抓取现行真实模型请求核对实际模型 ID、次数或费用。
- **产品语义错位（已确认）：** `desktop/src/shared/i18n/zh-CN.ts` 仍称 agentTask 为「编排模型」「负责任务规划编排」，提示未配置回退 task；正式 Durable 明确绑定 agentTask，不走 resolveAgentTaskProvider 的旧回退。建议退役「编排模型」概念，按主模型、子智能体模型、小任务模型的实际职责表达，具体命名和角色合同待维护者裁决。
- **额外调用角色错位（已确认，关联 SMOKE-02）：** `services/provider-proxy.service/index.ts` 的 streamTaskChatText 经 resolution.ts 的 resolveAgentTaskProvider 优先使用 agentTask，未配置才使用 task。普通问答在完成后用此入口生成标题；其余调用者含 task-structured-output 与 task-model.service，需逐个核实真实业务职责后决定删留，不盲删实际消费者。独立 task 仍有会话摘要、记忆整理等调用者。正式 Agent 分支在 startDurableChat 后直接返回，当前未进入普通问答的标题生成回调；ChatProjection.persist 直接写消息，也未走普通问答的记忆整理入口。此为源码路径证据，SMOKE-02 仍需真人/纵切验证，不据此宣称标题或记忆问题已修复。
- **Child 前置依赖（已确认）：** preflightConfiguredDurableChat 调用 resolveDurableMainModel(true)，正式 nativeOptions 也启用 child，因此即使 Main 最终不委派，也必须先解析有效 Child 模型绑定；绑定本身不产生模型请求。是否允许仅配置 Main 使用智能体、Child 不可用时如何明确披露，待产品裁决，禁止静默回退。
- **后续验收建议：** 核实实际 Main-only 与主动委派的模型请求/角色身份；无额外编排请求，任务辅助调用按真实职责归属；设置名称、必填条件和失败信息与实际行为一致；标题与记忆行为分别核验。不得恢复 Planner 或引入新的模型路由/调度循环。现阶段只登记问题及建议，未修改模型配置、生产代码、运行环境或任务状态；不新建 GitHub Issue，不收卡。

**SMOKE-07 维护者裁决与修复候选（2026-12-11）：** 维护者确认 Main 只需 `llm`；`agentTask` 是可选子智能体模型，不是编排模型；`task` 不替代 Child。正式 Host 在准入时依据 agentTask 默认绑定是否为空决定 Child 能力，空绑定不注册原生 delegate_task，Main 保留正常工具与 Skill；显式但不合法绑定仍明确拒绝，不静默回退。新 Run 在已有 runtimeInput 冻结 durableChildEnabled，原生 scope manifest 及 model binding hash 仍负责恢复核验；旧 Durable Run 缺少该字段保持原本 Child 启用语义，不重写历史或重置预算。中英文设置文案统一。Mac Node 26.13.1：Server 配置、正式 HTTP Host、真实 Native 委派三个文件 105/105，pnpm check exit 0；本地模型夹具分别验证无 Child 和配置 Child 时 Main 完成、实际工具列表及两轮只产生两次 gpt-4o 请求，task 配置不替代 Child。测试进程使用 loopback NO_PROXY，不改产品代理。真实外部模型、无 Child 的跨进程挂起恢复及 Electron 真人验收未单独运行。此轮仅完成 Child 可选和配置语义切片；标题由独立 #635 负责（不在本分支重复实现），其他 task-model 消费者的职责和 Durable 记忆整理仍需按各自实际业务合同核查，不盲改、不收卡、不发布。

**G08 受控真人烟测及前端原型调整（2026-12-10）：** 维护者以「在工作空间创建一个 aaa.txt，内容是 hello，再把文件返回给我」替代开放式创作任务。截图 image(20261210-094056).png 显示一次写入完成、助手主动提供 aaa.txt 文件链接、任务完成、链接打开原工作区、目录定位及 hello 文本预览；这是最小文件交付正向证据，未覆盖另存为/跨端等其他验收项。对话仍显示「新对话」，补充支持 SMOKE-02。维护者要求参考 Trae 截图 image(20261210-094120).png，只改前端原型，不增加未实现的后端功能及说明文字。文件 Surface 改为顶部文件名、打开按钮、操作菜单和文件树开关，左侧主要预览、右侧窄文件树，图片居中、文本顶部对齐、文件类型图标及中性选中态；原工作区身份与资源授权、原生文件动作、Provider 合同不变。前端专项 7/7 与 Desktop typecheck 通过；维护者于 2026-12-10 对 d4d9a4c5 改版明确反馈「视觉通过」，本轮文件工作台视觉原型验收通过；仅确认视觉范围，不代替 G08-C 完整功能验收，不关闭 G08 或其他烟测问题。

### 0.19 G08-C 联合验收与旧机制退役（2026-12-10）

基线 562a8bc5；维护者授权 C。沿用受控最小文件交付用例，不以开放式网站、鹈鹕创作任务作为文件交付验收失败依据。不扩展文件工作台功能，不修改审批、预算、执行循环、跨端权限、用户数据或其他烟测问题。

- **真实用户验收证据：** §0.18 的 aaa.txt（内容 hello）为维护者实际操作，写入成功、模型自主表达文件链接、任务完成、点击后打开文件工作台并正确预览；Trae 参考布局 d4d9a4c5 经维护者明确视觉验收。该证据已覆盖最小真实模型创建和交付，不重复要求维护者跑长任务。
- **旧机制退役：** 全仓库跟踪引用核查证实旧 registerAgentWorkspaceOutputs、readConversationArtifact、conversationArtifactService 与其专用 repository 只由彼此及旧测试调用，无当前生产调用者；删除四个死运行时模块、repository barrel export 以及仅针对废弃 API 的两组测试。仍保留 conversation_artifacts 数据库表、schema、健康检查、历史 Workdir 升级迁移、AgentRun workspaceOutputs 历史 JSON 字段及持久化/迁移回归测试。不删旧记录、文件或迁移，不引入兼容路由或第二套登记台账。docs/chat/workspace.md 已修正现行合同。
- **生命周期联合回归：** 新增两个真实 Pi native transport + SQLite + 现行 workspace service 测试，用确定性模型夹具交付已有合成文件，分别在原生审批等待中取消、预算耗尽后停止；已提交文件链接在运行中、终止后、SSE 重新附着及数据库重连后仍能读取；未提交链接拒绝，未交付的实际文件仍可由当前授权工作区手动浏览；不会伪造成果、重复生成或绕过审批。无生产运行时逻辑改变。初次测试夹具缺失生产入口要求的 Child model binding，补齐绑定后 2/2 通过，不是生产缺陷。
- **最终回归：** Server 6 文件 92/92，含 native lifecycle、权限/工作区切换、历史迁移及持久化；Desktop 5 文件 43/43，含 UChat 普通 Markdown 与流式呈现、文件链接和文件 Surface；pnpm check 退出 0。Mac 标准隔离 Electron pnpm smoke:electron:chat:mac --workspace-files 退出 0（73.69s），真实 Renderer/Backend/Pi/IPC，切换 Thread、重连、历史 parts 完全一致（1 POST、1 SSE 重连）、打开文件链接、中文目录、SVG 渲染、右键、另存为字节一致。该轮 Electron 仍使用确定性 loopback 模型夹具与隔离的系统保存选择器返回值；SVG 是测试 fixture，不声称真实模型生成 SVG 已独立验收，也未手动验证真实 OS 对话框/Finder/Windows 或安装包。证据日志 .test-artifact/tool-governance/g08c-{native-lifecycle,server,ui,check,electron}.log，截图 .test-artifact/g08b-workspace-files-24e2f802.png。测试仅使用隔离工作区/数据库及命令级回环代理例外，未改真人会话。

**维护者验收收口（2026-12-10）：** 维护者明确指令「收08」，以 851f80d6 实施基线、上述受控真人验收、视觉验收及联合回归作为 G08 本轮收口依据。真实模型生成 SVG、真实 OS 对话框/Finder、Windows 真机与安装包仍未独立验证，按已披露边界保留，不宣称通过。SMOKE-01~06 与 G09 均不因本次收口关闭；跨端权限与历史数据清理仍不在授权范围。仅记录维护者决定，不授权合并、推送、发布或下一项施工。

**2026-12-15 AGT-083 修订：** 以下 G09 预算方案及验收为历史证据，已由 [AGT-083 原生压缩/执行上限/Effort](https://github.com/uichat-mira/mira-desktop/issues/568) 替代；现行 A/B 候选删除自研预算代理及额度 Doc，使用 Pi 原生 maxTurns 和 Compaction。不得按历史段落恢复旧请求预算。具体运行合同见 [AGENT_CURRENT_TRUTH](AGENT_CURRENT_TRUTH.md#durable-原生执行设置agt-083-ab-候选)。

### 0.20 G09 初始调研与维护者产品决策（2026-12-10，预算机制及拆分已由 0.23 更新）

**维护者明确裁决：** 取消全局时间预算；保留模型请求预算，优先支持线程级配置；产品化为高、中、低执行强度，参考手机端。此条更新设计，不代表实施完成。

**现状与原生证据：** 当前 Desktop agent-budget.repository.ts 默认 128 次/1800 秒、上限 256 次/1800 秒；chat-transport.ts 在 Run 创建时冻结账号预算，budget.ts Session Doc 持久化绝对 deadlineAt 与共享请求 admissions，candidate.ts 恢复时亦判定旧截止时间。设置明确包括等待审批。基线 delegation.test.ts 四项专项 4/4（.test-artifact/tool-governance/g09-baseline.log），确认旧机制会在审批等待跨重启后耗尽时间，且共享次数、末次请求后禁止工具副作用、取消持久化受保护。当前实际安装 Pi Durable 1.8.0 README Sleeping and Waking Up / Signals / Gates before a tool runs / Task Graph、dist/harness/types.d.ts 与 scheduler.js 表明原生 Signal 持久停泊、可选独立期限、恢复与 abort；harness.wake().active 可区分调度需求，watchTaskGraph/observeTaskGraph 可观察任务事实，但不等于累计工作时间。独立内存 Harness 合成工具实验：原生 sleeping、wake.active=false，等待 1600ms 无新增请求，Signal 后仅执行一次、两次模型请求、done。未实际复现真人 SMOKE-03 的系统挂起。不能把 Pi maxTurns（工具轮次）、stream.timeoutMs（请求流空闲超时）、UsageDoc（已报告用量）当成共享模型请求次数或 Run 全局期限的等价替代。

**Mobile 对照（dev，已读取 AGENTS.md 及源码）：** [agentExecutionStrength.ts](https://github.com/uichat-mira/mira-mobile/blob/dev/src/settings/agentExecutionStrength.ts) 定义 plain/light/standard/enhanced/deep 五档，默认 standard，非纯对话档分别为 8/24/64/192 工具轮次及 5/15/40/120 分钟；线程 override 优先于全局默认，数值为内部校准，不是推理强度。[generalSettings.ts](https://github.com/uichat-mira/mira-mobile/blob/dev/src/settings/generalSettings.ts) 保存全局默认；[piAgentBudget.ts](https://github.com/uichat-mira/mira-mobile/blob/dev/src/runtime/piAgentBudget.ts) 将人类审批等待从执行时间中扣除并有独立五分钟审批上限。Mobile Local Provider 与 Desktop Native Durable 是不同执行权威。借鉴其产品表达与配置继承，不复制五档数值、轮次合同、Run 时钟或审批期限；本卡不修改 Mobile。

**建议产品合同（具体校准待维护者确认）：**
- 线程级「执行强度」三档：低/中/高；内部初始校准建议 32/128/256 次实际模型请求（中档保留既有默认，高档不突破既有上限），不是必须用尽的配额，不是模型 reasoning effort；纯对话继续原轻路径，不为此添加档位或执行模式。全局设置仅提供新/继承线程默认，线程内可覆盖，可恢复继承。使用现有对话 Composer 控件/线程设置入口，实际位置按现有 UI 核查确定。
- 后端唯一持有档位映射与有效值，线程持久化选择，账号默认供继承；每个新 Run 冻结有效请求上限，Main/Child 共享，刷新/重连/恢复不可重置或扩大。修改档位只作用于后续 Run；当前运行中不改冻结预算。Remote Host 客户端只呈现 Host 权威值，跨端接口变更必须单独核对；不让客户端提交任意请求上限。UI 不展示自由填写秒数/次数表单，不改变模型自身思考强度。
- 退役新的 Run 全局 deadline、timer、deadline 恢复拦截和时间预算设置，不引入累计计时/休眠补偿状态机。保留每次模型请求准入、已冻结 admissions、原生 abort/cancel、真实用量及未确认副作用表达；不能因等待审批或电脑休眠的墙钟流逝就宣告预算耗尽。具体旧 Run/doc 的升级与存量配置迁移须先核查并明确，不删除历史结果、不偷偷复活旧 deadline、不默许重置已消耗次数。
- 单次模型请求、工具运行、网络连接和审批等待分别审查既有超时保护；Pi AI stream timeout 是流空闲限制，不宣称为整个模型请求硬截止。审批等待期限如需调整由原生 Signal 合同表达，具体期限和策略归属留 SMOKE-04，不在本卡擅自变更。若发现真实无限挂起风险，先报告缺口再决定工具级修正范围。无需额外模型调用或治理层质量判断；请求预算不足以证明 SMOKE-05 收敛问题解决，不通过增加请求数掩盖。
- 建议施工分为 G09-A 运行时预算去时间化及保护核查，G09-B 线程/全局档位持久化与产品化。验收：审批等待超过旧 deadline 后依然可正常提交 Signal，重启保留共享次数，取消/真实次数耗尽仍正确终止、已提交文件仍可交付，旧历史和普通问答不损坏；三档及继承、跨线程隔离、新 Run 冻结、正在运行不改额度、配置持久化、非法值拒绝，设置与 Composer 真实交互。旧 deadline 专项应替换为新行为回归，非简单删测试。保留 SMOKE-01~06 未关闭。

本轮只有调研、基线测试及产品决策记录；未改变生产代码、数据库、Mobile、审批或当前真人验收配置，未授权合并发布。数值与迁移方式仍为建议，待施工契约落实。

### 0.21 G09-A 运行时去时间化（2026-12-10，已实施待验收）

基线 6489d134；维护者已授权 G09 施工。A 的变更限定在 Durable request-budget、现有账号预算 API/SQLite、设置页时间字段、相关测试及独立模型传输超时保护。B 的线程档位、Mobile、审批策略、Native Signal 期限、工具执行语义、模型推理强度均未改。

- **退役全局时间预算：** budget.ts 不再创建或检查 deadlineAt，不设 Run timer，不计累计工作时间；candidate.ts 恢复不再从墙钟推断终止，保留原生 abort/cancel 及已持久化的 stop；chat-transport.ts 新 Run 只冻结 maxRequests。Main/Child 共用既有原生 Session Doc、事务准入与 generation attempt/AbortSignal permit，保留原有末次请求禁止新工具执行合同和 Native UsageDoc。计数为被准入的 native generation 请求，并非逐个 SDK 内部 HTTP 重试或 Token 数；未新增重试器或收敛判断器。
- **历史与配置：** 保持原 mira.run-budget.v1 文档身份，保留原始 Run runtimeInput（scope hash 不改写）、原请求上限与 admissions。旧未终止 Run 中遗留时间字段不参与判断；已提交 deadline stop 仍终止，不复活。无预算快照的已识别旧候选 Run 仍保留原 256 次上限，不新增兼容分支。现行 agent-budget-settings API 及 Settings 移除时间字段，仅保留 maxRequests；两代 300/1800 秒 SQLite 设置表事务迁移删除退役列，保留每个账号原请求上限，不删除 Run/消息/成果。账号数值暂保留 128 默认、256 上限，B 再进行档位与线程配置产品化，未先行采纳建议 32/128/256 档位。
- **独立超时核查：** Terminal 默认观察/临时执行 120s，持久 PTY 观察超时后仍可运行；grep 默认 30s，Web Fetch 15s，external MCP 默认 30s 且有连接/请求限制，触界 service 12s、Electron observation 5s。实际安装 OpenAI SDK 7.59.0 fetchWithTimeout 默认 600000ms，响应头返回后清 timer；Pi Durable generation streamResponse 对 events 无额外 idle timeout，Pi AI OpenAI Completions 只将 timeoutMs 传给 SDK，不能保证 SSE body 不无限等待。于现有 configured-model.ts 的 OpenAI 兼容 fetch 适配器增加 **单次响应体读取空闲保护**：沿用 SDK 600000ms 默认或 native options.timeoutMs，每次读取重新开始，持续有数据的长响应不受总时长限制；超时错误真实传给 Pi，取消上游连接。直连、Ollama、现有 SOCKS5 保留原路由和配置，普通问答不经过此适配器。不设置新的 Run 期限、不调整独立审批等待策略、不以此声称所有工具/网络故障都有绝对终止保证。600000ms 为本轮技术负责人选取的同 SDK 默认校准值，不是用户新增的产品档位或总时限。
- **验收证据：** 真实 Pi Runtime + SQLite，等待超过旧 deadline 的现行/历史停泊用例均继续原审批、保留 2 次已有 admissions，批准后总计 4 次请求并正常回答；旧已提交 deadline stop 仍 budget_exhausted，既无新增模型请求亦无写入。历史 runtimeInput 和 native scope hash 不变、账号变更不影响原 Run、取消/次数耗尽、G08 已提交文件引用、权限与持久化回归保留。真实 Pi AI loopback HTTP：持续流 675ms 左右超过 500ms idle 限制仍回答；卡住的响应体在 500ms 读空闲后报错并关闭连接；原直连、Ollama、SOCKS5 增量流及禁止直连 fallback、模型身份绑定回归通过。首次联合测试 Terminal 9 失败/3 unhandled errors，根因为旧测试 mock 遗漏已存在的 terminalSessionBelongsToThread；补齐真实函数而不是放行 mock，并新增跨线程拒绝且未写入验证，未改 Terminal 生产代码。复跑 9 文件 154 通过、5 既有平台跳过，0 失败；设置页 3/3；pnpm check 退出 0，后续 Terminal 夹具仅测试改动，另行 server typecheck。日志 .test-artifact/tool-governance/g09a-{regression,model,ui,check,final-regression,terminal,final-regression-2,typecheck-final}.log。
- **验证边界：** 没有真实外部模型消耗、未复现实际 OS 休眠/挂起，未验证 Windows 专属用例或 Electron 真人升级/配置迁移；保留 SMOKE-03 的真实宿主原因调查、SMOKE-01/02/04/05/06 及 B。不执行数据清除、合并、推送、发布。当前实施结果待维护者验收，不将测试通过当作 G09 收卡。

### 0.22 原 G09-B 线程执行强度实施调研（2026-12-10，归入 G09-D；旧预算数值与迁移建议已撤回）

基线 470bc20a；依据维护者 §0.20 已确认的高中低、线程级、无 Run 时间预算方向。本节为调查及建议施工合同，不代表 A 已验收收口、B 已施工或维护者已确认具体档位数值、迁移或界面。

**Desktop 真实链路：**
- server/src/db/schema.ts threads、thread.db.ts 建表与 ensureThreadAgentEnabledColumn、thread.repository.ts listWithMessageStats 手动 select、thread.service.ts CreateThreadInput/createThread/updateThread/toThreadResponse/toThreadResponseFromStats、routes/thread/{types,schemas,threads.routes}.ts 已有线程级设置持久化与 owner 校验；增加 nullable agentExecutionStrength override（low/medium/high/null，null 继承）即可，不建线程设置表。须覆盖新建库、存量增列、旧表重建顺序及列表/详情/创建/更新投影，不漏手动 select。不要将继承解析值反写为 override。
- agent-budget.repository.ts / agent-budget-settings API 为 Host 本地账号设置，现仅 maxRequests；唯一生产 Run 读取点在 chat-transport.ts startDurableChat 的 SQLite immediate 事务。建议将存量账号自由数值设置一次性转换为档位、以一张后端映射表解析请求上限，在同一 Run 创建事务中读取归属线程及账号默认并冻结 maxRequests。新档位 API 仅接受 enum，不允许任意请求数；历史 nativeOptions 校验冻结数值须与新档位输入校验分开（既有 1–256 任意历史数值仍合法，不要求属于三档）。保持原 runtimeInput 哈希、Session Doc、admissions、取消、恢复、原生 maxTurns 常量不变，不另建执行器。
- Desktop shared/api/thread.ts、chat/core/protocol.ts normalizeThreadSummary/createThread/updateThread、runtime.tsx 的 ChatThreadDraftState/refs/resetDraft、runtimePolicies.ts createDesktopThreadCreationPolicy 已有 Welcome draft 和持久化 metadata 入口。扩展这些既有合同；Welcome 选择仅更新 draft，首次创建线程时原子提交 override，不提前创建空 Thread；切换线程取其自己的 override，默认实时继承，新建草稿重置为继承。选档 PATCH 只发送变更字段，不将陈旧全量 metadata 意外写回；处理异步保存失败、切换线程与首次发送竞态，等待保存成功后才允许新 Run 使用新值。运行中额度不变；重新生成/编辑产生的新 Run 按届时配置冻结。普通问答分支及现有 agentEnabled 语义不改。
- UChatThreadSlots.ts 提供 ComposerTools 扩展，UChatAgentControls.tsx 在现行 Agent 开关后挂载 Extension，UChatThreadView.tsx 使用同一 Composer actions；已有 Radix DropdownMenu 支持 checked/selected、键盘与禁用。建议在 Desktop integration 用稳定组件/现有 context 读取当前线程和账号默认、显示紧凑强度下拉（默认、低、中、高，默认项显示当前继承档）；不把 Mira 产品档位写进通用 UChat core。保留 Agent 开关，非 Agent 不显示强度选择，不新增说明文字或独立弹窗。设置→智能体改为全局默认档位选择。无需新增依赖或计时、模型调用。

**Mobile 对照已重新核查 dev：** src/chat/useComposerControls.ts 的 supportsStrength 明确要求 runtime.kind=local-provider、supportsAgent、四个 strength API；src/runtime/conversationRuntime.ts 明确四个 API 为 Local Provider；localProviderRuntime.ts getEffectiveAgentStrength 优先显式 session override，否则读取全局，set/reset 写回 sessionRepository；ChatComposer.tsx 已有 strength popup 与 followsGlobal props。Remote Host/Cloud Host 不是该档位的执行权威，当前并无消费 Desktop 强度的控制。Desktop remote-device-auth.service.ts 现允许 GET threads/detail、POST threads (messages:write)，未授权 PATCH threads/:id；Cloud grant/local authority 复用 getRequiredRemoteScope；agent-budget-settings 显式拒绝 Remote/Cloud。B 不扩大 scope、不使远端创建线程借新增字段绕过 Host 本地预算设置权限：Remote/Cloud 创建沿用 Host 默认，若显式携带新 override 应明确拒绝；既有合法请求继续工作。建议 Desktop B 仅完成本地控制，不修改 Mobile，不扩展 remote workspace page schema 或承诺手机可调整 Host 档位；如需以后展示 Host 有效强度，应由 Host 提供真实 projection，单列跨端合同，不能用 Mobile Local Provider 的五档映射冒充。

**待裁决的数值和迁移：** 建议仍为 low=32 / medium=128 / high=256，中档默认。旧自由数值账号配置推荐映射为最近档位（相同距离取较低档；边界 80、192 归较低档）；但是此规则可能使旧的 1–31 次限额提高至 32，或使其他旧值上调/下调。纯三档无法无损表达所有旧值；需维护者裁决是否接受最近档迁移，或者统一恢复中档等明确方案，不偷偷保留不可编辑第四档或擅自清空旧值。未读取用户真人数据库，不判断实际存量账号分布。既有历史/活跃 Run 的冻结 maxRequests 不参加档位迁移。建议全局变更仅影响继承线程的后续 Run，不覆盖显式选择。

**建议单卡实施验收：** 先做后端唯一映射、账号事务迁移/线程增列与 CRUD、owner/remote scope、Run 创建事务冻结的联合回归，再做设置页和现有 Composer slot、Welcome 首次发送、继承/重置/切换/保存失败、刷新持久化与最小 Electron 纵切；验证旧非档位数值的 Run 恢复、Main/Child 共享及耗尽、普通问答不进入预算；不新增 Model 请求，仅用真实 Pi Runtime 与确定性模型 fixture 证明执行合同，必要时受控真人复验。对旧账号的档位迁移、界面位置与具体数值尚未实施；本轮仅源码调查与文档记录，不跑生产模型、不修改 DB/生产代码、不修改 Mobile、不关卡、不合并。

### 0.23 G09 最新任务卡体系：独立软预算与低耦合（2026-12-10）

**维护者裁决记录：** 保留 0.20 的取消全局时间预算、保留模型请求预算、线程级高/中/低产品方向；进一步明确学习 OMP（必要时直接复用其许可允许的代码），以单智能体预算替代 Main/Child 全局共享预算、软预算与临界值提示、优先保障成果交付；明确要求代码不要强耦合；按最新评估更新任务卡体系。本节优先于 0.20、0.22 的历史预算机制、数值及施工顺序建议。G09-A 已实施，保留 0.21 证据及验收边界，不重新引入 Run 时钟；本次没有新的验收收口授权。

**成熟方案参考与事实边界：** [OMP task/executor.ts](https://github.com/can1357/oh-my-pi/blob/main/packages/coding-agent/src/task/executor.ts) 的 SOFT_REQUEST_BUDGET、resolveSoftRequestBudget、buildBudgetNotice、BUDGET_STOP_GRACE_REQUESTS 及相关收尾机制：参考默认子智能体软预算 200 次，Scout/Sonic 100，软预算后 steering notice，达到 ceil(1.5×预算) 转入强制报告/yield，额外 5 次请求宽限后硬终止；支持按智能体配置，0 关闭。上述是上游子智能体策略，不是 OMP Main 的全局合同，不等价于 Mira 的 native generation admissions；Main 采用独立预算属于本项目决策。参考 [MIT LICENSE](https://github.com/can1357/oh-my-pi/blob/main/LICENSE)，如实际复制源码须固定具体上游 revision、保留版权与许可声明、记录复用范围和上游终止/重试竞态修复；只复用策略算法、提示与测试思路，不引入其 Executor/AgentSession/调度循环。DSH、Codex、Claude Code 的公开执行预算调查支持不把推理强度与执行预算混用；未做同任务基准，不能据此宣称某档位数值最优。原 32/128/256 和后来 128/512/1024 均为已撤回或尚未采纳的共享硬预算建议，不能直接转成单智能体软预算；OMP 的 200/100/1.5/5 是参考值，非本项目最终档位/阈值裁决。

**架构硬约束：**
- 策略层只接受明确的预算配置、单智能体已准入请求事实，输出正常/提醒/收尾/耗尽等预算决策；纯函数优先，不依赖 Pi、SQLite、Provider、具体工具、审批、Child 调度器、UI。无任务质量判断、额外模型请求或策略自研循环。
- Pi 适配层负责原生 Hook、Conversation 身份、原生持久化、请求准入、真实终态与取消衔接；预算策略不直接调用执行系统。Pi 1.8.0 类型已核实支持 conversation-scoped Doc、beforeRequest 可替换本次 messages、beforeProviderRequest 可能随 SDK 重试重复触发、Conversation.abort。它们是接入候选，不等于已验证强制报告接口。不得把普通 beforeTool block 当作原生强制 yield 已实现，也不得另建调度器/审批系统/终止循环。原生 maxTurns 计算工具轮次，必须核查其是否提前截断软预算/宽限，不用它替代实际请求计数。
- 产品配置层负责默认值、线程覆盖、有效策略快照；不参与逐次模型准入。UChat 只消费真实状态/配置，不计算预算、不决定终止。保留普通问答轻路径、G01–G08 能力与安全合同、G09-A 独立调用超时、Native UsageDoc、原生取消及未确认副作用表达；不扩大授权。
- 每个 Main/Child 的预算按原生 Conversation 与本轮 Run 身份隔离，非按模型名、角色名、单次工具或 task attempt 重置；同一 agent 重试、停泊及恢复不获得新预算，独立 Child 之间互不扣减。取消整个 Run 与单 Child 耗尽是不同事件。必须核查 Child 数量、并发、深度、递归及派生预算的实际限制；独立预算不是整体成本上限，不擅自引入第二套全局预算或新的调度政策。历史 Run 已冻结的合同不得无意改写或复活；对旧活跃共享硬预算 Run 的保留/迁移/停用方案先验证、明示并获得必要裁决，不能默默重置、扩张额度或长期维护双引擎。

| 子卡 | 目标与依赖 | 当前进度 |
|---|---|---|
| G09-A | 运行时去时间化与独立调用超时保护 | 功能验收通过，证据见 0.21、0.28 |
| G09-H（插入卫生轮） | 清除旧共享预算与旧设置，保留原生事实及历史数据；依赖 A | 功能验收通过，过渡阻断已由 C 解除；证据见 0.24、0.28 |
| G09-B | 独立预算与低耦合策略基础；依赖 A/H | 功能验收通过，证据见 0.25、0.28 |
| G09-C | 软预算提示、原生收尾宽限与独立终止；依赖 B | 功能验收通过，证据见 0.26、0.28 |
| G09-D | 线程级执行强度产品化；依赖 C | 功能验收通过，产品效果与额度校准未知；证据见 0.27、0.28 |

#### G09-B · 独立预算与策略解耦（第一轮）

Goal：完成可独立验证的单 Conversation 请求准入基础与纯预算策略，在真实 Pi Runtime 中证明隔离、持久化与调用合同。Scope：从 0.24 清理后的基线构建新的独立策略模块与原生接入点（candidate/governance/delegation 等最小适配）、snapshot/会话绑定及相关测试；必要时调整冻结策略结构，但本卡不修改线程设置 UI/API，不新增外部依赖，不提前实装 C 的提示与强制收尾。已退役的 Session Doc 历史数据包含 conversationId/taskId/attempt，可作为设计证据；不恢复旧执行模块，先验证 Pi conversation doc 或其它原生事实接口，避免双账本。先做真实 Pi 1.8.0 小实验，确认独立计数、hook 上下文、Child 原生终止/结算、收尾接口及原生 maxTurns 关系；若 C 接口不存在或需上游增强，记录阻断并由维护者决定，不造替代执行器。B 可采用隔离夹具或内部未启用的新策略测试；旧共享硬预算已按 0.24 删除，正式入口保持过渡期阻断，直到 B+C 构成完整新运行合同再开放。不留下长期双轨或公开半成品。

Acceptance：纯策略不导入运行时/工具/Provider/审批/UI；至少两个 Child 与 Main 各自准入，单一子预算触顶不污染其他 Conversation；失败/重试/重复 task+attempt/恢复/Signal 等待下不重复准入或重置，取消与真实终态保留；冻结配置/历史合同处理方案明确；不降低 G09-A 保护。Evidence：策略表驱动单测、实际 Pi + 隔离 SQLite/MemoryStorage 最小多 Conversation 纵切、持久化重开与重复准入测试；涉及生产接入时做对应回归及 pnpm check。输出 C 可复用的最小接口、实际验证出的原生接入方法与风险，不宣称 C 已完成。

#### G09-C · 渐进式预算治理与成果交付（第二轮）

Goal：替换共享硬预算的生产执行语义为独立软预算。Scope：B 的策略及 Pi adapter、必要的预算/结算与 Child 结果投影；真实到达软阈值时给当前智能体真实剩余额度与收尾提示，临界阈值后进入有限的原生报告/收尾机会，宽限耗尽才终止该 agent。提示不得伪装为用户新指令，不对工具进行语义分类，不重新询问模型任务是否完成；允许模型正常提前结束，提醒不能在恢复/重试中无限重复。强制收尾必须依赖 B 已证明的原生能力，禁止照搬 OMP 执行循环。报告阶段的新工具/派工/写副作用是否允许按经验证的明确预算边界和现行授权合同决定，不能无限续命或凭预算许可扩大权限。Child 局部耗尽反馈真实部分成果和未完成/未确认事实，Main 仍可继续；Main 耗尽时按 native ownership 与已提交成果正确结算，用户主动取消继续作用于整体。

Acceptance：正常→提醒→临界→宽限→耗尽边界请求计数精确，提前完成不被迫多调用模型，提醒/报告可真实抵达模型，失控模型仍有限停止；子耗尽不连带其他 Child/Main，父真实收到已完成/未完成结果；等待审批、跨重启、重试、取消、并发竞态不刷新预算、不会产生越权工具副作用或遗留继续请求；G08 已提交文件仍可访问，真实用量及终态不虚报。Evidence：真实 Pi + 确定性模型 fixture 验证完整状态和实际工具副作用；停泊恢复、取消/超额、独立 Child 结算与文件交付联合回归及 pnpm check；必要时最小真实模型纵切（不以开放式网站/鹈鹕任务作为唯一证据）。不在本卡提前声称 SMOKE-05 收敛根因解决；不更改 Mobile、独立审批策略、Trace 或其它 SMOKE。

#### G09-D · 线程级执行强度产品化（第三轮）

Goal：用户在全局设置与 Composer 以高/中/低控制下一轮每智能体有效软预算。Scope：参考 0.22 的账号配置、threads nullable override、创建/更新/列表/详情 schema、Welcome Draft、现有 ComposerTools/DropdownMenu 与设置路由机制；旧预算专属 Repository/API/页面已按 0.24 删除，按新合同重建必要的配置部分；只将其预算语义由共享硬上限更新为独立软预算配置，服务端唯一持有映射、冻结每 Run 的策略快照，Main/Child 的具体校准或角色差异需明确，不把档位与 reasoning effort/纯对话模式混用。数值、阈值、宽限以及旧账号自由数值的迁移待 B/C 证据及维护者裁决；旧配置不能无声扩大成本或假装无损迁移。现有 Remote/Cloud 权限边界沿用 0.22：不扩大 scope、不允许远端创建借新 override 绕过权限、不改 Mobile，不冒充手机端五档。默认/线程覆盖/恢复继承、Welcome 首次发送和保存竞态依旧适用；不新增 UI 库或说明性废话。

Acceptance：三档、继承和重置真实持久化，跨线程/账号隔离，非法值及无权限修改拒绝，当前 Run 不受设置变更影响，下轮冻结新策略；正常/恢复/重新生成等路径一致；旧历史结果与普通问答不受影响；UI 选择与后台真实生效对应。Evidence：配置迁移、CRUD/owner/remote 权限与 Run 冻结测试、UI 交互回归、最小 Electron 纵切、pnpm check，真人验收另行记录。

**执行纪律：** 先完成维护者追加的卫生轮，再按三张后续子卡、三轮目标施工，各轮独立验证，不预排返工。C 的高风险生命周期接入由技术负责人亲自施工，B 先验证再决定 C 具体实现；具体实施、收卡、推送/合并仍按维护者授权。SMOKE-01~06 保持开放，尤其真实系统挂起原因和反复返工不能被预算机制替代调查。本次仅更新本分支既有 G09 文档任务体系，未建立 GitHub 新 Issue/Project 台账、未改变生产代码与现场配置、未执行新测试。

### 0.24 G09-H 卫生轮：拔除旧共享预算（2026-12-10，已实施，非可发布基线）

维护者明确要求先清理旧预算系统无用部分，允许过渡期系统跑不通，禁止在旧实现上继续叠新机制。基线 a66f384b。仅在既有真人验收工作分支施工，不重启现场、不合并、不发布。本轮插入 A 与 B 之间，不扩大为新的独立 GitHub 任务台账。

- **物理退役：** 删除 durable-runtime/budget.ts 及其中共享硬预算 Session Doc、准入 permit/wrapper、全局根 abort、预算停机/审批检查；candidate、governance、delegation、chat-transport 解除旧预算对象依赖。删除旧账号预算 repository、/agent-budget-settings 路由及注册、desktop API、专属 Agent 设置页、导航入口和专属文案/测试。删除旧预算专属运行测试及烟测的硬预算 limit 场景，保留原生取消、审批、恢复、结果/文件、权限及实际用量证据的相关测试；未来独立软预算测试由 B/C 建立。
- **保留且解耦：** 原 nativeRunAccounting 的有效原生 Entry/UsageDoc 和未确认副作用读取移至 accounting.ts；只报告 committedResponses 等真实已提交事实，移除旧 admissions 差额和 requests 歧义投影，不用账务事实作为新的预算治理器。用户取消由原生 Conversation.abort / settlement 表达，已取消的候选不再查询或提交审批。保留 G09-A 单次模型传输空闲超时、现有原生 tool-round maxTurns（隔离验证 256；不是共享请求预算）、G01–G08 的工具/审批/文件边界、普通问答轻路径。未清除任何持久化历史数据；旧 agent_budget_settings 表与冻结 runtimeInput/native Doc 仅存于旧库/旧 Session，供未来明确迁移决策，不再作为执行权威。历史 budget_exhausted 公共事件/消息投影及文案仍可读，是历史数据合同而非旧执行器。
- **过渡期明确不可发布：** 正式 Agent 新准入和未终止 Run 恢复在产生模型/持久化/新执行副作用前拒绝，错误 AGENT_BUDGET_TRANSITION / HTTP 503。既有显式隔离验证 opener 仍可运行真实 Pi fixture，不是用户可选的无预算模式。已终止历史回放/文件读取保留。未终止旧 Run 原样保留，不自动迁移、清除、恢复或假装取消成功。B/C 必须核定旧数据恢复合同，完成新机制与回归后移除此临时入口阻断，不能简单打开无限制执行。D 再建立实际产品设置，不留旧页面壳、重复 API 或旧预算服务。
- **证据：** 原生联合回归首次 110 通过/1 失败，根因是原预算对象兼任取消后待审批读取保护；改由原生生命周期状态承担，复跑 5 个文件 112/112。新增真实 SQLite 历史旧预算数据读取、活跃恢复阻断、旧 terminal 事件与文件可达测试；新增正式 HTTP 入口无模型准备/历史修改/Run 创建的 503 测试。桌面路由、导航、历史 Durable Activity 29/29；定向路由 3/3（其余未选择）；完整聊天路由 23/27，通过项包括普通路径与旧 ownership fence，4 项失败分别为显式 Agent workspace 无 root、unsupported model、image admission、正式 local/paired/Cloud 执行；因过渡阻断提前返回 503，保留原测试不改成伪绿。最终 pnpm check 退出 0，git diff --check 通过。日志 .test-artifact/tool-governance/g09-hygiene-{native,native-2,ui,route,route-full,check,check-final}.log。未真实外网模型、Electron 真人、Windows、打包或升级实测，不宣称完整产品可用。
- **交接：** 先从本卫生基线开展 G09-B，验证单 Conversation 计数和 Pi 原生适配，再完成 C 的真实软预算、临界提示/宽限及局部终止，恢复正式 Host 准入并复跑上述 4 项原测试，最后 D 产品化。不得恢复被删除的旧预算模块/设置服务来修补过渡期红测，不另造执行引擎。SMOKE-01~06 仍开放。既有历史方案与 A 实施证据保留，当前状态以本节为准。

### 0.25 G09-B 独立预算基础与 Pi 原生实验（2026-12-10，已实施待验收）

基线 db2454e9；维护者授权 G09-B。新增纯策略与 native adapter 各一个模块，不恢复旧 budget.ts，不修改既有 candidate/governance/delegation/chat-transport、审批、Provider、UI 或持久化业务数据。保持 G09-H 的正式入口 503。新模块已供隔离测试使用，不代表正式产品已执行新预算。

- **策略：** server/src/agent/request-budget/policy.ts 无任何依赖，显式传入 softRequests/reportAt/graceRequests，按已准入计数返回 normal/remind/report/exhausted、剩余额度和总上限。达到 soft 后下一次进入提醒阶段；达到 reportAt 后进入宽限报告阶段；宽限与正常请求使用同一计数，不能刷新。拒绝非法整数及溢出。本轮选择严格正值且 reportAt>softRequests，不支持 OMP 的 0=关闭，未冻结档位/倍数/实际产品额度。200/300/5 仅策略单测参考数据，1/2/1 与 5/7/2 仅极小实验夹具；无上游源码复制，无新依赖。
- **Native adapter：** durable-runtime/request-budget.ts 使用独立最新值 Conversation Doc mira.conversation-request-budget.v1（fork:initial），一 Run 一 Host native Session，绑定 runId/原生 requestId/冻结策略；首次绑定必须在该 request 的 native admission 前，已存在相同绑定可幂等，变更拒绝；无绑定不允许准入。不进行历史数据迁移。每次 admission 在 native commit 检查 task.kind、conversationId、running/request phase、attempt、abort mark、原 submission placed 及冻结合同；以 taskId:attempt 为事实键，重复返回 duplicate，耗尽返回 exhausted，均不新增计数；只从一张原生 Doc 的键数计算计数，不另设计数器或 UsageDoc 镜像，不扫描整个 transcript。admitted 表示一个 native generation request attempt 获得准入，并非 SDK HTTP 次数/成功回复/计费量；deferred poll、compaction 和准备阶段不在该计数合同内。当前实验调用方提供绑定，C 必须由可信的冻结 Host/Child admission 提供 expected binding，而非自信任 Doc。adapter 不决定发送、abort、审批、工具拦截或收尾；duplicate 不能视为新的发送许可。
- **真实 Pi 1.8.0 + SQLite 实验：** 原生 Main 先后创建两名 task-owned Child 并通过 SubmissionSettled 原生通知收结果。Main 3 次，第一 Child 3 次（含同一 generation task attempt 1/2 的真实 503 重试），第二 Child 1 次；每次实际 hook 重复调用 adapter 都只计一次。第一 Child 在真实 ToolTask Signal 前停泊，wake.active=false，SQLite close/reopen 仍保留原 2 次准入和同一 signal 身份，改冻结策略被拒绝，待机没有新增请求；批准后再执行一个工具，下一次准入触顶。用 native abortTask 标记当前 generation，hook 等原生 AbortSignal 而非等待 abortTask join，实验证实第四次 Child 模型请求未发出，Child 原生 settlement unanswered/aborted，Main 收到原生结算并派发第二 Child，最终 answered，所有任务清空。仅证明正常 abort-mark 路径可行，fixture tool/信号/模型不等于正式 Mira 子任务交付语义。
- **C 的关键实证与限制：** 实际 scheduler.js hooks.each 捕获并报告普通 hook 异常；另一个真实 Pi 测试证明 beforeRequest throw 后仍有模型 dispatch，不能用 throw/提示充当硬门。正常 native abortTask 实验成功，但 storage/commit/hook 失败、配置丢失或缺少 extension 的 fail-closed dispatch 保障尚未实现；C 必须先验证可依赖的请求边界，必要时使用仅限 generation 的最薄传输准入适配（不得恢复全局 wrapper/工具耦合）或要求上游正式阻断能力。beforeRequest 的 messages 替换仅影响本次请求：system marker 确实进入 fixture 模型输入且未污染持久化用户消息。真实 afterTools hook 用原生 configure(modelTools:[]) 修改下一轮 native agent loadout 后，模型故意请求 unoffered tool，Pi 真实拒绝，副作用只发生在正常阶段，之后正常回答；未实现 C 的完整提示、强制报告或收尾持久化合同。注意 generation.js startToolRound 使用原始 view.messages 计算 offered，单靠 beforeRequest 改工具定义/provider payload 不足以建立真实工具权限。maxTurns=1 实验在第一工具轮后原生 turn_limit，未获得报告请求；maxTurns=null 保留原生循环，报告试验三次请求完成。C 需消除/校准旧 256 工具轮上限及其冻结 manifest 语义，不用 maxTurns 代替独立请求次数。
- **资源边界与历史：** 现有 createDurableDelegation 的 Child eligibility 去掉 delegate_task，故禁止递归派工；Main/Child 仍使用 sequential toolExecution，未发现独立总 Child 数上限，Main 可连续派发多个 Child，独立预算绝非整体成本上限。不擅自加新的全局额度。H 的旧未终止共享预算 Run 不允许直接用新策略恢复；旧终态只读保留。建议 C 对新 Run 使用明确策略版本快照，旧活跃 Run 保持拒绝执行、待专门裁决其安全终止/迁移；本轮未授权修改旧 Run 或数据。新绑定 API 拒绝已 admission 的同 requestId 补建新预算，测试已验证旧缺失 Doc 的事务失败不生成空预算。
- **证据：** 17 项纯策略单测、4 项真实 Pi SQLite 隔离测试均通过（21/21，g09b-native-2.log）；其中报告收窄与 maxTurns 两种实验、异常 hook 语义及独立 Child 重开/重试均在内。pnpm check 退出 0（g09b-check.log）。未执行真人外网模型、进程 SIGKILL、并行 Child、存储故障/缺失 hook 的 dispatch fence、完整正式 Host/Windows/打包；原 H 的四项路由预期阻断不宣称消除。C 未施工，不能开放 Agent 正式入口。下一张 G09-C 必须复用本轮纯策略和原生 adapter，先解决上述硬边界后完成真实提示/报告/宽限/独立终止与成果交付，并复跑 H 留下的正式路由测试。日志位于 .test-artifact/tool-governance/。未修改 Mobile、SMOKE-01~06、未合并、未发布。

### 0.26 G09-C 渐进式独立预算正式接入（2026-12-10，已实施待验收）

基线 078937d4；维护者授权 C。沿用 B 的纯策略与独立 native Doc。新增薄 runtime extension/dispatch 边界及 Host 冻结配置模块；candidate/delegation/transport 只负责接入、绑定、结算和真实成果投影。没有修改既有 governance.ts、approval-gate.ts、工具权限规则、Mobile、Provider 实现；不恢复旧 budget.ts、共享 ledger、Run timer 或第二执行循环。

- **临时校准与冻结：** 技术负责人采用 OMP 参考 200/300/5 作为本轮固定 Host v1 策略，Main 与每名 Child 各自拥有独立额度；非维护者已确认最终档位。startDurableChat 原 Run 创建事务冻结 requestBudget:{version:1,policy}；恢复只读原快照、校验 native Doc 与 extension 身份，不能改档重置。实际正式入口不再使用 maxTurns:256，而使用 native maxTurns:null，避免另一工具轮次限制抢先截断报告；隔离的旧验证入口仍允许显式有界 maxTurns，不是生产 fallback。旧无新版本快照的未终止 Run 明确 409 AGENT_BUDGET_CONTRACT_RETIRED，保持原数据和线程 ownership，不自动恢复、迁移、取消或释放；已终止历史及文件可读。旧活跃 Run 的清理需维护者另行裁决。
- **低耦合与可靠请求边界：** request-budget-runtime.ts 为 Session 局部独立 extension，通过原生 GenerationTask/ToolTask hooks 调用 B adapter；Child 期望绑定由 native ownerTask/root 与冻结 Host policy 推导，不自信任 Doc。beforeRequest 经原生事务准入后，只有成功准备本次上下文才给 native invocation AbortSignal 单次发送许可，streamSimple 消费该许可；缺失 extension、Doc、事务或提示准备失败无许可，绝不调用 Provider。Pi 1.8.0 会吞普通 hook 异常，故保留这一薄 dispatch 适配，而非旧全局预算系统；无准入的 compaction/deferred/其它模型操作不允许旁路。实际 Native fault/abort 负责结算。仅计算 native generation attempt admission，不宣称精确计费或 SDK 内部每次 HTTP 重试；准备阶段调用仍不在此 ledger。
- **渐进收尾：** soft 后每个实际新准入请求注入本次 system notice（不追加持久化用户指令，提示不累积），包含进入 report 前的真实剩余次数；report 后为整理成果保留有限请求，native configure(modelTools:[]) 收窄下一次工具 loadout，当前准备好的消息增加 toolsRemoved delta。由于 Pi startToolRound 采用原始 context 的 offered 事实，独立预算 ToolTask hook 对报告阶段新工具请求明确 block，防止模型伪造调用；不改变正常/提醒阶段审批，已获准的前一轮工具仍可执行。宽限耗尽的下一次准入被拒时才在 Conversation Doc 持久化 exhausted，调用当前 generation 的 native abortTask，等待原生 abort signal 而非 join 自己；自然完成最后一次允许请求仍是 answered。用户取消整体优先于耗尽；预算终止不跨 Conversation，不新建任务调度或工具分类。
- **成果交付：** Child 耗尽以 incomplete/uncertain 和 budget_exhausted 事实返回实际已提交的局部 assistant 文本、成功工具证据及失败提示；不伪造完成，不连带停止 Main；Main 耗尽发原既有 budget_exhausted 公共终态并保存 blocked Run，历史已提交文本/文件引用仍可回放访问。现有 scope 与 output limit、未确认副作用、原生 UsageDoc 语义保留。现有串行派工、Child 无递归派工不变；无整体 Child 数或整体计费上限承诺。
- **实证：** 首轮联合 8 文件159/159，四项 H 故意阻断的正式 workspace/model/image/local+paired+cloud 路由恢复。新增正式 candidate 小额度实测：Main 3 请求；Child A 3 请求，第二请求审批等待跨 SQLite close/reopen，批准原写入，报告阶段伪造 edit 被拒，第四请求未发送，返回 partial finding 与 read/edit 真实证据；Main 再派 Child B 2 次，正常最终回答；每 Conversation Doc 独立计数。Main 最后宽限请求正常回答不标耗尽；另一个真实 Host recover/transport+SQLite 文件测试，批准正常 edit 后报告写入被拒，3 次模型调用、blocked/budget_exhausted SSE 及终态 replay，原文件引用跨 DB 重开可读且内容只含获准的 APPROVED。真实 Pi 缺 extension/Doc 两个测试均零 provider dispatch、native unanswered、无遗留任务；首次边界测试 3/5，通过实际恢复后的审批可见轮询及等待异步 native fault report 修复两个时序断言，第二轮5/5。最终联合 8 文件164/164，pnpm check 退出0，git diff --check 通过。测试日志 .test-artifact/tool-governance/g09c-{regression,boundary,boundary-2,regression-final,check}.log。
- **未验证边界：** 实验使用真实 Pi runtime、隔离 SQLite、确定性 faux 模型，以及已有正式路由 loopback OpenAI 兼容 HTTP；未用实际外部付费模型抵达 200/300/305、未真实模拟物理存储故障/进程 SIGKILL、未实际 Electron/Windows/打包验收。缺失 extension/Doc 的 fail-closed 实证不等于所有故障矩阵已经证明。G09-D 负责产品档位、默认与线程覆盖，以及原账号数值迁移裁决，不扩大远程权限。SMOKE-01~06 不自动收口，尤其旧 Run 安全处置和实际返工行为仍待处理。本轮未合并、未发布、未重启真人现场。

### 0.27 G09-D 线程级执行强度产品化（2026-12-10，已实施待验收）

基线 90908fa6；维护者授权 D。只建设账号/线程配置、Composer 表达和 Run 入场冻结，不改变 B/C 独立计数、原生 Hook、收尾及调用权限。当前实现不扩大 Mobile/Remote/Cloud 配置权限，不恢复共享硬预算或总时间预算。

- **临时档位校准（技术负责人选择，待维护者验收）：** low/medium/high 的单 Conversation 软预算分别 100/200/400；reportAt=ceil(soft×1.5)，宽限均 5，最终准入上限 155/305/605。中档保留 C 的 200/300/5，所有 Main/Child 各自独立、同一 Run 使用同一冻结策略，不代表整个 Run 的总请求或费用限额。唯一数值映射在 server/src/agent/request-budget/host-policy.ts。不是经过外部真实长任务基准的最终商业额度。未将此数值混入前端或 reasoning effort。
- **持久化：** 账号专属 agent_execution_settings 只存 enum strength，默认 medium；threads.agent_execution_strength 为 nullable override，旧库 ALTER ADD COLUMN，旧 workspace 表重建路径及 Drizzle/列表/详情/CRUD 均包含该字段，SQLite CHECK 拒绝非法值。旧 agent_budget_settings 数字原样保留、不换算、不读取为运行预算；存在旧行且尚未明确选择新档的账号在新设置页显示退役提示及确认入口（确认写入新档，原数据仍在），维持 C 已生效的中档。不是无损迁移或重新激活旧配置。旧终态 Run 不重写，旧未终止合同仍拒绝恢复。
- **服务端冻结与权限：** startDurableChat 的原 SQLite 入场事务根据 owner thread override 或账号默认解析 requestBudget:{version:1,policy}，不信任客户端预算数字；恢复不重新解析。GET/PUT /agent-execution-settings 为本地认证账号；threads POST/PATCH/GET 原契约增加 nullable enum，远端显式携带该字段（含 null）拒绝，不扩张 PATCH 或设置 scope；远端正常创建继承 Host 默认，既有授权下的线程执行读取 Host 生效配置。普通问答不使用新策略，既有审批、派工和恢复边界不变。
- **桌面：** Settings → 智能体仅三档默认值；ComposerTools 现有插槽显示 Agent 旁紧凑的强度菜单，选继承/低/中/高，Agent 关闭隐藏。默认值请求失败不伪造档位；全局变更通知后重新读取。Welcome Draft ref 同步更新，首次创建持久化 override，新对话重置 null。已有线程仅 PATCH 强度 delta，其他角色/Agent 切换等不再回送整个旧 metadata；等待保存期间阻止发送/重生成/编辑，失败提示并保留原值。复用已有 DropdownMenu、Select、SectionCard、SettingsPageLayout；不改 UChat 核心、不新增依赖。
- **验证证据：** 最终 server 12 文件 217/217，覆盖 A/B/C 原生预算、审批与恢复、文件、正式 local/paired/Cloud 模型路由，以及 D 新真实 HTTP 账号隔离、默认/override/null、非法值、无权限、历史数字保留、旧线程表升级/二次启动、冻结值不受后续账号/线程修改影响。Desktop 7 文件 82/82，包含设置导航、welcome draft 首发输入/reset、真实菜单选择、保存期间发送阻断、失败保留原值；pnpm check 退出 0。独立 macOS Electron 纵切 --agent-strength 退出0（23.94s）：通过实际 UI 设置全局 high、线程 low、切其他线程显示继承 high、重置继承、Welcome 选 low 不创建空线程、首次发送实际完成；从隔离 SQLite 精确验证已冻结 100/150/5、仅1次聊天 POST。首次纵切仅最后断言错误（公共 Run API 不暴露内部 runtimeInput），改为只读隔离测试库核验，没有扩张产品 API。日志 .test-artifact/tool-governance/g09d-{server-types,regression-first,new-server,ui,check,electron,electron-2,regression-final}.log，截图 .test-artifact/g09d-strength-87adbd4d.png。
- **边界：** 未以外部实际付费模型跑至档位临界值，未做 Windows/打包或真人视觉验收；旧共享额度没有等价迁移决策，不自动处理旧活跃 Run。G09-A/H/B/C/D 均有实施证据，G09 尚未获维护者整体验收/收卡授权；SMOKE-01~06 仍保留，未改其它卡、未重启真人现场、未推送、未合并、未发布。

**Composer 交互补充（2026-12-11，真人审查，基线 4eef18cd）：** 根据维护者提供的 DSH 四张对比截图，Agent 开关及能力入口留在左侧，ComposerTools 移至发送键左侧；显示 RoleModelConfigProvider 当前已配置全局主模型名称与有效执行强度，复用 DropdownMenu 二级菜单展示只读模型和可选默认/低/中/高。现阶段不提供线程模型切换、reasoning effort 或团队协作的虚假配置；执行强度仍为 G09-D 的请求预算档位，原有保存、继承、冻结与运行期间保护不变。Desktop 联合回归 36/36、typecheck 通过；隔离 Mac Electron --agent-strength 实际 UI 流程通过，验证全局 high、线程 low、继承重置、Welcome 首发冻结 100/150/5、仅一次聊天 POST。首次 jsdom 鼠标选择二级菜单未触发，改用实际键盘交互复核；真实 Electron 鼠标纵切通过。尚未获维护者本次视觉验收。日志 .test-artifact/tool-governance/effort-composer-{tests,tests-2,types,electron}.log。

### 0.28 G09 功能验收与收卡（2026-12-11）

**维护者最终裁决：功能验收通过，产品未知，收卡。** 本裁决覆盖 G09-A/H/B/C/D，更新此前待验收状态，不等于产品验收、最终额度确认或发布授权。验收基线 71bcfed8948c28715bf53c61c013afac2e74051c（已推送 Organization 同名 feature 分支）。实施者自验收后由维护者明确裁决，非独立审查。

- 验收证据：本轮在该基线重新运行 server 12 文件 217/217、desktop 7 文件 82/82；另以临时隔离测试将两项现有 native cancellation 场景置于新预算合同下验证，2/2 通过（其余 56 项未选择，临时测试文件已移除）。结合 0.21–0.27 的原生预算、权限、恢复、成果交付、SQLite 冻结、Electron 纵切及 pnpm check 证据，确认功能合同。验收日志为 .test-artifact/tool-governance/g09-accept-{server,ui,cancel}.log。
- 实际 Mac 运行库只读核查：36 条旧合同 Durable Run 均已终止（blocked 8、completed 24、failed 4），未发现未终止旧合同线程；存在 1 条旧账号额度配置。未改动现场数据库或解除旧合同恢复保护。其它环境的历史活跃 Run 仍可能因旧合同无法恢复或直接取消，不能据此宣称所有升级场景均已验证。
- 产品未知：当前低/中/高软额度 100/200/400、临界倍数 1.5、报告宽限 5 为初始校准，并非已认可的最终产品参数。真实外部模型长任务、实际收敛质量、成本收益、旧账号额度迁移取舍及真人体验未决；不自动换算或确认旧配置，不宣称 SMOKE-03/05 已解决。Windows/打包及物理存储故障仍未实测。
- 收卡边界：G09 功能工作项结束；SMOKE-01~06 仍开放。只记录维护者验收与已获证据，不创建新 GitHub Issue，不修改生产代码或业务数据，不合并 dev、不发布；产品问题留待后续真实使用及明确裁决。

### 0.29 G10-C 退役旧 Evidence 热路径（2026-12-11，实施候选）

AGT-112 / #630。现行 Main/Child 工具执行不再构造或追加热路径 Observation/ToolExecution Evidence 数组，也不再按 `frozenCallId` 从旧数组找回本次调用。`durable-runtime/invocation.ts` 直接返回本次原生调用的窄回执（真实 `invocationId`、状态、`failureCode`、实际错误 `invocationError`、Harness `evidence`、精确参数 hash 与受控 reconciliation），`governance.ts` 将其写入 Pi 原生 ToolResult details（canonical `toolId`、native call/task、`frozenCallId`、`inputHash`、Skill 读取、视觉证据与公开事件保持）。`agent/evidence.ts` 及无消费者的旧 payload 类型已物理删除；`AgentRun.observations`、`lastToolExecution` 的持久化读取形状保留，用于历史只读数据。候选证据：durable-runtime 与相关原生工具回归、faux 审批 start/approve 与 crash/recover、Child 审批交付、`pnpm check`（见 `.test-artifact/g10-omp/630-*`）。未宣称维护者验收、合并或发布。

### 0.30 G10-D 收敛 Governance 语义投影（2026-12-11，实施候选）

AGT-113 / #631。`capability-projection.ts` 的 environment/capabilities Section 原先在 Pi 每次模型请求渲染时重新调用 `getHarnessEnvironmentSnapshot()`、`listToolDefinitions()`、`resolveHarnessCapabilityProfiles()` 与 `resolveRequestedToolGroupHints()`；这些是受治理 Run 内稳定的注册表/Profile 事实。现改为每个 governed scope 解析一次，Section 渲染只按 Pi 原生 Agent 的 `tools`/`deferred` 快照取实时已发布 scope。未新增缓存失效总线、第二工具目录或披露决策器；原生 tool_search、`modelTools`、注册/延迟披露与执行时授权不变。

保留的必要检查：每轮 `afterTools → publish` 仍对当前 toolMeta 逐个执行 live `allowed`（冻结指纹、MCP/触界 binding、readiness、父级范围），仅在已发布 scope 变化时重新 `install`；`beforeTool` 与工具 `execute` 仍各自复核授权；撤销、unavailable、冻结 scope、Child 父范围、tool search 过滤、uncertain 原生回执与精确只读核对保持。G10-C 已删除旧 `lastPolicyDecision` 快照，本轮不再保留等价物。

证据（候选基线 `fd6a83a096dd4c455ceb7f2c7e66250e53659bb2`）：新增回归以 spy 计数证明稳定 scope 下 5 次 Section 渲染不再增加 registry/环境快照调用；旧实现红（创建后计数 0），新实现绿（创建时各 1 次后不再变化）。相关回归 14 文件 163/163，含真实 Pi Runtime + faux provider 的 tool_search、授权矩阵、配置/指纹/就绪拒绝、Child 隔离与审批重开；`pnpm --dir server typecheck` 与 `pnpm check` 另行记录。未执行真实外部模型烟测，本记录不是维护者验收。

### 0.31 G10-E 精简结果投影的重复遍历（2026-12-11，实施候选）

AGT-114 / #632。`harness/llm-content.ts` 超预算时的集合公平分配原先在完整投影/序列化之后，再用 `findPrimaryArray` 对同一结果独立二次遍历寻找最大数组；随后 `serializeCollectionFairly` 才产出 metadata 与逐项内容。现改为在既有完整投影的同一次遍历中记录最大浅层数组候选（深度 ≤6、最大者胜、同长先到者胜），超预算时直接使用该候选，`findPrimaryArray` 及其二次结构遍历物理删除。短结果仍只做一次投影与一次预算探测序列化；超限集合仍保留预算探测序列化、metadata 投影与逐项有界序列化，因为它们是分页与限幅本身，不是重复遍历。`durable-runtime/invocation.ts` 删除执行后再次 `getHarnessInvocation(id)` 取回同一回执的包装，改用本次返回记录完成 owner/status/evidence 校验；图片仍经 `getHarnessInvocationModelContent` 的独立通道，不进入公开文本记录。

证据（基线 `4457307882d0319b7307dab92a9d3f9f80b48090`）：同一代表性 fixture（5 项短 list、短 terminal、browser error、3,000 项 list、20 封 mail、30k terminal、800 行嵌套集合）前后输出字节与 `collectionPath`/`collectionItemCount`/`truncated` 完全一致；嵌套集合的合成属性枚举由 609 次降为 406 次，短结果仍为 1 次 `JSON.stringify`。新增代理计数回归在旧实现上红（对象被遍历 3 次），新实现绿（≤2 次）。相关回归与 `pnpm check` 见 `.test-artifact/g10-omp/632-*`。未执行真实外部模型烟测，未量化 token/产品效果，本记录不是维护者验收。

### 0.32 G10-F 联合卫生巡检与运行回归（2026-12-11，候选证据）

AGT-115 / #633。基线 `17aa074630a50fab765af832490c24414aad28b5`（G10-A–E 候选合并后的当前工作树），本卡只做联合巡检、回归与事实记录，不改生产代码。结论：A–E 删除项未在正式入口复活，保留项均有明确消费者或只读历史用途；未发现权限扩张、新增模型分类请求或第二执行引擎。本记录是候选证据，不是维护者验收，也不等同产品长任务效果或 SMOKE 收口。

- **旧机制导入核查：** `server/src/agent/evidence.ts`、`durable-runtime/budget.ts`、`agent/graph.ts`、`agent/nodes.ts`、`agent/planner` 均不存在；`appendObservationEvidence`、`appendToolExecutionEvidence`、`getLatestEvidenceSummary`、`getEvidenceCounts`、`AgentEvidencePayload`、`lastPolicyDecision`、`onExecutionNode`、`__exposureTestUtils`、`findPrimaryArray` 在 `server/src`/`desktop/src` 零引用。旧成果登记服务与路由不存在，`conversation_artifacts` 仅保留表/schema/历史迁移，`AgentRun.workspaceOutputs` 仅作为旧持久化字段读取。`runConfiguredDurableMainCandidate` 已删除且零引用。
- **保留项与退出条件：** `agent/types.ts` 的 `source:"planner"` 与 `approval-gate.ts`/`invocation.ts` 对旧 memos 的 planner 编码只读兼容，退出条件是确认无旧持久化 Run 需要恢复；`harness/context/planner.ts` 仍由 benchmark runner（`pnpm --dir server bench:context:read`）及其测试消费，不是正式 Chat 执行路径，退出条件是该 benchmark 退役；`providers/catalog.ts` 的 `plannerStructuredOutputAdapter` 名称是历史命名，实际消费者为 `provider-proxy.service/task-structured-output.ts`；旧 `agent_budget_settings` 只用于退役提示/历史保留读取，旧 Run 恢复继续由 `AGENT_BUDGET_CONTRACT_RETIRED` 阻断；`AgentRun.observations`/`lastToolExecution` 只读历史形状保留。
- **联合回归（实跑）：** G09 原范围 server 12 文件 195 passed / 5 skipped；desktop 7 文件 57 passed。A–E 新回归与 G01–G08 保护联合 32 文件 316 passed / 5 skipped（含真实 Pi Runtime + faux provider 的审批/取消/恢复、Child 隔离、uncertain reconciliation、文件交付、workspace 权限、结果投影）。`pnpm check` 退出 0。日志见 `.test-artifact/g10-omp/633-*`。
- **Mac 隔离 Electron 纵切（实跑）：** `NO_PROXY=127.0.0.1,localhost pnpm smoke:electron:chat:mac --workspace-files` 退出 0（33.05s），真实 Renderer/Backend/Pi/IPC 完成原生 read、文件链接、工作区树、SVG 预览、右键与另存为字节一致（OS 保存框仅测试边界替换）；`--agent-strength` 退出 0（22.15s），全局 high、线程 low、重置继承、Welcome 首发送成功，隔离 SQLite 冻结 `{softRequests:100,reportAt:150,graceRequests:5}`。模型为 loopback fixture。首次 `--workspace-files` 因宿主 `NODE_USE_ENV_PROXY=1` 使 loopback 健康检查走代理而超时，按仓库 loopback 约定设置 `NO_PROXY` 后通过，不是产品缺陷。
- **未验证边界：** 未使用真实外部付费模型（无本轮授权/凭据），未运行 Windows、打包或物理存储故障；本卡无生产代码变更，不影响原回退点。SMOKE-01~06、产品额度校准与旧预算迁移仍开放。

### 0.33 G10 负责人审查及 B/E 修正（2026-12-11，待维护者裁决）

审查基线 71523d73，当前独立候选分支 feat/g10-omp-20261211。此前 0.31–0.32 为施工者历史证据，以下修正现行事实，不把旧候选验证冒充新候选验收。

- AGT-111 B：两个 approval/child-approval 烟测的 faux 恢复 options 原本从 HOST_REQUEST_BUDGET 读取当前默认值，与已冻结 Run 不一致时会被 candidate 正确拒绝。83a2f782 改为校验 run.runtimeInput.requestBudget。生产恢复及审批语义未改。使用临时隔离 start 脚本冻结低档 100/150/5（生产默认中档不改），原修正后脚本跨进程 approve；Main 与 Child 两项均 answered、attemptCount=effectCount=1，保留原 submission/approval identity，临时脚本移除。日志 .test-artifact/g10-review/b-{approval,child-approval}-{start,approve}.log。
- AGT-114 E：复现同一个80项大数组先出现在深于6层的路径、再出现在浅层 items 的共享引用时，合并遍历的 seen 集合会漏掉浅层候选，导致 nextCursor 丢失。新回归在 71523d73 的结果投影上红（16通过/1失败），c9b738f5 恢复 44573078 的 llm-content.ts 独立限深 findPrimaryArray 逻辑后17/17通过；保留原有 largest/tie/root tests，替换不再成立的超预算遍历次数断言为短结果只遍历一次的保护。不再主张删除长集合结构遍历带来的收益；保留直接使用 invocation 返回回执的优化。此为有依据的局部撤回，不新增缓存、fallback 或序列化框架。日志 e-red.log、e-green.log。
- 联合复核：负责人在修正前按 G09 原实际 12 server 文件与7 desktop 文件重跑218/218与82/82；修正后扩展 server 15文件241/241（含分页、原生回执、预算快照测试），pnpm check退出0，git diff --check通过。日志 .test-artifact/g10-review/{server,desktop,final-server,final-check}.log。桌面未改，修正后未重跑 Electron 或外部模型/Windows；此前两项隔离 Electron 证据仅属于原候选。A/C/D 建议通过，B/E 已修复并验证，F 由上述联合复核补足原范围；不宣称性能或实际产品效果全面通过。G10 六张 Issue 仍开放，未收卡、未推送、未合并、未发布。原验收分支及远端备份不变。

### 0.34 G10 旧执行与兼容机制二次清退（2026-12-11，负责人返工候选）

维护者明确要求返工旧垃圾兼容逻辑。基线 3ac7d30c，Organization policy 2026-09-16.2。本轮不把历史数据兼容等同现行运行能力，不改真实用户库，不扩建运行机制。以下覆盖 0.32 中已过时的删留结论，并补充 0.28 中旧额度处置的后续决定。

- 803ec4bb：删除 Run Store / Repository 的 addObservation 写入接口、旧执行状态更新分支及 index 注册；以 AgentRunPatch 排除历史字段。旧 observations/lastToolExecution/审批状态等仍能读取，旧测试用真实 SQLite 历史记录或明确历史读取夹具代替旧写入接口。物理删除 html-preview.ts 和旧专属测试，消息持久化不再根据旧 Observation 隐式复制公众号 HTML/追加 marker；现行文件交付沿用 G08，已存历史 marker 与报告读取入口保留。
- d9d3c539：冻结审批执行身份只接受 native，不再接受 planner；旧 memo 在 beforeTool 与 executeGatedTool 的实际边界校验处失败，旧 source 不赋予执行权。专项测试使用历史 memo 输入验证两处拒绝、无 Signal 消费和文件未改；现行真实 Pi 审批、恢复、Child 等回归仍通过。未改审批 Signal 格式、现行 identity/hash 或工具权限规则；旧不具备支持的冻结预算的 Run 仍拒绝恢复，不做迁移/自动处理。
- 23e7bd1b：删除旧 agent_budget_settings 查询、legacyUnmapped 响应及前端迁移确认文案/按钮；新设置接口只返回 strength，未配置即 medium，旧额度不换算、不读取、不删除原表数据。权限、档位数值、线程继承和冻结合同保持。测试插入旧额度 17 并验证新设置独立、旧值未改、本地/远程权限不变。
- 248d37c4：删除启动时对所有旧 AgentRun runtime_input_json 的工作目录、成果字段与 checkpoint 转换。保留必要的旧数据库结构迁移和 artifact 关系迁移（不是新工具交付机制）；隔离历史数据库经两次初始化后旧 Run JSON 字节保持原样。尚未具备当前原生合同的旧 Run 不能由转换获得执行/文件访问权。
- c329ca71：删除仅有自家 benchmark/测试消费者的 harness/context 全目录及 bench:context:read 命令；未发现外部生产导入。没有迁往其他目录或替代 Planner。保留现行普通问答真实消费者所用的 task structured-output adapter（历史命名不代表 Planner）以及历史读取类型。

验证基线 c329ca71：Server 19文件 269/269，Desktop 7文件 82/82，pnpm check 退出0；隔离 Mac Electron --agent-strength 与 --workspace-files 两项均 exit0。前者真实 UI/Backend/SQLite 验证全局 high、线程 low、重置继承、Welcome 首发和冻结 100/150/5；后者真实 Pi read、工作区树、SVG、右键、另存字节一致、切换/重载历史一致；loopback 模型 fixture、OS 保存框测试边界。日志 .test-artifact/g10-review/retire-{writers,approval,final-server,final-desktop,final-check,electron-strength,electron-files}.log。相关旧符号在生产源码中无消费者/已物理删除（历史类型、测试和说明除外）。未测真实外部模型长任务、旧活跃 Run 的实际现场恢复、Windows/打包或真实用户库升级；不宣称产品效果、迁移全面验收。G10 候选未推送、未合并、未收卡、未发布；原验收分支与远端备份不变。

## 1. 先说结论

Mira 当前的 Tool 系统不是一张固定的“四类工具清单”，也不是由 Harness 猜测任务阶段后只给 Planner 几个工具。

当前默认 Durable 路径的运行关系（AGT-098）：

```text
Registry / public surface / readiness / Agent Access
  -> Mira scoped authority envelope
  -> Pi native environment / capabilities / skills sections
  -> Pi Registry: initial tools + deferred tools
  -> Pi tool_search / modelTools (按需加载完整 schema)
  -> Pi ToolTask / 参数校验 / 精确授权 / Harness Invocation / 原生 ToolResult
```

Main 与 Child 共用原生能力投影，工具搜索不另设披露预算、不调用旧排序器；现有整体任务预算及权限边界不变。用户显式选择工具包仅作为 Main 的模型偏好。旧 Planner 的候选匹配、Schema promotion、重复披露预算与节点执行器已经退役，不是可选执行路径。Harness 仍是真实工具控制平面，不拥有智能体循环。G02 已删除宿主全局 stopped、适配层自动 terminate 和额外终态 ToolTask 扫描；真实不确定副作用仍以原生记录隔离执行并如实报告（见 0.8）。

## 2. Registry 与 Public Surface 必须分开

`server/src/harness/runtime.ts` 注册当前可执行内置能力。历史 Evidence 可以继续读取旧 summary，但不会为了旧调用保留第二套 File Mutation runtime。

**注册存在不等于当前 Pi Agent 可见。**

Universal Read 当前只存在 canonical `read / list / glob / grep` executable surface，不保留第二套兼容 Tool、隐藏 Tool 或 Evidence 解释路径。旧本地 mutation id 的处理另按各自合同治理。

动态注册还包括：

- Managed Computer Use browser tools；
- Attached Browser tools；
- 已连接且符合条件的 external MCP projected tools；
- 其他运行时按真实服务状态注册或过滤的能力。

因此，任何工具文档都必须同时回答：

1. registry 中是否存在；
2. 是否属于公共 surface；
3. 当前环境是否可用；
4. 是否进入本轮 Tool Exposure；
5. 本次 exact invocation 是否获准执行。

## 3. 当前公共 Read 面

Phase 2 canonical Universal Read 已收敛为：

```text
read
list
glob
grep
```

当前真实 Agent exposure 中：

- canonical Universal Read 只暴露 `read / list / glob / grep`；

### `read`

已知文件读取：

- 输入保持简单：`path / offset? / limit?`；
- `offset` 表示跳过多少行，返回的人类行号仍从 1 开始；
- 单次输出有限，但通过 `nextOffset` 可以继续读取，不把单次上限当成文件能力上限；
- 常见 UTF BOM / UTF-16 文本按明确编码读取；
- 二进制返回 structured unsupported；
- DOCX / XLSX / PPTX / PDF 不由 generic `read` 解析，返回 Office/WenShu Skill routing outcome；
- 图片通过同一个 `read` 返回，不新增 `read_image`；
- 图片实现以 Gemini CLI `read_file` 为单一参考基线：SVG 继续按文本读取，其他 `image/*` 文件在 20 MB 单文件上限内以 MIME + base64 的 model-facing image block 进入 Harness；
- base64 不进入 structured result、Evidence、普通 invocation 读取或日志；Harness 仅把图片作为当前模型调用所需的内容传递；
- 图片 payload 不是 durable Evidence；若 backend 重启或 retention 后 payload 已不可用，Planner 必须重新 `read` 该图片，Generate 不允许仅凭旧的“已读图片”元数据完成回答；
- Planner 与 Generate 把需要的 Tool 图片投影到 Mira 已有的 latest-user image message path，Provider 继续使用既有图片适配，不由 `read` 了解 provider wire format。

### `list`

已知目录的直接子项观察：

- 不递归；
- 目录优先、稳定排序；
- `offset / limit / nextOffset` 分页；
- 默认应用 workspace ignore 规则；
- `includeIgnored=true` 可显式查看默认忽略项，但不会扩大 workspace/symlink authority。

### `glob`

按文件路径 glob pattern 找文件：

- 例如 `**/*.tsx`、`src/**/index.*`、`**/package.json`；
- 不搜索文件正文；
- `path` 只限定搜索起点，不改变 workspace authority；
- `offset / limit / nextOffset` 分页；
- 默认 ignore 可由 `includeIgnored=true` 显式覆盖；
- 不跟随 symlink 目录越界。

### `grep`

按正文搜索并返回匹配位置：

- `pattern` 默认是正则；`literal=true` 时按字面文本；
- omitted `caseSensitive` 使用 smart-case，显式 true/false 可覆盖；
- `include` 与 glob 使用相同的相对路径模式（`*.ts` 直接文件、`**/*.ts` 递归），不覆盖默认/工作区 ignore；
- `context` 可返回有限上下文行；
- `offset / limit / nextOffset` 支持继续取后续匹配；
- `includeIgnored=true` 可显式搜索默认忽略项；
- provider 顺序是 bundled ripgrep → system ripgrep → deterministic async Node fallback；共享工作区候选集合同，rg 仅搜索确认过的文件；
- timeout / AbortSignal cancellation 适用于整个 provider/fallback deadline；
- no-match 是成功空结果，不等于 runtime/provider failure。

四个 Tool 的选择原则是：

```text
read   known file      -> contents
list   known directory -> direct children
glob   path pattern    -> matching file paths
grep   content query   -> matching content locations
```

它们追求首选意图清晰，不追求为了“绝对互斥”而削弱能力。

代码架构与调用链调查使用通用 list/glob/grep/read，按明确目标补充原始代码证据。AGT-074 已退役 CodeGraph 专属工具和运行时。

## 4. 当前公共 Edit 面

Workspace Edit 当前注册两种 model-facing facade，但单个 Agent turn 只 materialize 一种：

```text
primitive facade
├─ write
├─ edit
├─ delete
└─ move

compound facade
└─ apply_patch
```

`tools_list` / Tool Lab 可以查看两种 facade 以便验收；Main Agent 不会同时拿到两套重叠入口。
当前 model adapter 对 patch-friendly GPT/Codex family materialize `apply_patch`，其他模型保持
`write / edit / delete / move`。无论 facade 如何选择，唯一执行权都落在
`server/src/tools/file-mutation/` 的 File Mutation Runtime，不存在第二套本地写 runtime。

### `write`

- 新建文件；
- 只有显式 `overwrite=true` 才整文件覆盖；
- `content` 是完整目标内容；
- 创建父目录；
- 不承担局部 patch；
- 覆盖既有文本时保留已识别的 BOM / encoding / dominant line ending。

### `edit`

- 面向已存在文本文件；
- 一次接受多个 `edits[]`；
- exact match 优先；
- 只允许有限、可解释的 whitespace / line-ending / 常见 Unicode quote-space-dash 容差；
- 0 次或多次匹配都失败；
- 所有 edit 在 commit 前一起验证，重叠 edit 失败；
- 不做 fuzzy distance、regex 猜测、AST 或 LLM repair。

### `delete`

- 删除文件或目录；
- 非空目录需要显式 `recursive=true`；
- final symlink / junction mutation target 被拒绝；
- 不把失败伪装成成功。

### `move`

- 移动或重命名文件 / 目录；
- 默认不覆盖目标，覆盖必须显式 `overwrite=true`；
- 支持 case-only rename；
- 不采用 delete-destination-first；
- `EXDEV` 不偷偷降级为 copy+delete，而是安全失败并保留 source / destination。

两种 Edit facade 都声明 `sideEffect = local-write`、`requiresApproval = true`、`workspaceBound = true`。
Approval 只授权 frozen exact invocation；它不会扩大 workspace authority。

### `apply_patch`

- 接受 Codex-compatible `*** Begin Patch ... *** End Patch` grammar；
- 支持 Add / Update / Delete / `Move to`；
- parser 纯解析，不直接写盘；
- 整包路径先解析和预验证，再按确定顺序获取 multi-path locks；
- commit 仍复用 canonical write/edit/move/delete runtime；
- 中途失败不伪造事务回滚：明确报告 definitely committed prefix、failed hunk、unapplied remainder；
- 若失败动作是否跨过 OS commit point 无法确定，`committedDeltaExact=false` 明示不确定性；
- 每个已提交 mutation 继续产生其 File Mutation Artifact，同时 patch 产生 patch-level summary Artifact；
- Evidence 使用 `file_mutation_patch`，不会把 partial 当 completed。

primitive 结果统一进入 `file_mutation` Evidence。旧 `write_file / replace_block / delete_path / move_path / edit_file / workspace_mutation` 已退出本地可执行 registry；旧 `edit_file / workspace_mutation` Evidence shape 仅用于读取历史持久化 run。

## 5. Search 不是一个含糊入口

当前至少有两个不同的数据源合同：

### `web_search`

- 搜索当前公共互联网；
- provider 在受信任 runtime config 中选择；
- 当前支持 Tavily / SearXNG；
- 模型只提供 `queries`（1–4 条查询，去重非空字符串）与 `maxResults`；
- Runtime 对所有 query 并发 fan-out，结果按 URL 归一化去重合并；
- `maxResults` 是最终 merged 结果总上限，默认 4，限幅 1–10；
- 当前 provider 任一 query 出现真实 provider failure 时，整批 queries 按既有计划尝试下一可用 provider；
- provider 批次都失败时返回结构化错误；
- `sideEffect = network`，但 definition 当前 `requiresApproval = false`。

`apiKey`、`baseUrl` 和 provider 不是 LLM 参数。

`web_search` 是否进入当前对外 Tool Exposure 还受 **runtime readiness**
约束：未配置有效的 Tavily / SearXNG provider 时，
`server/src/harness/web-search-readiness.ts` 将其标记不可用，由
`server/src/harness/exposure-core/filters.ts` 在暴露前过滤。
所以“Registry 有工具”不等于“Mobile 远程目录可发现”。

### `web_fetch`

- 抓取并提取已知公网 `http` / `https` URL 的可读正文；
- 模型只提供 `url`；
- 仅允许公网 http/https 目标：内网 / loopback / link-local / 云元数据地址、非 http(s) 协议以及携带凭据的 URL 都会被拒绝；
- 直连走 SSRF-safe 的 guarded transport；代理（SOCKS）路径在请求前重新校验目标，并对每个 redirect hop 重新校验；
- 具备 timeout、caller cancellation 与响应体大小上限；
- transport 返回有界原始字节；提取层按 `Content-Type` / charset（含 BOM 与 HTML meta 声明）用 `iconv-lite` 解码，不假定 UTF-8；
- HTML 经 `jsdom → @mozilla/readability → turndown` 转为主正文 Markdown；`text/*`、JSON、XML 作为可靠文本输出；
- 返回 `url` / `finalUrl` / `status` / `contentType` / `byteLength` / `truncated` / `kind`，以及 `title` / `content`（`html` / `text`）或 `reason`（非成功 outcome）；
- 明确依赖 JS、登录或 anti-bot challenge 的页面优先返回结构化 `browser_required`，即使页面同时包含大段文本；
- 无上述浏览器证据且无法获得可信正文时（如静态短页面）返回结构化 `unsupported`，既不返回整页导航 / 脚本垃圾，也不误报 `browser_required`；
- 不支持的二进制内容返回结构化 `unsupported`；PDF / 文档暂不解析，返回 `unsupported`（deferred），不新建第二套文档解析器；
- transport 结构化失败可区分 `blocked` / `http` / `network` / `timeout` / `cancelled`，caller cancel 的最终语义是 `cancelled`；
- provider、proxy、parser 与安全实现细节不进入模型可见契约；
- `sideEffect = network`，definition 当前 `requiresApproval = false`。

`web_fetch` 不会因为页面依赖 JavaScript 或登录状态而自动升级为浏览器自动化；Attached / Managed Browser 仍是独立能力面。

## 6. Terminal 是完整 Host Runtime

当前唯一 Terminal 工具是：

```text
terminal
```

兼容边界：旧 `terminal_session` 仅作为 persisted approval/run 的隐藏兼容 ID 保留，不进入新的 Agent Tool Exposure；待受支持的旧 checkpoint 不再可能引用该 ID 后删除。

它支持：

- shell / process 执行；
- Node、Python、Git、包管理器与脚本；
- ephemeral / persistent session；
- PTY；
- stdout / stderr 或 merged stream；
- timeout / cancel / abort；
- attach 已有 session；
- 长任务、watcher、dev server 与 REPL；
- Windows Job Object / taskkill fallback；
- POSIX process group。

Persistent 输出当前采用有界返回 + continuation：

- 单次结果默认最多返回 8 MiB，最大可请求 64 MiB；
- 未返回的 persistent 输出不会因为本轮结果截断而丢失，而是写入受 session 生命周期管理的临时 spool；
- 返回 `continuationId / nextOutputOffset / outputBytesAvailable`，后续调用同一个 `terminal` 且只提供 continuation 参数即可继续读取，不会向 PTY 写入新命令；
- observation timeout 只结束本轮等待，collector 继续接收该 persistent command 的后续输出；命令完成后 continuation 可以读取最终剩余日志与 exit code；
- cursor 使用 UTF-8 byte offset，并由 runtime 返回稳定的 `nextOutputOffset`，避免分页切断多字节字符；
- session 被移除时，对应 spool 会一并清理。

Persistent session 控制仍然通过同一个 `terminal` Tool 完成：

- `operation: "status" + sessionId` 只观察最新 persistent work 状态，不向 PTY 写入命令；
- 状态为 `running / completed / failed / cancelled`，其中完成/失败由实际 exit code 驱动；
- `operation: "stop" + sessionId` 停止该 session 所拥有的进程树；
- stop 会等待现有 Windows Job Object / taskkill tree 或 POSIX process group cleanup 完成后，才返回 `state: "cancelled"` 与 `cleanupCompleted: true`；
- stop 不创建第二套进程 runtime，也不引入 `job_*` Tool；
- unknown / stale `sessionId` 明确失败，不静默退化成新 session。

Tool Lab 当前把 #236 的验收路径直接暴露出来：

- Terminal 注册短命令成功、短命令失败、持久任务、失效会话四个固定 acceptance case；
- approval-bound 调用在 Tool Lab 内使用现有 Approval API 显式批准/拒绝，不绕过治理；
- persistent 结果出现 session 后，可直接 Continue output、Inspect status、Stop；
- Continue 使用 runtime 返回的 continuation cursor，不会执行第二条命令；
- 状态与 session identity 会同时显示在 Terminal package / execution stream 中，便于真人验收。

它不是 generic integration container，但也不是已经退役的 command sandbox。

### Terminal 与 workspace 的真实边界

`terminal` 仍声明：

- `requiresApproval = true`；
- `workspaceBound = true`；
- `sideEffect = process`；
- `longRunning = true`。

但当前 `cwd` 合同允许：

- workspace 相对路径；
- 父级路径；
- 绝对路径；

前提是经过本次 invocation 的审批与运行时校验。Terminal 的 host-process `cwd` 不会像普通文件工具一样被强制改写成 workspace-relative。

所以不能再写成“Terminal 只能在 workspace 内执行”或“当前已具备强隔离 sandbox”。

## 7. Browser 有两套不同能力面

### Managed Computer Use Browser

由服务启动时动态注册：

```text
browser_observe
browser_act
browser_assert
```

- `browser_observe`：创建或复用托管会话，读取页面 snapshot / text / screenshot；不需要审批；
- `browser_act`：基于最新 `pageUrl + snapshotHash` 执行一次结构化动作；需要审批；
- `browser_assert`：验证 title / url / text / visible / value；不需要审批；
- Agent exposure schema 隐藏 `sessionId`，运行时按 thread 管理会话。

### Attached Browser

通过当前用户已连接的 WebBridge / 触界浏览器：

```text
browser_attached_look
browser_attached_browse
browser_attached_act
browser_attached_transfer
```

- `look`：观察当前页、tabs、文本与 refs；不需要审批；
- `browse`：导航、切换、滚动、等待等；当前不需要审批；
- `act`：点击、填充、选择、按键等；需要审批；
- `transfer`：上传显式内存文件或下载；需要审批；
- 需要可信 authenticated user context。

Managed Browser 和 Attached Browser 不能混写成同一个 session contract。

## 8. GitHub

### GitHub

当前只暴露四个领域工具：

```text
github_repository
github_issue
github_pull_request
github_actions
```

每个工具用 `operation` 表达领域内动作。definition 通常保持网络工具可调用，远程写操作由 operation 级 `requireRemoteWriteApproval(...)` 要求审批，并执行 read-back 验证。

不得重新拆成几十个 GitHub 原子工具，也不得绕过 installation repository scope。

**跨端 Schema 兼容债（2026-11-23 实测）：**
四个 GitHub 工具在 `server/src/tools/native/github-domain.schemas.ts` 的
顶层采用 `oneOf`，各分支均为 `type: "object"`，但根节点未显式声明
`type`。这种 JSON Schema 在语义上可以成立；然而
`server/src/services/remote-tool-gateway.service.ts` 原样导出
`inputSchema`，已在 Mobile 的 OpenAI-compatible Provider 第二轮请求
触发过 HTTP 400。

- **Desktop 责任**：保持领域操作与 `oneOf` 约束，补足对外参数 Schema
  的对象根兼容契约和回归证据。技术债以
  [AGT-070 / #491](https://github.com/uichat-mira/mira-desktop/issues/491)
  为单一任务合同；本页不将它描述成已修复。
- **Mobile 已采取的兼容措施**：合并的
  [mira-mobile PR #358](https://github.com/uichat-mira/mira-mobile/pull/358)
  在向 Provider 投影时，仅对所有 `oneOf` 分支显式为对象的情形
  补根 `type: "object"`，不修改原始 Host Manifest、权限或审批。
  已有 iOS 模拟器真实链路通过；不代表 Android / 公网搜索已验收，
  也不代表可直接删除 Mobile 兼容层。

## 9. External MCP

External MCP 支持：

- `streamable-http`；
- `stdio`；
- discovery；
- session；
- persisted config；
- one recovery attempt for stale sessions；
- secret redaction。

投影工具 canonical id：

```text
mcp:<serverId>:tool:<toolName>
```

进入 Agent exposure 必须同时满足：

- server enabled；
- connected；
- disclaimer accepted；
- transport 配置有效；
- 已发现工具；
- 用户显式开启 Agent Access；
- canonical projected implementation 仍在 registry。

External MCP projected tool：

- `source = external`；
- `domain = external_mcp`；
- `sideEffect = network`；
- `requiresApproval = true`；
- 不允许 provider 私有命令或旧 id 穿透。

### Remote MCP outlet

Desktop 另有面向已授权 Mobile 的受控标准 MCP Server：`POST /mcp`。它复用
`remote-tool-gateway` 的同一套核心准入投影（authored core capability
profiles：Workspace Lookup / Workspace Edit / Web / Browser / Terminal
Execution）、runtime readiness 与 Remote V1 设备/Cloud Host Grant 准入，不新建
Tool Registry 或执行链。核心标记同时投影为 `/mcp/tools` 的
`coreCapability`，供 Desktop 能力页面显示「核心」；普通注册但非核心的 Tool
（GitHub、Attached Browser、External MCP 等）不会
仅因注册或 Agent Access 进入远程目录。`editFacade: "all"` 避免 `apply_patch`
被第二套展示筛选排除；具体执行仍走既有 Policy / exact-call Approval。
可选 `mira://service/mira-desktop/capabilities` Resource 只引用同一
`tools/list` 中的真实工具；无 authored capability group 时按普通 MCP 扁平工具
降级。官方 Cloud MCP 的 workspace-bound 调用还需携带线程上下文；首次实际获准
执行才惰性创建该线程的独立工作空间，显式结束只停止所属执行并保留成果，Direct
路径保持原有执行语义。Remote V1 工具路由仍保留，尚未完成受支持消费者
cutover。完整合同见
[`remote-access/desktop-mcp-server-v1.md`](remote-access/desktop-mcp-server-v1.md)
与
[`remote-access/remote-thread-workspace-v1.md`](remote-access/remote-thread-workspace-v1.md)。

## 10. Office 与 Skill

现行 Office document / PDF / presentation / spreadsheet 由 Harness 注册并依据 managed runtime pack、readiness 与实际 Agent Access 提供。旧 Skill-private 执行 adapter 已退役。标准 Skill 的声明或内容不自动授予工具、权限或运行时可用性。

## 11. 工具披露

Main/Child 共用 `agent/durable-runtime/capability-projection.ts`：先以 registry、公有 surface、实际 readiness 和账号权限形成范围，按既有 core Profile 全体提供当前范围内核心工具，非核心扩展保持 deferred；Pi Registry 与原生 tool_search 管理后续披露。用户选择的工具包只作为 Main 的 Section 偏好，不更改披露优先级、授权或强制执行。普通 Tool Search 不执行工具、不另设披露预算。旧 embedding 排序与 Planner schema detail/replan 不再参与原生运行。 旧 Progressive Resolution、Capability View 与 Schema Promotion 实现及专属测试已移除；MCP 诊断的候选排序仍有现行消费者，保留其响应合同与行为。

## 12. Concrete Invocation 与审批

原生 `ToolTask` 通过 `durable-runtime/invocation.ts` 的实际参数校验、冻结及授权，调用现有 Harness。审批由工具自身定义与实际权限合同决定，Agent MVP 独立审批策略已退役（见 0.7）。`approval-gate.ts` 的原生 memo/signal 关联真实账号、线程、Run、native call、冻结调用 ID 与 inputHash，向 Harness 授予此次调用的 `toolId + args inputHash`。权限与 readiness 在执行前按当前事实重新核对；参数变化不能复用旧批准。不改变工作区、安全边界或外部副作用规则。capability、tool group、Skill、模型偏好都不是授权。`delegate_task` 为原生委派协议，其 Child 工具仍使用上述调用链。

## 13. Result、Artifact、Trace 与 Evidence

Harness 提供 invocation lifecycle、真实结构化结果、bounded llmContent、truncation、artifacts、trace 和错误事实。调用 completed 与工具 isError 分离；原生 ToolResult、Activity 与 Child 交接如实表达结果，不以旧失败分类器决定整个任务结束。结构化错误 code、retryable、suggestedAction 是工具回执而非宿主决定。图片由 `native-images.ts` 使用 Pi Durable 1.8.0 原生 `fitImage` 按模型输入约束适配；已有工具回执保留明确的图片错误与转换说明，历史证据不代替实际图片。附件的真实存储路径随当轮图片输入披露；Read 仅在已有精确调用审批后允许明确的工作区外绝对路径。 模型直接获得工具内容，常态投影统计与 Evidence 引用不再进入模型文本；Terminal 自有输出表达与完整结构化执行回执分离，实际错误和截断标记保留（见 0.11）。现行保护和未确认副作用核对见 `AGENT_CURRENT_TRUTH.md`。产物最终交付需真实产品验收，不用登记 helper 单测替代。

本轮依赖卫生：Server 已移除没有现行消费者的 OpenTelemetry SDK/exporter/resources/api 直接声明、Orama/tokenizers、drizzle-kit 与 markdown-table；保留依赖图中仍有实际消费者的间接依赖、Drizzle ORM、Atlas 实验及 Desktop 自身依赖。未接入任何产品入口的 `MCP_HARNESS_SANDBOX_POC` Node permission 参数生成器及其专属测试已退役；实际 SandboxExecutor、Terminal、直接 Sandbox bench 均保留。Server 的旧 Node test runner 入口与专用配置退役，现行 Vitest 测试不删除。

## 14. 当前明确没有

当前不能这样描述 Tool 系统：

- Planner 公共 Read 面仍是六个 `read_*` primitive；
- 公共 Edit 只有一个 `edit_file` wrapper；
- 删除、移动仍未实现；
- Harness 会按任务语义隐藏“看起来用不到”的公开工具；
- Tool Group 可以直接改变 invocation；
- 所有 network 调用都静态要求审批；
- Terminal 被严格限制在 workspace 内；
- 当前已经有强隔离 sandbox；
- External MCP 安装后自动获得 Agent Access；
- `delegate_task` 是 Harness Tool；
- Skill-private Runtime 是第二个 Harness。

## 15. 文档引用顺序

Tool 相关说明按以下优先级判断：

1. 当前代码与可重复测试；
2. 本页；
3. `harness/README.md`；
4. `harness/agentgraph-harness-protocol.md`；
5. `tooling-runtime/tools-protocol.md`；
6. 当前能力细节或 runbook；
7. `project-control` 任务、评审和测试证据；
8. design、plan、ledger 与历史归档。

发现文档和代码不一致时，必须同时写明：

- settled contract；
- 当前实现；
- 影响；
- 是否已经修复与验证。
