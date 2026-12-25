---
status: current
owner: runtime
last_verified: 2026-12-16
layer: schema
module: ModelSetting
feature: ProviderProxy
doc_type: current-contract
canonical: true
related:
  - ../LANGUAGE_MODELS_CURRENT_TRUTH.md
  - ../provider/FIRST_MODEL_SETUP.md
  - language-model-settings-api.md
  - ../archive/provider/README.md
---

# 聊天与任务代理

路由在 `server/src/config/public-api.ts` 声明，由 `server/src/routes/proxy-provider/chat.routes.ts` 注册。下表省略开发态前缀 `/api`。

| POST 路径 | 模型选择 |
| --- | --- |
| `/proxy/chat/default` | 仅接受当前用户拥有的线程。桌面端携带 `clientRequestId`，远端使用 `appendAtTail`，统一执行 Pi Durable。 |
| `/proxy/task/default` | 当前用户的辅助模型。任务消息通过校验后流式返回。 |

聊天路由保留 `:provider` 路径参数，只接受 `default`。显式指定旧接入商会被拒绝。接入商、协议和模型绑定见[语言模型设置 API](language-model-settings-api.md)。

## 检索边界

全局向量代理已下线，代理层不再解析向量和重排角色。Atlas 使用独立配置。历史配置保留规则见[模型配置 API](model-config-api.md)。
