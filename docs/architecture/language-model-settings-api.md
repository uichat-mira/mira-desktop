---
status: current
owner: language-models
last_verified: 2026-12-30
layer: raw-source
module: LanguageModels
feature: LanguageModelSettingsAPI
doc_type: current-contract
canonical: true
related:
  - ../LANGUAGE_MODELS_CURRENT_TRUTH.md
  - ../provider/FIRST_MODEL_SETUP.md
  - provider-proxy-api.md
  - model-config-api.md
---

# 独立语言模型配置 API

新语言模型配置不读取、同步、迁移或写入旧 Provider/ModelRoleConfig 数据。当前已建设独立配置数据域、模型发现及 Pi AI 原生调用测试入口；主模型和辅助模型绑定已独立建设；标题、长期记忆整理及显式线程摘要已切换至辅助模型；默认普通对话及 Durable Main/Child 已切换至新主模型；其余语言模型消费者也已切换。

## Contract

- 后端路径（不含开发态 `/api`）：`GET/POST /language-models/providers`、`PUT/DELETE /language-models/providers/:id`。
- 采用现有统一 API envelope 与本地登录鉴权；数据按本地账户隔离，远程设备与 Cloud caller 不使用此配置 API。
- 每个接入商包含 UUID、显示名称、HTTP(S) Base URL、显式协议、API Key 与模型目录（ID、名称）。通用连接不拼接 `/v1`，模型 ID 保留原始 `@` 和 `/` 等字符。
- 协议唯一枚举与公开 DTO 位于 `packages/core/src/language-models.ts`，后端校验见 `server/src/language-models/config.ts`。仅三种协议：`openai-completions`、`openai-responses`、`anthropic-messages`。可配置协议不等于已验证实际运行能力。
- 写入 DTO：`{name, endpoint, protocol, apiKey?, models:[{id,name}]}`。读接口仅返回 `{id,name,endpoint,protocol,hasApiKey,models}`。省略 `apiKey` 表示保留原密钥；显式空字符串表示清除。已有密钥时，改变 endpoint 或 protocol 必须显式替换或清除，避免旧密钥被带往新地址。
- 存储：`language_model_providers` 独立表，账户删除时级联清理。无预置行。API Key 采用 AES-256-GCM，AAD 绑定数据域、账户及记录 ID，缺少有效密钥时明确失败，不读取默认值或旧凭据。开发环境使用独立 `LANGUAGE_MODEL_SETTINGS_SECRET`；生产 Electron 将宿主已有持久 settings secret 显式传入该环境变量，AAD 隔离数据域。旧系统密钥保持不变。
- 添加接入商、修改配置与手工管理模型目录已接入此 API。模型发现与单模型调用测试仅由用户主动触发，操作基于已保存连接；发现结果合并入待保存目录，不自动删除手工条目。

## Validation

`server/src/language-models/routes.test.ts` 使用临时 SQLite 与 Fastify 注入验证持久化、账户边界、密钥只写与加密、错误处理。`desktop/src/features/Settings/pages/ProviderSetting/index.test.tsx` 验证新 API 消费与界面交互。真实 Pi 三协议和新绑定的持久化、账户隔离、独立选择及删除约束均使用本地测试验证。


## 协议基础层

- `POST /language-models/providers/:id/discover`：通用 OpenAI 两种协议使用所填 Base URL 下的 `/models`；Claude 使用所填服务根地址下的 `/v1/models`（支持 Claude 游标分页）。目录不代表每个条目均可生成语言，调用失败时允许手工维护模型。通用连接不补写 /v1。
- Cloudflare Workers AI 是设置预设。Account ID 为 32 个十六进制字符，保存为 `https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1` 和 `openai-completions`。已保存的同格式地址（允许结尾一个斜杠）自动识别。更换账户仍需显式处理原凭据。
- 该预设的 discover 从 Pi AI 的 `cloudflare-workers-ai` 内置目录读取 Chat Completions 条目，不请求远端目录，不验证 Token 或账户权限。导入时保留手工条目和已有名称，保存草稿后生效。主模型按同一 Pi 目录匹配能力，推理复用原有 Pi Chat Completions、账户凭据与代理。
- `POST /language-models/providers/:id/test`：请求体 `{modelId}`，仅测试已保存的模型，通过 Pi AI 原生流式传输发送固定短提示，返回文本、停止原因及 token 用量；测试最多 2048 输出 tokens，未知上下文窗口按 Pi 原生语义传 0，不虚构模型容量。测试预算不代表真实模型能力。调用失败与取消明确返回失败，不重试其他协议或旧 Provider。Pi AI 当前要求显式 API key；无认证本地模型的调用支持尚待确认。
- `server/src/language-models/pi-runtime.ts` 绑定连接、目录模型与调用者明确提供的原生模型能力元数据，直接使用 Pi AI 的三个 API 实现；不解析 SSE、不重建工具事件、不执行工具。已用于辅助模型及主模型运行时，Durable 通过 Pi 原生 Models/Provider 注册三协议；模型身份变更拒绝恢复、SOCKS5 及流式已在本地契约验证，真实商用端点仍待烟测。
- `pi-runtime.test.ts` 用本地真实 HTTP/SSE 对端验证 SDK 的三协议请求路径、认证、文本/思考增量、工具参数、签名、用量、错误和取消。Chat Completions 的 reasoning_content 属于兼容扩展，并非 OpenAI v1 保证。此测试不证明任一实际商用端点兼容。

## 智能体模型配置（2026-12-15 维护者决定）

- 设置 → 语言模型：只管理接入商和模型目录。设置 → 智能体：只提供主模型（`main`）和辅助模型（`utility`）两个默认选择器。主模型承担对话、主智能体与默认子智能体；辅助模型承担标题、记忆整理等后台任务。调用时显式指定其他模型的能力不在本次接线范围。
- `GET /language-models/bindings` 返回 `{main: binding|null, utility: binding|null}`；`PUT /language-models/bindings/:role` 请求 `{binding:{providerId,modelId}|null}`，返回保存后的单个绑定。按账户持久化至 `agent_language_model_bindings`，不复制密钥或模型配置。
- 两个角色独立，允许选择同一模型；初始均未配置，不读取旧角色，不隐式回退。保存校验模型确实属于当前账户的指定接入商；删除已选模型或接入商必须先明确解除相关绑定。
- 标题、长期记忆整理及显式线程摘要使用当前账户的 utility 绑定，未绑定时明确失败，不调用主模型或旧 Provider；标题保留原有确定性用户原文命名。Task HTTP、能力语义匹配、演化知识库与粤语转写使用辅助模型；专业报告使用主模型。非默认旧 Provider 聊天请求明确拒绝，未接入生产的旧评测生成入口删除。Pi Durable 原生上下文压缩不新增专属全局模型。

- 新语言模型发现、测试及辅助调用使用同一中立 SOCKS5 transport（`services/model-network.ts`），复用通用代理设置。配置 SOCKS5 时，模型发现、测试、主模型和辅助模型请求通过 socks5h 将目标域名交给代理解析，代理失败时不回退直连。未配置代理时保持直连。主模型实际 SOCKS5 转发、逐步流式响应与拒绝直连回退已通过本地测试。

## 模型能力定义

- 模型条目可选 `input`（`["text"]` 或 `["text","image"]`）、`reasoning`（布尔值）及 `piTemplate`（Pi 接入商名与模型 ID，以首个斜杠分隔）。省略字段即自动。`GET /language-models/templates` 按协议返回本地 Pi 目录中的模板键。只允许当前协议的模板，失效时需重新选择或清空。
- 输入模态、推理、窗口、输出上限逐项按手工值、指定模板、接入商发现值、Pi 同 ID 元数据的顺序解析。发现读取 `input_modalities` 或 `architecture.input_modalities` 以及布尔 `reasoning`，忽略未知形态。重新发现保留显式配置。切换协议时编辑器清除旧模板与发现值。
- 思考档位和协议兼容参数来自 Pi 选定模型，不接受任意请求字段。模板不改变真实模型 ID、端点或认证。主、子智能体沿用现有模型身份与图片投影。辅助文本任务仍只接收文本。
- `POST /language-models/providers/:id/test-vision` 接受 `{modelId}`。仅主动测试时向已保存模型发送随机六色块 PNG 和识别指令，独立于当前图片输入声明。只有答案匹配才成功，不读取工作区内容，不回写能力。识别失败可能来自模型回答格式或接入商，不能单凭失败断言模型不支持图片。

### 界面能力预览

- `GET /language-models/providers?resolved=1` 在每个接入商下返回按模型 ID 索引的 `resolved`。`POST /language-models/resolve` 只接受 `endpoint`、`protocol`、`models`，对未保存草稿执行同一解析，不收凭据、不访问接入商、不写库。已下架模板对应空值，可重新选择。
- 展开模型可查看图片、推理、上下文与输出限制的来源。未知视觉按文本处理，单独标明未确认。容量可输入正整数、K 或 M，分别以 1024 和 1048576 换算。视觉测试通过后可将图片输入应用到草稿，保存接入商后生效。
- 自定义 `thinkingLevelMap` 使用 Pi 原生档位，禁用值为 `null`，启用的推理档位映射为不重复的非空字符串。Off 允许时省略，关闭的协议编码交给 Pi。Responses 仅允许同名参数且不添加 max。恢复自动识别清除手工覆盖、模板和档位映射，保留发现信息。对话选择器显示模型视觉和实际档位，当前会话仍沿用原有强度选择逻辑。

## 主模型运行链路

- `main-model.ts` 优先解析明确选择的线程模型，未指定时使用当前账号的 main 绑定。Durable Main/Child 使用同一 Pi 原生模型注册逻辑。Child 默认共享 Main，不读取旧 agentTask。历史会话的模型身份不自动迁移。
- 自动匹配优先使用精确 ID、协议与端点，输入模态及窗口可复用 Pi 同 ID 一致值。未知窗口传 0，未知输出上限不向 OpenAI 协议填入虚构值，Claude 要求显式设置输出上限。未知窗口不触发 Pi 原生阈值压缩；未知图像/推理能力不宣称支持。普通对话沿用现有原生上下文投影；文件解析后进入 Pi 文本输入，图片使用本地上传或 inline，不传宿主文件路径。
- 原生 ModelRef 由账户、接入商 ID、明确协议、端点及模型运行参数生成非凭据指纹；Run 在 admission 保存该身份，恢复时继续使用已有身份校验。改变绑定拒绝恢复，不重新执行旧工具。
- 本地契约验证涵盖 Main/Child 同模型、实际 tool call/receipt、协议路径、图像、SOCKS5、空闲超时、会话身份及普通对话流式。2026-12-21 主会场通过 OpenAI Chat Completions 在隔离配置使用 `deepseek/deepseek-flash` 模板验证 `deepseek-v4.1-flash-1214`，随机色块识别及主智能体读取合成 PNG 均通过。

### 单次输出校验

[#833](https://github.com/uichat-mira/mira-desktop/issues/833) 的 `resolveModelBudget` 保留窗口、模型上限、请求上限及各字段来源。生效上限取有效值中较小者。未知时沿用 Pi 的 0 标记，缺失和非法输入分开处理。人格装配使用的[本地估算](persona-expression.md)不写入模型或请求。正式角色参数与[隔离试聊](role-preview.md)采用各自选定的配置。

[#834](https://github.com/uichat-mira/mira-desktop/issues/834) 在 `main-model.ts` 注册的原生适配器上组合 `onPayload`。正式主答、子任务、重试、试聊和原生摘要均按当次展开后的消息调用 Pi 的 `estimateContextTokens` 和 `clampMaxTokensToContext`。最终检查在调用方的载荷回调之后，网络层的发送授权和取消检查仍然生效。

| 条件 | 行为 |
| --- | --- |
| OpenAI 主答无输出上限 | 移除原生适配器合成的输出字段。已知窗口仍检查输入后剩余空间。无法得知真实上限时不显示 1 |
| 显式任务上限 | 保留原生摘要等请求自带的上限。Claude 按本次上限约束思考与回答的合计，不修改注册模型 |
| 协议字段冲突 | 上限被移除、被抬高、出现多个字段或越过 Pi 允许的量时拒发。模板本来就省略可选字段且用户未指定时允许省略 |
| 固定思考预算 | 共享上限须留出 Pi 的 `MIN_ANSWER_TOKENS`。Anthropic 的 `enabled` 还要求思考量至少为 1,024，`adaptive` 不套用此下限 |
| 普通回答 | [输入规划](context-budget-runtime.md)已计入输出目标和适配器余量。最终展开量还会重新校验。普通回答须至少容纳 Pi 最低回答目标与有效上限一半向下取整加一中的较小值。只知窗口时采用本地预留计算 |

正式对话在被拦截时说明空间不足或设置冲突。试聊返回 `ROLE_PREVIEW_OUTPUT_BUDGET`，保留可用分支。绑定在内存中计算当轮数字，终态仅传递脱敏的 `contextReceipt`，私聊可在回复下方查看[上下文详情](context-preferences.md)。子任务、摘要不覆盖主答。发生截断时只呈现可确定的协议上限。错误不回显模型收到的内容。

本机复验可运行 `pnpm --dir server exec vitest run src/language-models/ src/agent/durable-runtime/output-budget.test.ts src/routes/role/preview.routes.test.ts`。使用隔离数据、内存传输或本机受控端点，覆盖协议字段、原生阻塞压缩、实际截断回执与拒发。

## 第三批清退边界（历史）

- Durable、Task、后台和业务 Skill 不再消费旧生成配置。删除旧 LLM service、Task model service、旧聊天工具循环、厂商聊天适配器及 Planner 结构化输出。旧 resolver 仅允许 embedding/rerank。
- 设置 → 检索模型仅保留向量与排序，旧混合备份入口不再展示。旧共享 Provider/ModelConfig 存储及 API 暂保留供检索与其他非语言域使用，不 DROP 表、不迁移或删除历史数据；它们不再是语言生成配置权威。
- 聊天发送可用性与模型名称基于账户新 main 绑定及目录；修改新接入商或绑定触发刷新。

## 第四批清退收口（历史）

- 旧 llm/task/agentTask/evaluation 不再启动建默认项、改写采样参数、提供设置或参数模板；旧角色读写、选择、重置和混合备份导入由 API 拒绝。旧行与 SQLite 枚举仅保留历史读取和共享数据库结构，不迁移、不主动删除；数据库新语言域独立。
- 旧共享配置 API 仅接纳 voice；保留其非语言备份合同，新语言模型不参与备份。检索界面移除旧模型角色控件与客户端混合备份方法。仅有语言用途的历史 Ark Plan 模板不再初始化、显示或同步。
- 历史非语言 Provider 目录中的 Ark 模型发现 URL helper 暂保留（现有共享发现调用仍依赖），不再维护专用聊天客户端。

## 第六批 · 全局检索配置退役

聊天加载主模型和接入商目录，不请求旧角色配置。全局设置不再提供检索模型入口。Atlas 独立管理检索配置，切换聊天模型不改变其索引设置。

旧共享配置 API 仅保留 voice。历史 embedding、rerank、imageGeneration 记录留在原库，不初始化默认项、不参与运行时解析和配置导出。旧向量代理已移除。详见[模型配置 API](model-config-api.md)。
