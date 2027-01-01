---
status: current
owner: role / frontend
last_verified: 2027-01-01
layer: wiki
module: Role
feature: Workbench
doc_type: current-contract
canonical: true
related:
  - ../ROLE_CURRENT_TRUTH.md
  - README.md
  - role-api.md
  - preview-and-media.md
---

# 人格工作室

入口在「设置 → 人格」。[工作室](../../desktop/src/features/Settings/pages/Personas/index.tsx)组织人格库、编辑区、试聊和版本管理。内置人格与本机人格均可在库中查找，收藏保存在当前本机账号下。

## 从编辑到应用

1. **选稿。** 新建、选择本机人格，或从已发布版本复制出独立草稿。复制不继承原对话绑定、模型参数和安装来源。
2. **编辑。** 底稿包含描述、世界观、人格、场景、对话示例、风格和约束。示例支持原文和气泡编辑。另存草稿不会发布。模型参数由独立抽屉保存，[清空最大输出](role-api.md#角色最大输出)恢复继承。
3. **试聊。** 单题和连续试聊使用选定快照。继续修改底稿后，点击「用新稿试聊」才切换。可分别选择两侧版本和模型做[同题对照](../architecture/role-preview.md)。模型请求由用户主动发起。
4. **发布。** 在版本页确认已发布内容。设为新对话默认项和用于当前对话分别操作。回退切换当前发布版本，已有线程仍固定到原版本。
5. **管理。** 导入需预览后确认。导出前检查手写正文。安装、停用、卸载和相处偏好保留规则见[人格包管理](../architecture/role-installation.md)。

## 复验重点

- [版本页](../../desktop/src/features/Settings/pages/Personas/components/RoleVersions.tsx)打开回退确认时，第一次 Esc 关闭确认框，第二次关闭版本抽屉。异步确认执行期间两层保持打开，失败后可重试或退出。
- 卸载过程中，Esc 和右上角关闭按钮不能跳过结果。失败后原列表应保持可用。真实组件回归见 [useRoles.test.tsx](../../desktop/src/features/Settings/pages/Personas/hooks/useRoles.test.tsx)。
- [工作室联验步骤](../architecture/role-versions.md#人格工作室复验与回退843)覆盖版本选择、试聊、发布和回退。窗口尺寸、主题、语言与实际模型证据分别核对。
