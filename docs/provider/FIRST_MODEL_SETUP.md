---
status: current
owner: language-models / docs
last_verified: 2026-12-21
layer: runbook
module: LanguageModels
feature: FirstModelSetup
doc_type: runbook
canonical: true
related:
  - ../LANGUAGE_MODELS_CURRENT_TRUTH.md
  - README.md
  - ../architecture/language-model-settings-api.md
---

# 第一次模型配置（语言模型）

> 目标：让一个全新 Mira 安装在完成最少配置后，收到第一条真实聊天回复。当前语言模型使用独立的 `language-models` 域；旧 Provider 六角色模型和旧 ProviderTemplate 流程已不适用于本文。

## 1. 完成标准

首次配置只有在下面的闭环完成后才算成功：

```text
设置 → 语言模型：接入商已保存，模型目录中有可用模型
→ 设置 → 智能体：主模型 main 已绑定到该模型
→ 回到 Chat 发送测试消息
→ 模型返回非空 assistant 文本
```

以下状态都不能单独作为完成证明：

- 只填写了接入商名称；
- 模型目录同步成功；
- 模型测试返回了文本；
- 模型显示在目录中，但尚未绑定为 `main`；
- 旧 Provider 的 `/providers` 或 `/models` 配置仍存在。

## 2. 配置前准备

### 本地模型服务

常见选择：Ollama、LM Studio 或其他 OpenAI-compatible 本地服务。

准备事项：

1. 启动本地模型服务；
2. 下载或加载一个可聊天模型；
3. 确认服务监听地址；
4. 记录准确的远端模型 ID。

当前运行链路要求**已保存 API Key**；本地 Ollama / LM Studio 也不能留空。若本地服务不校验 Key，也需要填写一个非空占位值（例如 `local-key`），否则模型解析或测试会报错。当前没有无认证本地模型的调用支持。

### 云端服务

准备事项：

1. 有效 API Key / API Token；
2. 准确的 API 根地址（不要填完整 Chat endpoint）；
3. 账号拥有对应模型访问权限；
4. 网络可以访问服务商，或已在 Mira 中配置可用的 SOCKS5 代理。

API Key 应直接填入 Mira，不要粘贴到日志、截图或公开文档。

## 3. 打开语言模型设置

进入：

```text
设置 → 语言模型
```

页面标题是“语言模型”，用于管理**接入商和模型目录**，不再显示旧版“六类默认模型卡片”。

## 4. 添加接入商

点击“添加接入商”，填写：

1. **显示名称**：例如 `My OpenAI` 或 `Local Ollama`；
2. **API 协议**：
   - `OpenAI (v1)` → `openai-completions`；
   - `OpenAI (Responses)` → `openai-responses`；
   - `Claude` → `anthropic-messages`；
   - `Cloudflare Workers AI` → 使用 `openai-completions` 的设置预设；
3. **API 地址 / Account ID**：
   - 通用连接填写服务实际暴露的 API 根地址；Mira **不会自动补 `/v1`**；
   - 不要填写完整的 `/chat/completions` 或 `/messages` 路径；
   - Cloudflare Workers AI 选择预设后填写 32 位 Account ID，页面会生成规范 endpoint；
4. **API 密钥 / API Token**：当前运行时要求非空；
5. 保存接入商。

说明：

- 协议是显式字段，不能根据 URL 或供应商名称猜测；
- 通用连接不会补写 `/v1`，也没有旧的 Ark Plan 专用模板入口；
- 模型 ID 保留原始 `@`、`/` 等字符，不要改写。

## 5. 添加模型与能力

保存接入商后，在模型目录中：

### 从服务发现

- OpenAI 两种协议：点击“获取可用模型”，请求所填 Base URL 下的 `/models`；
- Claude：请求服务根地址下的 `/v1/models`，支持游标分页；
- Cloudflare Workers AI：从 Pi 内置目录导入，不请求远端 `/models`；
- 发现会合并到当前目录，保留已有模型名称和手工条目，不会静默删除手工模型；
- 发现失败不阻止手工添加模型。

### 手工添加

点击“添加模型”，填写：

- **模型名称**；
- **模型 ID**：必须与服务端实际接受的值完全一致；
- **图片输入**：`仅文本` 或 `支持图片`；
- **推理能力**；
- **上下文窗口**与**最大输出**（可留空按自动解析）；
- 可选 **Pi 能力模板**：只借用模板的思考档位、协议参数和模型能力，不改变模型 ID、endpoint 或认证；
- 高级设置中的推理档位映射。

能力解析顺序是：**手工值 > Pi 模板 > 接入商发现值 > Pi 目录精确/同 ID 元数据**。未知能力不会被虚构；未确认视觉的模型按仅文本处理。

## 6. 测试模型与视觉（可选但推荐）

- 保存接入商后，可点击“测试模型”：发送固定短提示，最多 2048 输出 tokens，30 秒截止；返回文本、停止原因与本次 token 用量；
- “测试视觉”会发送随机六色块 PNG 并要求识别；通过后不会自动写入能力，需要点击“应用视觉能力”并保存；
- 测试只证明本次调用；不代表长期可用、全部工具能力或费用账单。

## 7. 绑定主模型与辅助模型

进入：

```text
设置 → 智能体 → 模型配置
```

- **主模型 `main`**：Durable Main/Child 使用它；
- **辅助模型 `utility`**：标题、长期记忆整理、显式线程摘要等辅助文本任务使用它；
- 两个绑定独立，初始都是未配置，**没有隐式回退**；可以选择同一个模型；
- 至少先绑定主模型；建议同时绑定辅助模型，否则依赖辅助模型的后台功能会明确失败；
- 旧 `agentTask` / `task` / `evaluation` 角色不再出现在新设置中，也不会作为回退。

## 8. 执行真实聊天测试

返回 Chat，新建一个普通对话，发送：

```text
仅回复：OK
```

成功标准：

- 请求没有立刻报错；
- 收到非空 assistant 回复；
- 回复来自刚绑定的模型；
- 不依赖历史缓存或旧线程结果。

这一步通过后，主模型首次配置才完成。

## 9. 常见错误

### 提示缺少 API Key

当前 Pi 语言模型协议要求已保存 API Key；即使本地 Ollama / LM Studio 不需要鉴权，也要填写非空占位值。

### `ECONNREFUSED` / 连接失败

检查本地服务是否启动、端口与 Base URL 是否一致、防火墙/代理是否阻断。Mira 不负责启动 LM Studio 或加载模型。

### `401` / `403`

检查 API Key 是否完整、是否属于当前 Base URL、账号是否有模型权限。修改 endpoint 或协议时必须显式替换或清除原密钥。唯一例外是协议不变，将 OpenAI 官方的 `https://api.openai.com/v1/responses` 或 `https://api.openai.com/v1/chat/completions` 修正为 `https://api.openai.com/v1` 时可保留原密钥。

### `404`

检查 Base URL 是否为 API 根地址、是否需要 `/v1`（Mira 不会自动补）、是否误填了完整 Chat endpoint、服务是否真的提供所选协议。

### 模型目录为空

可能没有目录接口、API Key 无目录权限、本地模型未下载，或服务响应格式不被当前适配器接受。可手工填写准确 model id 后继续。

### 模型测试失败

检查已保存的模型 ID、协议、Base URL、API Key 和模型是否支持当前请求。测试失败不等于目录一定错误；目录同步成功也不等于模型可调用。

### Chat 无回复或提示模型未配置

确认设置 → 智能体中的 `main` 已绑定且引用的接入商与模型仍存在；不要在旧 Provider 页面寻找新的语言模型绑定。

### 标题、记忆或摘要失败

这些辅助用途使用 `utility`，不是 `main`；请绑定辅助模型。

## 10. 旧配置与备份边界

- 旧“六类默认模型卡片”和旧 Provider 设置流程已不再代表当前界面；
- 旧 `/providers/model-settings/export|import` 只针对遗留非语言配置（当前仅 `voice`），不包含新语言模型接入商、模型目录或 `main/utility` 绑定；
- 当前没有语言模型设置的导入/导出 API；
- 旧 Provider 文档仅作历史参考，见 [[archive/provider/README]]；
- 旧备份可能包含明文 API Key，仍应按敏感凭据处理，不要提交到 Git 或公开位置。

## 11. 最终验收清单

- [ ] 本地服务已启动，或云端 Key 有效；
- [ ] 已在“设置 → 语言模型”保存接入商；
- [ ] 已添加模型 ID，或从服务发现并确认模型；
- [ ] 已按需测试模型 / 视觉；
- [ ] 已在“设置 → 智能体”把模型绑定为 `main`；
- [ ] 建议同时绑定 `utility`；
- [ ] 新 Chat 已收到真实回复；
- [ ] 未把凭据或旧备份暴露到公开位置。
