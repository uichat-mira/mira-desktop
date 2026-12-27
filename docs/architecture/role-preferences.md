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
