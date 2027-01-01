---
status: current
owner: role / chat / runtime
last_verified: 2027-01-01
layer: wiki
module: Role
feature: RoleCurrentTruth
doc_type: current-snapshot
canonical: true
related:
  - role/README.md
  - role/page.md
  - role/role-api.md
  - role/runtime.md
  - role/preview-and-media.md
  - CHAT_CURRENT_TRUTH.md
  - LANGUAGE_MODELS_CURRENT_TRUTH.md
  - archive/role/README.md
---

# 桌面人格的版本与作用范围

同一个人格可以同时有正在修改的草稿、已发布的版本和对话固定的旧版。排查“刚改完为什么没生效”时，先确认用户正在看哪一份。

| 位置 | 读取依据 | 什么时候变化 |
| --- | --- | --- |
| [人格工作室](role/page.md) | 当前编辑内容与另存草稿 | 保存草稿后可重新读取，发布时形成内容版本 |
| [隔离试聊](architecture/role-preview.md) | 本次选定的快照、模型和试聊选项 | 编辑正文不会悄悄替换快照，使用新稿或改选版本后重新开始 |
| [新对话默认项](architecture/role-selection.md) | 本机账号选定的人格与修订 | 影响以后创建的普通本机对话。旧线程保留原选择 |
| [已有对话](role/runtime.md) | 该线程选定的实例和修订 | 主动改选后从下一次任务生效。正在执行的任务仍按原输入运行，并复核授权 |
| [历史回答](architecture/role-selection.md#已有回复) | 生成时由宿主记录的名称、头像和版本 | 后续改名、发布和回退不会重写旧消息 |

## 版本、偏好与权限

- [角色版本](architecture/role-versions.md)区分实例 ID、内容修订与写入代次。冲突时重新读取，不能拿旧页面强制覆盖新版本。
- [相处偏好](architecture/role-preferences.md)属于本机账号与人格实例。[通用指令和表达预算](architecture/persona-expression.md)与[私人记忆](architecture/versioned-memory.md)分别管理。对话示例不会变成用户经历。
- 发布内容、启用人格、设为默认和在当前对话选用是独立操作。[停用与卸载](architecture/role-installation.md#停用卸载与恢复)会撤销原授权。恢复使用需要重新选择，不能借重装或同名实例取得旧授权。
- 人格只影响表达及获准的生成参数。工具、审批和委派权限由宿主与 [Pi Durable](AGENT_CURRENT_TRUTH.md) 管理。

## 维护入口

[模块导航](role/README.md) · [后端接口](role/role-api.md) · [人格包](architecture/persona-package.md) · [旧版资料](archive/role/README.md)

[#844](https://github.com/uichat-mira/mira-desktop/pull/844) 是本页核对的集成基线。工作室联验要求见 [#843](https://github.com/uichat-mira/mira-desktop/issues/843)，试聊成功不能替代正式模型行为或全平台验收。
