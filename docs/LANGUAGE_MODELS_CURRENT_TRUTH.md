---
status: current
owner: language-models / runtime
last_verified: 2026-12-21
layer: wiki
module: LanguageModels
feature: LanguageModelsRuntimeTruth
doc_type: current-snapshot
canonical: true
related:
  - architecture/language-model-settings-api.md
  - provider/FIRST_MODEL_SETUP.md
  - provider/README.md
  - architecture/provider-proxy-api.md
  - architecture/model-config-api.md
  - CURRENT_PRODUCT_TRUTH.md
---

# UIChat Mira 语言模型（Language Models）当前真相

> 本页记录当前语言生成与模型接入的真实合同。语言生成已经使用独立的 `language-models` 数据域；旧的 ProviderTemplate / ProviderConnection / ModelRoleConfig 语言角色体系不再是当前实现。旧的非语言 Provider API 仍有遗留面，边界见 §6。

## 1. 结论先说

当前语言模型链路：

```text
LanguageModelProvider（账户私有）
  → 模型目录 / 模型能力
  → AgentLanguageModelBinding（main | utility）
  → resolveMainModel / bindLanguageModel
  → Pi AI 原生协议适配
  → 普通 Chat / Durable Main·Child / 辅助文本任务
```

必须区分：

```text
语言模型设置已保存
!= 模型已经绑定到 main 或 utility
!= 模型目录同步成功
!= 真实调用成功
```

- `main` 与 `utility` 是两个独立的账户级绑定；初始均为未配置，**没有隐式回退**。
- 普通 Chat 与 Durable Main/Child 使用 `main`；标题、记忆整理、线程摘要等辅助文本任务使用 `utility`。
- 当前模型设置不是按线程选择模型，也不是旧的 `llm / task / agentTask / evaluation / embedding / rerank` 六角色模型。
- 语言模型设置 API 仅允许本机登录账号使用；远程设备与 Cloud caller 会被拒绝。

## 2. 数据对象与凭据边界

### 2.1 表与账户隔离

- `language_model_providers`：每个本地账号独立拥有接入商记录，字段包括 UUID、显示名、Base URL、显式协议、加密 API Key 与模型目录 JSON。
- `agent_language_model_bindings`：按 `(user_id, role)` 保存 `main` 或 `utility` 绑定；每条绑定只引用当前账号自己的 provider 与已保存的 model id。
- 两者均按账号隔离，不预置任何接入商或绑定；删除账号时级联清理。
- 绑定或删除规则：模型仍被绑定时，不能从 provider 的模型目录移除该模型，也不能删除该 provider；必须先解除绑定。

### 2.2 模型条目

模型条目包含：

- `id`、`name`；
- 可选手工能力字段：`input`（`["text"]` 或 `["text","image"]`）、`reasoning`、`contextWindow`、`maxTokens`；
- 可选 Pi 模板：`piTemplate`（当前协议的 Pi 目录模板键）；
- 可选 `thinkingLevelMap`：显式推理档位映射；
- 可选 `discovered`：最近一次接入商发现得到的能力字段。

`input`、窗口和输出上限的解析顺序为：**手工值 > Pi 模板 > 接入商发现值 > Pi 目录精确/同 ID 元数据**；未知能力不虚构，视觉默认按未确认处理。Pi 模板只借用协议线级参数，不借用 endpoint、headers 或认证。

### 2.3 凭据

- API Key 使用 AES-256-GCM 加密保存，AAD 绑定数据域、账号与记录 ID；运行环境必须提供有效且足够长的 `LANGUAGE_MODEL_SETTINGS_SECRET`，缺失或无效时明确返回存储不可用，不读取旧密钥兜底。
- HTTP 读取只返回 `hasApiKey`，不返回明文；内部运行时解析才解密。
- 更新时省略 `apiKey` 表示保留原密钥；显式空字符串表示清除。已有密钥时修改 endpoint 或 protocol，必须显式替换或清除密钥。唯一例外是协议不变，将 OpenAI 官方的 `https://api.openai.com/v1/responses` 或 `https://api.openai.com/v1/chat/completions` 修正为 `https://api.openai.com/v1` 时可保留原密钥。
- 当前运行时要求已保存 API Key；本地 Ollama / LM Studio 也不能留空，否则模型解析或测试会报错。

## 3. 协议、目录发现与能力验证

### 3.1 协议

当前只有三种语言模型协议：

```text
openai-completions
openai-responses
anthropic-messages
```

- 协议是显式字段，不是根据 URL 猜测；通用连接不会自动补 `/v1`，Base URL 必须按服务实际暴露的 API 根地址填写；模型 ID 保留原始 `@`、`/` 等字符。
- 底层直接使用 Pi AI 的原生协议实现；Mira 不自行解析 SSE、不重建工具事件。
- Cloudflare Workers AI 是设置预设，不是一个额外协议：保存为 `openai-completions` 与规范化的账户 URL；模型目录读取 Pi 内置目录，不请求远端 `/models`。

### 3.2 目录发现

- OpenAI 两种协议：请求所填 Base URL 下的 `/models`；Claude：请求服务根地址下的 `/v1/models`，支持 Claude 游标分页。
- 发现结果合并进待保存的模型目录；保留已有名称与手工条目，不静默删除手工模型。
- 发现失败不阻止手工填写模型 ID；目录同步成功不代表 Chat 或工具调用一定成功。
- `GET /language-models/templates` 按协议返回 Pi 本地模板键；`POST /language-models/resolve` 对未保存草稿按 endpoint/protocol/models 解析能力，不收凭据、不访问接入商、不写库；`GET /language-models/providers?resolved=1` 返回已保存接入商的有效能力。

### 3.3 模型测试

- `POST /language-models/providers/:id/test` 只测试已保存模型，发送固定短提示，最多 2048 输出 tokens，30 秒截止；返回文本、停止原因与本次 token 用量。
- `POST /language-models/providers/:id/test-vision` 向已保存模型发送随机六色块 PNG 并要求识别；匹配才成功。它不回写能力，用户可在界面中显式应用到草稿后再保存。
- 测试结果只证明本次调用；不证明模型的通用质量、工具调用能力或所有网关兼容性。

## 4. UI 与产品入口

- **设置 → 语言模型**（`/settings/providers`）：管理接入商与模型目录；可添加/编辑接入商、选择协议或 Cloudflare 预设、填写 endpoint 与 API Key、添加/移除模型、获取可用模型、编辑模型能力、测试模型、测试视觉并保存。
- **设置 → 智能体**（`/settings/agent`）的“模型配置”：分别选择 `main`（主模型）与 `utility`（辅助模型）；两个选择器独立，允许选择同一模型；未配置显示未配置，不回退旧角色。
- 旧“六类默认模型卡片”和“模型设置总览”已不再代表当前界面。
- 旧 `/providers/model-settings/export|import` 备份是非语言（遗留）配置，不包含新的语言模型接入商或 `main/utility` 绑定；当前没有语言模型设置的导入/导出 API。不要把它当作新语言模型配置的备份。

## 5. 运行链路与代理边界

- 普通 Chat（非 Agent）与 Durable Main/Child 使用同一账户 `main` 绑定；Child 默认共享 Main，不读取旧 `agentTask`，也不回退 `task`。
- `resolveMainModel` 在绑定、接入商、模型目录与 API Key 均有效时构造 Pi `Model`；未知上下文窗口按 Pi 语义传 0，未知输出上限不向 OpenAI 协议虚构 `max_tokens`；Claude 协议要求显式设置输出上限。模型身份哈希包含账号、连接和有效模型配置，Durable 恢复时校验该身份。
- `utility` 通过 `resolveLanguageModel` / `bindLanguageModel` 绑定辅助文本模型，只接受文本；标题、长期记忆整理、显式线程摘要等辅助用途使用它，未绑定时明确失败，不调用 Main 或旧 Provider。
- 网络请求使用现有代理感知 fetch 与严格配置；配置 SOCKS5 时通过代理连接，代理失败不会静默直连；Pi 协议请求设置 `redirect:"error"`、`cacheRetention:"none"`。
- `/proxy/chat/:provider` 只接受 `default`，显式旧接入商会明确拒绝；`/proxy/task/default` 使用 `utility`。代理路由合同见 [provider-proxy-api.md](architecture/provider-proxy-api.md)。
- 当前测试接口返回 usage，但没有旧 Provider Proxy 的统一持久化调用 Observation 或成本汇总；测试返回的 token 用量不等于账单。

## 6. 旧非语言 Provider 域（遗留边界）

旧 `/models`、`/providers`、`/provider-templates`、`/providers/:id/sync-models`、`/providers/:id/select-model/:role`、`/providers/model-settings/export|import` 等接口仍作为非语言 Provider 配置面存在，但：

- 当前可接受的角色只有 `voice`；旧 `llm / task / agentTask / evaluation / embedding / rerank` 角色不再有效，旧角色配置和旧混合备份会被拒绝或不再启动；
- 旧 `/providers/model-settings` 备份只包含遗留非语言连接与绑定，可能包含明文 API Key，需按敏感凭据处理；
- 它不参与新语言模型的解析、模型目录、`main/utility` 绑定或 `language-models` API；
- 旧 ProviderTemplate / Adapter 文档仅作历史参考；非语言 API 的当前入口见 [model-config-api.md](architecture/model-config-api.md)。

全局 Embedding / Rerank 检索模型配置已退役；Atlas（知屿）使用独立数据库、独立加密 Embedding 配置与显式云端文本外发授权，见 [ATLAS_CURRENT_TRUTH.md](ATLAS_CURRENT_TRUTH.md)。图像生成与语音也分别使用各自设置，不再由全局语言模型角色统一管理。

## 7. 已知边界与未验收项

- 当前没有本地无认证模型的调用支持：Pi 协议绑定要求 API Key。
- 模型能力来自手工声明、Pi 模板、接入商发现或 Pi 目录；目录与模板不等于具体模型在所有网关上的真实能力。
- 当前只有账户级 `main/utility` 绑定，没有 per-thread 模型选择或旧 `agentTask→task` 兼容回退。
- 真实商用网关、Windows、正式打包与长期稳定性仍以对应验证记录为准；本地契约测试与 loopback 协议测试不等于所有真实 Provider 已验证。
- 旧 Provider 文档、旧角色和旧导出格式不能作为当前语言模型配置依据。

## 8. 代码与验证锚点

- 核心类型：[packages/core/src/language-models.ts](/Users/tao/Desktop/personal/uichat-mira/packages/core/src/language-models.ts)
- 配置与存储：[server/src/language-models/repository.ts](/Users/tao/Desktop/personal/uichat-mira/server/src/language-models/repository.ts)、[config.ts](/Users/tao/Desktop/personal/uichat-mira/server/src/language-models/config.ts)
- 解析与运行：[main-model.ts](/Users/tao/Desktop/personal/uichat-mira/server/src/language-models/main-model.ts)、[pi-runtime.ts](/Users/tao/Desktop/personal/uichat-mira/server/src/language-models/pi-runtime.ts)、[main-chat.ts](/Users/tao/Desktop/personal/uichat-mira/server/src/language-models/main-chat.ts)、[utility-model.ts](/Users/tao/Desktop/personal/uichat-mira/server/src/language-models/utility-model.ts)
- 目录/测试/路由：[provider-operations.ts](/Users/tao/Desktop/personal/uichat-mira/server/src/language-models/provider-operations.ts)、[routes.ts](/Users/tao/Desktop/personal/uichat-mira/server/src/language-models/routes.ts)
- 桌面 UI：[ProviderSetting/index.tsx](/Users/tao/Desktop/personal/uichat-mira/desktop/src/features/Settings/pages/ProviderSetting/index.tsx)、[Agent/index.tsx](/Users/tao/Desktop/personal/uichat-mira/desktop/src/features/Settings/pages/Agent/index.tsx)
- 相关回归：`server/src/language-models/routes.test.ts`、`server/src/language-models/pi-runtime.test.ts`、`server/src/agent/durable-runtime/configured-model.test.ts`、`desktop/src/features/Settings/pages/ProviderSetting/index.test.tsx`、`desktop/src/features/Settings/pages/Agent/index.test.tsx`。
- 详细 API 合同与历史清退批次：[architecture/language-model-settings-api.md](architecture/language-model-settings-api.md)。
