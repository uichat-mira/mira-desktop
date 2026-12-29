# 人格试聊

对应 [#787](https://github.com/uichat-mira/mira-desktop/issues/787)。查看设定是本机操作。手动发送时，当前主模型会收到测试问题、当前身份和预算内保留的底稿字段。选择附带当前人格的相处偏好时，称呼等设置也会发送给模型。远程提供方可能计费。停止不保证撤销已经发出的请求或费用。

## 接口

仅限本机登录用户。配对端和云端调用者不可访问。以下路径不含开发代理前缀，返回值均在统一的 `data` 字段内。

| 请求 | 行为 |
| --- | --- |
| `GET /roles/preview/model` | 在本机解析当前主模型及可用的账号推理强度，返回 `modelId` 和 `effort`。不发起推理 |
| `POST /roles/preview/chat` | 独立试聊一次，返回 `modelId`、`effort`、`text`、`usage` 和 `coverage`。用量字段为 Pi 报告的 `input`、`output` 和 `totalTokens` |

请求示例

```json
{
  "name": "校对员",
  "prompt": { "persona": "先核实依据，再给意见。" },
  "question": "今天的周报还缺什么？"
}
```

`prompt` 只接受现有底稿的七个字符串字段，允许部分提供。仅在本次明确勾选后附加 `preferencesRoleId`，服务端按当前本机用户读取该实例的相处设置。请求不接受线程、历史、工具、模型或权限覆盖。模型配置不可用返回 503，输入或预算不合适返回 400，偏好不可读返回 404，模型失败或无完整正文返回 502，120 秒超时返回 504。客户端断开连接会中止推理。

## 本轮实际保留的字段

`coverage.budgetTokens` 是当前可用的人格预算，`coverage.estimatedTokens` 是[实际发出的人格段估算](persona-expression.md)。两者单位均为估算 token。实际请求用量仍以 `usage` 为准。

`coverage.fields` 的键为 `name`、`preferences`、`instructions` 和七个底稿字段 `persona`、`description`、`style`、`constraints`、`exampleDialogues`、`scenario`、`worldview`。每项只报告以下状态，不返回字段原文、凭据、权限或内部指令。隔离试聊不加载通用指令，因此该项始终为空。

| status | reason | 实际含义 |
| --- | --- | --- |
| `full` | 无 | 完整发送 |
| `shortened` | `budget` | 核心字段缩短后发送 |
| `omitted` | `empty` | 本轮未提供或内容为空 |
| `omitted` | `budget` | 预算不足，整项省略 |

## 隔离方式

试聊复用 [正式表达编译](persona-expression.md)、主模型解析、推理强度规则与网络代理。它不属于任何正式线程，按账号级配置解析。每次发送创建单独的 Pi Durable 内存会话，注册表为空。仅有一轮输入，关闭自动压缩、SDK 和 Durable 自动重试，结束时释放会话。同题重试只重发问题和当前设定。没有历史、长期记忆、本机答复、连接器、工具、审批、标题、通知或学习任务参与。

## 复验

运行 `pnpm --dir server exec vitest run src/routes/role/preview.routes.test.ts`。在隔离 SQLite、合成登录和真实 Pi 下检查正式编译对照、提供方最终请求、账号推理档位、云端工具已授权和未授权两组、超时与客户端取消。检查试聊前后的 SQLite 写入计数和记忆快照，并让提供方返回错误或伪工具调用验证无自动重试。受控端点不能验证真实模型的语言风格。
