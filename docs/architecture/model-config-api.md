# 模型配置 API

Status: Current
Owner: runtime
Last verified: 2026-12-16
Layer: raw-source
Module: ModelSetting
Feature: ModelConfig
Doc Type: reference

## 单点真相范围

这页文档说明非语言模型配置 API。语言生成独立使用 [语言模型设置 API](language-model-settings-api.md)，旧 llm/task/agentTask/evaluation 不再是有效配置角色。

相关文档：

- [[api-response-spec]]
- [[provider-api-standards]]
- [[maps/AREA_MAP_RUNTIME]]

## 基础地址

统一使用 `runtime.config.cjs` 里定义的 backend origin：

```text
http://<backend-host>:<backend-port>
```

开发态 renderer 通过 Vite proxy 调用这些路由：

```text
/api/models -> backend /models
```

生产态 renderer 通过 shared request/runtime adapter 调用；`getApiBaseUrl()` 从 `desktopRuntime` preload contract 解析 Electron base URL：

```text
getApiBaseUrl() + "/models"
```

## 路由列表

### 读取默认模型配置

```http
GET /models
```

### 按类型读取默认配置

```http
GET /models/:type/config
```

`type` 可选：

- `imageGeneration`
- `voice`

全局 embedding、rerank 已退役。数据库中的历史记录保留，配置接口不再接受这两个角色。

示例：

```bash
curl http://<backend-host>:<backend-port>/models/imageGeneration/config
```

### 按类型更新默认配置

```http
PUT /models/:type/config
```

### 读取参数模板

```http
GET /models/param-templates
GET /models/param-templates?type=imageGeneration
```

### 读取服务商列表

```http
GET /providers
```

返回的每个 provider summary 现在包含：

- `assignedRoles`：当前默认绑定到该 provider 的角色列表
- `capabilities.syncAdapter`：模型同步协议
- `capabilities.imageAdapter`：生图协议，`none` 表示不支持
- `capabilities.supportsRoles`：后端 catalog 认定该 provider 可承接的角色列表

### 导出模型设置

```http
GET /providers/model-settings/export
```

返回带固定 `format` 与 `version` 的 JSON 备份，包含服务商连接、明文 API Key、非语言默认模型绑定及参数（不包含新语言模型配置，也不导出退役角色）。同步得到的模型缓存、连接状态和错误记录不属于备份内容。客户端必须在下载前提示用户妥善保管该文件。

### 导入模型设置

```http
PUT /providers/model-settings/import
```

请求体使用导出接口生成的完整 JSON。含旧语言角色或退役检索角色的备份会明确拒绝，不隐式迁移。backend 会先校验格式版本、连接引用和角色能力，再在单个 SQLite 事务中恢复配置；校验或写入失败时不会保留部分导入结果。同 ID 连接会更新，不在备份中的现有连接会保留。

### 读取服务商详情

```http
GET /providers/:providerCode
```

`provider.capabilities` 与列表接口保持同一份能力真相，用于判断：

- 当前 provider 是否支持 `imageGeneration`
- 当前 provider 走哪种 adapter，而不是把生图混成 chat completion

## 前端调用规则

前端统一使用 `desktop/src/shared/lib/request.ts`，不要手动拼 URL。

开发态：

```text
baseURL = /api
```

生产态：

```text
baseURL = getApiBaseUrl()
```

所以 feature 代码里应只写路由 path：

```ts
get("/models");
put("/models/imageGeneration/config", payload);
```
