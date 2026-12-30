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

## 早期通用打包器设计

下文记录通用打包器的历史接口，便于核对尚未迁移的辅助任务。正式聊天和试聊采用上面的运行契约。

这页定义模型调用前的 token 审计与动态上下文控制协议。

它主要回答：

- 为什么 context budget 要独立成 runtime 模块
- 协议输入输出长什么样
- token 估算、预算策略、上下文 packing 怎么分工
- 各类节点以后怎么接入同一个 packer

相关文档：

- `../provider/README.md`
- `model-config-api.md`
- `rag-node-development.md`
- `../uchat.md`

## 背景

Context 爆炸不是单个模型参数问题，而是请求组装问题。

进入 LLM 前可能同时叠加：

- 角色设定
- 线程摘要
- 长期记忆
- agent 环境说明
- web_search 预取结果
- 系统提示词
- payload 载荷
- 完整历史消息
- 当前用户问题

这些上下文来源如果没有统一预算和统一审计，最后就会在 provider 调用前一起爆开。

## 当前实现

模块已经落地在：

```text
server/src/services/context-budget/
  index.ts
  types.ts
  token-estimator.ts
  policies.ts
  packer.ts
  audit.ts
  context-budget.service.test.ts
```

当前协议输入输出如下：

```ts
ContextBudgetPackInput.sections = {
  prefaceMessages?: NormalizedChatMessage[];
  instructionMessages?: NormalizedChatMessage[];
  payloads?: ContextBudgetPayload[];
  historyMessages?: NormalizedChatMessage[];
  latestUserMessage: NormalizedChatMessage;
}

ContextBudgetPackResult = {
  messages: NormalizedChatMessage[];
  payloads: PackedContextPayload[];
  audit: ContextBudgetAudit;
}
```

### 现在的约束

- `latestUserMessage` 必保。
- `prefaceMessages`、`instructionMessages`、`payloads`、`historyMessages` 按预算分别裁剪。
- `payloads` 是通用载荷，不再绑定 RAG 语义。
- `audit` 会记录每个 section 的 before / after token。
- 第一版使用启发式 token 估算，不引入额外 tokenizer 依赖。

## 设计结论

Context budget 应独立为 runtime/core 模块，而不是散落在：

- chat route
- RAG node
- provider adapter
- role resolver
- web_search resolver

原因：

1. 上下文预算是所有模型调用入口的共同前置能力。
2. 不同来源需要按统一优先级裁剪，否则局部补丁会互相打架。
3. 审计报告需要进入 execution trace，方便定位是哪一类上下文撑爆。
4. 后续 tokenizer、模型 context window、provider 差异都应集中演进。

## 协议说明

### `types.ts`

```ts
export type ContextBudgetPolicyName = "plain-chat" | "rag-chat" | "task-chat";

export interface ContextBudgetPayload<TMeta = unknown> {
  id: string;
  messages: NormalizedChatMessage[];
  metadata?: TMeta;
  maxTokens?: number;
  required?: boolean;
}

export interface ContextBudgetPackInput {
  policy: ContextBudgetPolicyName;
  roleType: "llm" | "task" | "evaluation";
  providerCode?: string;
  model?: string;
  params?: Record<string, unknown>;
  sections: {
    prefaceMessages?: NormalizedChatMessage[];
    instructionMessages?: NormalizedChatMessage[];
    payloads?: ContextBudgetPayload[];
    historyMessages?: NormalizedChatMessage[];
    latestUserMessage: NormalizedChatMessage;
  };
}
```

### `token-estimator.ts`

提供统一 token 估算接口：

```ts
estimateTextTokens(text: string): number
estimateMessageTokens(message: NormalizedChatMessage): number
estimateMessagesTokens(messages: NormalizedChatMessage[]): number
```

第一版使用保守启发式估算：

- CJK 字符约 `1 char ~= 1 token`
- 英文、数字、常见符号约 `4 chars ~= 1 token`
- 混合文本按偏保守结果计
- 每条 message 增加固定 overhead

### `policies.ts`

根据场景返回预算配置：

```ts
export interface ContextBudgetPolicy {
  name: ContextBudgetPolicyName;
  modelContextTokens: number;
  reservedOutputTokens: number;
  prefaceMaxTokens: number;
  instructionMaxTokens: number;
  payloadMaxTokens: number;
  historyMaxTokens: number;
}
```

第一版默认策略：

- `plain-chat` 的兼容策略从模型能力求可用输入，前置、指令和历史不再有各自的固定分区。生产聊天按上面的完整单元规则分配。
- `rag-chat`
  - `reservedOutputTokens`: 1024
  - `prefaceMaxTokens`: 1200
  - `instructionMaxTokens`: 1200
  - `payloadMaxTokens`: 5000
  - `historyMaxTokens`: 2500
- `task-chat`
  - `reservedOutputTokens`: 512
  - `prefaceMaxTokens`: 800
  - `instructionMaxTokens`: 800
  - `payloadMaxTokens`: 0
  - `historyMaxTokens`: 1200

`modelContextTokens` 第一版先使用本地配置表 fallback。

### `packer.ts`

负责把多个上下文来源裁剪并组装成最终 provider messages。

保留优先级：

1. 当前用户消息必须保留。
2. 核心 instruction 必须保留。
3. preface 按 section budget 保留。
4. payloads 按输入顺序保留。
5. history 优先保留最近轮次。

裁剪规则：

- history 从最新消息向前累计，超出预算即停止。
- payloads 先限制总 token，再对单个 payload 消息做截断。
- preface / instruction 各自按 section budget 裁剪。

### `audit.ts`

输出审计报告：

```ts
export interface ContextBudgetAudit {
  policy: ContextBudgetPolicyName;
  model: string;
  providerCode: string;
  modelContextTokens: number;
  reservedOutputTokens: number;
  maxInputTokens: number;
  totalEstimatedTokensBefore: number;
  totalEstimatedTokensAfter: number;
  sections: Array<{
    name: string;
    beforeTokens: number;
    afterTokens: number;
    action: "kept" | "trimmed" | "dropped";
    reason?: string;
  }>;
  warnings: string[];
}
```

审计报告应进入 execution trace 或节点观测，帮助定位：

- 是 history 撑爆
- 是 payload 撑爆
- 是角色设定撑爆
- 是模型 context window 太小

## 对外 API

```ts
export const contextBudgetService = {
  pack(input: ContextBudgetPackInput): ContextBudgetPackResult;
};
```

调用示例：

```ts
const packed = contextBudgetService.pack({
  policy: "rag-chat",
  roleType: "llm",
  sections: {
    prefaceMessages: requestContextMessages,
    instructionMessages: [{ role: "system", content: ragSystemPrompt }],
    payloads: chunks.map((chunk, index) => ({
      id: `chunk-${index + 1}`,
      required: true,
      messages: [{ role: "system", content: chunk.content }],
    })),
    historyMessages: conversationHistory,
    latestUserMessage: { role: "user", content: query },
  },
});

return providerProxyService.streamChatText("default", packed.messages);
```

## 接入点

### RAG generate

当前位置：

- `server/src/services/rag-nodes/generate.service.ts`

当前 generate 已经改成先 pack，再调 provider。

### 普通 default chat

当前位置：

- `server/src/routes/proxy-provider/chat.routes.ts`
- `server/src/services/provider-proxy.service/index.ts`

普通聊天后续也应在 route 层先 pack，再进入 provider。

### Task chat

当前位置：

- `providerProxyService.streamTaskChatText`
- 标题生成、rewrite、工具摘要等调用

Task chat 应使用 `task-chat` policy，默认保守预算，避免后台任务为了小输出携带过长上下文。

## 第一版依赖策略

第一版不新增依赖。

理由：

1. 当前最大缺口是没有预算闸门，不是 token 估算不够精确。
2. 启发式估算已经足以阻止极端 context 爆炸。
3. 先把模块接口稳定下来，后续再替换 tokenizer 实现。

如后续需要更精确的 tokenizer，优先考虑：

```bash
pnpm --filter @ui-chat-mira/server add gpt-tokenizer
```

不建议第一版把 LangChain 作为预算核心。LangChain 更适合 text splitter / document transform，而 context budget 需要覆盖 provider messages、system context、history、payload、web_search 等多类输入，应该由项目自己的 runtime contract 主导。

## Embedding / Rerank

DSK-109（#792）仅恢复按需加载的内置 BGE-small-zh-v1.5，用于向量检索。其余内置模型仍按 DSK-023 退役。

## 测试要求

当前已覆盖：

- 长历史只保留最近消息。
- 当前用户消息永不丢弃。
- 核心 instruction / preface 按 section 预算裁剪。
- payload 超预算时会被截断。
- unknown model 使用 8192 fallback context window。
- audit before / after token 数可读且稳定。
- pack 后总 token 不超过 `modelContextTokens - reservedOutputTokens`，除非必保内容本身已经超限。

## Implementation Checklist

### Phase 0：确认范围

- [x] 确认第一期目标是 runtime 侧 context budget，不改 provider 协议。
- [x] 确认第一期不新增 tokenizer 依赖。
- [x] 确认第一期不改模型设置 UI。
- [x] 确认第一期不做自动历史总结。
- [x] 确认第一期 audit 先写入现有 execution node，不新增前端 trace 组件。

### Phase 1：最小可用版

状态：已完成。

- [x] 新建 `server/src/services/context-budget/`。
- [x] 新建 `types.ts`。
- [x] 新建 `token-estimator.ts`。
- [x] 新建 `policies.ts`。
- [x] 新建 `packer.ts`。
- [x] 新建 `audit.ts`。
- [x] 暴露 `contextBudgetService.pack`。
- [x] 接入 `server/src/services/rag-nodes/generate.service.ts`。
- [x] RAG generate 使用 `packed.messages` 调 provider。
- [x] RAG generate observation 写入 `packed.audit`。
- [x] 单测覆盖长 history 裁剪。
- [x] 单测覆盖 payload 总预算裁剪。
- [x] 单测覆盖 latest user message 永不丢。
- [x] 单测覆盖 instruction / preface section 裁剪。
- [x] 跑 `pnpm --filter @ui-chat-mira/server test`。
- [x] 跑 `pnpm --filter @ui-chat-mira/server typecheck`。

完成条件：

- [x] RAG 请求进入 LLM 前有统一 audit。
- [x] RAG 输入估算 token 不超过 `modelContextTokens - reservedOutputTokens`，除非必保内容本身已经超限。
- [x] execution trace 能看出 history / payload / preface / instruction 的 before / after token。
