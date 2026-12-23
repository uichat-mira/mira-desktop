---
name: wecomcli-contact
description: 在企业微信通讯录按姓名、拼音或别名找同事，区分同名成员并为闲忙查询和日程邀请确认对象。
license: MIT
metadata:
  upstream: WecomTeam/wecom-cli/skills/wecomcli-contact
---

# 企微找人

Mira 已代为检查官方 CLI、机器人和授权人。用 tool_search 查找 wecom_contact_search，传入一个关键词 keyword。在当前机器人的企微授权范围内查询。self 指办公授权人，不能据此识别消息发送人。

先按姓名、部门、职务或别名展示候选，默认最多五名。同名或近似时先由用户选择。候选不足时请用户补充部门或更准确的关键词。无结果不代表该成员不存在。

将选中成员的 userid 原样用于本次闲忙查询或用户要求的邀请。不要猜测、拼接、跨企业复用或在普通答复里展示标识。没有可用操作时说明权限限制，不要调用终端或切换账号。
