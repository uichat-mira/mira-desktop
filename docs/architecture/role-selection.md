# 桌面会话的人格选择与历史显示

对应 [#782](https://github.com/uichat-mira/mira-desktop/issues/782)。内容修订与角色编辑代次见 [角色版本](role-versions.md)，安装来源见 [人格包安装](role-installation.md)。

## 接口

以下均为本机登录用户使用的服务端路径。通用响应封装的 `data` 含 `generation`、`roleId`、`revisionId`、`name`、`avatarId`。基础表达只保留代次，其余四项均为 null。选择代次从 0 起，和内容版本、角色编辑代次、相处设置修订号分别维护。

| 路径 | 行为 |
| --- | --- |
| `GET /roles/default-persona` | 读取新会话默认人格及固定版本 |
| `PATCH /roles/default-persona` | 改变以后新建的普通桌面对话。旧会话的绑定不变 |
| `GET /threads/:id/persona` | 读取原线程下次新任务使用的版本及当时的名称和头像 |
| `PATCH /threads/:id/persona` | 在原线程切换，也能针对同一个人格改选其他已发布版本 |
| `GET /roles/persona-avatar/:sha256` | 从本人安装内容或仍有本人历史引用的净化头像读取 `mediaType` 和 `base64`。参数是 `package:` 后的摘要 |

两种 PATCH 使用相同的请求体。提交上次读取的选择代次，使用写入响应更新本地状态。

```json
{
  "expectedGeneration": 0,
  "roleId": "实例 ID",
  "revisionId": "已发布修订 ID"
}
```

提供角色但省略修订时，选择当前生效版本。提交 `roleId: null` 且不带修订时，恢复 Mira 基础表达。相同选择重复保存不增加代次。过期代次、未发布版本、跨实例修订或停用角色返回 409。重新读取后由本人决定是否保存。停用和卸载清除关联的默认项和线程选择，重新启用不会恢复旧选择。

### 新建与运行

本机普通 `POST /threads` 省略 `roleId` 时采用默认选择，显式 `roleId: null` 保持基础表达。草稿改选时可同时传 `roleId` 与 `roleRevisionId`。临时对话、远端创建与内部任务、渠道创建均不自动继承默认选择。已绑定的对话仅在主动切换时选用新修订。停用和卸载仍适用原撤权约束。

切换只改下个任务的选择，不写入用户消息，不重建会话，不重设模型、审批、附件、摘要或记忆。已启动任务的表达及恢复由 [#781](https://github.com/uichat-mira/mira-desktop/issues/781) 处理。应用库沿用 `thread_role_bindings`，新增 `thread_role_generations` 保留解绑后的选择代次，`role_defaults` 保存默认项。

## 已有回复

历史仅使用宿主写入的 `metadata.agent.persona`，内容限 `roleId`、`revisionId`、`name`、`avatarId`。没有该信息的旧回复保持原显示。客户端写消息或修改元数据时不能增补或改写此标记。远端线程、分页历史和消息接口移除该标记。本机专属答复继续按原消息、Run 和本地所有者读取，不拼入历史正文或人格信息。

使用包头像时，`role_history_avatars` 按本地所有者和头像 ID 去重，只保留清洗后的静态 PNG 或 WebP。`role_avatar_messages` 绑定引用消息。原包卸载后仍能显示旧回复，最后一条引用消息删除时清理关联的历史头像。摘要不能作为读取权限。

## 复验

运行 `pnpm --dir server exec vitest run src/routes/role/ src/routes/thread/threads.routes.test.ts`。定向用例在 `src/routes/role/selection.routes.test.ts`，使用真实 Fastify 和隔离的 SQLite 验证选择、并发代次、默认项、旧消息、跨账号和远端可见范围、数据库重开及头像回收。实际界面与模型请求需在桌面运行链另行核对。
