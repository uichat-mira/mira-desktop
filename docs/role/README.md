---
status: current
owner: role
last_verified: 2027-01-01
layer: wiki
module: Role
feature: Overview
doc_type: overview
canonical: true
related:
  - ../ROLE_CURRENT_TRUTH.md
  - page.md
  - role-api.md
  - runtime.md
  - preview-and-media.md
  - ../CHAT_CURRENT_TRUTH.md
  - ../archive/role/README.md
---

# 人格模块导航

[当前行为](../ROLE_CURRENT_TRUTH.md)按草稿、试聊、正式对话与历史回答区分读取来源。

| 维护问题 | 入口 |
| --- | --- |
| 工作室如何编辑、保存与切换版本？ | [页面与操作](page.md) · [草稿、发布与回退](../architecture/role-versions.md) |
| 对话为什么仍沿用旧版？ | [线程绑定与授权](runtime.md) · [默认与线程选择](../architecture/role-selection.md) |
| 试聊和正式问答为什么有差异？ | [预览与媒体](preview-and-media.md) · [表达编译](../architecture/persona-expression.md) |
| 内置、导入、更新和卸载经过哪些检查？ | [包格式](../architecture/persona-package.md) · [安装和撤权](../architecture/role-installation.md) |
| 怎么查路由、请求字段和失败结果？ | [接口索引](role-api.md) · [服务端路由及测试](../../server/src/routes/role/) |

旧版编辑器与历史场景见[归档索引](../archive/role/README.md)。
