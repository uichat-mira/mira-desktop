# 版本化私人记忆

桌面服务按已认证的本地用户隔离。V1 继续使用原 Markdown 入口，V2 的事实版本、来源、已处理回合和操作回执放在同一个本地 SQLite 事务中，使用服务端已有的 better-sqlite3。这里不存知识库资料。V2 仍未向未迁移的账号开放写入，等待请求侧失效保护和客户端迁移就绪。

## 服务端接口

沿用已有认证和响应包装。桌面端通过 `desktop/src/shared/api/memory.ts` 访问。所有写命令都带 `operationId`，由发起端为每个意图生成，原样重试必须复用。标识符为 1 至 128 个非空白字符，版本为正整数。正文去除两端空白后长 4 至 500 个字符，类别沿用 preference、fact、decision、constraint。

| 入口 | 请求 | 数据 |
| --- | --- | --- |
| GET /memory | 无 | 已生效的记录和开关，V2 带 version、autoRemember，未知来源标明 unknown |
| POST /memory/preview | id、expectedVersion | 当前 version、受影响的正文版本号 versions、去重来源数 sourceCount。只读，不提供历史原文 |
| POST /memory/changes | action 为 create，附 kind、content | 变更回执 |
| POST /memory/changes | action 为 replace，附 id、expectedVersion、kind、content | 变更回执 |
| POST /memory/changes | action 为 forget，附 id、expectedVersion | 变更回执 |
| POST /memory/changes | action 为 undo，附 receiptId | 一次撤销的回执 |

回执包含 receiptId、operationId、action、id、version 和 active，描述该次操作提交时的结果。重放同一个操作不恢复历史状态，展示现状要重新读取。操作标识被复用到不同请求、目标变化或撤销已失效返回 409，目标或回执不可见返回 404，参数错误返回 400。未迁移的 V1 不接受 V2 命令，已迁移账号拒绝缺少版本的旧增删改，均返回 409。两种版本都支持 PUT /memory/settings 切换 enabled，手动管理与对话开关独立。

## 写入边界

- 客户端不能指定用户或聊天证据。宿主在收到本人明确指令时调用 admitConversation，向 recordConversation 一次提交同一原话中的多个独立事实。更正、忘记、撤销和开关变化使尚未提交的旧创建请求失效，重试必须沿用原始凭据，不能重新签发。对话证据按 threadId、userMessageId、assistantMessageId 及可用的 revision 留存。回放判定使用线程和用户消息，两种措辞或重新生成助手回复不会产生第二次写入。
- 更正追加新版本，旧来源仍属于旧版本。忘记追加无正文的当前版本，保留历史以支持阻止重放和一次撤销。撤销仅在该事实未被再次变动时有效，也会递增版本。不会删除原聊天或修改已有任务。
- 该存储契约不执行意图识别、自动学习、历史请求过滤或推算失效。预览范围限于目标自身的版本和依据。后台 V1 整理器不能越过 V2 版本校验。

## 旧档切换与回退

`server/src/memory/memory-migration.ts` 提供按账号执行的离线维护函数。参数 `root` 与服务的记忆根目录一致，`userId` 为已核对的本地用户编号。操作期间先停止该账号的写入方。普通启动只识别已完成切换的账号，不扫描或批量转换私人档案。

1. `prepareMemoryMigration(root, userId)` 全量读取原文件，包括用户手写段落、托管区块、设置、日志、删除记录和已处理回合。它不使用对话快照的大小或条数限制。未知来源不补造，无法核对的冲突和损坏数据会中止并指出文件或记录位置。独立运行此步不会切换账号。
2. `migrateMemoryUser(root, userId)` 从原档重建未生效的候选库，重开后验证数据库完整性、来源、版本、开关及文件指纹。通过后将 `users/<id>` 整体移到 `v2/<id>/legacy`。自定义文字留在原文中，不会变成模型指令。版本化数据保存在 `v2/<id>/memory.sqlite`。切换结果包含版本、现行事实、已忘记事实和已处理回合的数量。再次执行识别现行库，不重新导入。
3. 切换前中断仍以 V1 为准。切换后旧目录即使重新出现，也不能覆盖 V2。归档存在而数据库缺失、损坏或账号不符时停止读取，不创建空库掩盖故障。单独拷回旧 Markdown 无法恢复新版数据。
4. `rollbackMemoryUser(root, userId)` 只允许无新版操作、开关与归档一致、旧读取路径能完整获得同一批有效事实的账号回退。旧正文包含已删记录、缺失来源会被旧解析器略过、文件超过旧读取上限或原路径已被占用时均拒绝。回退后旧目录重新生效，候选库不再接收写入。若发生更正、忘记或撤销，保留新版库，在能读取新版的服务上恢复，不强制覆盖旧档。

## 验证

在仓库根目录执行 `pnpm --dir server run test:memory`。迁移用例使用 `.test-artifact/` 中的独立合成档案，覆盖实际文件、SQLite 事务、独立导入进程退出、重开、回退和账号隔离。路由测试仅替换认证主体和运行目录。真实用户升级与实际模型历史过滤另行验证。
