# 人格试聊

对应 [#787](https://github.com/uichat-mira/mira-desktop/issues/787)、[#823](https://github.com/uichat-mira/mira-desktop/issues/823)、[#824](https://github.com/uichat-mira/mira-desktop/issues/824)、[#832](https://github.com/uichat-mira/mira-desktop/issues/832) 和 [#834](https://github.com/uichat-mira/mira-desktop/issues/834)。查看设定只显示本机编辑稿。手动发送时，所选模型会收到问题、当前身份、预算内保留的底稿字段和连续模式下本次试聊的有效前文。本人勾选后才会发送该人格的相处设置。远程提供方可能计费。停止不保证撤销已经发出的请求或费用。

## 接口

仅限本机登录用户。配对端和云端调用者不可访问。以下路径不含开发代理前缀，返回值均在统一的 `data` 字段内。

| 请求 | 行为 |
| --- | --- |
| `GET /roles/persona-budget`、`PUT /roles/persona-budget` | 读取或保存[本机账号的人格上限](persona-expression.md)。`{ maxTokens: null }` 恢复自动，指定正安全整数则限制人格段 |
| `GET /roles/preview/model` | 在本机解析主模型或同时传入的查询参数 `providerId`、`modelId` 所指的模型及可用的账号推理强度，返回 `modelId` 和 `effort`。不发起推理 |
| `POST /roles/preview/sessions` | 只交底稿，创建本机内存会话，返回 `{ id, revision: 0, turns: 0 }`。不发起推理 |
| `POST /roles/preview/chat` | 交底稿、问题和可选的 `session`。返回 `modelId`、`effort`、`text`、`usage`、`coverage` 和可选的 `contextReceipt`，连续模式增加 `session`。用量取自 Pi 的 `input`、`output` 和 `totalTokens` |
| `POST /roles/preview/sessions/:id/stop` | 提交 `{ revision }`，停止本次尝试，返回新的 `{ id, revision, turns }`。保留已成功的问答 |
| `DELETE /roles/preview/sessions/:id` | 取消并释放本人的会话。重复关闭也返回 `{ closed: true }` |

单题请求示例

```json
{
  "name": "校对员",
  "prompt": { "persona": "先核实依据，再给意见。" },
  "question": "今天的周报还缺什么？"
}
```

底稿包括 `name` 和 `prompt`。后者只接受现有七个字符串字段，可部分提供。试用指定版本时可以附加版本标识 `revisionId`。仅在本次明确勾选后附加 `preferencesRoleId`，服务端按当前本机用户读取启用中的人格实例。请求不接受线程、历史、工具、接入地址、密钥或权限覆盖。

### 工作室同题对照（#842）

创建会话和发送问题时可传 `binding: { providerId, modelId }`。只解析本机当前用户已配置的接入商和目录内模型，缺少凭据、跨账号、模型下架均拒绝，不回退主模型，不写入账号或线程。连续试聊每轮传相同绑定，切换模型释放旧会话。

A、B 分别显式选择模型及试聊快照或已发布版本。手动确认后各执行一次独立单题请求，问题相同，不传 `session`、`preferencesRoleId` 或 `profileRoleId`。分别显示服务端返回的覆盖情况及用量。任一侧停止、失败或超时不重发、不影响另一侧。切换至其他页签保留本次结果，关闭试聊释放请求。

示例对话仍是原来的字符串。原文和气泡切换不改值。气泡编辑只识别行首 `{{user}}:` 和 `{{char}}:`（也接受全角冒号），未标记文字保留原文。

默认使用账号主模型和账号层的[上下文偏好](context-preferences.md)。点击「使用角色生成参数」才附加 `profileRoleId`，由服务端按本人角色读取已保存的生成参数。角色输出上限仍受账号与模型约束。此选项与 `preferencesRoleId` 相互独立，不能借用正式会话模型、相处设置、历史或工具。连续试聊开始后需清空才能切换。模型绑定或角色授权变化会使原分支失效。

## 连续试聊的最短复验

1. 用示例中去掉 `question` 的底稿创建会话。每次提问都发同一底稿、当前问题和 `session: { id, revision }`，只用最近一次成功返回的标识和序号。省略 `session` 时每题独立。
2. 依次发送 A、B，在上次返回的 `session` 请求参数中加 `retry: true` 并重发 B，再正常发送 C。核对提供方收到 A 及回答、B 及替换后的回答、C，且没有被替换的回答。成功轮数依次为 1、2、2、3。
3. 重答只允许最近一次成功的原题，首轮也能重答。失败或中止保留上次有效回答。失败的新问题按普通提问重新发送。请求执行中禁止并发提交。停止会递增序号，即使停止先于提问抵达，旧请求也无法再提交。意外断连会释放正在试聊的会话。
4. 清空、关闭、切换模式、变更底稿、版本或相处授权时销毁旧会话。编辑和保存不替换正在试聊的快照，点击「用新稿试聊」才更换。只有主动填入并发送才能复用上次的问题。未安装的导入预览没有相处设置入口。

会话绑定当前用户、底稿、版本、模型连接及推理强度。附带相处设置时还绑定人格启用授权、当前修订和偏好版本。服务端在接收提问、发送给提供方之前和交付回答之前核对绑定，变更时释放会话。客户端不能指定 Pi 历史节点。

每个账号最多 4 个会话，每个服务实例最多 16 个。每个会话最多 20 轮、40 次尝试，重答、失败与取消的尝试也占用额度。空闲 15 分钟后自动释放，服务关闭时全部释放。前文按完整有效问答计量，依照本轮模型能力和限额分配。空间不足时保留该分支，可缩短问题后再发。

| HTTP 状态 | 处理方式 |
| --- | --- |
| 400 / 404 | 检查输入或可用的相处设置 |
| 400 `PERSONA_BUDGET_EXCEEDED` | 必要设定放不下。可调高个人上限、恢复自动、缩短输入或换用更大窗口的模型，再手动发送 |
| 400 `ROLE_PREVIEW_OUTPUT_BUDGET` | 出站检查发现回答空间不足或输出设置无法兑现。该请求未发给提供方。缩短输入或检查模型设置后手动重试，失败不会替换上次有效回答 |
| 400 `ROLE_PREVIEW_CONTEXT_SPACE` | 前文和必要内容无法同时装入，`errors[0].deficit` 为估算缺口 |
| 400 `ROLE_PREVIEW_WINDOW_REQUIRED` | 已配置比例，需补齐模型窗口或移除比例 |
| 409 `ROLE_PREVIEW_CONFLICT` | 仍在生成、序号过期或重答题目不符。拒绝提交 |
| 409 `ROLE_PREVIEW_EXPIRED` | 会话不可用或设定变化。重新开始 |
| 409 `ROLE_PREVIEW_LIMIT` | 会话槽、轮次或尝试次数已用尽。释放旧会话后再试 |
| 499 / 504 | 请求取消或超过 120 秒。未提交这轮回答 |
| 502 / 503 | 模型没有返回完整正文或主模型不可用。检查设置后手动重试 |

## 本轮实际保留的字段

更改上限不会重置试聊。下一次提问或重答重新计算，已发出的请求保持原样。前文按实际带入的问答文本估算，避免把未带入下一轮的推理用量算作前文。因个人上限过小而发送失败时，可在试聊中直接打开「人格预算」，保存后手动重试。

`coverage.budgetTokens` 是当前可用的人格预算，`coverage.estimatedTokens` 是[实际发出的人格段估算](persona-expression.md)。两者单位均为估算 token。实际请求用量仍以 `usage` 为准。

`coverage.fields` 的键为 `name`、`preferences`、`instructions` 和七个底稿字段 `persona`、`description`、`style`、`constraints`、`exampleDialogues`、`scenario`、`worldview`。每项只报告以下状态，不返回字段原文、凭据、权限或内部指令。隔离试聊不加载通用指令，因此该项始终为空。

| status | reason | 实际含义 |
| --- | --- | --- |
| `full` | 无 | 完整发送 |
| `shortened` | `budget` | 核心字段缩短后发送 |
| `omitted` | `empty` | 本轮未提供或内容为空 |
| `omitted` | `budget` | 预算不足，整项省略 |

## 隔离方式

试聊复用[正式表达编译](persona-expression.md)、主模型解析、推理强度规则与网络代理。单题结束即释放 Pi Durable 内存会话。连续模式使用独立的 Harness 和 MemoryStorage。追问从最近成功的回答分叉，重答从该轮之前的回答分叉。没有父节点时新建空对话。原始问答由 Pi 管理，失败和被替换的分支不会成为下一轮前文。

试聊只有宿主写入系统指令。发送前，Pi 的 `collapseSystemMessages` 将有效分支上历次 `instructions` 更新归并成一份当前人格。归并结果沿用最近一次更新的原始时间，让 Pi 在人格变化后重新估算输入。这个操作只影响出站请求。用户问题和模型回答中的 `<persona>` 等文本原样保留。

注册表为空，关闭自动压缩、SDK 和 Durable 自动重试。试聊不读取正式线程、长期记忆或本机答复，不发现或调用连接器与工具，不触发审批、标题、通知或学习任务。

## 复验

服务端运行 `pnpm --dir server exec vitest run src/services/role-preview-sessions.test.ts src/routes/role/preview.routes.test.ts src/agent/persona-expression.test.ts src/agent/durable-runtime/persona-projection.test.ts`。在隔离 SQLite、合成账号和真实 Pi 下检查编译结果、提供方最终请求、跨用户隔离、授权变化、重答、上限、超时、主动停止和断连。比较 SQLite 写入计数与记忆快照，并让受控端点返回错误和伪工具调用。

服务端测试同时覆盖 OpenAI Completions、OpenAI Responses 和 Anthropic Messages，每种协议分别使用支持和不支持中途系统消息的模板。首轮带入世界观，调低上限后依次模拟失败、追问、重答和下一问。核对每份出站正文只含一次当前人格，已省略的世界观没有被旧指令带回。另用回答空间不足的请求核对提供方没有收到调用，随后用原会话序号重答上次成功的问题，再缩短失败的问题继续追问。

桌面运行 `pnpm --dir desktop exec vitest run src/features/Settings/pages/Personas`。在隔离的 Electron 环境中用本机受控提供方核对新建、历史版本、导入、失败、关闭和重开。受控回执只能验证请求内容和交互行为，语言效果需另行盲评。
