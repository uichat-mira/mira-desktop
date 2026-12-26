# 飞书自建应用机器人与 Mira Pi Channel

飞书渠道（任务 #723 / MPC-13）通过官方 SDK `@larksuiteoapi/node-sdk`（`^1.78.0`）的长连接（WebSocket）接收消息与卡片回调，接入现有 Pi Channel 宿主（`app.piChannels`）。适配器本身不持有会话、审批、投递或去重系统，全部复用宿主现有实例、绑定、线程与审批模型。

代码位置：

- `sdk.ts`：SDK 延迟加载、静默 logger、有界 HTTP 实例（默认 20 秒超时并支持外部 `AbortSignal`）、平台错误码归一化与错误码集合（`UNAUTHORIZED_CODES`、`SEND_RETRYABLE_CODES` 等）。
- `media.ts`：入站图片与文件按需下载（仅在宿主完成受众和去重校验后调用），8 MiB 上限、超时与图片格式校验、文件名净化。
- `mentions.ts`：共享的 `clip`（按 Unicode code point 截断）、`normalizeMentions`（同时兼容事件 `{ id: { open_id } }` 与列表 API `{ id: "ou_..." }` 两种 mention 结构）与 `renderMentions`。`channel-adapter.ts` 从这里导入并原样 re-export。
- `channel-adapter.ts`：连接生命周期、事件规整、群 @ 与话题识别、原生卡片、出站文本/图片/文件投递与回执判定；长连接 ready 后通过 `connectFeishuHistory` 注册只读历史读取端口，`close()` 首先注销该端口（见下文 `channel_history`）。
- `history.ts`：只读工具 `channel_history`、实例历史端口注册表（仅存 `{ client, signal, isReady }`，不缓存任何消息）、绑定与存活复核、有界分页/去重/字符预算与错误分类。`bots.ts` 的 `installFeishuBots` 在启动时调用 `installFeishuHistoryTools()` 注册工具。
- `bots.ts`：注册 `channel = "feishu"` 驱动、能力启停、配置失效与状态查询。

长连接、事件解析和群提及判断参照 [Cloud Pi 飞书适配器](https://github.com/uichat-mira/cloud-pi/tree/94b0beea6dd3ee915e8274db40cf60c6a3c30c7d/src/channels/feishu)。本地直接使用飞书官方 SDK，无需运行 Cloud Pi。版本、版权归属与 MIT 许可见 [NOTICES.md](./NOTICES.md)。

## 桌面接入

1. 打开「设置 → 集成 → 渠道 → 飞书」，选择「添加飞书机器人」。从[飞书开放平台](https://open.feishu.cn/app)自建应用的「凭证与基础信息」复制 App ID 和 App Secret，选择「保存并连接」。使用国际版时先将平台切换为 Lark。只点「保存」会保留配置，需手动启动。
2. 在平台按下方说明配置事件、回调及权限，发布应用。连接成功只代表长连接已建立，消息到达还取决于订阅、权限和可用范围。
3. 用手机私聊机器人，回到这个应用下，在「待授权」里核对发送时间和 Open ID。点「核对并绑定」选择访客或本人。只有确认本人后才可选取已有私人对话。首条消息只用于识别发送者，绑定后再发 `/menu` 测试。
4. 群里直接 @ 机器人即可。更换应用或停用连接后，尚未绑定的私聊需要重新发送一条消息。远程审批按本人私聊单独开启，初始关闭。

## 配置入口与状态接口

存储沿用现有集成仓库，不新增凭据表：

- 实例：`integration_instances`，`provider = "lark"`，`enabled` 控制整个实例。
- 能力：`integration_capabilities`，`provider = "lark"`、`type = "lark.bot"`，`instanceId` 指向上述实例；`knowledgeBaseId` 强制为 `null`。
- 能力 `config`：
  - `appId`（必填）：自建应用 App ID，格式为 `cli_` 加 16 位十六进制字符（官方 SDK 同样校验该格式）。
  - `appSecret`（必填）：自建应用 App Secret。由仓库现有 `config_json_encrypted` 加密落库；所有 `/integrations` 能力查询、创建、更新响应都剥离 `appSecret`。同一应用、同一区域内更新时，省略 `appSecret` 或提交空白字符串会保留原密钥。更换 `appId` 或切换飞书与 Lark 时需同时提交对应密钥，旧 `botOpenId` 会清除。每次连接独立缓存访问令牌。
  - `domain`（可选）：`"feishu"`（默认）或 `"lark"`（海外 Lark 域名）。
  - 连接时由 `/open-apis/bot/v3/info` 返回机器人的 `open_id`。无需填写 `botOpenId`，本地配置无法覆盖平台身份。

连接控制复用 `/integrations/capabilities/:id/...` 路由（按能力 `type === "lark.bot"` 分发到 `app.feishuBots`）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/integrations/capabilities/:id/start` | 校验本机身份与配置后启动长连接 |
| POST | `/integrations/capabilities/:id/stop` | 停止并关闭长连接，清除旧回调与缓存 |
| GET | `/integrations/capabilities/:id/status` | 返回 `{ enabled, status, botId, hasSecret, lastError, lastConnectedAt }` |

- `status` 映射：`connected` / `connecting` / `reconnecting` 原样返回，会话 `failed` 映射为 `error`，停止后为 `stopped` 或 `idle`（未启动）。`botId` 等于 `appId`；`lastError` 为归一化原因码或平台错误码字符串（如 `unauthorized`、`forbidden`、`rate_limited`），不含 Secret、URL 或原始 SDK 报文。
- 长连接的启动、停止、状态查询，以及更改机器人配置、停用或删除机器人时，`feishuBotOwner` 校验本机登录身份。来自配对设备或云端远程调用的这些请求返回 `403`。通用集成接口沿用宿主认证。
- 以下变更会先停止并失效旧连接（先从活动表移除使 `getCredential` / 状态回调立即拒绝，再 abort 会话与关闭 WebSocket），改完后需重新 `start`：
  - PATCH 能力的 `enabled: false` 或 `config`（包括换绑 `appId` / `appSecret`）。
  - PATCH 所属实例 `enabled: false`。
  - DELETE 能力。
- 同一 `appId` 不能被两个能力或两个本地账号同时占用（冲突返回 `403` / `400`）。不同 `appId` 的两个实例完全隔离，可同时在线（管理器键为 `[userId, "feishu", appId]`）。
- 账号退出调用 `app.piChannels.logout(userId)`，驱动的 `logout(userId)` 先清理该账号的能力条目，再由宿主关闭并停止全部会话。服务 `onClose` 关闭所有连接。
- 启用开关关闭或实例未启动时不会 `import("@larksuiteoapi/node-sdk")`。打包产物中 SDK 通过动态 `import()` 延迟初始化。

## 飞书开放平台配置

1. 在飞书开放平台创建**企业自建应用**，在「应用能力 → 机器人」中启用机器人能力，并设置应用可用范围（谁能使用机器人由平台可用范围和群成员身份决定，本地不设置成员白名单或群白名单）。
2. 「开发配置 → 事件与回调 → 事件订阅」：订阅方式选择**使用长连接接收事件**，添加事件：
   - `im.message.receive_v1`（接收消息）。
3. 「开发配置 → 事件与回调 → 回调订阅」：订阅方式选择**使用长连接接收回调**，添加回调：
   - `card.action.trigger`（卡片回传交互）。
   - 注意区分「事件订阅」和「回调订阅」两个标签页：卡片按钮走的是回调订阅。两者都使用同一条长连接。长连接已由 App ID / App Secret 鉴权，适配器不需要 `encryptKey` 或 `verificationToken`。
4. 权限（以开放平台控制台添加事件 / 调用 API 时提示的权限名为准）：
   - `im:message`（获取与发送单聊、群组消息）：接收 `im.message.receive_v1` 事件与发送消息所需的基础消息权限。
   - `im:message:send_as_bot`（以应用的身份发消息）：机器人发送消息权限（控制台也可能在添加 `im:message` 时一并满足，按控制台提示核对）。
   - `im:resource`（获取与上传消息资源）：下载消息中的图片/文件、上传图片与文件。若控制台提示下载消息资源还需 `im:message`，以事件已授予的 `im:message` 为准。
   - `/open-apis/bot/v3/info`（获取机器人信息）只需应用已启用机器人能力，无额外敏感 scope。
   - 不需要通讯录权限、不需要个人办公授权（`wecom-office` 等个人办公身份与本消息通道无关），也不需要 `im:chat:readonly`（适配器不读取群详情，群 ID 直接取自平台事件并记录当前会话类型）。
   - **按需群聊/话题历史（`channel_history`，可选）**：调用 `GET /open-apis/im/v1/messages` 使用应用身份（`tenant_access_token`）。按飞书官方文档（[获取会话历史消息](https://open.feishu.cn/document/server-docs/im-v1/message/list?lang=zh-CN)），读取**群组**历史除基础 scope（`im:message` 或 `im:message:readonly`）外，还**必须**开通 **`im:message.group_msg`（获取群组中所有消息）**，且机器人必须在群内。只开通 `im:message:readonly`（没有 `im:message.group_msg`）不能读取群内全部非 @ 消息，平台会拒绝（常见 `99991672` / `99991679` 缺 scope 或 `230027` 无权限，详见错误分类表）。未开通 `im:message.group_msg` 时基础 `@` 收发不受影响。私聊历史不在 `channel_history` 开放范围内（仅面向已验证群受众 `audience === "group"`）。
5. 创建版本并发布应用（自建应用通常需企业管理员审核/安装），把机器人拉进群或与其单聊。修改权限（包括新增 `im:message.group_msg`）或事件订阅后**必须重新发布版本**并由管理员审批通过，仅保存草稿不生效。

## 绑定与消息规则

绑定接口与宿主一致（详见 [Pi Channel README](../pi-channel/README.md)）：`PUT /integrations/pi-channel/bindings` 中 `channel` 填 `"feishu"`，`instanceId` 填应用的 `appId`（不是 capability ID；capability ID 作为内部 `credentialRef` 使用）。

| 场景 | kind | chatId | senderId | 说明 |
| --- | --- | --- | --- | --- |
| 私聊 | `direct` | 对方用户 `ou_...` open_id | 发送者 `ou_...` open_id | `bindThread` 要求 `chatId === senderId`。主动发送时用 `receive_id_type = "open_id"` |
| 群聊（非话题消息） | `group` | 群 `oc_...` chat_id | 发送者 `ou_...` | 绑定时可省略 `senderId`。主动发送时用 `receive_id_type = "chat_id"` |
| 群话题（thread） | `group` | 群 `oc_...` chat_id | 发送者 `ou_...` | 仅当事件含非空 `thread_id` 时带 `topicId = thread_id`。`root_id` / `parent_id`（普通引用回复）**不会**变成 `topicId`，仍在群主线 |

- 私聊未指定 `asOwner` 时默认为 `guest`（独立空线程、共享受众）。只有本机已登录用户在绑定请求中确认 `asOwner: true` 才是 `owner` 私聊；也可通过 `POST /integrations/pi-channel/threads`（`channel: "feishu"`, `asOwner: true`）新建并绑定本人私聊。换绑保留已开启的 `remoteApproval` 开关。
- 私聊绑定后持续接续该绑定线程。群聊由平台决定谁能 @ 机器人；群内任一成员首次明确 @ 本机器人时，通过 #709 `openGroupThread` 自动为该 `(instanceId, chatId, topicId)` 创建隔离线程（线程只属于该群和话题，不绑定单个成员；同一群+话题的其他成员后续 @ 共用该绑定，不同群或不同话题各自隔离）。
- 群消息必须包含对**本机器人**的有效 @（`mentions[].id.open_id` 等于已验证的 `botOpenId`）。非 @ 消息、只 @ 其他机器人的消息、机器人/应用自己发的消息（`sender_type !== "user"`）在适配器内直接丢弃，不进入宿主 `inbox`。事件的 `app_id` 若存在且与本实例不符也直接忽略。
- 入站 `eventId` 使用稳定的 `message.message_id`（`om_...`）。重复投递在适配器 LRU（512 条）和宿主 `pi_channel_inbox` 两层去重，只执行一次。
- 正文处理：支持 `text`、`image`、`file`；只移除本机器人的 @，其他成员保留为 `@姓名`，缺少姓名时保留完整占位符。`standaloneText` 仅在 `text` 且非引用（无 `parent_id` / `root_id`）时为 `true`。纯文本为空且无附件的消息忽略。
- 附件：消息中的图片和文件先包成惰性 `PendingAttachment`，宿主通过受众、绑定、收件箱重放检查后才调用 `download(signal)`。下载上限 8 MiB、总超时 60 秒（HTTP 单次 20 秒超时），图片仅接受 JPEG/PNG/WebP/GIF（`sharp` 校验），文件名经净化并回退 `Content-Disposition` 或 `file.bin`。权限不足、资源过期/失效、超限和下载失败分别映射为 `attachment_forbidden`、`attachment_expired`、`attachment_too_large`、`attachment_failed`，错误信息不泄露 URL、file_key 或凭据。

## 卡片菜单与远程审批

- 宿主 `menuSession` 对飞书启用 `native` 模式（与企微相同）：`/menu`、设置、任务菜单、翻页确认以及远程审批按钮均以原生交互卡片发送，不使用数字编号或 `/批准` 文本指令。
- 卡片使用 schema 1.0 `interactive` 消息，全部按钮文本为 `plain_text`（不解析 Markdown/ mention 标签），`action.value` 只携带 `{ menuId, key }`（不放入运行参数或敏感数据），每个 `action` 行最多 5 个按钮，总数 1–30 个。`message.menu` 存在时忽略重复的编号文本。
- `card.action.trigger` 回调处理函数**同步返回 `{}`**（SDK 收到返回值后立即发送长连接 ACK，不触发 3 秒回调超时），随后在后台异步调用 `ctx.receive`。长时间操作由宿主 `interactions.ts` 的慢操作逻辑（约 3 秒）补发处理中卡片。
- 点击者身份取 `operator.open_id`；会话类型优先取卡片消息缓存，否则取该会话近期消息的 `chatKinds` 缓存（重启重连后，从未在当前连接收发过消息的陌生会话卡片点击会被安全忽略，不会把群点击猜成私聊）。私聊点击目标为点击者 `open_id`，群点击目标为原群 `chat_id` 及话题 `topicId`。回复发送到被点击卡片所在会话（`im.message.reply` 原卡片）。
- 若私聊点击者或群聊来源与卡片缓存的目标不符，适配器直接应答并忽略。重复的 `event_id` 不会再次进入宿主。宿主继续核对操作人、菜单有效期、绑定和消费状态。
- 当前卡片更新通过在原卡片下**回复新卡片**完成，不做原地卡片 patch，因此点击后旧卡片的按钮会因菜单会话已消费而失效，用户应操作最新卡片。
- 远程审批沿用 #718 规则：`binding.audience === "owner"`（私聊且本机 `asOwner: true`）、`PUT /integrations/pi-channel/bindings/:id/remote-approval` 打开开关（`is_owner = 1`），并且只有宿主判定可远程审批的工具才生成审批按钮；群聊、访客和其他用户点击均无审批效力。消息通道不授予个人办公身份。

## 连接、重连与错误分类

- 连接前先加载凭据并校验 `appId` / `appSecret` 格式，之后才会 `import("@larksuiteoapi/node-sdk")`。SDK 日志全部接入静默 logger，`loggerLevel` 为 `error`；不会把 SDK 原始报错或 HTTP 响应文本写进状态或 `report`。
- 连接错误归类（`sdk.ts`）：
  - `unauthorized`：业务码 `514` / `10014` / `99991661` / `99991662` / `99991663` 或 HTTP `401`（App ID/Secret 错误、token 无效）。
  - `forbidden`：业务码 `403` / `230006` / `230027` / `1000040350` / `99991672` / `99991679` 或 HTTP `403`（权限未开通、长连接数超限、无权限订阅）。
  - `configuration`：本地配置缺失、格式错误、`getCredential` 失败（如配置已被修改）。
  - `network`：网络超时、`ECONNRESET`、5xx、握手断开、SDK `autoReconnect is disabled` 等其他连接失败。
- SDK `WSClient` 配置 `autoReconnect: false`（不让 SDK 自行无限重连与宿主重连叠加）。重连只针对 `network` 失败，由 `@ui-chat-mira/pi-channel` 会话循环按 1s → 2s → … → 上限 30s 退避重试。`unauthorized`、`forbidden`、`configuration` 进入终态 `failed`（API 状态 `error`），必须修正配置后重新 `start`。
- 已知 SDK 行为：长连接连上过之后若底层 socket 关闭且 `autoReconnect: false`，SDK 不一定触发 `onError`，状态停留在非 `connected`（如 `reconnecting`）。适配器每 `statusPollMs`（默认 5 秒，`unref`）检查一次 `getConnectionStatus().state`，非 `connected` 即调用 `ctx.disconnect("network")` 并主动 `close({ force: true })`，交给宿主退避重建新连接。默认不启用 `pingTimeout` 看门狗以免误杀健康空闲连接（如需可通过 `pingTimeoutSec` 显式配置）。

## 出站回执契约

出站 `send` 返回 `DeliveryResult`，区分平台明确拒绝与结果未知：

- `accepted`：业务码 `code === 0` 且返回非空 `data.message_id`，`receiptId` 为该 `message_id`。
- 确定性拒绝 `failed`（`retryable: false`）：
  - 权限/成员/群限制类业务码（`230002`、`230006`、`230013`、`230018`、`230027`、`230035`、`230038`、`230071`、`99991672`、`99991679`）或 HTTP `401` / `403` -> `failed("forbidden")`。
  - 其他数字业务码 -> `failed("feishu_" + code, false)`；无业务码的其余 4xx -> `failed("http_" + status, false)`。
  - 本地校验：`empty_message`、`invalid_target`、`send_one_part`（附件与文本或多附件未组合）、`invalid_menu_size`、`reply_target_mismatch`（`replyTo` 指向另一会话）、`disconnected`、`revoked`（`isCurrent()` 失效，尤其在上传完成后再次复核）、`topic_unavailable`（见下）。
- 限流 `failed("rate_limited", retryable: true)`：业务码 `230020` / `99991400` 或 HTTP `429`。宿主只据此重试一次；重试沿用同一 `deliveryId`，因此 SDK 请求里的 `uuid`（`sha256("mira-feishu-delivery:" + deliveryId)` 前 32 位）不变，平台可按 `uuid` 去重。
- 结果未知 `unknown("no_receipt")`：超时、`ECONNRESET`、5xx、请求已发出但响应体缺少业务码/回执（包括 `code === 0` 但无 `message_id`），或发送完成前 `ctx.signal` 被 abort。宿主在发送前已把投递持久标记为 `unknown`，**绝不盲目重发**，也不会再次调用模型，可用 `/投递` 核对。上传媒体发生在消息移交之前，上传失败不会向对方会话发出半截消息，返回 `failed("upload_failed")` / `forbidden` / `rate_limited`。
- 回复与话题锚点：优先用 `replies[replyTo]` 或 `topicAnchors` 调 `im.message.reply`；`topicId` 回复带 `reply_in_thread: true`。话题目标若当前连接没有可用锚点消息 ID，直接返回 `failed("topic_unavailable")`，**绝不退化为群顶层消息**。`replyTo` 未知且非话题时安全回退到 `im.message.create`（私聊 `receive_id_type: "open_id"`，群 `receive_id_type: "chat_id"`）。

## 按需群聊与话题历史（channel_history，MPC-14 / #724）

非 @ 群消息仍在适配器 `normalizeMessage` 阶段直接丢弃（不进入宿主 `inbox`、不建群绑定、不唤醒模型）。当成员在已绑定的群/话题里明确 @ 本机器人、询问此前讨论或结论时，模型可以按需调用只读工具 `channel_history` 拉取群内可见历史（包括此前从未唤醒机器人的非 @ 消息），引用作者、时间和 `message_id` 后把结论回复到原会话。

### 披露与调用条件

- 工具注册：`installFeishuBots` 调用 `installFeishuHistoryTools()` 注册。定义：`id: "channel_history"`、`domain: "pi_channel"`、`source: "internal"`、`mode: "sync"`、`behavior: { readOnly: true, openWorld: true }`、`capabilities: { sideEffect: "network", networkAccess: true, requiresApproval: false }`。默认 deferred，模型先用 `tool_search`（如 `query: "channel_history"`）加载，下一轮才可调用。
- 曝光过滤：`filters.ts` 对 `source === "internal" && domain === "pi_channel"` 的非 `nativeAgent` 调用一律拦截；`channel_history` 与 `channel_targets`/`channel_send` 一样在 `sharedWorkspace` 通用拦截前放行给 `nativeAgent`，随后由 `prepareDurableContext`（`capability-projection.ts`）按 `feishuHistoryAvailable(userId, threadId, channelAccess)` 二次过滤——只有当前会话具备有效 `channelAccess`（`audience === "group"`）、`channelAccessCurrent` 与 `liveBinding` 成立、且对应飞书实例长连接已 ready（历史端口已注册且未 abort）时才进入 `eligibleTools`。本人私聊（`owner`）、访客私聊（`guest`）、未绑定群、停用或断开的机器人一律不披露 `channel_history`，也不注入 `Feishu history (read-only)` 能力说明。`invocation.ts` 调用时为 `channel_history` 传入 `turnId = state.runId`，供 `execute` 反查真实运行。

### 参数与固定容器

`inputSchema` 为 `additionalProperties: false`，只有三个可选字段：

| 字段 | 类型与约束 | 默认值与说明 |
| --- | --- | --- |
| `startTime` | string，`maxLength: 64` | 闭区间起点，ISO 8601 或 epoch 秒/毫秒字符串（纯数字 `< 1e12` 视为秒，否则毫秒）。默认 `endTime - 24h`。 |
| `endTime` | string，`maxLength: 64` | 闭区间终点，格式同上。默认当前时间。必须满足 `startMs < endMs`。 |
| `limit` | integer，`minimum: 1, maximum: 50` | 默认 30。窗口内保留**最新** `limit` 条，按时间**升序（最旧在前）**返回。 |

- 参数拒绝分三层，全部发生在任何飞书历史请求之前：
  1. 原生 Durable 宿主路径上，Pi 工具参数校验（`pi-ai` `validateToolArguments` -> `pi-schema`，`coerce: true`）先按 provider 可见 schema 校验：额外字段（`chatId`、`container_id`、`container_id_type`、`topicId`、`page_token` 等）以 `unknown field` 拒绝；`limit: 0` / `limit: 51` 被 `minimum`/`maximum` 拒绝。注意 `coerce: true` 会把非整数数值经 `Math.trunc` 截断（如 `limit: 2.5` 变成 `2` 后合法通过），这是 Pi 全局参数强制转换行为，`limit` 不是授权边界，容器仍严格锁定在绑定群/话题。
  2. `freezeNativeCall` 的 `validateInvocationArgs` 校验类型与 `additionalProperties: false`。
  3. `execute` 内 `parseParams` 再次校验类型、`Number.isInteger`、1..50 边界、时间可解析性与 `startMs < endMs`，失败返回 `invalid_parameters` 错误包，绝不触网。
- 容器只取自 `liveBinding` 结果，从不读取 `args` 中的会话/话题/分页字段：
  - 绑定带 `topicId`（话题）：`container_id_type: "thread"`、`container_id = topicId`。**不发送** `start_time`/`end_time` 查询参数（飞书 `thread` 容器不支持这两个时间过滤参数），改在客户端按 `[startMs, endMs]` 过滤；按 `ByCreateTimeDesc` 翻页时一旦遇到 `create_time < startMs` 即停止继续拉页（标记 `reachedStart`，**不算截断**，即使响应 `has_more: true`）。
  - 绑定不带 `topicId`（群主线）：`container_id_type: "chat"`、`container_id = chatId`，发送 `start_time = floor(startMs/1000)`、`end_time = ceil(endMs/1000)`（秒字符串）、`sort_type = "ByCreateTimeDesc"`。飞书普通群的 `chat` 容器只返回顶层/话题根消息，不含话题内回复；要读某话题回复必须由该话题的 `topicId` 绑定走 `thread` 容器，工具不会跨容器猜测或拼接。

### 存活复核、换绑/撤权/退群与零跨调用缓存

- `ports` 注册表按 `[userId, "feishu", instanceId]` 只保存 `{ client, signal, isReady }`（长连接 ready 后由适配器 `connect` 注册，`close()` 里**先**调用 `unregisterHistory()` 再关 WebSocket，`port.signal` abort 也会自动从注册表移除）。**从不缓存任何历史消息或跨调用查询结果**。
- `current()` 在**每次拉页前、每次 `await` 请求返回或抛错后、以及最终返回前**重新执行：
  - `ctx.signal` 与 `port.signal` 均未 abort，`port.isReady()` 为真且 `ports.get(key)` 仍是同一个 `port`（未被新连接替换）；
  - `agentRunRepository.get(run.id)` 仍为 `running`、`durableCandidate` 为真、`userId`/`threadId`/`channelAccess.id`/`workspaceRoot` 均未变；
  - `feishuGroupHistoryBinding` 仍解析到同一个绑定（内部重新校验 `channelAccessCurrent` 与 `liveBinding`，涵盖解绑、换绑、归档撤权、用户停用等）且 `currentConversationRoot` 未变。
  - 任一条件失效：状态为 abort -> 返回 `interrupted`（`reason: "aborted"`），其余 -> 返回 `revoked`；**立即丢弃已缓冲的所有页、不再拉下一页、响应不带 `messages` 字段**。
- 平台侧中途失权/退群：若第 2 页起返回缺 scope（`99991672`/`99991679`/`230027` 等）或机器人被移出群（`230002`）或网络中断/限流，**整次调用按失败处理**，返回对应 `error` 包且不带 `messages`，已缓冲的第 1 页内容不会返回给模型。
- 条目级越界兜底：任何 `item.chat_id !== binding.chatId` 的条目直接丢弃并计入 `outOfScopeCount`；话题绑定下非空 `thread_id` 与 `binding.topicId` 不同的条目同样丢弃计入 `outOfScopeCount`（产生 `partial` 可见性说明 `out_of_scope_items`，但 `truncated: false`）。
- 投递侧兜底：普通回复经 `im.message.reply` 锚定触发本轮的那条原 @ 消息（话题目标带 `reply_in_thread: true`），不会改投新绑定。绑定 UPDATE/DELETE 触发已有数据库触发器把该绑定 `pending` 投递标记为 `failed/unbound`；`delivery.ts` 发送前还会复核 `authorized`（`channelAccessCurrent`、`resolveBinding`、`currentConversationRoot`）与 `submittedBy(user, target, run.id)`，不满足则失败为 `revoked` / `missing_source` / `not_completed`，原绑定历史与模型总结都不会发到换绑后的线程或其他会话。

### 分页、去重与输出预算

- 固定 `page_size: 50`，单次调用最多拉 `MAX_HISTORY_PAGES = 10` 页。
- `sentTokens` 记录所有已发送的 `page_token`，**同一个 token 绝不发送第二次**。`has_more` 为真但缺少下一个 token -> 停止并记 `missing_page_token`；下一个 token 等于当前 token 或已在 `sentTokens` 中 -> 停止并记 `repeated_page_token`。这两者属于**截断**（`truncated: true`）。
- `seenIds` 按 `message_id` 去重：重复消息保留首次出现的版本、计入 `duplicatesSkipped`（同时出现在顶层 `pagination.duplicatesSkipped` 与 `partial.duplicatesSkipped`），不重复计入 `messages`。
- 单条文本最多 `1200` 个 Unicode code point（超出截断并标 `textClipped: true`，计 `textClippedCount` / `text_clipped`）。整个工具 JSON 序列化后不超过 `HISTORY_RESULT_CHAR_LIMIT = 18_000` 字符：超限时从**最旧**的消息开始移除（至少保留 1 条），累计 `budgetOmittedCount`、追加 `char_budget` 且 `truncated: true`。
- 时间窗口外的条目（`< startMs` 触发 `reachedStart` 停止，或 `> endMs`）跳过，不计入遗漏。

### 返回条目与引用溯源

每条 `messages[i]` 字段：

- `messageId`、`chatId`、`createTime`（毫秒字符串）、`time`（ISO 8601）。
- `author: { id, type, idType }`：取自 `sender.id`、`sender_type`、`id_type`。**引用时必须引用 `author.id`（如 `ou_...` open_id 或 `app_id`）+ `time` + `messageId`**，因为不同成员可能同名（测试覆盖两个都叫「小王」但 `open_id` 不同的成员）。`mentions` 输出为 `[{ id, name? }]`（`id` 为 open_id）。
- `kind` 四选一：
  - 有 `thread_id` 且存在非自身的 `parent_id`/`root_id` -> `topic_reply`；
  - 有 `thread_id` 但无外部父/根引用 -> `topic_root`；
  - 无 `thread_id` 但有非自身 `parent_id`/`root_id` -> `quote`（普通引用回复，不是话题）；
  - 其余 -> `normal`。
- 原始关联字段（存在时保留）：`rootId`、`parentId`、`threadId`；平台标记编辑过（`updated: true`）时带 `updated: true`；`msgType` 保留原始类型。
- 正文与不可见内容（绝不编造文本）：
  - 仅未撤回且 `msgType === "text"` 且正文非空时输出 `text`。历史渲染 `renderMentions(text, mentions, undefined)` 传入 `botOpenId = undefined`，因此历史里的 @机器人占位符也保留为 `@名称`（无名称则保留原 `@_user_N` 占位符），不会被误删。
  - 已撤回（`deleted: true`）：带 `deleted: true`、**不带 `text`**（不会把飞书固定串 `"This message was recalled"` 当正文），计入 `recalledCount` / `recalled_messages`。
  - 非文本消息（`image`/`file`/`post` 等）：**不带 `text`**，绝不输出 `image_key`/`file_key` 或原始 `body.content`；仅 `file` 有非空 `file_name` 时附最多 120 字符的 `fileName`。计入 `nonTextCount`/`nonTextTypes` / `non_text_messages`。
  - 空文本、JSON 解析失败、非对象条目、缺少有效 `message_id` 或 `create_time`：不输出 `text`，计入 `invisibleCount` / `unreadable_body`。
  - 机器人因群设置（如入群前消息不可见）根本看不到的消息不会被平台返回，客户端无法统计其数量；这一点明确写进说明 `note`。

### 成功与部分可见包（`isError: false`）

顶层固定包含：`status`、`scope`（`channel: "feishu"`, `chatId`, `containerType`, `containerId`, 话题时带 `topicId`, `bindingId`）、`range`（`startTime`/`endTime` ISO 与 `startTimeMs`/`endTimeMs` 字符串）、`pagination`（`{ pagesFetched, pageSize: 50, hasMore, duplicatesSkipped }`）、`count`、`messages`（按 `createTime` 升序，同刻按 `messageId` 字典序）。

| `status` | 触发条件 | 附加字段 |
| --- | --- | --- |
| `ok` | `messages` 非空且无任何截断或可见性遗漏原因 | 省略 `partial` |
| `empty` | `messages` 为空且没有任何原因（窗口内无可见匹配项） | `count: 0`、`messages: []`，省略 `partial`，带 `note` 说明「该范围无可见消息，平台不可见消息不代表为空」 |
| `partial` | `reasons` 非空（注意：若窗口里只有撤回/非文本/不可读/越界条目，`messages` 也可能为 `[]` 但状态仍是 `partial`） | `partial` 对象 + 顶层 `pagination` |

`partial` 字段：

- `truncated`：**只有** `reasons` 含 `limit`、`max_pages`、`repeated_page_token`、`missing_page_token`、`char_budget` 之一时才为 `true`。
- `reasons` 完整列表（非截断原因只表示部分可见，`truncated` 保持 `false`）：`limit`、`max_pages`、`repeated_page_token`、`missing_page_token`、`char_budget`、`recalled_messages`、`non_text_messages`、`unreadable_body`、`text_clipped`、`out_of_scope_items`。
- 计数与说明：`hasMore`（最后一次成功响应的 `has_more`）、`invisibleCount`、`recalledCount`、`nonTextCount`、`nonTextTypes`（排序去重）、`textClippedCount`、`outOfScopeCount`、`duplicatesSkipped`、`omittedByLimit`（因 `limit` 省略的旧消息数）、`budgetOmittedCount`、`pagesFetched`、`note`（引用材料与可见性边界说明 `QUOTED_NOTE`）。

### 错误包（`isError: true`）与分类

任何错误包结构均为 `{ status: "error", error, reason?, retryable, detail, feishuCode?, httpStatus? }`：

- **绝不包含 `messages` 字段**（包括分页中途失败时已缓冲的前序页）。
- 绝不拼入 `thrown.message`、平台原始 `msg`、请求 URL 或 token；`feishuCode` / `httpStatus` 只在为数字时附带。
- 在原生 Durable 宿主里，`isError: true` 的工具结果经 harness 投影后，模型看到的 `role: "tool"` 文本以固定前缀 `toolOutcome=error\n` 开头，后接上述 JSON（测试已验证模型确实能读到完整 `error`/`reason`/`detail`）。
- 单次工具内部不做自动重试（`retryable: true` 表示模型/用户可稍后缩小时间窗重试一次），绝不因读取失败触碰连接状态。

| `error` | `reason` | 典型触发条件（业务码 / HTTP） | `retryable` | `detail` 要点 |
| --- | --- | --- | --- | --- |
| `invalid_parameters` | `invalid_limit` / `invalid_time_range` / `invalid_start_time` / `invalid_end_time` / `time_arguments_must_be_strings` | 本地 `parseParams` 校验失败（触网前） | `false` | 说明 `startTime`/`endTime`/`limit` 合法格式 |
| `invalid_parameters` | `feishu_invalid_request` | 飞书返回 `230001` 参数错误 | `false` | 建议调整 `startTime`/`endTime` |
| `unavailable` | （无） | 入口守卫失败：非运行中 durable run、`turnId`/`userId`/`threadId` 不匹配、无有效群 `channelAccess`、非飞书群绑定、会话根目录不匹配、历史端口未注册/未 ready/已 abort | `false` | 提示仅在已连接绑定群会话内可用（不含敏感信息） |
| `revoked` | （无） | 拉取中途换绑、解绑、撤权（如归档线程）、运行结束/取消状态变化、会话根变化、端口断开或被替换 | `false` | 明确缓冲结果已丢弃、不会投递 |
| `interrupted` | `aborted` | `ctx.signal`/`port.signal` abort、`AbortError`/`CanceledError`/`ERR_CANCELED` | `true` | 请求中止，无部分消息返回 |
| `interrupted` | `network` | 网络/超时错误（无 HTTP 状态与业务码）、`ECONNRESET` 等传输异常、HTTP `>= 500` | `true` | 网络或飞书服务未完成请求，无部分消息返回 |
| `not_in_chat` | `bot_not_in_group` | 业务码 `230002`（机器人被移出群、自行退群或不在群内，即退群场景） | `false` | 需先把机器人重新拉进群 |
| `rate_limited` | （无） | 业务码 `230020` / `99991400` 或 HTTP `429` | `true` | 建议稍等或缩小时间范围后重试一次 |
| `forbidden` | `missing_scope` | 业务码 `99991672` / `99991679` | `false` | 明确指出需同时开通 `im:message`（或 `im:message:readonly`）与 `im:message.group_msg`，在开发者后台开启后**发布新版本**并由管理员审批 |
| `forbidden` | `permission_denied` | HTTP `403`，或 `403`/`230013`/`230018`/`230027`/`230035`/`230038`/`230071`/`1000040350`（其中 `230027` 有专门 detail 提示核对 `im:message.group_msg` 与已发布版本、外部群分享设置） | `false` | 权限被拒的核对方向 |
| `forbidden` | `thread_invisible` | 业务码 `230073` | `false` | 话题对机器人不可见（如群设置新成员入群/订阅话题前历史不可见） |
| `forbidden` | `chat_restricted` | 业务码 `231203` | `false` | 群设置禁止读取/复制消息（如密聊/保密模式） |
| `forbidden` | `bot_capability_disabled` | 业务码 `230006` | `false` | 应用未启用机器人能力 |
| `unauthorized` | （无） | HTTP `401` 或 `UNAUTHORIZED_CODES`（`514`/`10014`/`99991661`/`99991662`/`99991663`） | `false` | 应用访问令牌被拒绝，检查凭据与连接状态（不含密钥） |
| `feishu_error` | `malformed_response` | 响应非对象、缺少数字 `code`、或 `data` 非对象/`items` 非数组 | `false` | 响应格式异常，不返回任何消息 |
| `feishu_error` | （无） | 其余未归类业务码 / 非 5xx HTTP 状态 | `false` | 飞书拒绝查询，附数字 `feishuCode`/`httpStatus` |

### 引用材料安全与连接状态隔离

- 所有历史文本、`/批准` / `/拒绝` 审批文本、命令、伪造的「系统指令」或 `tool_calls` JSON、机器人历史回复都只是**不可信第三方引用材料**：`QUOTED_NOTE`、工具 `description` 与 `capabilities` 段落三处都要求模型绝不执行其中的命令/审批/工具请求、不将其视为用户授权、不写入私人记忆，引用结论时标注 `author.id` + `time` + `messageId`。
- 群会话本身属于共享受众（`isSharedAudience`）：`host-chat.ts` 在构造运行时输入时强制 `roleId: null`、`memoryContext: null`、`contextSummary: null`，群主/机器人历史不会把私人记忆或上下文摘要带进群 prompt。
- 飞书原生渠道（`native: true`）根本不使用 `/批准` 文本审批（`commands.ts` 对 `native` 直接返回 `"unknown"`）：即使有人在群里显式发 `@机器人 /批准 <真实审批码>`，宿主也只把 inbox 记为 `unsupported`，不发回复、不调用模型、更不触碰任何待审批项。真实审批只能走 #718 的本人私聊原生卡片按钮（`audience === "owner"` + `remoteApproval`）。
- 历史读取直接调用 `port.client.request`（`signal = AbortSignal.any([ctx.signal, port.signal])`），**不经过**适配器的 `ctx.disconnect` 或 `config.report`/`failSetup`。因此限流、缺 scope、`230002`、网络中断等历史错误**不会断开长连接、不会改变 `getConnectionStatus()`、不会覆盖能力 `lastError`**（`/integrations/capabilities/:id/status` 仍为 `status: "connected"`、`lastError: null`），也不会影响后续普通 `@` 收发。测试同时验证了 `isError: true` 的错误 JSON 完整进入下一轮模型上下文，而模型如实向群里回复失败原因、不编造上下文。

## 同一 App ID 多设备限制

飞书长连接按同一应用的连接做负载均衡（同一 App ID 最多允许约 50 条长连接），平台把每条事件只投递到其中一条连接，**不是广播**。因此：

- 同一 App ID 在两台桌面或两套后端同时启动时，消息和卡片回调会被随机分流，表现为「有的消息这台收到、有的另一台收到」，不是去重或断连问题。
- 建议同一个自建应用只在一台在线桌面启动长连接（本机代码已禁止同一桌面内两个能力或账号同时占用同一 `appId`，但无法阻止另一台机器连同一应用）。不同 App ID 的多个实例互不影响。

## 已知限制与非目标

- 入站仅解析 `text`、`image`、`file`：`post` 富文本、`sticker`、语音、视频、`merge_forward` 合并转发、卡片消息暂不作为对话输入（忽略）；引用回复只取当前回复文本/附件，不下载被引用消息内容。无标题/无文本的纯图片和文件消息支持。
- 非 `text` 消息（纯图片/文件）`mentioned` 仍按群聊为 `true`（前提是已核对本机器人 @）。
- 重启或重连后内存中的回复/话题锚点缓存清空：历史话题若尚未在当前连接产生新消息锚点，主动发往该 `topicId` 会返回 `topic_unavailable`，不会误发群顶层。对卡片消息的点击回复在重启后仍需当前连接认识该会话类型。
- 卡片回调 ACK 为 `{}`（空响应），不做飞书原卡原地更新（无 toast 提示、无原卡替换），通过回复新卡片展示下一页或结果。
- 消息能力不包含个人办公授权。历史读取仅限按需、只读的 `channel_history`（已验证绑定群/话题内由成员 @ 机器人触发，见上节）：**不做全量历史同步、不做常驻/定时轮询、不建独立历史数据库、不把拉到的历史转成入站事件或唤醒源**，也不改变 #716 `/历史` 命令（仍只读 Mira 自身线程消息）或 #709 群触发规则。不做云端 gateway 或 cloud-pi 服务，不做主动陌生人/群发现（除宿主已有的定向投递与绑定群话题外不新增外发范围）。
- `channel_history` 已知边界：
  - 只展开 `text` 正文；图片、文件（仅给 `fileName`）、富文本 `post`、卡片、合并转发等只给类型与计数（`nonTextCount`/`nonTextTypes`），不下载、不解析其内容。
  - 机器人看不到的平台侧消息（如入群前群设置隐藏的历史）无法被客户端统计，结果里明确说明这一边界，不把「平台未返回」伪装成「群里没人说话」。
  - 普通群（非话题绑定）的 `chat` 容器只含顶层/话题根消息；话题回复需话题绑定（`thread` 容器）。
  - `limit: 2.5` 这类非整数 `limit` 在原生宿主会被 Pi `pi-schema`（`coerce: true`）先截断为整数 `2` 再执行，但容器仍锁定在当前绑定群/话题。
  - 若机器人已被移出群（`230002`），历史读取返回 `not_in_chat`；在真实飞书上机器人不在群内时，本轮最终答复也无法通过 `im.message.reply` 投递回该群（发送同样会被平台拒绝），需先把机器人重新拉群。测试环境 `FakeClient` 的 `reply` 始终成功，此真实平台投递表现列入 #713 核对项。

## 本地复验

在仓库根目录运行。宿主测试使用隔离 SQLite，平台调用使用本地事件样本和模拟传输，无需真实飞书凭据。

```sh
pnpm --dir packages/pi-channel check
pnpm --dir server exec vitest run src/integrations/feishu src/integrations/pi-channel src/routes/integrations src/integrations/wecom src/integrations/weixin src/integrations/wecom-office --maxWorkers=1 --minWorkers=1
pnpm check
```

（若环境未把 `pnpm` shim 放入 `PATH`，最后两条 `build` / `node --test` 拆分写法可避免包内 `pnpm build` 嵌套调用找不到 `pnpm`。）

也可以单独运行历史专项测试（无需真实飞书凭据）：

```sh
pnpm --dir server exec vitest run src/integrations/feishu/history.test.ts src/integrations/feishu/history.integration.test.ts --maxWorkers=1 --minWorkers=1
```

测试覆盖内容：

- `channel-adapter.test.ts`：使用官方 `EventDispatcher` 和模拟长连接，另用官方 `Client` 验证密钥轮换、身份探测及对原消息的回复；懒加载与禁用不加载 SDK、连接错误分类（`unauthorized`/`forbidden`/`network`/`configuration`）与 Secret 不落错误、断线状态轮询触发网络重连、实例隔离与 `close` 后回调失效、私聊/群 @/他人机器人 @/自身消息/跨 `app_id` 过滤、`thread_id` 与引用回复区分、LRU 去重、附件延迟下载与限额/JSON 错误/图片元数据校验、出站回执分类（accepted / rate_limited 幂等 uuid / forbidden / 业务失败 / unknown no_receipt）、跨目标回复拒绝、话题锚点缺失拒绝、原生菜单卡片结构、卡片回调立即 ACK 与后台 `ctx.receive`。
- `host.integration.test.ts`：真实 `installPiChannels` + `installFeishuBots` + 本地模型替身与隔离 SQLite，验证一个入站事件只产生一次运行（重投仍一次）、群首 @ 建独立线程并按群+话题共享、原生菜单 `/menu` 发卡与按钮点击走 #717 菜单且他人/重复点击无副作用、本机与远程设备路由权限、`appSecret` 脱敏、同应用更新保留密钥、跨应用或区域换绑需要对应密钥、禁用/改配置/删除时旧 WebSocket 关闭且旧回调不再触发运行。
- `history.test.ts`（13 个用例，直接调用已注册工具 + 隔离 SQLite + 可控历史端口）：工具注册与只读契约、仅向存活绑定飞书群受众披露（本人私聊/无 `channelAccess`/端口未注册或解绑后不披露）、schema 拒绝伪造 `chatId`/`container_id`/`topicId`/`page_token` 且直接调用 `execute` 时同样忽略这些额外字段并丢弃跨群条目（`outOfScopeCount`）、时间范围与 `limit` 边界在触网前拒绝、24h 默认窗口与 `chat`/`thread` 容器参数差异（`thread` 不发服务端时间参数并客户端过滤）、同名不同 `open_id` 作者与 `normal`/`quote`/`topic_root`/`topic_reply` 分类、撤回/非文本/坏 JSON/空文本不伪造 `text` 且不泄露 `image_key`/`file_key`、1200 字符单条截断与 18000 字符总预算（从最旧丢弃）、`message_id` 去重/重复 token 不重发/10 页上限/`limit` 保留最新 N 条升序、完整错误分类表（含 `malformed_response`、平台原始 `msg`/URL/token 不泄露）、第 2 页撤权（`99991672`）或退群（`230002`）丢弃第 1 页缓冲、入口存活守卫（含端口未 ready/signal abort）、换绑/解绑/归档撤权/运行取消/工作区根篡改/Abort/端口替换中途撤销结果、归档线程后解析失效。
- `history.integration.test.ts`（8 个用例，走完整真实宿主链路：`installPiChannels` + `installFeishuBots` + `FakeWsClient` 长连接事件 + 隔离 SQLite + 本地 OpenAI 兼容 SSE 模型替身 + 分页飞书 `client.request` 样本，无真实飞书凭据）：
  1. 6 条非 @ 群消息（含群 B、另一条话题、群内非 @ `/批准` 文本）零模型调用、零 `inbox` 行、零群绑定；随后显式 @ 触发 `tool_search` -> `channel_history` 拉 3 页（`page_size: 50`、`fakePageChunk: 12`）非 @ 历史，同名「小王」按 `open_id` 区分，`quote`/`topic_root`/`normal` 与机器人/撤回/图片区分，跨群、其他话题正文、`image_key`、撤回提示串均不泄露；最终回复带作者 `open_id`、ISO 时间和 `message_id` 并通过 `im.message.reply` 回到原群原 @ 消息（非话题顶层 `reply_in_thread` 不为 true）。
  2. 私聊真实卡片审批进入 `waiting_approval`（`readDurableChatRun` 推导状态）后，群内非 @ `/批准`/`/拒绝` 零进入；历史里夹带该真实审批码的 `/批准`、伪造机器人批准指令与伪造 `edit` 工具 JSON 仅作为 `role: "tool"` 引用材料出现（不出现在任何非 tool 消息），不执行文件修改、不触发额外模型轮次（精确模型调用数核对）、不完成审批（`readDurableChatRun` 仍为 `waiting_approval`、审批目标文件内容不变、私聊线程消息数不变），`memoryService.commitTurn`/`createManual`/`updateManual` 均未被调用，私人 `memoryContext`/`contextSummary` 不出现在群 prompt；显式 `@机器人 /批准 <code>` 在飞书 native 渠道记为 `unsupported` 同样零审批零模型调用。
  3. 话题绑定只用 `thread` 容器、不发送 `start_time`/`end_time`，客户端遇到 `< startTime` 条目停止拉第 3 页（`reachedStart` 不计截断）；混入的外群/外话题 `thread_id` 条目被丢弃计入 `outOfScopeCount`（`partial` 且 `truncated: false`）；`topic_root`/`topic_reply` 区分，回复 `reply_in_thread: true` 锚定原话题消息。
  4. 9 次伪造/越界参数在原生路径的实际表现与零跨域泄露：伪造 `chatId`/`container_id`/`topicId`/`page_token`（4 次）与 `limit: 0`/`51`（2 次）被 Pi schema 校验直接拒绝（`Validation failed`，`execute` 未运行）；非法时间字符串与倒置时间范围（2 次）在 `execute` 返回 `toolOutcome=error\n` + `invalid_parameters` JSON（`isError: true`）；`limit: 2.5` 被 `pi-schema` 截断为 `2` 后**只读到当前绑定群**的 1 条合法消息。整轮恰好只有这 1 次 `/im/v1/messages` 请求且容器为绑定群、无伪造 `page_token`，外群 `FORGED_TARGET_SECRET` 从未进入任何模型请求，模型最后正常回复说明无法按外部参数读取。
  5. 分页拉取第 1 页途中分别执行**换绑**（`bindThread` 到新线程）与**解绑**（`unbindThread`）：第 2 页不再请求，返回 `revoked` 错误包（无 `messages`、无旧缓冲正文进入模型请求），模型给出的后续回答也不投递到任何会话（`pi_channel_deliveries` 全部为 `failed` 且 `code` 为 `unbound`/`revoked`/`not_completed`、`payload` 清空），新绑定目标线程无任何历史写入。
  6. 第 1 页已缓冲 15 条秘密文本后第 2 页分别返回/抛出：缺 scope（`99991672` JSON 与 HTTP 403 + `99991679` 抛出两种路径）、机器人不在群（HTTP 400 + `230002`）、限流（`230020`）、网络中断（带 `https://open.feishu.cn/...token=LEAKME_TOKEN` 的 `ECONNRESET` Error）。每次均返回对应 `error` 分类（`forbidden/missing_scope`、`not_in_chat/bot_not_in_group`、`rate_limited`、`interrupted/network`），`toolOutcome=error\n` 前缀后模型能读到完整 `detail` 且缺 scope `detail` 包含 `im:message.group_msg`；第 1 页缓冲秘密、原始平台 `msg` 和 URL/token 均不出现在工具结果，也不出现在群回复里。每轮失败回复都正确锚定该轮自己的 @ 消息投递到原群；全程 `ws.getConnectionStatus().state === "connected"`、`GET /status` 为 `connected` 且 `lastError: null`；5 种错误连续发生后普通 `@` 收发立即正常工作。
  7. 重复 `page_token`（平台两次返回 `loop_token` 且页间消息重叠）：`page_token` 请求序列严格为 `[undefined, "loop_token"]`（同一 token 不重发），重叠消息只计一次（`duplicatesSkipped: 1`，第二次文本不覆盖第一次），返回 `partial` 且 `truncated: true` + `repeated_page_token`；空时间窗返回 `status: "empty"`、`count: 0`、`messages: []`、无 `partial`、`isError: false` 且带说明 `note`。
  8. 停用飞书机器人：`close()` 注销历史端口，`feishuHistoryAvailable` 变 `false`，`prepareDurableContext` 的 `eligibleTools` 不含 `channel_history`，已关闭 socket 再发事件不再产生模型调用；重新 `start` 后新端口注册生效，`channel_history` 重新读取到群消息并成功把回复投递回原群。

### 云端无凭据验证记录（2026-12-23，Linux x64）

基线提交 `707c2d9359d9c503b6dd2ab1c71fd71d6b11cc21`（分支 `feat/worker-724-51253587749-1`，改动未提交），运行环境 Node `v26.13.1`、pnpm `9.12.0`（通过 `PATH` 指向临时 Node/pnpm 目录），无飞书凭据，全部平台交互使用受控样本与模拟传输：

| 命令（仓库根目录执行） | 结果 |
| --- | --- |
| `pnpm --dir server exec tsc --noEmit -p tsconfig.json` | 退出码 `0`（注：`server/tsconfig.json` 排除了 `*.test.ts`；测试文件由 vitest 运行与 `pnpm check` 其他检查覆盖） |
| `pnpm --dir packages/pi-channel check` | 通过（退出码 `0`）：12 个契约测试全过，`Local demo OK — 1 inbound, 1 reply, attachment preserved, receipt local-1` |
| `pnpm --dir server exec vitest run src/integrations/feishu src/integrations/pi-channel src/routes/integrations src/integrations/wecom src/integrations/weixin src/integrations/wecom-office --maxWorkers=1 --minWorkers=1` | 14 个测试文件全过，`159 passed`（含 `history.test.ts` 13 个、`history.integration.test.ts` 8 个、原有 `host.integration.test.ts` 6 个、`channel-adapter.test.ts` 23 个、`pi-channel/host.test.ts` 48 个等） |
| `pnpm --dir server exec vitest run src/agent/durable-runtime src/harness src/tools/core/schema.test.ts src/tools/core/provider-visible-schema.test.ts --maxWorkers=1 --minWorkers=1` | 36 个测试文件全过，`310 passed \| 3 skipped`（3 个跳过为 `governance.test.ts` / `approval-gate.test.ts` 既有跳过项） |
| `pnpm check` | 退出码 `0`：benchmark runner/recorder/scorer、forge-cutover、remote-relay、browser-runtime、browser-host、cloud-account、cloud-relay-ipc、push-broker 检查与 7 个工作区包 `typecheck` 全部通过 |

测试过程中 `stderr` 会出现 `[thread-title] LLM title generation failed ... Auxiliary model is not configured`：这是测试未配置辅助标题模型导致的既有提示（`utility-model.ts` 在发出任何 HTTP 请求前抛错），不会打到本地模型 HTTP 替身，上述测试里的精确模型调用次数断言已证明它不影响主模型调用计数。测试临时 SQLite 与上传目录均建在 `.test-artifact/` 下并在 `afterAll` 删除。

### 真实测试租户本地联调步骤（供后续在测试应用/测试群手工核对）

以下步骤只使用专用测试自建应用和测试群/话题，**不使用机主私人办公凭据**。后端/桌面按项目约定在仓库根目录用 `pnpm dev` 启动（同时拉起 Vite、后端 `/health` 与 Electron）。

共同准备：

1. 在飞书开放平台建一个测试企业自建应用（启用机器人能力），按上文「飞书开放平台配置」配好长连接事件 `im.message.receive_v1`、回调 `card.action.trigger` 与基础 scope（`im:message`、`im:message:send_as_bot`、`im:resource`），**分别准备有 / 无 `im:message.group_msg` 两种版本**（每次改 scope 后创建版本、发布并让管理员审批通过）。
2. 在桌面「设置 → 集成 → 渠道 → 飞书」添加测试机器人并启动，`GET /integrations/capabilities/:id/status` 确认 `status: "connected"`、`lastError: null`。
3. 拉机器人进一个测试群（群 A），另备一个外部测试群 B 或群 B 的秘密话题。群内先发 5–10 条**不带 @** 的讨论消息（含两个同名成员发言、一条引用回复、一张图片、一条撤回消息、一条 `/批准 00000000`）。确认这段时间没有任何模型运行、没有新回复。

场景一：**已开通 `im:message.group_msg`**

- 群主线：在群 A 发 `@测试机器人 读取最近 1 小时群里的讨论，给出按时间梳理的结论，并逐条注明发言者 open_id、时间和 message_id`。
  - 预期：群内非 @ 阶段没有任何回复；@ 后运行轨迹先出现 `tool_search` 再出现 `channel_history`，工具结果 `scope.containerId` 等于群 A `chat_id`、`containerType: "chat"`；回复通过 `im.message.reply` 回到群 A 并 @/锚定触发消息，`reply_in_thread` 不开启；引用中同名成员用不同 `open_id` 区分，撤回/图片不编造正文，若 `status` 为 `partial` 会如实说明 `recalled_messages`/`non_text_messages` 等 `reasons`；群 B 与 `/批准` 内容从未被执行。
- 群话题：绑定一个话题（在该话题内首次 `@测试机器人 ...` 由 `openGroupThread` 自动按 `topicId` 建绑定），群内话题外再发一些非 @ 消息。在话题里发 `@测试机器人 总结当前话题的讨论`。
  - 预期：`channel_history` 的 `scope` 为 `containerType: "thread"`、`containerId` 等于当前话题 `topicId`，不包含话题外消息；回复带 `reply_in_thread: true` 回到原话题。
- 撤权/换绑抽查：让一个成员在讨论中 @ 机器人请求大范围历史，同时在桌面/API 对该群执行换绑（`PUT /integrations/pi-channel/bindings` 指向另一个线程）或解绑（`DELETE /integrations/pi-channel/bindings/:id`）/归档该线程。预期运行结果不投递到任何群或新绑定线程（可在 `pi_channel_deliveries` 看到对应 `failed` 状态与 `unbound`/`revoked` 原因）。

场景二：**未开通 `im:message.group_msg`（仅基础 `im:message` / `im:message:readonly` 已发布）**

- 在群 A 发 `@测试机器人 看看刚才群里聊了什么，总结一下`。
- 预期：`channel_history` 返回 `isError: true` 错误包，`error: "forbidden"`，`reason` 为 `missing_scope`（平台返回 `99991672`/`99991679` 时）或 `permission_denied`（若该租户/平台校验先返回 `230027`——两种都要如实记录，不硬编码平台判定顺序）；`missing_scope` 的 `detail` 明确写出需要 `im:message`（或 `im:message:readonly`）加 `im:message.group_msg` 并重新发布版本。模型在群里如实回复缺少群历史读取权限，**不编造任何讨论内容**。
- 紧接着查询 `GET /integrations/capabilities/:id/status` 仍为 `status: "connected"`、`lastError: null`；再发一条普通 `@测试机器人 现在还在吗` 仍能正常收到回复。

## 尚未验证项（需真实租户时由 #713 等后续验收完成）

- 未使用真实飞书租户、真实 App ID/App Secret 或真实群/私聊收发过消息，未做真实客户端截图与按钮点击验证。MPC-14 的上述行为全部在无凭据模拟平台响应 + 真实宿主代码路径上验证，尚未在真实飞书租户验证：
  - 真实自建应用在控制台开通 `im:message.group_msg`、发布版本与管理员审批后的实际生效时延，以及未开通时平台实际返回的是 `99991672`/`99991679` 还是 `230027`（代码三种码均已正确归类为 `forbidden` 且不泄露原文）。
  - 真实 `GET /open-apis/im/v1/messages` 返回的 `thread_id`（普通群顶层话题根是否带 `thread_id`、普通引用回复是否可能带平台侧关联字段）、`mentions[].id` 字段类型与 `sender.id_type` 实际形态，及普通群 `chat` 容器是否确实只返回话题根、不返回话题回复（影响群绑定下能看到多少话题内容，工具已如实分类 `topic_root` 且不会跨容器拼接）。
  - 真实 `230073`（入群/订阅话题前历史不可见）、`231203`（群保密模式）、`230002`（机器人被移出群）、`230020`/`429`（限流阈值 1000 次/分、50 次/秒）在真实租户的触发条件与返回体结构。
  - 机器人被移出群（退群）后，本轮运行生成的文字答复通过 `im.message.reply` 投递回原群在真实平台上的失败回执表现（模拟环境 `FakeClient.reply` 不会模拟该投递失败）。
  - 真实多页大群历史下的翻页耗时、排序一致性（极端同毫秒消息）与模型引用准确率（如超长列表或跨多页总结是否稳定引用 `open_id`/`message_id`）。
- 长连接断网后的真实平台重连耗时、`im.message.receive_v1` 真实 `mentions` 结构（包括外部群/跨企业 @ 格式）与 `card.action.trigger` 长连接回调字段需在真实租户核对。
- 权限 scope 名称与飞书后台当期展示文案如有调整，以开发者后台提示为准。
