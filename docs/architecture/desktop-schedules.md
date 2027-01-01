# Desktop 定时计划

本机 Server 保存计划和触发事实。正式消息、审批和 Run 继续由 Host 与 Pi Durable 持有。时刻统一为 UTC 毫秒，展示使用计划时区。应用退出和设备休眠期间无法执行，重新就绪后按同一规则判断。

## 管理接口

路由使用现有本机登录 Bearer 凭据。归属取自认证账号，禁止远程设备和 Cloud Caller。开发环境的 /api 前缀由 Vite 代理处理。响应沿用平台 success(data)。跨账号查询返回 404，版本冲突或同请求 ID 不同定义返回 409。

| 方法与路径 | 输入与语义 |
| --- | --- |
| POST /schedules/preview | 请求体直接传定义，返回校验后的 definition、未来最多三个 upcoming 时刻及所选文件的 sourceKey。仅编辑时传查询参数 planId，扣除该计划已占用或跳过的时点。预览不写库 |
| POST /schedules | requestId 与 definition。相同账号相同请求和原定义返回同一计划，重放不复活已结束计划 |
| GET /schedules | 当前账号计划列表。可传 view=overview 附带最近一期 latest，以及被后续记录遮住的待处理原运行 pending。概览不附带提醒历史正文 |
| GET /schedules/agenda | 当前账号本机日历，from 含、to 不含，均为 UTC 毫秒，最多 8 天以容纳本地跨夏令时的一周。返回 items 和 truncated。按原定时间归档，手动执行用记录时间。已发生项有 id、status 和 manual，预排仅有 planId 和 at。只读复用原时钟和已占时点，不调用模型、校验文件或推进游标。记录优先，每计划最多预排 168 次，合计最多 600 项。截断时请缩小范围或查计划历史 |
| GET /schedules/results | 当前账号最近 50 条有结果或需要处理的记录，按记录时间倒序，返回 results。默认略过跳过、重叠、基线和无变化。传 planId 则取该计划最近 50 条记录，包含静默检查和跳过 |
| GET /schedules/:id/occurrences/:occurrenceId | 本期原始记录、当前运行状态、标题、提醒正文和最近一次通知事件及回执 |
| GET /schedules/:id | 计划及其版本、状态、下次时间 |
| PUT /schedules/:id | version 与完整 definition。重新计算未来时点，保留已跳过记录 |
| POST /schedules/:id/pause 或 resume | 携带 version。暂停只管未来，恢复从当前时刻之后开始 |
| POST /schedules/:id/skip 或 end | 携带 version。跳过一个尚未到期的时点，或结束计划并保留历史 |

### Desktop 入口与确认

左侧时钟按需加载定时任务。列表打开、窗口重新获得焦点、用户刷新和操作完成时读取概览。关闭界面只取消本次查询，调度仍由本机 Server 持有。通知点击直达原执行。登录变化会卸载弹窗并作废旧请求，即使重新登录原账号也不会带回上次打开的页面。

- 管理入口与对话草案在独立全宽页共用 `ScheduleEditor` 和确认流程。列表与日历通过同一个管理器查看详情、执行操作和打开单次记录。调用者可传 `draft` 和稳定的 `requestId`，编辑时改传 `editing`。先预览再明确确认，返回修改后必须重新预览。界面只转换本地时间和时区偏移，候选日期由服务端计算。
- 选源只复用现有工作区内的单文件引用。创建和修改提交预览返回的原定义和 `sourceKey`。服务端按当前账号重新解析文件并比较身份，替换返回 409 / `SCHEDULE_SOURCE_CHANGED`。内容正常更新仍由增量监测处理。旧接口允许省略此字段。
- 创建和立即运行在同一次确认的重试中复用请求 ID。编辑、暂停、恢复、跳过、结束和立即运行携带原版本，冲突后由用户重新加载并核对。结束保留历史，停止已受理的 Run 仍在原对话操作。

示例为请求创建一份只读周报草稿。执行条件和交付能力取决于当前接入的宿主。

```json
{
  "requestId": "weekly-draft-01",
  "definition": {
    "title": "稳定性周报",
    "instructions": "根据已授权来源整理本周稳定性草稿，标明数据截止时间",
    "purpose": "report",
    "rule": {
      "kind": "calendar",
      "zone": "Asia/Shanghai",
      "start": "2027-01-01T18:00:00+08:00",
      "frequency": "WEEKLY",
      "weekdays": ["FR"]
    },
    "notification": "local"
  }
}
```

- start 使用精确到秒、带明确偏移的本地时刻。偏移必须与 IANA 时区一致。once 执行一次，interval 以 everyMs 为间隔从起点递推，最短一分钟。calendar 支持 DAILY、WEEKLY、MONTHLY、YEARLY，every 指周期倍数，周选择用 weekdays，排除日期用 exclude，次数用 count。周期可设包含边界的 until。工作日指明确的星期组合。
- 迟到只合并到最近一期。morning 默认 3 小时，report 与 reminder 默认 24 小时。一次性可传 deadline 明确截止。一次性智能体任务没有截止时允许 60 秒计时偏差，过后待手动确认。monitor 核对一次变化。一次性到期后不再产生新自动时点。
- notification 为 local 或 silent。reminder 不接受 workspace 或 model。monitor 需要工作区文件。workspace 使用现有工作区接口返回的 target，包含 source、scopeKey、relativePath。传入的是授权引用，执行时仍需复核。不要在任务说明中放入密钥。

## 从对话提出计划

仅本机本人发起的普通主对话可经 `tool_search` 发现 `schedule_proposal`。工具提交自足的说明、用途和带时区的时间规则，需要文件时由用户在桌面弹窗选择。工具不能指定模型、工作区凭据或审批结论。渠道、远程、子智能体和定时 Run 均不可递归创建草案。

- 只有原 Run 在原助手消息上提交成功的根工具活动才能打开草案。UChat 传入 threadId、runId、taskId 和公开 callId 定位，消息正文与第三方工具内容不能确认。重放同一调用不会刷新有效期。
- 本机通过 `POST /schedules/proposals/open` 查原草案或已创建回执。草案有效期 24 小时，切换登录后需要重新提出。取消走 `cancel`，不创建计划。重挂载不会自动提交。
- `preview` 绑定本次草案、规范化定义、文件身份及首个时点。只有用户核对后发出的 `confirm` 才能按原版本创建。修改后须重新预览，重复提交同一确认只返回同一计划。计划和回执在同一事务内写入，未来运行的审批权限保持独立。

## 存储和迁移

在现有用户与线程表就绪后执行 initializeScheduleDatabase。幂等新增 schedule_installation、schedule_plans、schedule_proposals、schedule_occurrences、schedule_deliveries 与索引，不回填已有对话。安装标识归当前本机数据库，不能用它证明物理设备的唯一性。整库复制不属于跨设备转移授权。

自动时点按账号、计划、原定 UTC 毫秒唯一。版本只用于拒绝过期操作。手动请求用独立 requestId。触发记录关联可选的 thread_id、run_id，保留合并起点与当时版本，不复制原生运行状态。回退到没有此功能的代码时停止调度，保留这些表及原有线程，不自动执行破坏性回退。
## 到期检查与执行接入

应用持有一个 ScheduleHost，在 Server 成功 listen 后 start，在 onClose 停止。前台关闭和禁止休眠分开处理。没有实时会话时不启动计时器，也不根据最后一条 HTTP 请求激活账号。

| 调用 | 调用者与合同 |
| --- | --- |
| setSession(live) | 由受信本机生命周期桥提供 owner、profileId 和同步 isCurrent()。切号或重新登录时替换，登出立即传 undefined。还会对照数据库中的活跃账号和配置身份。绝不持久化 token |
| setOnline(boolean) | 宿主通知联网变化。报告与晨报等待网络，普通提醒和无模型本机检查可离线处理 |
| wake("resume") | 系统恢复时使用。计划改动会通知 wake("change")，校时最多间隔一分钟，先到的时点优先。无须按计划轮询 |
| setReceiver(purpose, receiver) | 按用途注册实际接收器，移除时传 undefined。缺少接收器不伪造已完成。本机提醒只提交触发记录，报告交给现有 Durable Host |
| wake("settled") | 被占用的后台执行名额释放后通知重查 |
| POST /schedules/:id/run-now | 携带 version 和 requestId，复用本机身份与同项互斥。重复请求取原回执，不挪动周期。当前会话、接收器或执行名额不可用时返回 409 |

一次发生使用原定 at 和最早合并时点 from。启动、唤醒和时钟校准采用同一检查。改期或重新确认定义只从现在向后生效，已经跳过或已有执行关联的日期不能再次派发。迟到的一次性工作需要确认时保留 confirm 记录，计划仍 active、nextAt 为空，允许显式立即运行一次，受理后结束。

**提交边界**　接收器可以先做只读预检，应在完成准入后立即返回。需要模型时，必须在现有 onAdmitted 的同一应用数据库事务中同步调用 commit({kind:"admitted",threadId,runId})，任意冲突须抛出并回滚整个事务。绑定同一 Run 的唯一约束禁止多次使用。提醒在本地交付前记录 reminder，无变化用 unchanged，确定失败可记 failed。状态指触发决定，不表示外部动作已经成功。未提交不能执行外部动作，回执未知时不得盲目重试。

## 计划授权与审批

权限以创建者确认的计划为上限。普通聊天、移动端和渠道请求不能声明计划身份。正式执行必须同时匹配当前登录、账号与配置身份、原计划及授权版本、触发记录、独立线程和原 Run。当前设备只有一份活动登录，退出登录或换号立即失去原权限。关窗不等于登出。

- 没有指定文件时不提供任何工具。指定文件时，仅当宿主仍披露并允许原内置 `read` 时，才可以读取选中的单个普通文件。只接受该相对路径或对应的 `/workspace/` 路径。文件内容作为数据处理，不启用技能、工具搜索、子任务、终端、浏览器、MCP、外部发送和计划管理。
- 创建和编辑时按账号及引用核实工作根和文件身份。每期允许文件在原位置正常更新，受理后冻结当期文件版本。对话工作根改变、路径被替换、链接跳转或审批期间文件内容变化都需要重新核对。读取复用工作区文件描述符校验和文本预览上限，首期仅支持不超过 256 KiB 的 UTF-8 文本。目录选择不授权递归读取。
- 沿用 Pi Durable 的原生审批。允许范围内需要审批时，信号必须对应原调用、参数和 Run。批准前后、工具执行时和发起模型请求时会重验。全局自动批准不能扩展范围。暂停或跳过未来时点保留已受理 Run 的原有权限。编辑、明确结束或换号会撤销旧授权。
- 数据库按原表增量迁移。schedule_installation 的 login_key、login_id 只用于识别账号切换，不能据此建立登录。schedule_plans 的 resource_key、scope_revision 记录资源身份和授权版本。升级前未记录身份的文件计划必须经编辑重新确认，不自动为当前同名文件授予权限。运行输入只保存必要的来源标识，不保存 Bearer、API 密钥或浏览器凭据。

## 关窗和后台运行

Windows 单击托盘时钟打开 Mira，右击显示菜单。macOS 单击菜单栏时钟显示菜单，也可通过 Dock 重开。仅在标准受管模式下提供常驻选项。

| 操作 | 行为 |
| --- | --- |
| 勾选「关窗后继续在后台运行」 | 保存设备偏好。关最后一窗会销毁窗口，保留唯一的主进程和受管服务。触界页面和用户终端同时释放，依赖已释放页面的操作会报告资源不可用 |
| 取消勾选 | 默认行为。关最后一窗即退出。在没有窗口时取消勾选会立即退出 |
| 暂停本机定时任务 | 本次启动内暂停宿主，不改计划，不中断已受理的 Run。恢复时按迟到规则核对最近一期。逐项暂停及恢复仍通过计划管理接口处理 |
| 彻底退出、应用退出或升级退出 | 撤销当前调度会话，销毁托盘，停止监听并结束受管后端。没有系统守护服务，不主动阻止休眠，也不设置登录启动 |

切号、注销、登录失效和受管服务断开都会撤销原会话的调度资格。后台运行不延长现有本机登录有效期，凭据过期后需重新登录。应用完全退出后重新启动也需等待本机身份验证。唤醒、子进程重新就绪和登录恢复均复用同一个调度宿主。没有计划时无需后台轮询。常驻偏好仅占用 userData 下的 `schedule-background` 标记文件，不含账号信息。

## 独立报告和恢复

report 和 morning 每次新建独立线程。标题取计划名称和计划时区下的原定时刻。提交内容包含独立任务说明、授权文件相对路径、上次成功的计划截止、合并范围、本期截止和实际取数基准。缺失历史数据时标明取数时间。手动执行和失败记录不更新成功的统计截止。无显式模型时使用账号已配置的主模型，显式模型 ID 必须匹配当前主模型。不会为了标题或推荐模型额外生成请求。

Host 先完成模型预检，然后在同一个应用 SQLite 事务内创建线程、规范追加消息、登记 Run、回查授权并提交触发记录与游标。事务提交后才启动 Pi Durable。新线程不继承来源对话、角色、浏览器权限或工作副本。以后在结果线程人工追问时重新按普通会话解析能力。

| 中断位置 | 处理 |
| --- | --- |
| 模型预检失败或事务回滚 | 不留空线程、消息、Run 或错误游标，原时点仍可按时效规则判断 |
| 应用已提交，原生回执未明 | 保留原 Run，显示 needs_recovery。不得重新发送 chat。由原生恢复入口查询原 Submission，未能核实时保持阻塞 |
| 确认原生未受理 | 仅按既有 Durable 空占位规则结算为失败，原时点不自动重试 |
| 原生已有 Submission | 在原 Run 的原生存储中按请求身份恢复。审批继续定位原工具调用，已有结果按原回执结算。未决期间同一计划的后续时点记为 overlap |

本机登录后可用 `GET /schedules/:id/occurrences/:occurrenceId` 查看单次决定、原定和记录时刻、Thread、Run 与当前状态。状态按绑定的原 Run 读取，不跟随后续追问。查询不会打开原生驱动。中断任务沿用 `POST /agent/runs/:runId/recover`，审批和取消沿用原 Run 入口。没有新增调度专用的恢复或审批协议。

## 单文件增量监测

**文件身份与正文变化分开判断。** [工作区读取](../../server/src/services/workspace-files.service.ts)保留设备和文件编号的整数精度，打开文件后复核描述符。安全整数范围内的旧授权键保持兼容。超出安全范围的旧键无法可靠区分相邻编号，需重新确认来源。即使路径和文字相同，换成另一个文件也不能沿用原授权。见[精度与兼容性测试](../../server/src/schedules/file-identity.test.ts)。

monitor 的来源必须是已选工作区内的一份授权普通文本文件。首次成功读取只建立基线。每期复核账号、原线程、工作根、文件身份和链接，使用既有有界预览读取 UTF-8 文本。来源失效记 source_invalid，读取不完整、非文本、超过文本上限等记 source_failed。二者均保留原进度。

- 比较文件正文的 SHA-256。新建基线、同内容重写或无变化都不创建线程、不调用模型、不通知。发现变化才申请模型名额。离线时保留到期时点，恢复后按最近一期合并检查。
- 变化时只把相对路径和任务说明交给独立运行。正文必须由原生 read 经过当前披露和审批后读取。只读部分内容、跳过页面或未读取即返回时，即使原 Run 已完成，本次检查也标为 source_unread，变化留到下次检查。
- `read` 完成时仅在当前运行内登记该页投影的摘要与范围。实际请求保留了完整工具结果，且模型成功返回回答或工具调用后，才承认该页的连续范围。摘要文本、截断输出、拒发和取消均不计入。长行用 `nextCursor` 续读，只有整行进度写入数据库。恢复时未完成的一行需重读。
- schedule_occurrences 的 fingerprint、source_revision 只标记基线或提交给原 Run 的版本。source_offset 和 source_read 记录该版本连续读取的进度。成功点按同一授权版本内的准入顺序查询，只认基线或已完整读取并成功结束的原 Run。迟到回调不能改写后续进度，取消或失败不会吞掉变化。编辑后按重新确认的版本建立新基线，暂停或恢复保留已有基线。

## 本机提醒和结果

普通提醒不依赖网络。到期后只写入 reminder 和原始提醒正文，不启动 Agent、标题模型或工具。提醒、结果、审批、补跑确认和需要处理的失败可以通知。过期只留记录。持续失败只在开始时提醒一次。用户从左侧时钟进入定时任务的最近结果或单项历史，即使通知不可用也可以找回记录并打开原对话。

- schedule_occurrences 增量保存触发时的 title、reminder 和 notification。既有历史不回填、不补发。schedule_deliveries 按触发与事件唯一，审批按原审批 ID 区分。只支持本机目标，独立记录投递结果。unknown 表示提交前已登记但尚无回执，重启不重发。submitted 仅代表 Electron 发出了 show 事件，opened 代表点击通过当前账号校验，均不推断用户已阅读。
- silent 为单项静默。托盘「定时通知免打扰」仅本次启动有效，和持续故障的重复提醒一样记 suppressed。系统不支持时记 unavailable，收到失败或拒绝时记 failed。系统自身的专注模式仍可能隐藏已提交的通知。
- 所有系统文案均脱敏。只有点击并通过登录校验才可打开本期。计划的正式消息在旧跨端通知路径中按原 Run 和助手消息身份排除，普通追问不受影响。恢复通知权限不生成新报告。

## 逐期历史与追问

左侧时钟进入计划列表。托盘结果入口与最近结果展示当前本机账号的收件列表，点击本机通知可直达对应的一次执行。单计划的「查看历史」包含静默、跳过、合并补跑和重叠等决定。历史只按需加载，切换账号、筛选或关闭弹窗会丢弃迟到响应。

- `GET /schedules/:id/occurrences` 接收 `filter=all|pending|failed`、`limit` 和可选 `cursor`。默认每页 30 条，最多 50 条。下一页使用返回的 `nextCursor`，相同时间的记录按原插入顺序倒排。游标绑定账号、计划和筛选条件。
- 执行详情区分原定时刻、合并起点、实际开始、统计截止和计划当前的下次时间。手动触发不冒充计划时点。用量按原生轨迹实际报告，未报告的 Token 和无账单的费用显示未知。执行结论和通知回执分别显示。
- 独立执行线程在侧栏折叠展示，搜索仍覆盖原文。历史不缓存聊天副本。点击后在当前账号刷新原线程，按需向前分页并校验原助手消息与 Run。待批还需匹配原审批 ID 和公开调用标识，随后定位 UChat 原审批，用户自行操作。已删除、失效或发生变化的目标不能改跳其他运行。
- 追问沿用打开的这期独立线程，未发起 Run 的提醒、无变化和跳过记录没有聊天入口。

集成测试使用临时账号、真实 SQLite、Pi Durable 原生存储和本机计数模型。

### 验证

建议先运行以下测试，再运行 `pnpm check`。

```sh
node --test electron/schedule*.test.cjs electron/preload.test.cjs scripts/electron-shell-staging.test.mjs
pnpm --dir desktop exec vitest run src/features/schedules src/features/chat/components/DesktopChatMessageExtensions.test.tsx src/features/chat/components/UChatThreadListSidebar.test.tsx src/features/trajectory/navigation.test.tsx src/app/Layouts/AppNavigationRail src/app/providers/__tests__/AuthProvider.schedule.test.tsx src/shared/api/__tests__/auth.test.ts
pnpm --dir server exec vitest run src/services/host-notification src/services/notification-eligibility.test.ts src/schedules src/routes/schedules.test.ts src/routes/schedule-proposals.test.ts src/agent/durable-runtime/schedule-governance.test.ts src/routes/proxy-provider/host-chat.schedule.test.ts
```

原生烟测使用独立 userData 和测试数据库。确认登录后勾选常驻，记录主进程与后端进程树。关窗后确认窗口数为零，重复唤醒时同一时点只提交一次。二次启动重开应复用原进程。开发态重启受管子进程时检查零窗口重新绑定。彻底退出后核对所有记录的进程已结束。合成 resume 事件只验证事件链路，双平台真机睡眠、唤醒和安装包整体验收另计。
