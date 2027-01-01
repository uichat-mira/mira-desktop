---
status: current
owner: role / chat / media
last_verified: 2027-01-01
layer: wiki
module: Role
feature: PreviewAndMedia
doc_type: current-contract
canonical: true
related:
  - ../ROLE_CURRENT_TRUTH.md
  - page.md
  - runtime.md
---

# 人格试聊与历史展示

## 试聊

[试聊请求](../architecture/role-preview.md)可以实际调用模型。在本机登录会话中选定底稿后，可做单题、连续追问或两侧同题对照。连续试聊使用隔离的 Pi 内存会话，重答与停止遵守各自的修订校验。试聊不会替换正式线程的人格选择。

对照结果时核对模型、快照、相处设置、生成参数、字段覆盖和输出上限。正式聊天还使用该线程的历史和获准的私人上下文，不能用单题结果推断正式回答完全一致。

## 显示与媒体

- 名称和头像按[生成时的消息记录](../architecture/role-selection.md#已有回复)显示。无标记的旧消息不套用后来选择的人格。
- 人格包内的静态头像经过检查，读取时核对所属账号或历史消息引用。详见[安装资源](../architecture/role-installation.md#持久化边界)。
- 朗读与图片能力分别由[语音设置](../speech/README.md)和[聊天媒体链路](../CHAT_CURRENT_TRUTH.md#9-语音与图片)决定。不能由人格名称、头像或示例推断可用媒体能力。
