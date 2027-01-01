---
status: current
owner: role / chat / runtime
last_verified: 2027-01-01
layer: wiki
module: Role
feature: Runtime
doc_type: current-contract
canonical: true
related:
  - ../ROLE_CURRENT_TRUTH.md
  - README.md
  - role-api.md
  - preview-and-media.md
  - ../CHAT_CURRENT_TRUTH.md
---

# 人格与正式对话

[线程选择](../architecture/role-selection.md)确定下个任务使用的实例和已发布版本。创建普通本机对话时省略 `roleId` 会采用默认选择，显式传入 `null` 使用基础表达。临时、远端、渠道和内部任务不自动继承默认人格。

## 从选择到回复

1. 读取线程选择及选择代次。修改时校验归属、启用状态、修订与代次。冲突后重新读取。
2. 任务准入时按[人格表达合同](../architecture/persona-expression.md)固定底稿、相处设置与授权依据。[本轮上下文分配](../architecture/context-budget-runtime.md)决定实际送达的内容。
3. 工具调用和审批恢复沿用原输入并复核授权。换版与改名不会改变在途任务。停用后再启用也不能使旧授权复活。
4. 本机历史按生成时的元数据展示。已有内容不会因切换人格被重新生成。

[停用和卸载](../architecture/role-installation.md#停用卸载与恢复)清除关联选择。旧消息与共同记忆保留。相关测试见 [线程选版](../../server/src/routes/role/selection.routes.test.ts)和[生命周期](../../server/src/routes/role/lifecycle.routes.test.ts)。
