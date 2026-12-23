---
status: superseded
owner: runtime
last_verified: 2026-12-22
canonical: false
---

# 桌面微应用退役记录

[GMC-03](https://github.com/uichat-mira/mira-desktop/issues/722) 移除了设置入口、运行时注册、专属 GitHub 工具和集成绑定接口。此页只说明升级影响。旧文档不再定义当前能力。

| 原有用途 | 现行入口 |
| --- | --- |
| GitHub、Notion | [扩展 → 连接器 → 添加连接器 → 云端](architecture/external-mcp-marketplace.md) |
| 文枢、知屿 | 扩展 → 连接器 → 内置 |
| 企业微信 | [Pi Channel 和独立群 Webhook](../server/src/integrations/wecom/README.md) |
| 技能 | 扩展 → 技能。技能路由独立校验登录身份 |
| 托管浏览器 | `server/src/services/managed-browser/`。触界工作台继续由 Electron 管理 |
| 语音、生图 | 分别通过语音设置和生图能力配置 |

## 升级与回退

已有官方连接器继续使用其自身的授权。只在旧入口登录过的用户需在连接器中重新授权。历史工具记录、审批、企业集成绑定不会转成新工具的执行权限。旧 GitHub 凭据不转交给连接器。跨端影响见 [#491 说明](TOOL_CURRENT_TRUTH.md#8-github)。

新库不再初始化微应用定义表、集成绑定表或 GitHub 连接表。旧库保留历史行，避免级联删除共享数据。语音和生图仍需从旧配置表进行首次导入。原有退役迁移继续处理更早版本的数据。删除这些迁移前需先结束对应版本的直接升级支持。

回退应在停机后使用同一版本的程序与升级前备份，在独立副本上验证，不覆盖升级后新增的会话或连接器。恢复历史绑定不授予渠道会话权限。
