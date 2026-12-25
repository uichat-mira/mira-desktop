# 企业微信办公 · MPC-12

[任务 #719](https://github.com/uichat-mira/mira-desktop/issues/719) · [渠道运行边界](../pi-channel/README.md)

## 使用

在 Mira 的「设置 → 集成 → 渠道」找到对应的企业微信机器人，打开「企微办公」，选择「启用并检查」。Mira 使用已保存的 Bot ID 和 Secret，检查通讯录搜索、短时段日程列表和办公授权人闲忙。不会新建日程，也不要求填写消息发送人的账号。仅配置消息仍能正常收发。

机器人可以在什么对话里使用、谁的办公数据可供使用、允许哪些操作，按企业微信的[使用模式](https://open.work.weixin.qq.com/help2/pc/21663)和「可使用权限」管理。多人使用时，获准使用该机器人的其他成员和群聊也可能访问授权人的办公数据。发消息的人未必是办公授权人。问「查一下授权人明天下午三点到五点的闲忙」时用 self。查同事时先用通讯录确定具体人员。

- 每条企微对话使用收到消息的机器人。未启用办公的机器人、其他渠道不能借用桌面默认账号。共享对话只增加当前机器人可用的企微办公工具，保留既有的私人连接器隔离和远程审批规则。
- 同一桌面档案首次启用的机器人作为普通桌面对话的默认值，可在任一机器人的办公面板切换或取消。已关联企微机器人的线程沿用该机器人。关闭默认机器人后，不自动改投其他企业。
- 企微授权变更后点击「重新检查」。关闭办公或保存机器人配置会停止该机器人的办公调用并释放其临时配置。重新启用时重新检查。旧版仅对本人私聊启用的配置不自动扩大为机器人范围。
- 新建普通日程沿用宿主审批策略，涉及邀请或手机无法完整显示的信息回桌面确认。个人日程省略参与人，不预订会议室或生成会议链接。消息和文件仍走 [MPC-05 投递](../pi-channel/README.md#mpc-05-消息与文件交付)。

## 身份与接口

[智能机器人长连接](https://developer.work.weixin.qq.com/document/path/101463)的 `from.userid` 用于消息和会话路由。办公授权人来自官方 CLI 的 `identity whoami`。两者既可能代表不同的人，也可能使用不同的标识格式。程序只核对当前机器人与其 CLI 身份，不比较这两个用户标识，不按昵称、手机号或搜索结果关联。无需[自建应用转换](https://developer.work.weixin.qq.com/document/path/101521)。

桌面使用 `GET /integrations/pi-channel/wecom/:id/office` 查询，`PUT` 提交 `{enabled, desktop?}`。路径参数是现有智能机器人配置的主键。启用或重新检查时不传 desktop，调整桌面默认值时传布尔值。恢复连接时逐个核对机器人，失败只影响当前配置。模型不能指定账号、传命令或读取凭据。

## 官方组件

- [WecomTeam/wecom-cli](https://github.com/WecomTeam/wecom-cli) 按 MIT 许可分发。主会场实际执行 `@wecom/cli` 1.2.1（e88bf90），2026-12-22 查询 npm 的 latest 为 1.3.6，未替换现有安装。安装要求 Node.js 18 及以上、npm 与对应平台的原生可选依赖。支持情况以 [官方仓库](https://github.com/WecomTeam/wecom-cli#readme) 和当前发行包为准。
- 在启动 Mira 的系统账号下安装 `npm install -g @wecom/cli`，确保 Mira 进程的 PATH 可发现它。Mira 调用官方 `auth init --manual`，通过独立终端输入该机器人的凭据。无需另外登录系统 CLI。密钥不会写入命令行参数、环境变量或模型输入。
- [CLI 参考](https://github.com/WecomTeam/wecom-cli/blob/main/docs/cli-reference.md) 描述命令和配置。每个机器人使用独立的临时 `WECOM_CLI_CONFIG_DIR`。执行前检查 `auth show`、`identity whoami`、当前配置和运行中的会话。不继承额外请求头，不切换系统默认登录，不新增长连接或常驻 CLI。
- [固定版本的官方技能](https://github.com/WecomTeam/wecom-cli/tree/e65c6a09421a5c24d6d539f104c5ea08c229d44f/skills) 中的 wecomcli-shared、wecomcli-contact、wecomcli-calendar 是适配依据。保留 [MIT 声明](skills/LICENSE)。两个业务技能按宿主能力裁剪，共用前置检查由宿主执行。去掉了让模型运行安装程序、任意 CLI 命令和未接入业务的路径。

## 授权矩阵

下表为 2026-12-23 主会场第二个机器人的检查结果。仅有 `schema list` 不能证明账号已获权限，未通过写入探测权限。两个机器人的结果分开记录。

| 业务 | 官方入口 | 本次实测 | Mira |
| --- | --- | --- | --- |
| 找人 | contact.users.search | 只读探测通过 | 按姓名或别名搜索，遇到重名先确认 |
| 日程列表 | calendar.schedules.list | 短时段查询通过 | 按时段查询 |
| 闲忙 | calendar.schedules.free.list | 授权人查询成功 | 传入 self 或已确认的成员 |
| 日程详情 | calendar.schedules.get | 接口存在，未在该账号回查 | 按日程 ID 回查，权限以实际回执为准 |
| 创建日程 | calendar.schedules.create | 只发现接口，未在该账号写入 | 可回查时提供，沿用宿主审批，企微确认结果 |
| 文档与表格 | doc、sheet、smartsheet、smartpage | 目录提供，未探测本账号业务数据 | 未接入 |
| 待办 | todo | 目录提供，未验证读写 | 未接入 |
| 在线会议 | meeting | 目录提供，未验证读写 | 未接入 |
| 微盘 | disk | 目录提供，未验证读写 | 未接入 |

## 可核对的结果

内置连接器 `builtin~wecom-office` 通过已有目录披露。技能由 `read` 按需读取，`tool_search` 只装载当前账号可用的操作。完整 CLI 身份说明、诊断输出、帮助链接和凭据不进入模型。回执只挑选需要的业务字段。

创建前按 Mira 用户、企微双重身份、主题、起止时间、参与人和具体参数计算摘要，先写入 SQLite 再提交。相同参数重复请求复用已返回的编号。中断、超时或没有明确回执时保留未知状态和操作短码，按原时段、主题、参与人查列表，再按 schedule_id 核对。不会自动重建。明确拒绝后不会把该次操作当成功。当前未实现删除原日程后自动放行相同请求。

在仓库根目录验证。

```sh
pnpm --dir server exec vitest run src/integrations/wecom-office src/integrations/pi-channel/host.test.ts -t 'MPC-12|WeCom Office CLI'
pnpm --dir desktop exec vitest run src/features/Settings/pages/Integrations/Channels/__tests__/channels.test.tsx
```

仅在已获准的开发机上执行只读实测。用当前机器人在渠道列表中的唯一名称替换示例参数。测试以只读方式查询开发库，隔离库承载加密配置、模拟消息、模型桩和宿主审批，调用真实企微接口。临时目录在测试结束后清理。

```sh
cd server
MIRA_WECOM_OFFICE_SMOKE=read MIRA_WECOM_TEST_BOT='机器人名称' node --env-file=../.env ./node_modules/vitest/vitest.mjs run src/integrations/pi-channel/host.test.ts -t 'MPC-12 live read'
```

### 2026-12-22 主会场单次读写实测

通讯录返回 850002，未获机器人授权。经本人批准，改用该机器人已匹配的本人私聊身份，在 Mac mini 上验证个人日程。模型桩只选择工具，隔离库承载对话和授权，Pi Durable、宿主审批、官方 CLI 1.2.1 和企微日历均真实运行。未给桌面账号长期启用写权限。

- 先查询本人闲忙和目标时段，确认无冲突。经授权创建一次「Mira 验收 MPC-12」，北京时间 15:50 至 15:55。请求未指定参与人，关闭提醒和主动加入。
- 创建回执的日程 ID 以 SHA-256 前 12 位记录为 `0c6554be3391`。使用该 ID 查询详情，再查询时段列表。标题、起止时间和 ID 一致，只有一条匹配记录，参与人仅本人。
- 首次回查发现企微会自动将本人列入参与人。修正结果转换后，仅对原日程重新查询，列表和详情送入模型的本人标识均为 `self`。未重复创建。通讯录、跨成员闲忙及邀请同事实测仍需相应授权。

### 2026-12-22 第二个机器人只读核验

第二个机器人使用独立的临时 CLI 配置目录，保留系统默认登录。通过官方 CLI 1.2.1 核对机器人并搜索授权人本人。通讯录、日程列表、本人闲忙三个接口都成功返回。通讯录只命中一人，成员 ID 与 `identity whoami` 的授权人 ID 一致。本次没有创建日程、邀请同事或发送消息。

### 2026-12-23 按机器人接入的只读复验

第二个机器人的回调账号与办公授权人标识不同。以模拟企微私聊进入宿主，模型桩经 tool_search 选择授权人闲忙查询，桌面审批后收到真实企微时段数据。未使用系统默认 CLI 账号，未发送真实消息、创建日程或邀请同事。群聊调用、访客发现、双机器人隔离、重启、撤权、拒绝审批和回执未知由自动化测试覆盖。
