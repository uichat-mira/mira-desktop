---
status: planning
owner: agent-runtime
last_verified: 2026-12-12
layer: raw-source
module: Agent
feature: Trajectory
doc_type: implementation-evidence
canonical: false
related:
  - ../TOOL_CURRENT_TRUTH.md
  - durable-runtime-candidate.md
  - ../uchat.md
---

# Trajectory 原生只读技术验证（DSK-041）

工作项 [#641](https://github.com/uichat-mira/mira-desktop/issues/641)，SMOKE-06。源码基线 `4cb61af7e2eb18eaed3f20f12c7bf45e460c5298`；实际测试环境 Mac arm64 / Node 26.13.1 / Pi Durable、Chord 1.8.0（现有锁文件）。本报告仅记录技术实验和建议，不是生产接口、产品验收或后置任务授权。

## 结论

**实时观察可行；原生严格只读历史打开在现行 SDK 存在阻断。** Pi 的 Harness 只读语义确实有效，但 SQLite storage 初始化仍要求写入。历史信息本身没有丢失：在隔离副本上用只读 Harness 及真实原生扫描 API，可复验 Main、Child、调用、返回、错误、任务时间和用量。不能把副本实验当成生产原库的无副作用读取。

保持 Pi 为唯一执行事实源、现有 Workbench 为唯一工作台。仅 Desktop；不改执行、审批、恢复、存储、Mobile、Remote Host 或触界，不建新执行账本。

## 1. 存储打开阻断（复现证据）

现行 `server/src/agent/durable-runtime/session.ts` 将可信服务端 storageRoot 下的文件命名为 SHA256(JSON.stringify([userId, runId])) + ".sqlite"，另有独立 SQLite driver-lock。运行时打开会创建/初始化并取得单驱动锁；绝不能拿它当历史查询入口。

实际安装 SDK：

- Chord `sqlite/node` 的 `mode: "read-only"` 使用 Node SQLite readOnly、deferred BEGIN，不创建目录、不主动 checkpoint。
- Pi `openNodeSqliteStorage` 调用 `SqliteStorage.open`，**无条件**执行 `applySqliteMigrationsForSchema`。Chord 的迁移函数即使已是最新版本，也执行 CREATE TABLE IF NOT EXISTS 与 INSERT OR IGNORE。因此存储层严格只读初始化失败，与 Harness 的调度权限无关。
- Harness `readOnly: true` 拒绝启用调度及写入，且不会进行任务恢复；此能力需要先成功打开 storage。

`trajectory-poc.test.ts` 使用真实原生生成的已提交 schema 3 SQLite：

| 实验 | 实际结果 |
| --- | --- |
| 已存在、已关闭、当前 schema 的文件 + native storage mode read-only | attempt to write a readonly database |
| 缺失路径 | 拒绝，不创建目录/文件 |
| 未初始化 SQLite 文件 | 拒绝初始化，主文件大小及 SHA256 不变 |
| 上述已存在文件的主库 | 122880 bytes，失败前后 SHA256 相同 |
| 失败后的 WAL / SHM | Mac 实测新增 0 bytes WAL、32768 bytes SHM；不是零文件副作用 |
| Chord 原生只读 DB facade 直接 SELECT schema / count(entries) | 成功，schema=3、entries=2；UPDATE 被拒绝，主库 SHA256 不变 |

直接 SELECT 只验证底层查询可达，不承诺私有 schema 的长期稳定，也不把 SQL 探针作为生产查询实现。已经存在的旧版本真实数据库没有单独迁移验证；从初始化源码可见该路径会尝试迁移，不能容许观察器触发迁移。仅对 fixture 做实验。

## 2. 已提交原生记录可重开、分页、独立进程读取

在 `delegation.test.ts` 新增一个实际 `openPreparedDurableMain` + Native Main/Child + 已注册的真实 read tool 用例。确定性 faux provider 是外部模型边界替身，不替换 Pi 或工具执行：

- Main 成功读文件、失败读不存在的文件、委派 Child；Child 读真实 fixture 文件；Main 最后完成。
- 结束后关闭驱动；将 fixture 主库复制到独立测试文件，**只在这个可销毁副本上**使用可写初始化的 storage + 只读 Harness。拒绝 resume、submit 和直接 appendEntry 写事务。
- 扫描原生 Conversation/Entry/Task：2 个 conversation、16 条 Entry、10 个 Task、4 个 pi.tool（包含 delegate_task）；Entry page size=2，9 页，无重复 ID；4 个工具 task 的 startedAt/endedAt 已记录，Child owner.taskId 对应 Main 的委派 task。
- 读回具体 toolCall.arguments、toolResult.content、isError 和父子关系；nativeRunAccounting 与原运行结算报告完全相同，UsageDoc 可读。
- 原运行 6 次模型请求、3 次实际 readTool.execute（另有原生委派）。同进程查询、拒绝写入及独立 Node 进程重开后，原模型/工具计数不增加。独立进程无注册模型 provider、无应用工具注册，读回 2 conversations / 16 entries / 4 tool result entries，wake.active=false。
- 原始 fixture 主库 SHA256 不变。调用实际 threadService.deleteThread 后原 native 文件依然存在，SHA256 不变。这是**保留/删除边界风险**，不是已完成删除治理。历史访问必须要求当前拥有且尚存在的 thread + assistant message，不得把残留 native 文件视为可访问历史。
- 这次小样本原生分页扫描约 0.45ms（16 条 Entry / 10 个 Task，不含打开、JSON 传输、脱敏及界面）。仅诊断数据，不是延迟 SLA；大规模数据、慢查询和锁竞争成本由后续真实规模夹具验证。

副本只在 `.test-artifact/` 内测试，未提出作为生产默认方案；没有读取真实用户数据库，没有新增运行账本。

## 3. 实时观察不取得驱动权

真实 `openDurableCandidate` + 挂起的确定性模型生成。两个 observeCommits 观察者订阅同一 Session；扫描原生提交记录，观察到 placed submission 及 running task。重复打开同一驱动在当前进程被拒；单独 Node 进程尝试锁同一个 driver-lock，收到 database is locked。一个观察者 detach 后不再收事件，另一个继续从 3 个 commit 到 4 个 commit；原模型完成（1 次请求）、答复成功，无取消、无新增任务。

实现建议：活跃 Run 只复用该驱动持有的原生只读查询/观察面；不打开另一驱动，不调用 recover 或等待类推进 API。当前 `openPublicEvents` 在启动调度之前建立初始 snapshot 和 observer；中途打开 Trajectory 时不可原样照搬 snapshot-then-subscribe 以免漏掉中间提交。需验证原生 watch/attach-first+有界缓冲的快照交接，丢失时只重读快照。observer 是同步回调，禁止在回调中序列化大结果或等待网络。观察结束 detach，不能 close 驱动。

## 4. 下一卡的接口边界（建议，尚未实现）

所有读取以已有 AgentRun 的 userId/threadId/assistantMessageId 与 runtimeInput.durableCandidate 为入口；核验实际 threadRepository.findById(id,userId)、threadService.getMessageById(id,userId) 和消息角色/线程/metadata.agent.runtime/runId 绑定，再由服务端推导 storage 路径。不存在、已删除、异账号/异线程一律拒绝；现有 AgentRunRepository.get(runId) 本身不是账号/消息授权。不得接受客户端文件路径或原生库选择器。活跃与历史使用同一允许字段的投影；现有 Remote Host 路由不扩大。

| 字段 | 原生来源 / 语义 |
| --- | --- |
| run/thread/message | Host canonical binding，授权后使用 |
| conversation / parent | ConversationRecord.id / owner.conversationId / owner.taskId |
| 模型请求 | AssistantEntry.id、byTaskId、provider/model、stopReason、provider reported usage；缺失/零/失败按 accounting 语义标为未知或部分，不把记录数等同于真实网络尝试次数 |
| 工具 | pi.tool TaskRecord.id、input.assistant/callId 或 nested call、ToolResultEntry.id/byTaskId、toolCallId/isError/diagnostics code；与 Chat 既有 tool:taskId / hashed callId 对齐 |
| 参数与结果 | 仅安全字段和已实际保留的 model-facing toolCall.arguments / ToolResultEntry；并非外部工具的无限原始输出。按需读取、脱敏、截断和显式缺失，禁止任意详情/diagnostics/credentials/raw Entry 透传 |
| 时间 | startedAt/endedAt（task wall span 含等待、恢复、审批，不是纯工具或模型网络耗时）；旧版本可能缺字段。Entry.id 表示创建顺序，不是时间；同事务 mutation 无严格内部发生顺序，不伪造时间戳 |
| 轨迹 | 已提交 Entry、最终 TaskRecord 与可得原生回执；observeCommits 为当前 Session 的实时通知，不是历史事件日志。重开不保证恢复瞬态、每次重试、流式片段及完整状态变迁 |

建议窄的按线程 Run 列表/轨迹 page/详情查询，只有前台可见的 Surface 订阅；分页采用实际 native cursor、稳定 ID 与当前 owner，详情限幅。现有 public-events 的默认 Chat 状态/协议保持不变。原始 thinking、内部 system/private context、密钥及鉴权绝不公开；原生内部记录可含私有数据，不能使用 raw JSON 直接响应。实际历史源缺失必须明确标示，不生成补偿 Run。

## 5. 待维护者裁决：历史存储读取

首选在 SDK 自身解决真正的只读 storage 初始化：验证现有 schema/metadata 版本，明确禁止创建/迁移，使用只读连接，旧/缺失文件拒绝；然后原样调用现有 Harness readOnly + native scan/UsageDoc。须核对官方修复版本或实现，取得批准后再修改依赖；未在本卡进行升级、vendor patch 或外部提交。

若暂不等待 SDK，可评估一个**严格版本约束、只读 SQLite 查询**的窄 Host 适配器，仅映射原生已存在的字段，不写数据、不驱动、不另建库；本次只证明直接 SELECT/拒绝 UPDATE，尚未验证完整的原生查询、UsageDoc 重构、schema 兼容和成本。该方案依赖 Pi 私有存储格式，是显式架构取舍，需维护者先批准。不得将可写 storage + readOnly Harness 直接用于用户原库；不得用临时复制整库作默认生产 fallback。

本卡明确记录阻断；不擅自进入 #642 生产 API。

## 6. 复现、证据和范围

在关联分支、根目录运行：

```sh
NO_PROXY="127.0.0.1,localhost,${NO_PROXY:-}" no_proxy="127.0.0.1,localhost,${no_proxy:-}" \
  pnpm --filter @ui-chat-mira/server exec vitest run \
  src/agent/durable-runtime/trajectory-poc.test.ts \
  src/agent/durable-runtime/delegation.test.ts \
  src/agent/durable-runtime/session.test.ts
pnpm check
```

Mac arm64 Node 26.13.1：T2/T3 3 files 66/66（新增 3 个 POC 用例），exit 0；pnpm check exit 0；diff check clean。日志位于本地 `.test-artifact/dsk041-regression.log`、`.test-artifact/dsk041-check.log`。早期探针缺 registry 初始化、补充 SQL 探针误用表名导致失败；核对实际 SDK schema 并修正 test-only 探针后全量相关回归通过，未修改产品代码或削弱验证。对照候选为本报告所在提交，回退点 `4cb61af7`；提交只包括测试及报告。

未执行：Windows/Intel、真实付费模型、Electron/UI、现存用户历史库、生产 API、历史活跃跨进程 reader、真实旧 schema 迁移、长轨迹性能、生产历史保留清理。不能宣称产品历史只读已解决、SMOKE-06 已验收或 #642 可无条件开始。没有关闭卡或晋级环境的授权。
