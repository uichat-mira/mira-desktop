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

**实时观察与原库历史读取均可行，采用官方 SQLite storage + readOnly Harness。** 维护者 2026-12-12 明确授权补测原库，实验通过后直接采用 Pi 原生 API、解除 DSK-042 技术阻断。严格文件级只读 storage 初始化的限制仍真实存在，但不再是采用原生观察模式的阻断。业务记录不变、无调度/恢复/额外模型或工具调用是本产品观察语义；不承诺 SQLite 物理层零写入或零锁竞争。详见 §7 最终决策及补测。

保持 Pi 为唯一执行事实源、现有 Workbench 为唯一工作台。仅 Desktop；不改执行、审批、恢复、存储、Mobile、Remote Host 或触界，不建新执行账本。

## 1. 严格文件级只读打开的限制（保留反例）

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

## 2. 第一轮：已提交原生记录可重开、分页、独立进程读取（历史实验）

在 `trajectory.integration.test.ts` 新增一个实际 `openPreparedDurableMain` + Native Main/Child + 已注册的真实 read tool 用例。确定性 faux provider 是外部模型边界替身，不替换 Pi 或工具执行：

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

## 5. 第一轮曾提出的历史读取取舍（已由 §7 决策替代）

首选在 SDK 自身解决真正的只读 storage 初始化：验证现有 schema/metadata 版本，明确禁止创建/迁移，使用只读连接，旧/缺失文件拒绝；然后原样调用现有 Harness readOnly + native scan/UsageDoc。须核对官方修复版本或实现，取得批准后再修改依赖；未在本卡进行升级、vendor patch 或外部提交。

若暂不等待 SDK，可评估一个**严格版本约束、只读 SQLite 查询**的窄 Host 适配器，仅映射原生已存在的字段，不写数据、不驱动、不另建库；本次只证明直接 SELECT/拒绝 UPDATE，尚未验证完整的原生查询、UsageDoc 重构、schema 兼容和成本。该方案依赖 Pi 私有存储格式，是显式架构取舍，需维护者先批准。不得将可写 storage + readOnly Harness 直接用于用户原库；不得用临时复制整库作默认生产 fallback。

第一轮记录的技术阻断及备选路径保留为研究历史；最终决策见 §7，不采用上述替代方案。

## 6. 第一轮复现、证据和范围（历史）

在关联分支、根目录运行：

```sh
NO_PROXY="127.0.0.1,localhost,${NO_PROXY:-}" no_proxy="127.0.0.1,localhost,${no_proxy:-}" \
  pnpm --filter @ui-chat-mira/server exec vitest run \
  src/agent/durable-runtime/trajectory-poc.test.ts \
  src/agent/durable-runtime/trajectory.integration.test.ts \
  src/agent/durable-runtime/session.test.ts
pnpm check
```

Mac arm64 Node 26.13.1：T2/T3 3 files 66/66（新增 3 个 POC 用例），exit 0；pnpm check exit 0；diff check clean。日志位于本地 `.test-artifact/dsk041-regression.log`、`.test-artifact/dsk041-check.log`。早期探针缺 registry 初始化、补充 SQL 探针误用表名导致失败；核对实际 SDK schema 并修正 test-only 探针后全量相关回归通过，未修改产品代码或削弱验证。对照候选为本报告所在提交，回退点 `4cb61af7`；提交只包括测试及报告。

未执行：Windows/Intel、真实付费模型、Electron/UI、现存用户历史库、生产 API、历史活跃跨进程 reader、真实旧 schema 迁移、长轨迹性能、生产历史保留清理。不能宣称产品历史只读已解决、SMOKE-06 已验收或 #642 可无条件开始。没有关闭卡或晋级环境的授权。


## 7. 最终补测与维护者决策（2026-12-12）

维护者授权采用官方推荐的 SQLite storage 正常打开 + Harness readOnly，而非文件级严格只读。参考上游讨论 [earendil-works/pi #11939](https://github.com/earendil-works/pi/issues/11939)；实际技术依据以本仓库锁定 1.8.0 及下述运行证据为准。

```ts
// 已验证存在且属于授权 Run 的当前 schema 库；非执行入口。
const storage = await openNodeSqliteStorage(file);
const viewer = await Harness.open(storage, {
  models: createModels(), registry: createRegistry(), readOnly: true,
}, context);
// native scans / snapshot; finally close viewer only
```

### 实际补测

同一 Mac arm64 / Node 26.13.1 / Pi Durable+Chord 1.8.0；从 4f6e1ce7 的第一轮验证提交继续。更新 Main/Child 历史用例，去掉副本，读真实隔离 fixture 原库；新增三个测试。

- 原库 Main/Child：2 conversations、16 entries、10 tasks、4 receipts；模型 6 次、实际 read tool 3 次，读取前后计数不增加；同进程及独立 Node 进程读原库，原文件哈希、目录文件列表不变，accounting 与执行结算一致；无注册 provider 的历史进程 wake.active=false。
- 独立已完成 Run：原始 DB 122880 bytes，主文件与 driver-lock 的 SHA256、文件清单在观察前后完全一致。用 test-only SQL 对九张原生表的 schema 和全部记录（含 schema version / allocator / commit sequence）比对，完全一致；readOnly 拒绝 resume/submit/appendEntry。此 SQL 仅是验证证据，不是产品轨迹读取方案。
- 活跃原库：同进程单独打开 readOnly Harness，并启动独立 Node 进程读取正在运行的 task（running、wake.active=false）；原任务保持 placed，打开、读取及独立观察进程关闭期间九表业务记录不变；原驱动仍独占 driver lock。观察者保持开启，驱动完成提交，观察者后续 native scan 读取 done 和新答复。观察者关闭不改变完成后的逻辑状态；总计仍只有 1 次模型请求。一次 guarded open 实测约 0.64ms（小样本，非 SLA）。
- 缺失/未初始化/非当前 schema：test-only preflight 先验证已有文件、再通过 Chord 只读连接确认 durable_schema.version=3。缺失拒绝且不建文件，空库及人为构造的旧版本标记库拒绝且哈希不变。**反例：无 preflight 的官方 storage 打开缺失路径会创建库**。不能用 bare open 当历史查找接口。不是旧版本真实数据库迁移测试，也不证明跨进程删除/替换文件的 TOCTOU 无风险。

相关三文件 T2/T3 69/69，全量相关回归通过（5 个 trajectory-poc tests、62 delegation、2 session；新增 3 个用例，相比第一轮 66）。命令沿用 §6；本轮日志 `.test-artifact/dsk041-official-regression.log` 与 `.test-artifact/dsk041-official-check.log`。未调用付费模型或访问用户数据库。

### 对 DSK-042 的确定约束

1. **采用 Pi 原生 API**。活跃 Run 继续复用现有 Session 的读取和 observeCommits；已结束/独立重开历史才用官方原库 reader，不通过执行入口，不抢 driver lock、不 recover、不 root/submit/wait，不额外模型调用。历史 reader 用空 provider/registry。无自研 SQL 轨迹解析、fork/patch、整库复制或第二存储。临时 SQL 检查仅限防止误开不兼容 schema 的窄 preflight，不读取业务字段。
2. 先校验账号/线程/assistant message/Run 绑定、服务端推导文件、已有且当前版本、拒绝空/缺失/不兼容库。不得在浏览时自动建库、迁移或恢复。preflight 与打开之间的文件生命周期竞态由 #642 处理；同一 Host 若有删除/清理操作应与打开协调，若无法证明路径仍为授权原库就拒绝。当前 thread 删除不清理 native 文件，须以应用所有权作为访问门槛。禁止把裸 open 的创建语义当作允许副作用。
3. 只读是 Harness 业务语义。允许 SDK 正常 SQLite 初始化事务、WAL/SHM 与 checkpoint；不承诺零磁盘操作。短时 reader、有限页/详情、取消时释放，不能长时间持锁或在同步 observer 内序列化大结果。跨进程 reader 可以 scan 最新提交；不能假设本地 observeCommits 自动接收其他进程的提交。实时走活跃驱动。
4. §4 的安全投影、真实身份、未知/截断、不可重建的瞬态以及权限合同仍生效。旧 schema 不自动迁移；需要真实跨版本兼容时另行裁决。长轨迹、Windows、真实模型、产品路由、恶意文件替换等未在本 POC 验证。

技术阻断已解除，后续 #642 可在正式工作授权与前置卡交付/验收流程下实施。保留原生 Issue 依赖，不将 POC 通过冒充 #642 已交付。此轮不修改任何生产代码、依赖或用户数据。
