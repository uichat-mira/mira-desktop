# 微信 ClawBot · Mira Pi Channel

一个 Mira 账号可以接入多个微信 ClawBot，每个实例只接收其扫码确认的私聊。确认登录、选择线程、启动是三个独立动作。启动前不轮询，手机发出第一条消息前没有可用的会话令牌。

## 本机设置接口

桌面端通过 `desktop/src/shared/api/weixin.ts` 调用。账号由本机登录态决定，配对设备和云端调用不能管理通道。表中的 `:botId` 取自微信确认结果，作为 URL 路径段编码。没有默认实例。

| 请求 | 结果 |
| --- | --- |
| POST `/integrations/weixin/qr` | 空对象新增实例，传 `replaceBotId` 指定换号目标。渲染 `qrContent`，保留本地 `sessionId`。可同时新增多个实例。同一换号目标重新取码会作废上次请求 |
| POST `/integrations/weixin/qr/poll` | 每个 `sessionId` 单独轮询。收到 `verify_code` 时在下次请求体带上 `verifyCode`。过期时重新取码。只有 `confirmed` 返回 `botId` 和 `peerId` |
| DELETE `/integrations/weixin/qr/:sessionId` | 取消指定扫码，包括正在等待的确认。主动刷新新增二维码时先取消旧请求。若 `cancelled` 为 `false`，请刷新实例列表核对是否已确认 |
| PUT `/integrations/pi-channel/bindings` | 用户选定可写线程后调用 `bindWeixinThread`。固定 `weixin` 和 `direct`，实例填已确认的 Bot ID，聊天和发送者都填该实例确认的对端 ID。省略话题 |
| GET `/integrations/weixin/instances` | 列出本账号的登录、线程、状态和最近错误。没有登录时返回空数组。响应不含凭据、游标和会话令牌 |
| GET `/integrations/weixin/instances/:botId` | 查询单个实例。账号下无此实例时返回 404 |
| POST `/integrations/weixin/instances/:botId/start` | 按需加载适配器。首个有效轮询响应后显示在线。重复启动复用现有监听 |
| POST `/integrations/weixin/instances/:botId/stop` | 中止指定实例轮询，保留绑定和同步位置 |
| DELETE `/integrations/weixin/instances/:botId` | 取消该实例换号扫码，停止轮询并清除对应登录、令牌、游标和线程绑定。删除对应通道绑定也执行相同清理 |

## 实例与升级

- 微信 Bot ID 沿用通道的 `instanceId`。同一 Bot 只由一个 Mira 账号轮询。每次确认登录更新 `generation`，凭据、令牌和游标按本机账号、Bot ID 和本次登录读写。
- 新增不会覆盖已登录实例。微信返回 `binded_redirect` 时提示 `already_bound`，本机重复添加同一个 Bot 返回 409。平台拒绝时返回错误码，保留已有登录和监听。换号在新扫码确认并写入成功后才停止旧监听，需为新登录重新选择线程。
- 首次启动在 SQLite 事务内迁移旧的单账号表。原 Bot ID、对端、登录版本、凭据密文、令牌、游标及线程绑定保持不变。重复初始化不重新绑定。
- 退出本机账号或关闭服务会取消相关扫码、停止轮询。重启后逐个启动需要的实例。微信侧的授权管理仍由用户在微信内完成。

## 消息和投递

- 复用宿主 SQLite、凭据加密工具、通道收件记录和 Pi Durable。消息 ID 以精确字符串处理。仅在整批事件持久接收后保存游标。重投时跳过已入库事件，避免重复下载、执行或回退会话令牌。
- 仅从已确认的私聊读取正文和单个文件或图片。宿主将文件放入已绑定线程的现有聊天附件暂存目录，当前轮次提供工作区相对路径。正文不包含平台令牌。活动运行和审批仍服从[宿主规则](../pi-channel/README.md)。
- 入站附件上限 8 MiB，出站上限 100 MiB，实际可达大小还受平台限制。出站只接受宿主授权的字节，每次一个文件或一段文本。上传后再核对绑定和最新的 `context_token`。
- `session_unavailable` 提示用户先发一条微信消息，`login_expired` 需要重新扫码，`upload_failed` 表示文件未进入消息发送。明确的业务拒绝返回 `failed`。只有成功回执才记作 `accepted`，不代表已读。空响应、超时或回执无法解析时记作 `unknown`，不自动重发。
- 主动投递入口、工具权限和离线补投由 MPC-05 处理。MPC-06 负责设置界面、真实扫码、账号切换、静默期、文件收件和交付包验收。

## 协议依据和许可

这三个版本均采用 MIT 许可，见[来源声明](NOTICES.md)。实现仅复用协议和必要的收发行为，没有引入外部宿主或守护进程。

- [腾讯协议说明](https://github.com/Tencent/openclaw-weixin/blob/ffc7ae1686e84da944579af37f4fbef522183688/docs/protocol.md)及同版本的 `src/auth/login-qr.ts`、`src/api`、`src/cdn`、`src/messaging` 和 `src/media`。使用本人扫码、验证码、轮询、消息和 CDN 文件格式。二维码请求不上传其他 Mira 账号的登录信息。
- [Pots 微信适配器](https://github.com/Crokily/pi-durable-bot/blob/2c32cc1d33bebafa02b7665a4b37946be1b451b3/src/channels/wechat/index.ts)提供先接收后提交游标的参考。此处使用 Mira 事务收件记录，保留投递不确定状态。
- [烤派 iLink 客户端](https://github.com/uichat-mira/cloud-pi/blob/94b0beea6dd3ee915e8274db40cf60c6a3c30c7d/src/im/native/weixin.mjs)提供请求边界与私聊身份参考。扫码按腾讯新版协议用 POST，游标和会话令牌按本地账号及本次登录隔离。

## 文字菜单

发送 `/menu` 按编号选择，`0` 或 `/cancel` 退出。只有有效菜单内的编号用于选择。归档后同一扫码身份仍可使用 `/sessions` 选择其他对话或用 `/new` 新建，不能继续向归档对话提交普通消息或附件。完整命令见[宿主接入](../pi-channel/README.md)。

## 复验

在仓库根目录执行以下命令。

```sh
pnpm --dir server exec vitest run src/integrations/weixin src/integrations/pi-channel
pnpm --dir desktop exec vitest run src/shared/api/__tests__/weixin.test.ts
```

使用合成 iLink 响应、内存 CDN、本机模型替身、独立 SQLite 和真实宿主。双实例反序扫码确认，交叉收发相同消息 ID 和同名不同内容的文件，重启后按各自游标重放，停用和解绑一个实例，另一个继续收发。联调故意在提交游标时中断，重开数据库重放消息，核对模型调用次数、原件字节、审批提示和停止反馈。测试不会联系真实微信。真实账号允许的并发范围和送达情况待 MPC-06 验证。
