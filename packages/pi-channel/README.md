# Mira Pi Channel

`@ui-chat-mira/pi-channel` 是宿主进程内的通道包。只要宿主运行，启用的实例就能接收入站消息，无需先建立对话。包内没有平台 SDK、数据库、模型调用或常驻服务。

## 本地验证

在工作区根目录运行以下命令。

```sh
pnpm --filter @ui-chat-mira/pi-channel check
pnpm --filter @ui-chat-mira/pi-channel demo
```

`check` 包含独立类型检查、ESM 与声明构建、依赖边界检查、契约测试和本地演示。单独运行演示可看 [最小宿主](examples/host.mjs) 如何从包根加载模拟适配器，接收文本和附件、确认游标、原路回传并释放监听。示例只在内存里收发。

## 宿主接入

从包根导入 `createChannelManager` 和 `ChannelHost`、`ChannelAdapter` 等公开类型。实例由 `accountId`、`channel`、`instanceId` 共同标识。宿主按相同范围隔离状态和凭据，配置只携带凭据引用。

- 在 `loadAdapter(channel)` 内动态加载对应适配器。宿主启动时对已配置实例调用 `start(config)`。禁用实例不会调用加载器，重复启动复用已有连接。
- `start` 返回首次尝试后的状态。运行中用 `status(scope)` 和 `failure(scope)` 查询当前状态和错误码。更换账号绑定、机器人或凭据前先等待 `stop(scope)` 完成。宿主负责在换绑时清理旧状态。
- `start({ ...config, enabled: false })` 停用单个实例，`logout(accountId)` 关闭该账号的实例，`close()` 关闭全部并拒绝新启动。清理失败会抛错，可再次调用以重试未释放的连接。
- `onMessage` 在宿主可靠接收入站事件后才完成。适配器必须先等待 `ctx.receive(event)` 成功，再写游标。宿主按实例和事件 ID 去重，并负责线程绑定、权限与投递记录。
- 原生菜单由宿主在出站消息可选字段 `menu` 提供。适配器把平台回调转换为入站 `action`，只携带菜单 ID 和按钮键，保留原操作者和事件 ID。菜单选择和授权归宿主管理。无原生菜单的渠道继续使用普通文本。
- 入站附件可直接提供 `Attachment`，也可传 `PendingAttachment`。后者仅在宿主核实绑定、受众和事件去重后调用 `download(signal)`，返回附件或分类错误。签名地址与密钥留在适配器，宿主只接收结果。出站附件仍只传原件字节。
- 可选的 `onConnected(scope, signal)` 在每次连接就绪后通知宿主。宿主可据此恢复该实例的待发任务，取消信号触发时释放本次连接的发送入口。平台还需要会话上下文时，等上下文就绪后再恢复。
- 可选的 `message.isCurrent()` 由宿主提供，发送前校验授权。适配器完成异步上传后，在向收件人提交消息前再次校验。该回调只在进程内使用。
- 仅对已授权的目标和内容调用 `send(scope, message)`。附件传字节，无需暴露本机路径。平台接收返回 `accepted`，不表示已读。明确拒绝返回 `failed`。回执丢失或发送抛错返回 `unknown`，通道包不会自动重发。

## 适配器生命周期

`connect(ctx)` 就绪后返回连接。监听和轮询跟随本次 `ctx.signal` 取消，`close()` 等待资源全部释放。连接建立前失败由适配器清理未交付的资源。宿主回调也应响应传入的取消信号，特别是在提交状态之前。

网络断开时调用 `ctx.disconnect("network")`。若握手阶段已确认网络故障，先通知再抛错。管理器在旧连接释放后从 1 秒开始指数退避，上限 30 秒，连通后重置。适配器应关闭 SDK 自带的重复重连。认证、权限或配置错误分别报告 `unauthorized`、`forbidden`、`configuration`，修正后由宿主停用再启动。未分类的加载或连接异常停止重试，只公开错误码。

[生命周期测试](test/lifecycle.test.mjs) 验证两个账号的同名实例互不影响、旧回调失效、状态恢复和取消重连。[异常测试](test/edge-cases.test.mjs) 覆盖加载时退出、连接迟到、失去授权、投递结果未知、关闭失败重试，以及同账号两个轮询实例的清理。
