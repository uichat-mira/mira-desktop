---
status: current
owner: role / backend
last_verified: 2026-08-01
layer: wiki
module: Role
feature: RoleAPI
doc_type: reference
canonical: true
related:
  - ../ROLE_CURRENT_TRUTH.md
  - README.md
  - page.md
  - runtime.md
---

# Role API

## 文档范围

下文列出本机账号的人格基础接口。工作室另有下列专用接口，按操作选择入口。

| 操作 | 接口合同 | 路由实现 |
| --- | --- | --- |
| 保存草稿、发布、回退、复制 | [版本与写入代次](../architecture/role-versions.md) | [角色读写](../../server/src/routes/role/roles.routes.ts) |
| 预览、安装、更新与导出 | [人格包](../architecture/role-installation.md) | [安装](../../server/src/routes/role/installation.routes.ts) · [导出](../../server/src/routes/role/transfer.routes.ts) |
| 停用、卸载、保留或恢复偏好 | [启用与撤权](../architecture/role-installation.md#停用卸载与恢复) | [生命周期](../../server/src/routes/role/lifecycle.routes.ts) |
| 新对话默认项、当前线程选版 | [选择代次](../architecture/role-selection.md) | [选择](../../server/src/routes/role/selection.routes.ts) |
| 相处设置与人格预算 | [偏好修订](../architecture/role-preferences.md) | [偏好](../../server/src/routes/role/preferences.routes.ts) |
| 试聊与同题对照 | [试聊](../architecture/role-preview.md) | [试聊](../../server/src/routes/role/preview.routes.ts) |

## 数据结构

```ts
type RoleStatus = "active" | "draft";

type RolePrompt = {
  description: string;
  worldview: string;
  persona: string;
  scenario: string;
  exampleDialogues: string;
  style: string;
  constraints: string;
};

type RoleLlmProfile = {
  temperature?: number;
  topP?: number;
  topK?: number;
  maxTokens?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
};

type Role = {
  id: string;
  revisionId: string;
  generation: number;
  name: string;
  summary: string;
  avatarId: string | null;
  status: RoleStatus;
  tags: string[];
  prompt: RolePrompt;
  llmProfile: RoleLlmProfile;
  createdAt: string;
  updatedAt: string;
};
```

## 路由

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/roles` | 列出当前用户 Role |
| GET | `/roles/:id` | 读取详情 |
| POST | `/roles` | 创建 |
| PATCH | `/roles/:id` | 增量更新 |
| DELETE | `/roles/:id` | 删除 |

所有路由要求登录。

## 列表参数

```ts
{
  status?: "active" | "draft";
  sortBy?: "createdAt" | "updatedAt" | "name";
  sortOrder?: "asc" | "desc";
}
```

默认排序字段是 `updatedAt`，默认方向是 desc。

## 创建

Body 全部可选：

```ts
{
  name?: string;
  summary?: string;
  avatarId?: string | null;
  status?: "active" | "draft";
  tags?: string[];
  prompt?: Partial<RolePrompt>;
  llmProfile?: Partial<RoleLlmProfile>;
}
```

Service 默认：

- name 空或缺失：`Untitled Role`；
- summary：空字符串；
- avatarId：null；
- status：draft；
- tags：空数组；
- Prompt：七个空字符串；
- LLM Profile：空对象。

桌面 Workbench 的 New 不使用完全空对象，而是立即提交一份预填 draft。

## 更新

桌面端通过 `PATCH /roles/:id` 提交当前 `expectedGeneration` 和修改内容。服务按字段合并，`prompt` 和 `llmProfile` 分别按子字段合并。省略的字段保留原值。

### 角色最大输出

| PATCH 中的 `llmProfile.maxTokens` | 保存结果 |
| --- | --- |
| 省略，或省略整个 `llmProfile` | 保留原有设置 |
| 正安全整数 | 设置角色的单次回复上限，单位为 token |
| `null` | 删除该项。后续读取的 `llmProfile` 省略该键，其他参数不受影响 |

例如，清空已保存的最大输出时，抽屉会显式提交删除标记。重置按钮只撤销本次编辑。

```json
{ "expectedGeneration": 4, "llmProfile": { "maxTokens": null } }
```

正式对话默认沿用当前对话模型的输出设置。设置角色上限后，有效值受模型输出上限和本轮可用空间约束。单题和连续试聊默认使用账号主模型的生成参数。可通过[试聊面板](../architecture/role-preview.md)单独启用角色生成参数。仅勾选相处设置不会带入角色的最大输出。人格预算另外控制输入中的人格段。

## 字段规范化

### Tags

- API schema 最多 3 个；
- Service trim；
- 过滤空字符串；
- 只保留前三个；
- 当前不去重。

### Prompt

- 创建时缺失字段补空；
- 更新时 merge；
- 所有字段 trim；
- 具体限制见[路由校验](../../server/src/routes/role/schemas.ts)。

### LLM Profile

创建时可省略 `maxTokens`。创建或更新时，非空上限必须是 1 至 `Number.MAX_SAFE_INTEGER` 之间的 JSON 整数。字符串、布尔值、数组、小数、零和负数均返回 400，整次修改不写入。只有更新时可用 `null` 清空上限。其余采样参数仍按原有数值约定保存。

## 归属与卸载

读写按本机认证用户校验。修改底稿前重新核对写入代次，偏好修订和对话选择代次不能替代它。参见[服务端实现](../../server/src/services/role.service.ts)。

工作室使用 `POST /roles/:id/uninstall`，需要确认并提交当前代次、偏好修订与保留选择。旧 `DELETE /roles/:id` 遇到安装过包或有非空偏好的实例会拒绝。卸载保留消息和共同记忆，相关默认项和线程绑定解除。

## 复验

在仓库根运行 `pnpm --dir server exec vitest run src/routes/role/`。重点核对版本冲突、旧线程固定、跨账号访问、撤权、预览与试聊。实际桌面布局、模型表现和跨窗口联验另需产品证据。
