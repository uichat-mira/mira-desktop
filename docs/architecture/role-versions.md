# 角色版本与草稿

适用范围为 [#778](https://github.com/uichat-mira/mira-desktop/issues/778) 的本地角色 API 和应用数据库。

## 三个标识

- `personaId` 沿用 `roles.id`。改名、编辑、发布和回退均保留这个 ID 及 `threads.role_id`。本地用户拥有实例，Mira ID 的登录状态不参与查找。
- `revisionId` 指向内容快照。每次按修订号查找都必须同时验证角色和所有者。快照只保存名称、简介、头像引用、标签和七段设定。包来源由可信仓库调用独立写入 `source`，字段为 `packageId`、`version`、`sha256`。它仅用于核对内容，不能决定本地身份或权限。
- `generation` 从 1 开始。保存草稿、发布、回退和更新现有角色都会递增。回退到曾用版本也不会回退写入代次。单独保存模型参数只更新角色本身与代次。

`roles` 保留当前角色投影，供既有调用方和绑定线程读取。`role_revisions` 保存不可变内容，`role_drafts` 为每个角色保存至多一份另存草稿。旧档中状态为 draft 的角色保留初始快照和原显示，首次发布前 `currentRevisionId` 为空。另存草稿不改变原线程的设定。已有运行继续使用其原始输入。

## 读写

以下为服务端路径。全部沿用本地认证和原用户归属校验。普通角色接口增加 `generation`、`revisionId`。客户端使用 `desktop/src/shared/api/roles.ts`。

| 操作 | 输入与结果 |
| --- | --- |
| `GET /roles/:id/versions` | 同一次读取返回 `personaId`、`generation`、`currentRevisionId`、`draft` 和按创建顺序倒排的版本元数据 |
| `GET /roles/:id/versions/:revisionId` | 返回精确版本的元数据与 `content`。未知版本返回 404 |
| `PATCH /roles/:id/draft` | 提交 `expectedGeneration` 和完整 `content`，包含 `name`、`summary`、`avatarId`、`tags`、七字段 `prompt`。返回含新代次的当前角色，另存草稿可从版本列表读回 |
| `POST /roles/:id/publish` | 提交 `expectedGeneration`。发布草稿、切换当前版本和清除另存草稿在同一事务完成 |
| `POST /roles/:id/rollback` | 提交 `expectedGeneration` 与 `revisionId`。只接受已发布版本，保留其他版本、另存草稿与当前模型参数 |
| `POST /roles/:id/versions/:revisionId/clone` | 复制指定版本为新草稿，产生独立角色和初始快照，不继承来源声明、模型参数或线程绑定 |

桌面编辑器的原保存和模型参数入口均向 `PATCH /roles/:id` 回传实际读取的 `expectedGeneration`。旧客户端升级前已发起的保存可以在初始代次完成，后续无代次请求按过期处理。存在另存草稿时直接改写底稿会冲突。代次不匹配、无可发布草稿或试图回退到未发布草稿返回 409。保留本地输入，重新读取并比较后再决定是否保存。未认证返回 401，其他本地用户访问返回 404。

## 升级与恢复

升级前停止写入并保存应用库的一致备份。初始化在一次 SQLite 事务内补列、创建版本表并仅为没有指针的角色生成初版。既有内容、模型参数、时间戳和线程外键原样保留。初始化失败会回滚，排除磁盘或权限等实际错误后重启再试，不手工清空版本指针。发布故障也会回滚到此前状态。

内容回退使用上面的 rollback 接口。程序需降级时停写并恢复升级前一致备份，升级后新增内容需先另行保存。旧程序直接写入新库会绕过代次和版本维护。角色删除仍采用原接口的实体删除与线程解绑，版本和草稿随之删除。包安装、停用与卸载策略由 [#786](https://github.com/uichat-mira/mira-desktop/issues/786) 处理。
