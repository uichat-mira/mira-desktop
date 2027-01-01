# IPC 与 Preload 指南

Status: Current
Owner: runtime
Last verified: 2026-12-01
Layer: raw-source
Module: Develoments
Feature: NativeBridge
Doc Type: current-contract
Canonical: true
Related:
  - README.md

## 单点真相范围

这页文档统一说明：

- renderer 与 native capability 的边界
- preload 当前暴露的最小契约
- 什么情况下该用 IPC，什么情况下该直接走 backend HTTP

相关概念：

- [[CONCEPT_RUNTIME]]
- [[CONCEPT_PLATFORM]]
- [[AREA_MAP_RUNTIME]]

## 基本原则

renderer 代码是不受信任的。native 能力和 runtime 配置应通过 preload 暴露，而不是直接在 renderer 开 Node API。

当前项目使用 HTTP 访问 backend API。IPC 只保留给桌面 / native 能力，以及少量 runtime 信息暴露。

renderer 应通过 shared platform adapter 读取 host / runtime 细节，而不是在业务代码里直接读取 preload globals 或按 `file:` URL 分支。

## 当前 preload 契约

Electron preload 只暴露具名、按 capability 划分的最小 surface：

- `window.desktopRuntime`
  - `hostKind`
  - `platform`
  - `isPackaged`
  - `backendUrl`
- `window.desktopShell`
  - `openExternal(url)`
  - `syncScheduleSession(localLoginToken | null)`，仅同步桌面本机登录的建立与撤销
- `window.desktopBrowser`
  - `acquire(localLoginToken)`
  - `revoke()` / `clearProfile(lease)`
  - `release(lease)`
  - `navigate(lease, url)`
  - `goBack(lease)` / `goForward(lease)` / `reload(lease)` / `stop(lease)`
  - `present(lease, bounds)` / `hide(lease)`
  - `getState(lease)`
  - `subscribe(lease, listener)`
  - `onOpenRequested(lease, listener)`
  - `onObservationQuery(listener)`：仅处理 Main 发起的一次性 Thread Browser membership 查询与 P5.2 新建后台 Tab 请求，不向 Renderer 开放 Agent 调用、页面脚本或通用 IPC。
- `window.cloudAccount`
  - Cloud Account 的既有窄能力合同；账号凭据仍只由 Electron Main 持有
- `window.cloudServices`
  - 云账号页和连接器页通过 shared/platform/cloudServices 读取同一份目录、图标与发现状态，刷新授权或更新本机选择。

`window.desktopApi` legacy runtime bridge 与 `window.electronAPI` generic IPC passthrough 已退役。renderer 不应知道或拼写 `desktop:*` / `cloud-account:*` channel；这些 channel 只是 preload 与 Electron Main 之间的内部实现细节。

Electron 直接暴露 Node 平台值，Windows 为 `win32`、macOS 为
`darwin`。renderer 通过 shared platform adapter 消费统一的 `desktopRuntime` 合同；业务代码不直接读取 preload globals。

### 本机计划生命周期

AuthProvider 在 `/me` 验证成功后通过 shared/platform/desktopRuntime 同步本机登录，切号、失效和登出时传 `null`。组件卸载仅取消该窗口未完成的验证。preload 只调用固定的 `schedule:session`。Main 检查当前主窗口、顶层 frame 和应用入口，拒绝子 frame 与其他来源。网页预览没有这个入口。

Electron 与其受管子进程使用现有私有 IPC 上的 `mira:schedule:v1`。子进程监听就绪后发送 ready，主进程发送带递增序号的 session。只有 session 可携带本机登录凭据。Main 仅在内存持有当前凭据，供子进程重启或恢复调度时重验，调度模块不写盘、不记录凭据。Server 使用已有本机登录校验提取账号、配置身份和到期时间，调度宿主在受理前复核。切号时先清空托盘投影，旧序号的状态和迟到回复失效。IPC 断开后该子进程停止调度。

同一条受管 IPC 传递本机通知。notify 只传事件类型和一次性回执 ID，Main 用固定文案调用系统通知，锁屏和解锁后均不包含任务正文。receipt 只更新本机交付记录。点击后由 Server 在当前本机登录和原有归属下解析回执，只有核对通过才返回 open。旧序号、断开的子进程和重复点击无效。

Main 在目标窗口加载完毕后复核窗口和顶层应用来源，通过 `mira:schedule:open` 传入 planId、occurrenceId。preload 的 `window.desktopSchedule.onOpen(listener)` 返回取消订阅函数，未挂载时只暂存最后一条。登录后的界面通过 shared/platform 订阅，用本机认证接口查询原记录。切账号丢弃旧响应，Renderer 没有系统通知发送接口。托盘的「查看定时任务结果」沿用同一入口，只传固定的 `view=recent`，不接受标题、用户标识或对话内容。列表由当前本机账号重新查询，打开单项时再核对计划和触发记录。

- status 只投影就绪状态和 UTC 时间，托盘按本机时间展示，未携带计划标题、正文或账号。
- resume 与 network 进入同一个到期检查。报告和晨报在交给接收器前通过 probe 向 Main 复核当前系统联网信号，同期请求合并，超时按离线处理。系统联网信号无法保证外部服务可用。
- 没有给 renderer 增加指定账号、控制宿主、模拟唤醒或读取其他账号计划的接口。独立启动的 Server 不具备本机自动调度身份。

### Desktop Browser native boundary

P3.2 引入 `window.desktopBrowser`，它是 capability-specific preload bridge，不是 generic IPC。

Main Process 独占：

- `WebContentsView` 对象与 `webContents.id`；
- Browser profile 对应的 Electron Session / partition；
- 每个页面的随机 security lease；
- URL / popup / permission / download / HTTP auth 的最终安全判定。

Renderer 的 `acquire(localLoginToken)` 只得到：

```text
lease
profileId = "default"
display-safe Browser state
```

不会得到 partition、WebContents object/id 或任意 Electron channel。lease 是 Main-issued、不可猜测的本进程 capability，和 Workbench `occurrenceId` 不是同一个身份；P3.3 才负责建立 occurrence → lease 的 runtime binding。

P4.1 Profile policy：`default` 是 UI 语义标识，并非实际存储身份。Main 每次 acquire 使用本地登录 bearer 调用 `/account/browser-profile`，Backend 验证签名、JWT 内的账号实例 UUID、当前 active user 与数据库中的 UUID 相符；远程设备/Cloud/旧未带 claim JWT 不具备 Browser authority。Main 为已验证 UUID 选择稳定的 `persist:mira-browser-v1-user-<uuid>` partition。Profile 跨重启保留 Chromium 持久 Cookie 与站点存储（不承诺站点 session cookie 或服务端登录有效期）；不跨本地账号、不跨设备同步。重建用户库不会重用旧 UUID。退出本地登录、账号 token 变化、主窗口 reload/crash/close 撤销全部旧 lease 和待校验 acquisition；不清理持久网站数据。

`clearProfile(lease)` 只允许可信主 Renderer 当前 lease，Main 原生确认后撤销全部 Browser lease，阻止清理期间 acquire，关闭连接、执行 Session.clearData / clearAuthCache 并 flush；前端关闭所有 Browser Surface，保留其他 Provider 与注册。取消不变更状态；失败显式提示。不存在 Renderer 指定 partition 或直接读取 Cookie 的入口。

P3.2 security baseline：

- Main 对 renderer `navigate`、页面主导航 / redirect、popup URL 再次校验，只允许 credential-free HTTP(S)，并拒绝 Mira 当前 application origin；
- remote WebContentsView 固定 `sandbox=true`、`contextIsolation=true`、`nodeIntegration=false`、`webSecurity=true`；
- Browser profile 同时安装 permission check / request handler，默认全部拒绝；
- native download 默认取消；
- HTTP Basic Auth 明确取消；
- `window.open()` / target=_blank 永远不直接创建 native window；允许的 HTTP(S) 地址只投影为 lease-scoped `openRequested` 事件，后续由 Mira Browser Provider 决定是否新开 Workbench Tab；
- Main renderer crash / top-level reload / window close 会回收当前全部 Browser leases；应用退出会 dispose Browser Host。

Renderer 的正常消费者统一走 `desktop/src/shared/platform/desktopBrowser.ts`；该 adapter 在 Browser Preview 或 bridge 缺失时明确返回 unavailable / 抛错，不提供模拟 native target 的 fallback。

P3.3 已把 presentation 接入这条窄 bridge：`present(lease, bounds)` 只接受 display geometry，由 Main 把对应 WebContentsView attach/reorder 到当前主窗口 `contentView` 并 show；`hide(lease)` 只隐藏，保留 WebContentsView、页面 JS、表单、scroll 与 profile state。只有 terminal `release(lease)` 才 detach + close。Renderer 不获得 `contentView`、View object 或 native id。

Workbench occurrence → lease ownership 位于 `desktop/src/features/browser/workbench/BrowserWorkbenchNativeCoordinator.ts`；Main 不反向认识 Workbench Session。P3.4 的 Browser Provider / Chrome 已通过该 adapter 消费 Controller；Stop 仍由 Main 校验同一 lease，仅停止加载，正常 ERR_ABORTED 不作为加载失败。系统浏览器打开使用既有 desktopShell bridge。

P4.2 不新增 Browser IPC。Workbench 保存的只是 renderer-origin 本地布局与 Provider checkpoint；重启恢复的 Browser Tab 不调用 `acquire`，只有用户在当前可见选中 Tab 点击恢复才申请新 lease。开发态 stable sessionData 位于持有 Electron single-instance lock 的 userData 下，临时 cache 保持 PID 隔离；正式包路径不变。见 architecture README 的 Workbench Recovery 合同。

P4.3 补充 display-safe error contract：`error.url?` 只允许 Main 已校验的 HTTP(S) 失败目标，不是 committed URL。Renderer 不用失败/崩溃投影写成功 checkpoint。unexpected destroyed 发送独立 terminal state 并清除旧 native view/lease，晚到事件不再投影；用户在前台明确重试时通过原 `acquire(localLoginToken)` 获取新 reservation，不新增 IPC 或放宽权限。网页 renderer crash 本身可在存活 carrier 上重试。

### P5.1 native Observe

> 2026-12-11 C02 督工分支候选（非 dev 验收）：tabs/page/snapshot/screenshot 与 navigate/click/fill/scroll 已恢复；snapshot 为原生 AX 跨 frame 语义及 Main-owned frame/loader/backendNode 引用，截图为原生 CDP surface，导航以 dom-ready 为可读边界。C02 原生输入与透明 native View 指针隔离替代旧合成事件及原先的 mouse guard 技术假设，键盘保护不变；交接必须排空在途操作。下述 P5.1–P5.3 旧 DOM/合成输入技术描述为历史合同，产品权限、账号、Thread、Tab、lease 和窄 IPC 不变。C03 已通过短期原生捕获会话修复显示再隐藏截图；后台 click 的 native popup denial 可返回有界 popupRequests（非自动创建 Tab），匹配原生导航开始事件的慢主文档可返回已派发/仍加载，未知效果仍遵守原 uncertain 合同。锁屏状态下前台物理输入全量 smoke 仍未通过，当前不得合并。详见 [当前重构计划及证据](chujie-browser-p5-direction.md)。

本地密码登录发起的 Agent 回合经 Backend 验证 profile UUID 和 Thread owner；仅在真实 Workbench 可新建目标或已有 Browser Tab 时，通过该回合的临时 execution scope 披露 `chujie_look`。远程设备、Cloud Mobile、独立 Backend、MCP/Tool Lab 和未重新授权的审批恢复不继承该 scope。通过 Electron-owned child IPC 传递模式、Thread 与 opaque Tab ID，Main 向当前主 Renderer 请求对应 Workbench membership，不建立第二套 Tab 注册表。Main 复核 active profile、scope revision、live lease 与请求后 membership，再返回有界观察结果；隐藏不等于释放。Checkpoint 仅为 metadata，观察不触发恢复。截图复用 Harness image block；截图可能包含当前网页可见的敏感信息，DOM 提取不读取表单值。Observe 工具归属现有只读域，复用既有审批策略。macOS 正式 Chat UI 的真实模型 snapshot 和 screenshot 回合均 completed；同一隐藏 View 的随机 DOM 文本和仅图像可见的 Canvas 数字均正确返回。Windows 实机尚未验证。

### P5.2 Native Interact

新增 Harness 工具 `chujie_act`，复用 P5.1 临时本地执行授权、同一 child IPC 和 Workbench membership 查询。显式 opaque Tab ID 定位既有 live lease，不切换用户当前 Tab，不恢复 checkpoint。Main 校验 navigate 的 HTTP(S) URL；click/fill 可使用最新 snapshot ref，语义引用不再由 AX 角色白名单筛选。click/move/drag/scroll 使用同一 Tab 的 CSS viewport 坐标，scroll 接收 x/y/deltaX/deltaY，不再接受 snapshotId 滚动协议；type/press 通过 CDP 原生键盘输入，zoom 通过 WebContents.setZoomFactor。坐标、键盘和滚动不要求先生成 snapshot；动作使旧 ref 失效。截图返回原生 JPEG 字节、实际像素及 CSS viewport，使用原附件存储提供同一捕获源文件路径（Read/Terminal 仍经既有授权）。截图 CSS 尺寸包含滚动条，viewport 为可操作内容区域；Pi 如调整视觉副本，按其 resize notes 映射到源图。固定 native adapter 不暴露任意 JS/raw CDP，不另建浏览器或远程调试端口。密码录入及原生文件选择继续由人完成；取消或超时不撤销已派发动作，不自动重放。滚动使用原生 wheel 和 compositor 回执，是否实际移动由后续观察确认。

#553 历史维护者决策：P5.2 暂时由 Tool Core 的域级策略使 browser_action 自动放行，Agent Policy 复用此判断；P5.4 已以账号级浏览器策略取代，见下文。仍保留真实 sideEffect、静态风险标记、workspace 边界、账号/Thread/lease 及原生安全策略；其他工具域审批不变。浏览器配置页归 P5.4，AI/Human 接管归 P5.3，均不在本卡。

`chujie_act` 的 `tabId: "new"` + navigate 可在已经存在的 live Thread Workbench 内主动创建后台 Tab，不激活 Thread、不改变当前选中 Tab 或辅助区可见性。Main 发起带截止时间的一次性创建请求，Renderer Coordinator 使用原有 occurrence 与 Controller 归属，Main 复核新 ID、账号、lease 与 membership 后才导航。无有效 live Session 或超过目标数量上限时拒绝；不会恢复 checkpoint。先在未挂载 View 设置 1024×768 初始布局再隐藏挂载，避免 Chromium viewport 为零；用户显示后仍以正常 presentation geometry 为准。新建后超时/取消可能留下已创建的空 Tab，不自动重放。真实模型已在无 Browser Tab 的 Thread 中主动创建并观察隐藏页；从未呈现的 View 截图可能因 Chromium 无 display surface 失败，不能假称可见图像或强制显示。维护者明确不为 Electron 上游缺陷引入强制补偿，记录此限制；以同一页面及任务连续性为交付目标。真实 HTTP 测试账号登录、跨 Tab、Electron 重启及本地账号隔离已验证；不是任意第三方账号有效期保证。

### P5.3 AI / Human Handoff

Main 按存活 lease 持有 control（ai/human/handoff）与单调 controlRevision；人工创建/恢复默认 Human，Agent 一次性创建的新空 Tab 由 Main 在校验 membership 后赋予 AI。Renderer 仅经具名 desktop-browser:set-control / desktopBrowser.setControl 请求交接并消费 state 投影，不拥有控制权真相。切换 Tab、隐藏或显示不变更控制权；释放/账号变更后不继承旧 lease。

AI 控制时拦截 native before-mouse-event / before-input-event，并拒绝人工导航、前进后退、刷新与停止入口。转 Human 时先关闭新 AI 动作入口，等待已派发原生调用及原动作完成；调用者取消或超时不等同于 Chromium 原生操作取消。等待超时仍为 handoff，晚到完成可继续交接；不能证明网页自身异步副作用可撤销。Human 期间 child IPC 拒绝该 Tab 观察和操作，tabs 仅返回脱敏标题、空 URL 与控制状态，不向模型披露人工登录正文。其它 Tab 保持独立。控制权改变使旧 snapshot/ref 失效；请求跨交接 revision 不得执行，返回前复核控制权与目标。交还 AI 后重新观察当前网页，不自动重放。沿用 Agent ask_user 及同 Thread 新一轮继续任务，不修改通用 resume/approval 协议。

### P5.4 Browser Settings（配置页、代理与数据管理）

设置路由 /settings/browser 和地址栏齿轮使用同一页面。Backend 通过 /account/browser-settings 复核本地登录 token，按已验证 profile UUID 持久化代理；Main 通过固定 IPC 读/写配置、清缓存、清全部网站数据。配置只应用于该账户的 Electron Browser partition，不覆盖默认 session、Cloud、模型或外部浏览器。新 lease 发放前应用配置；存在 live Tab 时拒绝代理变更。持久化成功但应用失败时显式报错，不静默直连。系统/直连/HTTP/SOCKS5 支持无认证代理；本地地址遵循 Chromium 默认绕过规则。清缓存不撤销 live lease；清全部数据经原生确认后关闭该账号所有 Browser lease 与 checkpoint，不影响其他账号。浏览器审批模式通过本地登录限定的 GET/PUT /account/browser-policy 按同一 profile UUID 持久化，与代理独立更新。Agent Policy、Tool Core 使用同一明确的浏览器工具分类与账号策略：auto（默认）放行、confirm 逐次确认交互、observe 禁止交互（旧批准不可绕过）。浏览器动作批准/拒绝 POST /agent/runs/:runId/approve 或 reject 需传当前 approvalId；过期或缺失返回 400。chujie_act 批准恢复通过当前本地登录身份重新取得短期 native authority，沿用 Thread 与目标校验；不保存 token、不自动重放。旧子 Agent 同参批准重用风险保留到新架构处理；企业微信机器人不改。

## Dev Backend private IPC ownership

标准开发入口（`pnpm dev`）不通过 preload
或 renderer 暴露 Cloud 凭证。`electron/dev-launcher.cjs` 只启动 Vite；Electron
Main 以唯一属主启动源码 Backend，并使用 `stdio: ["ignore","pipe","pipe","ipc"]`
建立仅供该子进程使用的私有通道。Cloud Relay Ticket 与 Host Grant 的请求/响应
只在这条 child IPC 上传输，不会进入 renderer、preload、HTTP、SQLite 或日志。
DSK-018 另有一条单向、非机密的 Cloud Session 模式投影（`signed_out` /
`signed_in` / `restoring` / `unknown`）供 Backend 的 Direct 准入与 Tailscale
Serve 收放使用；它不包含账号、票据或 scope。只有明确 `signed_out` 才等价于允许
Direct，恢复中或未知状态一律失败关闭。

标准开发启动要求 Backend 端口空闲且由 Main 启动；没有该 IPC channel 的独立
Backend 会让 Cloud Host 按既有契约失败关闭。`tsx watch` 会插入无法继承该通道的
中间进程，因此 Backend 源码热重载由 Main 的受控重启循环负责：停止旧子进程、
启动新子进程并重新挂载私有 bridge；Vite HMR 保持独立。

## DSK-005 Cloud Account native boundary

Electron main process exclusively owns the Mira Cloud OAuth 2.0 Authorization
Code + PKCE transaction and the OS-encrypted Cloud Session record. The
renderer only receives redacted status and the user-selected Remote V1 scope
labels; it never receives a bearer token, authorization code or PKCE verifier.
The local Desktop JWT, user database, workspace ownership, Provider/MCP keys,
Remote V1 Tailscale pairing and cloud account remain separate.

- Native callback: `mira-desktop://oauth/callback`, checked for exact URI,
  one pending state, and single use. Packaged Electron declares the scheme via
  `electron-builder.yml`. The supported macOS development entry
  (`pnpm dev` on macOS) prepares Electron.app with a dev-only Mira bundle
  identity and the same `CFBundleURLTypes` scheme, re-signs it ad hoc, refreshes
  LaunchServices, and then registers the handler in Electron main. Bypassing that
  preparation fails closed instead of starting an OAuth flow that cannot return.
- Native Electron IPC: `cloud-account:status`, `cloud-account:login`,
  `cloud-account:read-host-policy`, `cloud-account:update-host-policy`,
  `cloud-account:cancel-login`, `cloud-account:local-session`, `cloud-account:retry-session`,
  `cloud-account:retry-relay`,
  `cloud-account:reset-credentials`,
  `cloud-account:logout`; preload exposes only the narrow
  `window.cloudAccount` wrapper and redacted subscription. Updating an
  existing Host scope ceiling is exclusively a verified owner action: Electron
  revalidates the current Desktop-local JWT through the native Backend, matches
  the user ID to the OS-encrypted Cloud Host owner and first reads the current
  authoritative Cloud Auth grant-policy scopes and revision. The renderer
  receives only these display-safe scopes and the revision for the edit form,
  never the Cloud Session. Save re-reads the server snapshot, rejects stale
  revisions, and **Electron Main** shows a native confirmation dialog whenever
  the submitted policy would *widen* the current SERVER scopes (including after
  out-of-band narrowing). A cached wider renderer status cannot waive native
  confirmation. The optimistic revision-checked policy PUT runs only after
  the verified owner confirms; cancellations, account changes and stale
  revisions fail closed. This never gives Cloud Auth tokens to the renderer
  or bypasses per-Mobile grant overrides and Host Gateway scope checks. Relay setup reads the current
  server policy and asks for confirmation if it exceeds the selected scopes. A broken encrypted local record can be reset **only by an
  explicit user action**, which cannot claim remote session revocation.
- Cloud Auth source: `https://cloud-auth.tomzlab.cn`; credentials must never
  be written to React storage, the backend SQLite database, or logs.
- Cloud Auth requests use Electron's Chromium network stack (`net.fetch`),
  not Node/undici `fetch`; certificate verification stays enabled with
  platform defaults. **Historical diagnosis (Electron 31 / Chromium 126 /
  Node 20):** the then-current edge reset Node TLS 1.3 ClientHellos before an
  HTTP response, while Chromium could negotiate the required hybrid key exchange.
  This observation explains the original transport choice, not the current TLS
  capability of Electron 45 / Node 24 or the edge configuration. Validate any
  renewed handshake failure against the actual installed versions and endpoint.
- Sign-in retains the existing system-browser OAuth flow, local owner check
  through `/me`, and encrypted `cloud-account.v1.enc` session.
  The main process holds the selected mobile scopes (empty by default) with
  the pending OAuth transaction. After verifying and saving the session it
  makes connectors available and starts Cloud Relay setup automatically.
  Only completed Host setup persists `relayEnabled`. The owner can retry a
  failed or declined setup without signing in again. Restore resumes only
  a previously configured Relay, preserving legacy opt-outs. Sign-out stops
  lease renewal and revokes local ticket and grant admission. Direct remains
  blocked for the full signed-in session, including Relay failures.
- DSK-096 / DSK-097. AuthProvider clears the native owner on local logout
  or account change. Only the main frame can send the validated local login.
  Main checks it against the local Backend's `/me`, keeps only the owner ID
  and restores the existing encrypted record only for its owner. An unknown
  owner, another local user or an unavailable Cloud session blocks Relay and
  Direct. Switching local users never transfers the session or its Host.
- `electron/cloud-session.cjs` validates the account, native device and expiry
  during exchange, restore and renewal. A valid older v1 session can learn its
  missing device ID from Cloud Auth. Each check starts with `GET /v1/auth/session`.
  In the last 10% of the saved lifetime (at most 24 hours), a single
  `POST /v1/auth/session/renew` rotates the credential. Host requests wait for
  durable storage and read the current bearer. Rotation preserves the
  existing Relay configuration. A 401 or failure to save a rotated credential requires login.
  A lost response pauses remote access. Manual verification starts with GET again.
- If Cloud Auth identifies a revoked Desktop installation during token exchange,
  Main saves that state in the encrypted record and offers re-enrollment. Main
  confirms the action in a native dialog and starts fresh browser authorization.
  It reuses the candidate identity on retry and makes it current after a
  successful exchange. The new Host uses the normal initial permission setup
  and never inherits the old Host grants.
- The OS secret store must be available; plaintext fallbacks are forbidden. If
  Cloud is unreachable, the local Desktop account and its other transports remain
  usable. Cloud credential revocation is not reported as confirmed if the server
  could not be contacted.
- Manual packaged-app callback smoke remains required on Windows/macOS before
  claiming native end-to-end acceptance.

## DSK-098 / AGT-202 / AGT-203 · Mira ID 云连接器

桌面端消费 [Cloud Auth V1 服务目录与凭据](https://github.com/uichat-mira/cloud-auth/blob/prod/docs/open-platform-service-credentials-v1.md)。
登录与本地属主验证沿用 Cloud Account。只有受管 Backend 在私有通道
`mira:application-services:v1` 声明支持 V1 MCP 和 Streamable HTTP 后，Main 才展示对应服务。
独立运行的 Backend 没有此入口。中继状态、Host Grant、手机专属目录和手工 MCP 配置均不参与这条链路。

1. Main 读取 `GET /v1/application-services`。逐项检查目标终端、协议与版本、来源、资源和修订后，按应用实例聚合。图标只经 Cloud Auth 的 `GET /v1/application-brand/{appId}` 获取，省略凭据、拒绝重定向、限制图片类型和大小。页面不能指定取图或取票地址。
2. `cloud-services:status`、`:brand`、`:refresh`、`:change` 只对经过本地身份校验的应用主窗口开放。`:changed` 仅提示重新读取。打开页面只读取状态。首次启用和允许 Mira 使用是两项选择。加密的账号记录仅增加已启用服务的绑定摘要及智能体选择，摘要覆盖本地账号、云账号、设备、应用、服务、资源、授权与声明修订、端点、协议版本和范围。
3. 启用或恢复有效选择后，Main 按绑定合并并发，最多同时发现两项服务。使用目录的 `appId` 和 `serviceId` 请求 `POST /v1/application-services/{appId}/{serviceId}/credential`，正文只有 `resource` 和 `expectedRevision`。Main 比对签发响应与当前绑定。资源服务负责验签和业务权限检查。
4. 受管子进程在同一私有通道收到地址、实例短票、绑定、显示名、授权范围、有效期和智能体开关。Pi MCP 使用 `2026-07-28`，依次执行 `server/discover` 与 `tools/list`。同一绑定复用 Pi 客户端，任务撤下时关闭。短票与工具定义只在有效任务的进程内存中使用。发现结果只向页面返回状态与工具名。
5. 目录最多缓存五分钟，显式刷新和回到前台时检查，已启用服务在凭据到期前复核授权并续票。`renew` 只能为原任务、原绑定轮换仍有效的短票。到期未续上时 Backend 撤下工具并通知 Main 重新发现，旧许可不复活。停用、切号、断开私有通道、会话失效或授权变化时撤下旧工具，迟到结果无效。目录暂不可用时保留展示并暂停使用，确认撤权或修订冲突则清除相关选择。纯图标变化保留选择。

6. `permission` 只变更当前任务的智能体开关。关闭后重开会换用新的授权标识。仅本机主对话向 Pi Durable 提供延迟工具。通过原审批后，调用前和模型接收结果前各执行一次 `check`。Main 刷新目录并确认原任务、属主、授权和有效期后按请求 ID 返回 `confirmed`。Backend 仅在业务派发前通过已连接的 Pi MCP 客户端执行一次 `tools/list` 核对工具定义。每次获准操作只发送一次 `tools/call`，结果交付阶段不再重新发现。没有明确回执时沿用 Durable 的结果待核对状态。
7. 原始工具结果只在内存中等待本次交付。回答增量仅发送给已验证的原本机登录会话，公共事件和远端订阅均排除正文。最终回答保存在聊天库的 `local_message_answers` 中，与原助手消息关联并随消息级联删除。本机登录账号通过 `GET /agent/runs/:runId/local-answer` 读取自己对话中的回答，响应禁止缓存。历史查看无需续用原服务授权。通用消息查询不加载该表，远端不能通过同账号审批或读取回答。详见 [UChat](../uchat.md)。

目录样本、替换和撤权场景见 `electron/cloud-services.test.cjs`。实际 Pi 协议次序、版本拒绝、工具隔离与清理见 `server/src/mcp/cloud-services.test.ts`。

## G08 文件 Workbench 原生边界

文件面板的业务资源身份、目录树与有界只读预览走 local-login 限定的 Backend HTTP，复用现有 Thread/Run 归属及共享 request adapter；当前资源合同、限制和验收以 [TOOL_CURRENT_TRUTH.md §0.17](../TOOL_CURRENT_TRUTH.md) 为准。

系统文件动作仅由 Electron 主实例注册的 `desktop-workspace-files:action` 处理；preload 暴露具名 `window.desktopWorkspaceFiles.perform(target, action, localAccessToken)`，renderer 经 `desktop/src/shared/platform/desktopWorkspaceFiles.ts` 消费。target 是 Workbench 资源身份，action 仅 reveal/open/saveAs/copyPath。Main 检查主窗口主 frame，经固定 Backend native-target 路由复核原资源及实际文件身份；目的地仅由原生 Save As 对话框选择，不接受 renderer 的绝对源路径或目的地。该模块纳入 electron-builder 共享 shell staging 和原有门禁。非 Desktop 明确不可用，非本地登录/远端授权不得继承文件动作；无 generic IPC、通用 fs/shell 或自动执行。

## 什么时候该走 HTTP

这些场景优先走 backend HTTP：

- 业务 API
- 健康检查
- 模型配置
- 线程、消息、知识库、评测等产品能力

一句话说：只要本质上是 backend route，就不该包装成 IPC。

## 什么时候该走 IPC / preload

这些场景才适合走 IPC 或 preload：

- 原生窗口能力
- 本地文件 / shell / 桌面集成
- runtime 环境信息暴露
- 不适合直接暴露给 renderer 的 native capability

## 当前禁止事项

- renderer 直接访问 Node API
- 在业务组件里直接读取 `window.desktopRuntime`、`window.desktopShell` 或 `window.desktopBrowser`；这些能力统一经 shared platform adapter 消费
- 扩大 `window.cloudAccount` 到非 Cloud Account / Remote Access owning feature；其现有专属 surface 本卡保持不变
- 暴露 `invoke(channel)` / `send(channel)` / `on(channel)` 这类 generic renderer IPC passthrough
- renderer 持有或拼写 native IPC channel 字符串
- 用 IPC 包一层普通 HTTP 路由
- 把 host / port 常量写死在前端代码里

## 相关文档

- `README.md`
- `api-response-spec.md`
- `model-config-api.md`

## 右侧工作区的用户终端

仅本机 Electron 主窗口的应用主 frame 可挂载用户终端。共享平台适配器调用 desktopUserTerminal.mount / close，隔离 preload 在封闭 Shadow DOM 内持有 xterm、输入和尺寸事件。业务页面不接收原始输出或命令发送接口。Main 通过 workspace-files 和 native-target 复核本地登录、Thread 工作区根及文件身份，未取得工作区时拒绝启动。工作区是初始目录，交互式 shell 使用当前系统用户权限，没有文件沙箱。

每个 Workbench occurrence 拥有独立的 Node 子进程和 PTY。使用后端同款独立 Node 可执行文件和 server 目录中的 node-pty，通过私有 IPC 收发数据，不增加 HTTP 路由。shell 输入不经过 Agent 工具，Agent 不能附着用户会话。切换对话或隐藏面板保留进程和最多 3000 行滚动历史；关闭标签、释放会话、主页面重新导航或退出时断开。进程、终端内容及命令均不写入 Workbench 恢复记录。桌面打包使用共享 shell staging 同步 xterm、fit 插件及许可证。

macOS 的用户终端在默认 Shell 为 Zsh 时，用随应用安装的 electron/terminal-zsh/.zshenv 引导提示符。worker 从 server 目录定位同级 electron 资源。引导脚本先还原原有 ZDOTDIR 并加载用户 .zshenv，其余登录文件和插件由 Zsh 正常加载。交互提示符用 workspace 表示初始目录，分支采用字面量展开。终端主题将扩展色 173 映射至品牌色。已有会话和 Agent 终端不注入命令。

Windows 用户终端通过 powershell.exe -NoLogo -NoExit -Command 加载固定的两行 prompt 函数，保留用户 Profile 的正常加载顺序。工作区路径单独经进程环境传入，读取后移除该环境项。提示符显示当前相对路径与 Git 分支，保留上一条原生命令的退出码，不修改 Profile 文件。
