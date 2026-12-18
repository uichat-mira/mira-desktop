# MCP 连接器

Status: Current
Owner: runtime
Last verified: 2026-12-17
Layer: raw-source
Module: MCP
Feature: Connectors
Doc Type: current-contract

## 产品边界

连接器只管理实际 MCP 服务。内置或用户添加表示来源，本地或远程表示运行位置。两者独立。GitHub、Notion、触界等未迁移的微应用保留原入口。页面不请求 Registry，不再同步或读取市场缓存。历史安装记录沿用原 ID 和权限，升级时仅删除市场目录及同步状态两张缓存表。

- 内置连接器当前只有本机知屿。连接器与技能共用目录卡片和网格。点击知屿卡片，在详情顶部选择“打开知屿”进入 `/atlas`，可返回 `/extensions/connectors`。自检失败或未授权时仍可进入工作台。主服务管理其生命周期。页面通过 `GET /atlas/agent`、`POST /atlas/agent/check`、`PUT /atlas/agent` 复用知屿自检和账号授权。自检通过与授权分别展示。自检失败时服务端封闭工具。
- 我的连接器从 `GET /mcp/external/servers` 读取。包含配置完成、连接失败和停用的服务。第三方远程地址也归这里。服务名称、URL 或客户端传入的来源均不能取得内置身份。
- `POST /mcp/external/servers/import` 接受用户确认后的 `{ disclaimerAccepted: true, servers: [{ name, config }] }`。本地配置含 command、可选 args 和 env，远程配置含 url 和可选 headers。新增服务统一走此接口，批量写入一个 SQLite 事务。名称归一化后的 ID 冲突时整批拒绝。响应只返回 ID 列表。配置中的 headers 与 env 按现有本机配置存储处理，不能假设已加密。
- 导入不会执行命令、访问目标或授予智能体权限。由用户连接、发现工具并授权。Mira 沿用现有资格、披露、审批和调用校验。Pi 选择工具，UChat 呈现。配置记录或曾经连接成功均不足以证明本轮可用。

## Mira ID 内置云连接器 v0 草案

本节只约定将来的接入边界。桌面端当前没有云端请求、虚拟卡片、凭证缓存或新增权限。

手机端依据为 `mira-mobile/src/cloud/cloudAuthConfig.ts` 与 `cloudAuthApi.ts`。沿用 OAuth 授权码与 PKCE S256、Cloud Auth 会话、应用服务目录 `/v1/application-services` 及按服务取得凭证的路径 `/v1/application-services/{appId}/{serviceId}/credential`。桌面端需要自己的客户端注册与回调。手机端的 Relay 凭证仅适用于 Relay。

以下是桌面端拟采用的内部映射，服务端字段、请求方法和 scope 仍需联调确认。

1. 仅从受信任的 Mira ID 应用服务目录识别当前账号获准的 MCP 服务。映射为 `{ appId, serviceId, displayName, transport: "streamable-http", endpoint }`。用 issuer、账号、appId、serviceId 隔离身份与授权。
2. 主服务按服务取得短期凭证，校验目标、有效期与权限范围。只向该服务的 HTTPS 端点发送专用凭证。Mira ID 会话令牌不交给 MCP 端点。凭证不进入渲染层、日志或模型上下文。
3. 复用现有 MCP 连接与能力发现。登录、可见、已连接、允许智能体使用分别判断。失效、撤销、退出或切换账号时撤下旧工具并关闭会话。禁止用手工连接记录或其他账号授权兜底。
