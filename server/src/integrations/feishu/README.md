# 飞书自建应用机器人与 Mira Pi Channel

飞书渠道（任务 #723 / MPC-13）通过官方 SDK `@larksuiteoapi/node-sdk`（`^1.78.0`）的长连接（WebSocket）接收消息与卡片回调，接入现有 Pi Channel 宿主（`app.piChannels`）。适配器本身不持有会话、审批、投递或去重系统，全部复用宿主现有实例、绑定、线程与审批模型。

代码位置：

- `sdk.ts`：SDK 延迟加载、静默 logger、有界 HTTP 实例（默认 20 秒超时并支持外部 `AbortSignal`）、平台错误码归一化。
- `media.ts`：入站图片与文件按需下载（仅在宿主完成受众和去重校验后调用），8 MiB 上限、超时与图片格式校验、文件名净化。
- `channel-adapter.ts`：连接生命周期、事件规整、群 @ 与话题识别、原生卡片、出站文本/图片/文件投递与回执判定。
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
5. 创建版本并发布应用（自建应用通常需企业管理员审核/安装），把机器人拉进群或与其单聊。修改权限或事件订阅后必须重新发布版本。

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

## 同一 App ID 多设备限制

飞书长连接按同一应用的连接做负载均衡（同一 App ID 最多允许约 50 条长连接），平台把每条事件只投递到其中一条连接，**不是广播**。因此：

- 同一 App ID 在两台桌面或两套后端同时启动时，消息和卡片回调会被随机分流，表现为「有的消息这台收到、有的另一台收到」，不是去重或断连问题。
- 建议同一个自建应用只在一台在线桌面启动长连接（本机代码已禁止同一桌面内两个能力或账号同时占用同一 `appId`，但无法阻止另一台机器连同一应用）。不同 App ID 的多个实例互不影响。

## 已知限制与非目标

- 入站仅解析 `text`、`image`、`file`：`post` 富文本、`sticker`、语音、视频、`merge_forward` 合并转发、卡片消息暂不作为对话输入（忽略）；引用回复只取当前回复文本/附件，不下载被引用消息内容。无标题/无文本的纯图片和文件消息支持。
- 非 `text` 消息（纯图片/文件）`mentioned` 仍按群聊为 `true`（前提是已核对本机器人 @）。
- 重启或重连后内存中的回复/话题锚点缓存清空：历史话题若尚未在当前连接产生新消息锚点，主动发往该 `topicId` 会返回 `topic_unavailable`，不会误发群顶层。对卡片消息的点击回复在重启后仍需当前连接认识该会话类型。
- 卡片回调 ACK 为 `{}`（空响应），不做飞书原卡原地更新（无 toast 提示、无原卡替换），通过回复新卡片展示下一页或结果。
- 消息能力不包含个人办公授权，不做历史消息拉取，不做云端 gateway 或 cloud-pi 服务，不做主动陌生人/群发现（除宿主已有的定向投递与绑定群话题外不新增外发范围）。

## 本地复验

在仓库根目录运行。宿主测试使用隔离 SQLite，平台调用使用本地事件样本和模拟传输，无需真实飞书凭据。

```sh
pnpm --dir packages/pi-channel check
pnpm --dir server exec vitest run src/integrations/feishu src/integrations/pi-channel src/routes/integrations src/integrations/wecom src/integrations/weixin src/integrations/wecom-office --maxWorkers=1 --minWorkers=1
pnpm check
```

（若环境未把 `pnpm` shim 放入 `PATH`，最后两条 `build` / `node --test` 拆分写法可避免包内 `pnpm build` 嵌套调用找不到 `pnpm`。）

测试覆盖内容：

- `channel-adapter.test.ts`：使用官方 `EventDispatcher` 和模拟长连接，另用官方 `Client` 验证密钥轮换、身份探测及对原消息的回复；懒加载与禁用不加载 SDK、连接错误分类（`unauthorized`/`forbidden`/`network`/`configuration`）与 Secret 不落错误、断线状态轮询触发网络重连、实例隔离与 `close` 后回调失效、私聊/群 @/他人机器人 @/自身消息/跨 `app_id` 过滤、`thread_id` 与引用回复区分、LRU 去重、附件延迟下载与限额/JSON 错误/图片元数据校验、出站回执分类（accepted / rate_limited 幂等 uuid / forbidden / 业务失败 / unknown no_receipt）、跨目标回复拒绝、话题锚点缺失拒绝、原生菜单卡片结构、卡片回调立即 ACK 与后台 `ctx.receive`。
- `host.integration.test.ts`：真实 `installPiChannels` + `installFeishuBots` + 本地模型替身与隔离 SQLite，验证一个入站事件只产生一次运行（重投仍一次）、群首 @ 建独立线程并按群+话题共享、原生菜单 `/menu` 发卡与按钮点击走 #717 菜单且他人/重复点击无副作用、本机与远程设备路由权限、`appSecret` 脱敏、同应用更新保留密钥、跨应用或区域换绑需要对应密钥、禁用/改配置/删除时旧 WebSocket 关闭且旧回调不再触发运行。

## 尚未验证项（需真实租户时由后续验收完成）

- 未使用真实飞书租户、真实 App ID/App Secret 或真实群/私聊收发过消息，未做真实客户端截图与按钮点击验证。
- 长连接断网后的真实平台重连耗时、`im.message.receive_v1` 真实 `mentions` 结构（包括外部群/跨企业 @ 格式）与 `card.action.trigger` 长连接回调字段需在真实租户核对。
- 权限 scope 名称与飞书后台当期展示文案如有调整，以开发者后台提示为准。
