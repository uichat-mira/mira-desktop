---
status: current
owner: language-models / docs
last_verified: 2026-12-21
layer: wiki
module: LanguageModels
feature: Overview
doc_type: overview
canonical: true
related:
  - ../LANGUAGE_MODELS_CURRENT_TRUTH.md
  - FIRST_MODEL_SETUP.md
  - ../architecture/language-model-settings-api.md
  - ../architecture/provider-proxy-api.md
  - ../architecture/model-config-api.md
  - ../archive/provider/README.md
---

# 语言模型（原 Provider）模块入口

> 当前事实以 [[LANGUAGE_MODELS_CURRENT_TRUTH]] 为准。本目录保留 `provider/` 名称是历史原因；语言生成已经使用独立的 `language-models` 数据域，不再使用旧的 ProviderTemplate / ProviderConnection / ModelRoleConfig 角色体系。

## 先读这里

### 新用户

1. [[provider/FIRST_MODEL_SETUP]]：把第一个语言模型配置到真实 Chat 成功；
2. [[LANGUAGE_MODELS_CURRENT_TRUTH]]：理解接入商、模型目录、`main/utility` 绑定与运行解析。

### 工程维护

1. [[LANGUAGE_MODELS_CURRENT_TRUTH]]：当前语言模型对象、协议、能力、凭据与边界；
2. [[architecture/language-model-settings-api]]：`/language-models/*` API 合同与历史清退批次；
3. [[architecture/provider-proxy-api]]：`/proxy/chat/default` 与 `/proxy/task/default` 的当前代理边界；
4. [[architecture/model-config-api]]：遗留非语言 Provider API（当前仅 `voice`）；
5. [[archive/provider/README]]：旧 Provider 总纲与接入重构历史。

## 当前核心链路

```text
LanguageModelProvider（账户私有）
→ Model Catalog / Capability
→ AgentLanguageModelBinding（main | utility）
→ resolveMainModel / bindLanguageModel
→ Pi AI 原生协议适配
→ Durable Main·Child / 辅助文本任务
```

阅读时必须分别确认：

| 层 | 要回答的问题 |
| --- | --- |
| 接入商 | 请求发往哪个 endpoint、使用哪种协议、哪份加密 API Key |
| 模型条目 | 模型 ID、手工能力、Pi 模板、最近一次发现值是什么 |
| 绑定 | 当前账号的 `main` 或 `utility` 绑定了哪个接入商与模型 |
| 能力解析 | 视觉、推理、窗口与输出上限来自手工、模板、发现还是 Pi 目录 |
| 运行解析 | 本次实际使用哪条连接、模型、参数与协议 |
| 测试 | 本次调用返回什么文本、停止原因与 usage；不代表长期质量 |

## 当前文档边界

### 语言模型文档负责

- 首次配置；
- 接入商与模型目录；
- 三种协议与 Cloudflare Workers AI 预设；
- 模型能力解析、Pi 模板、模型测试与视觉测试；
- `main/utility` 绑定与运行解析；
- 凭据加密与本地 API 边界；
- 旧 Provider / 非语言配置的历史边界。

### 其他模块负责

- Atlas 独立 Embedding 与外发授权：[[ATLAS_CURRENT_TRUTH]]；
- 图像生成：扩展能力页；
- 语音（TTS / 听写）：[[speech/README]]；
- Agent 运行与审批：[[AGENT_CURRENT_TRUTH]]；
- Durable 的消息与流式表达：[[CHAT_CURRENT_TRUTH]] / [[uchat]]；
- 历史 Provider 接入重构：[[archive/provider/README]]。

## 当前最重要的状态语义

```text
接入商已保存
= endpoint、协议、加密 API Key 与模型目录已保存

模型已绑定
= 当前账号的 main 或 utility 指向某个已保存模型

模型目录同步 / 模型测试成功
= 本次目录或调用成功
!= 长期可用、所有网关兼容或完整成本证明
```

新用户必须以真实 Chat 回复作为第一次配置完成标准；当前运行时要求已保存 API Key，本地 Ollama / LM Studio 也不能留空。

## 旧非语言 Provider 边界

- 旧 `/models`、`/providers`、`/provider-templates`、`/providers/:id/sync-models`、`/providers/:id/select-model/:role`、`/providers/model-settings/export|import` 仍作为遗留非语言配置面存在；
- 当前有效角色只有 `voice`；旧的 `llm / task / agentTask / evaluation / embedding / rerank` 角色已退役；
- 旧备份只包含遗留非语言连接与绑定，不包含新语言模型配置，可能包含明文 API Key，需按敏感凭据处理；
- 旧 ProviderTemplate / Adapter 文档（`architecture/provider-api-standards.md`）只作历史参考，不再描述当前语言模型合同。
