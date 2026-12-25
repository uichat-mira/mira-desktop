# QQ 官方机器人渠道

通过腾讯官方 `@tencent-connect/qqbot-nodejs@1.1.0`（MIT）接入 Mira Pi Channel。SDK 只在启用的 QQ 实例首次连接时动态加载；未启用时不加载 SDK、不建立网络连接。

## 支持范围

- 单聊文本收发的原会话回复、首次私聊发现（pending peer）、本机绑定、多实例。
- 群内明确 @ 机器人（`GROUP_AT_MESSAGE_CREATE`，以及全量模式下 `mentions[].is_you`）时，沿用现有群线程/受众隔离机制；群成员不能进入主人的私人线程。
- 图片与文件：入站使用 `PendingAttachment` 延迟下载（仅 HTTPS 的腾讯媒体域名；请求通过宿主受众/去重核实后才执行）；出站通过 SDK 上传后以 `msg_type=7` 富媒体发送。
- 宿主管理重连：适配器关闭 SDK 自动重连（`reconnect.maxAttempts: 0`），由 `@ui-chat-mira/pi-channel` 的会话做 1s→30s 退避。断线期间由 QQ 网关 RESUME 补发。
- 被动回复：C2C 每条入站 60 分钟内 4 次、群 5 次；`msg_id + msg_seq` 稳定去重；额度不足明确返回 `qq_passive_reply_limit`，**不转主动发送**。

暂不支持（按线上能力决定）：主动发送/互动召回、C2C 流式、Markdown、内嵌键盘/互动事件、QQ 频道、扫码组件（`@tencent-connect/qqbot-connector` 为 UNLICENSED，不随 Mira 分发）。用户从官方快速创建入口（<https://q.qq.com/qqbot/openclaw/>）或 QQ 开放平台取得 AppID/AppSecret 后在本机手动配置。快速创建入口的普通用户资格/主体认证限制仍需真实账号验证。

## 配置字段

在「设置 → 集成 → 渠道 → QQ」添加机器人：

- `App ID`（必填，作为 `instanceId`）
- `App Secret`（必填，只写；读取接口不返回明文）
- `备注名`（选填）、启用开关
- 连接状态 / `lastError` 由宿主运行状态提供；一个 AppID 不能同时在多个能力或账号下启用。

配置存储复用现有 `integration_instances` / `integration_capabilities`（provider `qq`、type `qq.bot`），秘钥经现有 `encryptSecret` 加密保存。

## 精确回复关联与游标

- `chat-transport.ts` 在运行完成后调用 `deliverReturn(run.id)`（没有 replyTo）；`delivery.ts` 对 QQ 通过 `pi_channel_inbox.reply_to`（入站平台消息 ID）推导**该 run 的原始 msg_id**。同一用户 A、B 两条消息的 run 分别保存自己的入站消息，即使 A 晚于 B 完成或中途重连也不会串；跨绑定/跨目标的发送没有对应 inbox 行，不视为被动回复。
- 长文本由 `delivery.ts` 的 `splitText` 以 3800 字节分片，`deliveryId` 为 `<id>-<index>`；仅第 0 段带 `replyTo`。适配器用 base id 复用第 0 段的锚点，各段使用各自的稳定 `msg_seq`，共用同一个 `msg_id` 和 4/5 次额度。超过额度时明确失败。
- 适配器把连接级 committed/pending RESUME 快照与实例级回复状态分开：`state.committedSession` 只在宿主可靠 `ctx.receive` 成功或 READY/RESUMED 控制快照后推进；回复锚点/`msg_seq` 计数/分片映射在实例启动期间跨网络重连保留，停止、换绑/换凭据/停用后由 driver 新建/清空 state。
- `qqbot-nodejs@1.1.0` 默认使用旧域名 `api.sgroup.qq.com` / `bots.qq.com`，适配器显式使用官方文档的 `https://api.bot.qq.com`（`baseUrl` 与 `tokenBaseUrl`）。
- SDK 对 HTTP 2xx 的错误体不抛异常；适配器检查发送回执是否有真实 `id`，缺失时解析 `err_code`/`code` 映射为明确失败或 `unknown`，不伪造 accepted。网络中断与 5xx/429 等明确可重试错误区分；`unknown` 不自动重发。

## 验证

- `channel-adapter.test.ts`：loopback 假 QQ 平台 + 真实官方 SDK，覆盖文本/稳定 seq/额度/多分片/群 @/附件上传/错误映射/连接恢复。
- `host.integration.test.ts`：真实 Mira 宿主、真实 SQLite inbox/bindings、真实 Pi Durable 与本地模型桩，覆盖 `qq` 正式渠道类型、设置接口与 secret 脱敏、懒加载、C2C 接续、重复/错误发送者、多实例隔离、长任务跨重连、A/B 精确回复、长文本分片与额度、群隔离、入站附件、停用/重启/换凭据。真实 QQ 账号与平台投递仍需真机联调。
