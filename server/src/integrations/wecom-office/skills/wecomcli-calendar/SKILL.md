---
name: wecomcli-calendar
description: 企业微信日程。查看某天的安排、查询共同空闲时段、预约线下日程和按编号确认创建结果。操作范围以本轮企微办公连接器为准。
license: MIT
metadata:
  upstream: WecomTeam/wecom-cli/skills/wecomcli-calendar
---

# 企微日程

Mira 已代为检查官方 CLI、机器人和授权人。只用本轮连接器经 tool_search 给出的操作。不要经终端运行 CLI、初始化凭据或把内部 ID 发给用户。

- 查询时用 wecom_schedule_list 传递明确的开始与结束时间。时间为北京时间，格式为 YYYY-MM-DD HH:mm:ss。用 wecom_schedule_get 按 schedule_id 核对一条记录。
- 用户说“开会”却没说明形式时，先问要普通日程还是有入会链接的在线会议。这里能创建普通日程，不能生成入会链接。
- 邀请同事前查 wecom_contact_search。重名请用户按部门或别名确认。只有用户明确指定的人员才能放进 userids。查空闲时用 wecom_schedule_free，self 指本机器人的办公授权人，可能与发消息的人不同。涉及他人时先确定具体成员。查不到闲忙时说明权限或数据缺口。
- 明确时间、主题和邀请范围后才调用 wecom_schedule_create。个人日程省略 userids。等待宿主审批。拒绝后停止。返回成功标识后按标识回查并汇报实际主题和时间。
- 若创建结果未知，在同一时段按主题、起止时间及参与人核对，告知用户是否能确认。禁止自动再建。
