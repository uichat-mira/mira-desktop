# 本地人格的相处偏好

[#779](https://github.com/uichat-mira/mira-desktop/issues/779) 在角色详情提供「和我相处」。这里只有四个可选字段，作用范围为这个本地角色实例。独立保存，无需打开记忆或自动学习。底稿与导出不含这些字段。

| 字段 | 允许的值 | 清除后的行为 |
| --- | --- | --- |
| `address` | `{ "mode": "custom", "text": "小船" }`，或 `{ "mode": "none" }` | 继承通用默认。只有显式 `none` 禁用昵称 |
| `selfName` | 自称，最长 32 | 沿用默认 |
| `tone` | 日常语气，最长 120 | 沿用默认 |
| `feedbackStyle` | 提不同意见的方式，最长 120 | 沿用默认 |

自定义称呼最长 32。长度按去除首尾空白后的 JavaScript 字符串长度计算。内容限单行。界面会把留空的称呼提交为清除。

## 服务端契约

沿用应用库的 `roles.id`，只允许已登录的本机所有者。远端设备、Cloud 代发与其他本机用户不可读写。编辑入口使用 `desktop/src/shared/api/rolePreferences.ts`。服务端写入使用 `rolePreferencesService`，复用同一个 SQLite 事务。

| 请求 | 语义 |
| --- | --- |
| `GET /roles/:id/preferences` | 读取 `personaId`、`revision` 和已设置的字段。空配置从 0 开始 |
| `PATCH /roles/:id/preferences` | 提交 `{ "expectedRevision": 0, "changes": { "selfName": "姐", "tone": null } }`。省略的字段保持原值，`null` 清除对应项 |
| `POST /roles/:id/preferences/reset` | 提交 `{ "expectedRevision": 1 }`，确认恢复默认后一次性清除四项，继续递增修订号 |

响应返回实际保存的值。更新只修改 `role_preferences`，所有字段共用该实例自己的修订号。过期请求返回 409，界面保留本地输入并提示重新读取。未知字段和不合规内容返回 400，目标不存在或属于他人返回 404。修改底稿、回退与模型参数不改变此修订号。克隆和新装从空配置开始。删除时可[保留一份待恢复的设置或直接清除](role-installation.md#停用卸载与恢复)，新装不会接管保留的设置。清除偏好保留历史、记忆和已发布版本。

在对话中应用偏好由 [#781](https://github.com/uichat-mira/mira-desktop/issues/781) 负责。撤销和恢复关联仍需针对相应角色的当前修订核对。

## 在原回复下确认

[#783](https://github.com/uichat-mira/mira-desktop/issues/783) 和 [#784](https://github.com/uichat-mira/mira-desktop/issues/784) 复用[版本化记忆的聊天操作](versioned-memory.md)。仅启用了 V2 记忆的本人桌面主对话能提出这类确认。用户也可以在关闭记忆时直接编辑「和我相处」。

Pi 调用原有 `memory` 工具提议长期约定。宿主只从当前用户原话提取字段，模型提供的内容、角色和范围都不能作为确认。UChat 用已完成的主任务活动定位回执。没有工具事件时不从消息正文生成按钮。

- 「以后叫我小船」允许仅当前人格、所有人格或仅这次。没有选定人格时只提供通用和仅这次。通用值保留各实例已有的独立例外。
- 「以后只有知薇叫我小船」需要先确认知薇。重名、找不到对应实例或原版本失效时不能转写给当前人格。清空称呼后继承通用默认，禁用昵称后不使用通用昵称。
- 「以后叫我小船，周报先给结论」可分别确认两个片段，两个结果单独展示。当前支持一项相处约定搭配一项可独立核对的通用要求。无法安全分开的内容不签发操作凭据，用户可以改用设置页。
- 「这次叫我船长」不弹出长期确认。取消或选仅这次均不改变人格偏好或事实。原聊天仍按原有权限保留。

### 接口与写入顺序

`POST /memory/chat/open` 沿用原活动定位，返回 `state=preferences` 和 `preferences[]`。每项有独立的原文片段、适用范围、状态和当前可用的操作令牌。后续请求沿用同一 `target`，只提交所选项的 `token`，不提交人格 ID、正文、偏移或修订号。

| 命令 | 行为 |
| --- | --- |
| `select` | `choice` 只能是该片段允许的 `persona` 或 `shared`。不可用旧的 `apply` 或 `confirm` 扩大范围 |
| `once`、`cancel` | 结束该片段，不保存长期约定 |
| `retry` | 只重试服务端已记录的失败动作。断线后先 `open` 核对 |
| `undo` | 只撤销对应事实或实例依然有效的最新修订 |

宿主核对原话、访问许可、当前线程的选择代次、目标授权与偏好修订。编辑原话后再改回也会撤销旧凭据。未操作的提议可由重新生成的回复接管，已经生效的操作不能重复消费。相处设置和撤销所需的旧字段在应用库同一事务中写入。若记录聊天回执前发生中断，重开时先读取设置侧的操作结果。通用片段走已有事实版本库，首个通用片段写入时消费一次来源，后续片段必须属于同一份提议。两个库各自返回真实结果。

这些确认不签发单句学习或跨日整理许可。共享记忆的授权、检索与索引沿用原有路径。回归用例见 `server/src/memory/chat-preferences.integration.test.ts`、`server/src/services/role-chat-preferences.test.ts` 和 `desktop/src/features/chat/components/MemoryChatOutput.test.tsx`。
