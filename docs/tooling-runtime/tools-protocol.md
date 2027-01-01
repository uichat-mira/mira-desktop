---
status: current
owner: runtime
last_verified: 2026-07-30
layer: raw-source
module: Tool
feature: ToolsProtocol
Doc Type: current-contract
canonical: true
related:
  - ../TOOL_CURRENT_TRUTH.md
  - README.md
  - ../harness/README.md
  - ../harness/agentgraph-harness-protocol.md
---

# 工具协议（Tools Protocol）

> 本页定义当前 Tool definition、public exposure、concrete invocation、approval、event、artifact 与 external MCP projection 协议。具体工具清单和当前实现偏差见 [[TOOL_CURRENT_TRUTH]]。

## 1. 分层模型

```text
Capability Implementation
  -> Registry
  -> Public Surface Classification
  -> Availability Gate
  -> Tool Exposure
  -> Frozen Invocation
  -> Policy / Approval
  -> Execution
  -> Result / Artifact / Trace
  -> Evidence
```

这些层不能互相替代。

### Capability Implementation

至少包含：

- stable id；
- title / description；
- domain / source；
- input schema；
- optional output schema；
- tags；
- capability metadata；
- execute handler。

### Registry

Registry 保存 definition 与 implementation。

Registry 中存在不代表：

- 是公共 Planner tool；
- 当前连接可用；
- 本轮进入 exposure；
- 本次 invocation 已获批准。

### Public Surface

当前会隐藏内部 / 兼容 Read primitive：

```text
read_open
read_list
read_locate
read_extract
read_slice
```

旧本地 mutation id 已退出 registry，不再依赖 exposure filter 做隐藏兼容。

### Availability Gate

只使用事实条件，例如：

- authenticated user 是否存在；
- External MCP 是否 connected / discovered / Agent Access enabled；
- managed runtime 是否可解析；
- tool implementation 是否仍在 registry。

Availability 不根据“模型看起来用不用得到”做语义删减。

## 2. Tool Exposure

`state.toolExposure` 是 Main Planner 本轮可见 concrete tools 的真相源。

它包含：

- exposed tool ids；
- title / description；
- input schema；
- domain / source；
- tags；
- side effect / approval / workspace metadata。

### 小工具集

```text
publicToolCount <= 20
  -> expose all
  -> do not run ranking
```

调用方传入的 `topK / maxTools / minScore` 不得缩小工具面。

### 大工具集

```text
publicToolCount > 20
  -> capability profile
  -> embedding recall
  -> rerank
  -> toolId dedupe
  -> expose top 20
```

- 没有 `minScore` 额外淘汰；
- embedding / rerank 不可用时按 registry 顺序确定性返回前 20；
- ranking 只是上下文预算，不是授权、Policy 或 task phase 决策。

### Tool Group Preference

用户选择工具包时：

- 只给 ranking query 增加偏好；
- 记录 available / unavailable；
- 写入 trace；
- 不直接修改 exposure；
- 不产生 invocation。

## 3. Definition 与 Exposure Schema

同一工具可以提供：

- 完整 workbench schema；
- `agent_intent` 专用 schema。

例如 Managed Browser 在 Agent exposure 中隐藏 `sessionId`，由 runtime 按 thread 创建或复用会话。

Exposure schema 必须：

- 保留 concrete action 所需参数；
- 移除模型不应生成的 provider config / secret / internal session state；
- 不通过自然语言猜测补造缺失参数。

## 4. 命名协议

### Internal Tool

使用短、稳定、领域无歧义的 id，例如：

```text
read
grep
write
edit
move
delete
web_search
terminal
browser_observe
```

当前 Universal Read 的公开 known-target reader 是 `read`。

Canonical Universal Read 的模型选择语义保持简单：

```text
read   known file      -> contents
list   known directory -> direct children
glob   path pattern    -> matching file paths
grep   content query   -> matching content locations
```

Canonical Tool 的 `offset / limit / nextOffset` 是单次上下文预算与 continuation，不是最终能力上限。默认 ignore 规则允许通过显式 `includeIgnored` 覆盖，但 workspace/symlink authority 不因此放宽。

模型用 `read` 读普通文本、Skill 资源或已授权的定时来源时，先按请求的行数取窗口，再用宿主提供的剩余空间、Harness JSON 投影、Pi 输出字节与行数限制校验整页。范围、转义字符和续读坐标都占空间。能放完整行时优先返回整行。一行过长时按 UTF-16 列分开，保留完整码点。下一页以原 `path` 加 `cursor: nextCursor` 读取，不再传 `offset`。只有落在行边界时才提供兼容的 `nextOffset`。来源变更或单页连必要字段都放不下时显式报错。游标只记录位置与版本，每次仍须通过原文件、资源或任务的访问检查。

内置知屿搜索保留放得下的完整命中，剩余命中以 `continuations` 提供含来源、版本与分块的 `atlas_read` 参数。原文页按实际交付的 `range` 引用，用绝对 `start_offset` 和同一版本续读。若连引用都放不下则明确失败。既有图像数量、字节与格式限制继续生效，Pi 适配后的整组图片、说明和回执合计放不下时，不发送任何像素并明确告知模型，避免重做已执行的操作。

通用外部 MCP 未约定续读协议时，若成功结果经 Harness 裁剪或超过单页预算，原生模型只收到 `status: completed` 和 `truncated: true` 的完整回执。已完成动作不重放，不伪造游标。可分页的只读查询沿用连接器原生参数。

历史 `read_open` 仅作为迁移期兼容入口保留，不进入新的 Agent exposure；待已验证的 persisted/runtime consumer 迁移完成后删除。

### External MCP Projected Tool

canonical id：

```text
mcp:<serverId>:tool:<toolName>
```

投影 definition：

- `source = external`；
- `domain = external_mcp`；
- `sideEffect = network`；
- `requiresApproval = true`；
- 保留远端 input / output schema；
- 不允许旧 `external:*` id 或 provider 私有命令穿透。

## 5. Concrete Invocation

普通 Main Agent tool call 必须由 Planner 从 exposure 中选择。

### Normalize

Normalize：

1. 校验 `toolId` 属于本轮 exposure；
2. 要求 args 是 plain object；
3. 对普通 workspace-bound file args 做机械归一化；
4. 使用 definition schema 校验；
5. 冻结 `pendingToolCall`；
6. 计算完整 args 的 SHA-256 `inputHash`；
7. 保存 `toolCallId`。

Normalize 不：

- 根据 selectedToolId 换工具；
- 根据描述重写 operation；
- 猜缺失路径或参数；
- 把 capability profile 变成 invocation。

### Policy

Policy 只评估 frozen call 与 frozen definition：

- tool id；
- input hash；
- capability metadata；
- workspace boundary；
- approved invocation；
- operation-specific requirement。

### Tool

ToolNode 只执行：

- origin 是 Planner 或受控 runtime binding；
- Policy 为 allow；
- Policy toolId / inputHash 与 frozen call 一致；
- schema 再次验证成功；
- environment 与 user / thread / workspace 上下文真实存在。

## 6. Workspace 与 Path

### 普通文件工具

Read / Edit file args 走严格 workspace path normalization：

- workspace root 内解析；
- 阻断非法绝对路径、URI 与逃逸；
- 需要时检查 symlink / target boundary；
- workspace 外目标按 definition 与 approval policy 处理。

### Terminal

`terminal.cwd` 是 host-process cwd：

- 相对 workspace 路径可用；
- 父级与绝对路径可在审批后使用；
- normalization 不应偷偷改写用户审批过的 cwd；
- Terminal 仍然需要 approval、process ownership 和 cleanup。

不得把 Terminal 的边界套回普通 file tool，也不得反过来放松文件工具。

## 7. Approval 协议

### Metadata Approval

Definition 可声明：

- `requiresApproval`；
- side effect；
- workspace boundary arg keys；
- network / process / long-running metadata。

当前静态审批例子：

- public Edit；
- `terminal`；
- `browser_act`；
- External MCP projected tools。

### Dynamic Approval

具体 operation 仍可提出额外要求：

- GitHub remote write；
- 未来其他 operation-specific side effect。

所以 `requiresApproval=false` 不代表所有 operation 永远免审。

### Exact Invocation

settled 目标：

```text
toolId + toolCallId + inputHash
```

当前 core matcher 实际使用：

```text
toolId + inputHash
```

pending request 和 frozen call 保留 `toolCallId`，批准在执行尝试后 one-shot 消费，但 `toolCallId` 尚未进入 grant match。该差异属于已知实现漂移，不在本轮文档更新中修改。

## 8. Invocation Event

统一事件包括：

```text
invocation:start
invocation:progress
invocation:artifact
invocation:result
invocation:error
invocation:finish
invocation:approval_required
```

Tool-specific stdout、stderr、search progress、browser artifact 等必须放进统一 invocation 观察链，而不是形成第二套执行状态机。

## 9. Result、LLM Projection 与 Artifact

Completed invocation 可以产生：

- structured result；
- bounded `llmContent`；
- text / image model-facing content blocks；
- included / original chars；
- truncated metadata；
- artifact；
- trace spans。

Canonical image read 使用中性的 image content block（MIME + base64）。图片 payload 不进入 structured result 或 Evidence；Agent 在模型调用边界把它投影到现有 message image part，Provider-specific 图片格式仍由既有 Provider adapter 负责。

Failed invocation 不生成成功的 LLM projection。

Artifact 可包括：

- text / code；
- search-results；
- table；
- terminal-log；
- image / screenshot；
- JSON；
- domain-specific result。

Artifact 不能包含 secret、token、未经裁剪的敏感配置或不必要的私人正文。

## 10. Evidence Handoff

Harness 不直接决定用户任务完成。

```text
Invocation result
  -> ToolNode pending execution / retrieval
  -> Evidence node
  -> Planner acceptance
  -> Generate
```

- 普通 tools 形成 tool execution Evidence；
- Child tool result 仍必须通过其受治理 Evidence 路径；
- Generate 不重新调用 Tool。

## 11. Failure Contract

Tool failure 至少区分：

### Terminal / policy class

- approval mismatch；
- policy denied；
- schema invalid；
- workspace escape；
- cancelled。

这些不能被当作普通可重试 runtime error。

### Recoverable runtime class

- tool runtime failed；
- command exit nonzero；
- timeout；
- unknown runtime failure。

它们进入失败事实与 recovery budget，由 Agent 合同决定下一步。

Tool 协议不擅自修改 Agent 的 settled recovery-exhausted C contract。

## 12. 特殊能力边界

### `delegate_task`

属于 Agent Runtime 委派协议：

- 不来自 Harness ranking；
- 不走普通 Main Normalize / Policy / ToolNode；
- Child concrete tools 仍走受治理执行；
- V1 不允许 Child 递归委派。

### Skill-private Runtime

- 不进入普通 Main Tool Exposure；
- 不参与全局 ranking；
- execution profile 只声明需求；
- readiness / approval / workspace / audit 必须真实成立。

## 13. 当前代码锚点

- `server/src/harness/runtime.ts`
- `server/src/harness/registry.ts`
- `server/src/harness/exposure-core/filters.ts`
- `server/src/harness/candidates-core/resolver.ts`
- `server/src/harness/profiles/resolver.ts`
- `server/src/harness/invocations.ts`
- `server/src/tools/core/invocations.ts`
- `server/src/tools/core/permissions.ts`
- `server/src/tools/workspace-path-args.ts`
- `server/src/agent/nodes/prepare-context.ts`
- `server/src/agent/nodes/tool-call-normalize.ts`
- `server/src/agent/nodes/policy-node.ts`
- `server/src/agent/nodes/tool-node.ts`

具体工具 definition 以 `server/src/tools/native/**` 与 managed runtime 目录为准。
