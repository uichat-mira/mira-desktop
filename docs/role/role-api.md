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

Role API 管理当前用户自己的 Role 数据。它不管理 Thread 绑定、请求上下文顺序、Provider Connection 或媒体任务。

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
- 没有长度上限。

### LLM Profile

创建时可省略 `maxTokens`。创建或更新时，非空上限必须是 1 至 `Number.MAX_SAFE_INTEGER` 之间的 JSON 整数。字符串、布尔值、数组、小数、零和负数均返回 400，整次修改不写入。只有更新时可用 `null` 清空上限。其余采样参数仍按原有数值约定保存。

## 权限

Role 查询按 userId 隔离。

更新和删除流程：

```text
findById(id, currentUserId)
→ not found 则拒绝
→ 再执行 update / delete
```

虽然 Repository update/delete 只按 id，但 Service 已先做用户归属校验。

## 删除语义

删除 Role row 后，Thread 外键使用 `ON DELETE SET NULL`：

```text
Delete Role
→ bound Thread.roleId = null
→ Thread / Messages remain
```

API 当前只返回：

```ts
{ deleted: true }
```

不会返回受影响 Thread 数量。

## Starter seed

Role 数据库初始化时：

1. 创建 roles 表；
2. 确保 `llm_profile_json` 列；
3. 检查整张表 COUNT；
4. 只有全表为空时，给当时所有 active users 写三个英文 starter roles。

它不是每用户首次登录初始化。

## 当前没有的 API

- Copy；
- Import / Export；
- Bulk update；
- Publish / Unpublish；
- Version / Snapshot；
- Compile / Preview request；
- Validate against Provider；
- 查询绑定 Thread；
- 删除前影响预览。

## 测试覆盖

现有 Role route test 覆盖：

- create；
- list；
- incremental update；
- `llmProfile` 局部更新、最大输出清空、非法输入拒绝与重新打开数据库后的回读；
- delete。

当前没有专项覆盖：

- 删除后 Thread 保留；
- active / draft 与 Runtime 一致性；
- 其余采样参数的范围；
- 新用户 starter seed。
