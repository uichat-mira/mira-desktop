# Context Budget Runtime

Status: Current
Owner: runtime
Last verified: 2026-12-30
Layer: raw-source
Module: Develoments
Feature: ContextBudget
Doc Type: design

## 正式聊天、试聊和原生运行

2026-12-30 核对 [#835](https://github.com/uichat-mira/mira-desktop/issues/835)、[#836](https://github.com/uichat-mira/mira-desktop/issues/836)、[#837](https://github.com/uichat-mira/mira-desktop/issues/837)。设置入口、取值和清空方式见[上下文分配设置](context-preferences.md)，模型元数据和协议见[模型配置](language-model-settings-api.md)。

### 一次请求如何决定取舍

1. 账号与会话设置在准入时合并。回答上限取模型能力、用户上限及适用的角色参数中的最小有效值。只用实际解析的模型配置。未声明的参数不靠模型名猜测。
2. `language-models/input-room.ts` 用当前安装版 Pi 的 `clampMaxTokensToContext` 反求可保留回答目标的最大输入。数值探针仅在本地计算，不会进入模型或原生历史。均衡模式以 Pi 的最低回答目标为起点，受实际回答上限约束。Claude 显式思考需要额外空间。优先长回答时，目标至少为该模型空输入可用输出的一半，向下取整。预留包含原生安全余量，不能再扣一份。即使空请求也无法满足时，装配阶段按名义容量规划，实际出站仍必须通过协议校验。
3. `agent/configured-context-window.ts` 先计入必需问题、当前图片、已展开的显式技能和必要人格，再按竞争权重分配完整历史轮次、人格补充、记忆与摘要、背景资料。无需求项不预占。相同优先级下保留能装入的最近一轮。用户上限不能借出后再突破。历史取连续尾部，不拼接残缺的问答。已接受的试聊历史整段保留并计入历史上限。重答从被替换轮之前的分支开始。
4. 宿主使用 Mira 和 Pi 两种估算的较大值。先用必要人格计算比例分母，再从可分配空间支付人格补充。试聊已接受的历史也从该空间中扣除一次。角色个人上限和分区上限都约束完整人格段。记忆候选的检索条件、数量和受众限制沿用原契约。已有运行只保存投影位置、额度与必要的恢复信息，发送前按实时权限重选私有材料。
5. `agent/durable-runtime/context-reserve.ts` 设置原生阻塞点、近期保留和后台提前量。近期参考最近一组完整问答，后台参考本轮新增量，留不下合法间距时关闭后台提前。子任务使用自身会话和模型。关闭自动压缩、手动压缩、切点选择、总结、重试及溢出恢复均由 Pi Durable 执行。
6. 每次出站都在私有回执和技能展开后计量。对 Pi 的历史用量估算与当前全部消息重算结果取较大值，协议工具声明只补尚未计入的部分。已有调用结果、图片及同批待交付结果依次占用空间。下一次请求重新核算，压缩后不沿用旧总数。协议字段受原生上限约束，不能通过旧的短回执低估、额外工具声明或显式思考绕过。无法安全发出时在传输前停止，保留可核对的差额。

### 数据与恢复

- `run_outcome.contextReceipt` 是可选的数值和枚举白名单。正式私聊经事件流送到 UChat，并随助手消息保留。旧消息不补造数据，计划任务、频道以及已撤销人格的终态不附该回执。试聊只在当前隔离响应中返回。没有提示词、私有事实、文件路径、工具参数、凭据或正文。
- 组装时的各区用量和最近一次实际请求的整体估算属于不同阶段，不能相加。模型报告用量、指定上限、最终下发上限与未知值各自显示。未下发上限不代表零输出。没有模型窗口时仅按本地兼容值装配，百分比设置须由用户清除或填入真实窗口。
- [工具投影](../tooling-runtime/tools-protocol.md)保留现有文件安全与权限边界。读取分页同时受模型余量、Harness 和 Pi 传输约束。子任务保留原始 Entry 身份，放不下完整内容时标记未完整交付。没有分页协议的外部动作不可通过重复执行来取回遗漏内容。[计划任务](desktop-schedules.md)只按成功交付的连续范围推进监控基线。
- 调整设置可恢复自动或清除会话层。若需要回退运行时代码，先处理未结任务，按同一批次回退界面、公共契约和服务端，保留原生存储、已有权限校验及 P0 的输出保护。无须删除聊天、角色、配置表或 Pi Entry。

### 复验

用隔离临时库和本机受控端点运行下列回归。检查实际请求、拒发次数和原生回执。测试不使用真实账号对话或计费模型。

```sh
pnpm --dir server exec vitest run src/services/context-budget/ src/language-models/ src/agent/durable-runtime/ src/routes/role/ src/routes/proxy-provider/ src/routes/agent-context-settings.test.ts src/schedules/ src/tools/native/read.tool.test.ts src/atlas/model-page.test.ts
pnpm --dir desktop exec vitest run src/features/context/ src/features/Settings/pages/Personas/ src/shared/uchat/ui/ src/features/chat/components/UChatThread.test.tsx
pnpm check
```

## 辅助请求

标题、手动摘要、任务聊天、能力选择和记忆使用当前账号绑定的辅助模型。手动探测只使用指定的供应商和模型。两者都从该模型解析能力，复用 Pi 的计量、输出收紧与最终协议校验。缺失窗口时仅在本地估算，保留任务明确的输出意图。没有新增自动探测或重试。

- `language-models/auxiliary-budget.ts` 集中维护任务默认值。内部调用可用 `maxTokens` 覆盖默认值，仍受模型上限和剩余空间约束。可选的 `onDecision` 只报告任务、默认值、覆盖值、模型上限、估算、协议值及省略单元数，不持久化。
- 标题保留首题的连续完整句段，手动摘要在原有最近 24 条的范围内排除失效证据，按完整消息保留最近的连续片段。首个必要单元放不下时，标题沿用原来的本地命名，手动摘要保留原结果。
- 任务与结构化请求不切割 JSON 或候选列表。响应结构用 Pi 估算可用空间，实际内容仍由各入口解码校验。旧版记忆整理保留每侧 6,000 字符的来源边界，超出时整轮不提案。现行版本化记忆不进入该整理器。

## 旧策略退役

[#838](https://github.com/uichat-mira/mira-desktop/issues/838) 清退了旧的 `contextBudgetService.pack` 及其四套分区策略。清退前，生产调用和包导出均未使用该打包器。旧执行记录的 `ContextBudgetAudit` 类型保留，历史策略名只描述已记录的数据。历史接口可在提交 `d479acdf` 的本文档中查阅。

现行上下文分配使用 `services/context-budget/allocation.ts`，文本与消息估算仍供会话裁剪等模块使用。模型物理位置限制、向量处理与发送前的权限检查独立生效。
