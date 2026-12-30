---
status: current
owner: language-models
last_verified: 2026-12-30
layer: raw-source
module: LanguageModels
feature: ContextPreferences
doc_type: current-contract
canonical: true
related:
  - language-model-settings-api.md
  - persona-expression.md
---

# 上下文分配设置

## 如何设置和恢复

- 在「设置 → 智能体 → 运行设置 → 上下文分配 → 调整分配」设置本机当前账号的默认值。「恢复自动」清空这一层。
- 在普通会话输入框的「＋ → 上下文分配」查看继承值，单独调整该会话。「恢复账号设置」只清空该会话的覆盖项。
- 两个入口共用一个编辑器。修改和恢复都要点击「保存」才生效。下一次请求读取新设置，已开始的任务保留原设置。切换账号或会话后丢弃旧读取结果。
- 打开时显示当前会话模型或账号主模型的窗口、最大输出和各自来源。模型配置变动后需要重新读取。读取失败可重试，保存失败会保留草稿，重新读取会丢弃草稿。

这里展示配置上限。要核对某一轮实际发送的材料、缩减原因、最终协议上限和用量，应查看该轮的上下文详情。未配置的上限、协议省略的参数和实际消耗为零分别有不同含义。设置接口不调用模型。

## 取值与继承

所有字段都可省略。账号未设置时自动分配，会话未设置时逐项继承。会话可覆盖优先级和回答偏好。上限同时受两层以及适用的模型能力、角色或任务参数、人格个人上限约束，各项独立取最小值。恢复某一层保留其他层的约束。隔离试聊只读取账号层分配偏好，不借用正式会话的覆盖项。

| 字段 | 取值与含义 |
| --- | --- |
| `preferAnswer` | `true` 优先长回答，`false` 均衡。它影响回答预留，不能放大硬上限。 |
| `replyMaxTokens` | 回答上限，单位为 tokens。 |
| `history`、`persona`、`memory`、`background` | 对话历史、人格、记忆与摘要、背景与资料。每项可以设优先级、上限，或同时设置两者。 |
| `tools` | 只支持上限，按单次模型请求中所有工具返回的合计量计算。有压缩时以该次实际展开的内容为准。 |
| `priority` | `low`、`normal`、`high` 分别对应 0.5、1、2 的相对权重。在空间不足时参与分配，未用空间可由其他项使用。 |
| `maxTokens`、`percent` | 同一层同一项最多填写一种上限。token 数必须是正安全整数，比例为 1 到 100 的整数。 |

比例分母是扣除回答预留和必要输入后的可分配空间。每项分别向下取整，合计无需等于 100%。例如本轮可分配 377 tokens，账号对历史设置 20%，会话设置 80 tokens，生效上限为 75 tokens。空间很小时，计算结果可以是零。

模型窗口未知时，无法新增或保留本层比例后保存。换模型不会删除旧值。若任何生效层仍有比例，实际分配请求会要求先填写模型窗口或移除比例。会话内改成 token 数不能绕过账号层的比例。用户仍可清空本层或改用绝对上限。

## 本机 API

路径不含开发态的 `/api` 前缀。沿用本机登录鉴权和统一响应封装。账号取自登录会话。会话入口要求该账号拥有可写的普通桌面会话，临时会话、只读知识库会话和频道共享会话不适用。

| 路径 | GET | PUT |
| --- | --- | --- |
| `/agent-context-settings` | 返回账号配置，`thread` 为空对象。 | 替换账号层。 |
| `/agent-context-settings/:threadId` | 返回账号和指定会话两层配置。 | 仅替换该会话层。 |

成功时两种方法的 `data` 均为 `ContextSettings`。除 `account` 与 `thread` 外还包含以下只读信息。

- `model` 含 `scope`（`account` 或 `thread`）、接入商显示名 `provider`、模型显示名 `name`、可选的 `contextWindow` 和 `maxTokens`，以及二者对应的 `sources`。来源沿用[模型能力契约](language-model-settings-api.md)。模型未配置或不可用时返回 `null`。结果不含地址、密钥、提示词或会话内容。
- `personaMaxTokens` 为独立的人格个人上限，无设置时返回 `null`。会话已有角色回答上限时另有 `roleMaxTokens`。

PUT 请求只含 `expected` 和 `settings`。前者是上一次读取的目标层完整原值，后者是这一层的完整新值。下例针对原先未覆盖的会话设置历史偏好、工具比例和回答上限。

```json
{
  "expected": {},
  "settings": {
    "history": { "priority": "high", "maxTokens": 12000 },
    "tools": { "percent": 15 },
    "replyMaxTokens": 2400
  }
}
```

下一次写入把成功响应中的目标层作为 `expected`。传入 `"settings": {}` 清空这一层，遗漏的字段恢复继承。单个分区的空对象、未知字段、字符串数字和无效组合都会拒绝。

- 400 表示输入无效或新配置的比例缺少模型窗口。
- 401 表示未登录，403 表示远程设备或云端调用者无权使用此接口，404 表示找不到可访问的会话。
- 409 `CONTEXT_SETTINGS_CHANGED` 表示目标层已经变化，需重新读取再修改。同一事务先校验目标层旧值，再替换该层，避免覆盖其他窗口的修改。

## 实现与回归

共享声明与合并逻辑位于 `packages/core/src/context-preferences.ts`。服务端路由位于 `server/src/routes/agent-context-settings.ts`。仓储 `server/src/db/repositories/context-preferences.ts` 按账号及可选会话隔离，首次写入时建立 SQLite 表 `context_preferences`，清空时删除该层记录。删除账号或会话会级联清理。未配置时读取无需建表。

两个桌面入口共用 `desktop/src/features/context/ContextPreferencesDialog.tsx`。定向回归覆盖临时库重开、账号与会话隔离、并发冲突、合法边界、未知窗口、切换模型和保存失败。

```sh
pnpm --dir server exec vitest run src/routes/agent-context-settings.test.ts
pnpm --dir desktop exec vitest run src/features/context/ src/features/Settings/pages/Agent/ src/features/chat/adapters/desktopRuntimePolicies.test.ts src/features/chat/components/UChatThread.test.tsx
```
