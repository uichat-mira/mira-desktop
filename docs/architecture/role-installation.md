# 桌面人格包的预览、安装与更新

本页对应 [#786](https://github.com/uichat-mira/mira-desktop/issues/786)。包格式见 [人格包 v1](persona-package.md)，本地身份、草稿和回退见 [角色版本](role-versions.md)。

## 从检查到启用

仅本机登录会话可使用以下服务端接口。客户端提交用户选中的 `.mira-persona` 字节，以标准 Base64 编码。服务端不接收文件路径、文件名、URL、工具权限、模型设置或任意文件写入指令。

| 请求 | 输入 | 结果 |
| --- | --- | --- |
| `POST /roles/packages/preview` | `archiveBase64`、`target` | 返回待确认的 `package`、`target`、`previewId`、毫秒时间戳 `expiresAt` 和逐文件 `changes`。更新另有 `previous` |
| `POST /roles/packages/confirm` | 重交上述两项和 `previewId`、`sha256`、`confirmed: true` | 返回 `personaId`、`revisionId`、`generation`、`status`、`source` |
| `GET /roles/:id/versions/:revisionId/package` | 明确的本地实例及修订 | 读回本人确认过的该版清单、条目摘要、全文、原示例和处理后静态头像 |

新装明确提交 `{"kind":"install"}`。更新明确提交 `{"kind":"update","personaId":"本地实例 ID","expectedGeneration":3}`，其中代次取自当前角色。没有按包名、作者或摘要猜测更新目标的流程。

预览时应将 `package.manifest`、全文与 `changes` 一并展示。差异状态有 `added`、`removed`、`changed`、`unchanged`，包括前后文件摘要。包内作者是自述，`authorVerified` 固定为 false。提示用户启用后将使用 Mira 现有记忆与工具权限。检查只返回内容，不创建角色或正式聊天，也不执行试聊。隔离试聊由 [#787](https://github.com/uichat-mira/mira-desktop/issues/787) 接入。

用户明确确认后，客户端重新读取所选文件，回传首次预览的 `package.sha256`。服务器复查实际包字节、会话、所有者、目标和确认期，更新另查当前版本、写入代次及启用授权。每个登录会话只保留最近一份可确认预览，有效期 10 分钟。连接关闭或服务重启后须重新预览。临时表仅保存确认所需的标识、会话指纹和摘要。确认消费和持久化在同一 SQLite 事务中，并发重复提交只成功一次。

## 本机导入和导出

设置页可以先[隔离试聊](role-preview.md)，再决定是否安装。草稿、发布、设为默认和[用于当前对话](role-selection.md)是独立操作。管理抽屉读取启用状态时，`activeRuns` 统计本机用户处于排队、运行、待审批或等待输入的任务。统计以任务原先绑定的实例为准，切换当前对话不会改写它。

- `POST /roles/packages/soul` 仅接收 `soulBase64`，按人格包正文规则校验单份 SOUL.md，返回 `kind`、`soul`、`bytes` 及 `sha256`。读取不落库。保存前重新读取并核对文件，明确保存后只创建本机草稿，首次启用另行确认。
- `POST /roles/:id/versions/:revisionId/export` 只读取本人指定版本。已安装原版提交空对象，沿用原清单、示例和清洗后的头像。自建版本提交 `packageId`、`version` 及可选 `author`。响应包含 `archiveBase64` 和从同一份字节回读的 `package`。核对清单后由客户端保存，不接受主机文件路径。
- v1 把本地人格核心、世界观、场景、约束合并到 SOUL.md，描述、表达风格和对话示例分别进入 IDENTITY.md、STYLE.md 和 examples/dialogue.md。合并的段落再导入时属于人格核心。内置头像引用、简介、标签、模型设置、相处设置与授权不会随包分发。分享前仍需检查手写内容。

## 持久化边界

- 新装生成独立实例。更新要求目标为本人启用的已安装版本，当前没有另存草稿。包标识或作者变更时只能新装。即使标识和作者完全相同，也不能代替本人选择与确认。当前是本地修改版时，先核对版本历史再决定回退到原包版本或单独新装。
- `SOUL.md`、`IDENTITY.md`、`STYLE.md` 依次进入 `persona`、`description`、`style`。示例按声明顺序以空行连接供角色使用，原示例独立保留。新包不会带入本机相处偏好。更新保留当前实例的相处偏好、模型参数、启用授权及既有线程选版。
- `role_install_assets` 按不可变内容版本保存清单、原条目摘要、示例及清洗后的头像。头像通过 `avatarBase64` 返回，原文件摘要仍对应导入字节。服务端不保存来源目录或整个 ZIP 文件。版本回退可重读旧资源，实体卸载随版本级联删除。重装不会自动恢复历史相处偏好。
- 请求格式或包检查失败返回 400。不可见或不存在的目标版本返回 404。确认过期、换包、代次冲突、角色停用或另存草稿待处理返回 409。界面保留当前内容，重新预览或先处理冲突。事务内资产写入失败会同时撤回版本和确认的修改。

## 停用、卸载与恢复

角色的发布状态、启用授权和[本机相处偏好](role-preferences.md)分别保存。设置页可以管理停用的人格，对话选择器只列出可用的正式人格。线程首次绑定时记录当时的版本，已有线程升级时补录一次。更新和回退保留原绑定，新线程使用当前版本。主动解绑后再次选择才会重新取版。

以下操作仅限本人本机登录。修改启用状态时传入 `expectedGeneration`。卸载和恢复还需同时提交 `expectedRevision` 与 `confirmed: true`，任一版本过期均返回 409。

| 接口 | 行为 |
| --- | --- |
| `GET /roles/:id/versions/:revisionId/avatar` | 读取指定版本的本机头像。克隆只复制清洗后的头像和公开设定，不继承原包来源或安装授权。原实例卸载后，副本仍可读取自己的头像 |
| `GET /roles/:id/activation` | 查看启用状态和实例代次 |
| `PATCH /roles/:id/activation` | 设置 `enabled`。停用时解绑线程，重新启用不恢复旧绑定或授权 |
| `POST /roles/:id/uninstall` | 必须指定 `preferences` 为 `keep` 或 `clear`。只有选择保留且设置非空才会返回非空的 `retainedId` |
| `GET /roles/retained-preferences` | 仅列出本人保留的设置、来源名称和时间 |
| `POST /roles/:id/restore-preferences` | 指定 `retainedId` 和目标实例，确认后一次性恢复到空设置。拒绝覆盖目标已有的偏好 |
| `DELETE /roles/retained-preferences/:id` | 清除指定的保留项 |

已有删除弹窗使用卸载接口。旧版直接删除接口遇到安装过人格包的实例或非空偏好时返回 409。卸载在一个事务里处理设置、解绑和内容清除，保留消息、任务和共同记忆。重装、克隆不会依照名称、作者或包标识关联偏好。

新建的私人对话任务记录本机实例、版本、授权标识和显示用的名称与头像标识。Pi 恢复任务、模型发送及新的工具调用前校验原授权。停用后再启用也不能复用原授权。任务被阻止时保留既有工具结果，在任务和消息中提示用户核对后再继续。授权校验无法撤回已发送的请求。升级前未记录人格绑定的任务不根据当前线程反推原授权。

正式对话的相处偏好编译由 #781 负责。隔离试聊与完整的安装、恢复界面分别由 #787、#788 负责。

## 定向验证

在仓库根目录执行 `pnpm --dir server exec vitest run src/routes/role/installation.routes.test.ts`。测试使用 Fastify、合成登录、真实隔离 SQLite 和本地样本，覆盖文件替换与重算摘要、并发确认、跨会话、重启、更新和回退、旧线程、停用、卸载与显式恢复、资产故障回滚。

运行 `pnpm --dir server exec vitest run src/routes/role/lifecycle.routes.test.ts src/agent/durable-runtime/approval-gate.test.ts src/agent/durable-runtime/cloud-turn.integration.test.ts` 验证线程选版、停用重启、卸载失败、聊天和记忆保留、等待审批期间撤权与工具调用次数。
