# 架构总览

Status: Current
Owner: runtime
Last verified: 2026-12-03
Layer: raw-source
Module: Developments
Feature: RuntimeArchitecture
Doc Type: overview
Canonical: true
Related:
  - ipc-and-preload.md
  - api-response-spec.md
  - model-config-api.md
  - language-model-settings-api.md
  - context-budget-runtime.md
  - chat-agent-fast-review-2026-06-27.md
  - external-mcp-marketplace.md
  - ../AGENT_CURRENT_TRUTH.md
  - mira-desktop-workbench-browser-poc.md

## 单点真相范围

这页文档统一说明：

- 桌面端运行时边界
- 请求与网络契约
- backend host / port 的归属规则
- 打包后的进程模型

相关概念：

- [[CONCEPT_RUNTIME]]
- [[CONCEPT_PLATFORM]]
- [[CONCEPT_MCP]]
- [[AREA_MAP_RUNTIME]]

## 技术栈

| 层 | 当前技术 |
| --- | --- |
| Renderer | React + Vite + TypeScript |
| Desktop shell | Electron main + preload |
| Backend | Fastify bundled Node service |
| Database | SQLite (`better-sqlite3`) |
| Workspace | pnpm workspace |

## Desktop Window Shell

Windows 托盘和 macOS 菜单栏提供关窗继续运行的选项，默认关闭。采用受管后端时，关闭最后一窗默认退出。开启常驻后仍会销毁窗口并释放触界页面和终端。重开窗口、系统激活或二次启动复用同一 Main 和后端。详见[本机计划与后台运行](desktop-schedules.md)。

Electron Main 持有桌面窗口 Chrome 的平台事实，不由 renderer 模拟系统窗口按钮。

当前实现：

- macOS 使用 `titleBarStyle: "hiddenInset"` + `trafficLightPosition` 保留原生 traffic lights；可交互窗口控件进入各自 Header 的明确 `no-drag` seat，不以 fixed overlay 覆盖 drag geometry；各 Surface 在顶部保留局部 traffic-light clearance；
- Windows 使用 `titleBarStyle: "hidden"` + `titleBarOverlay` 保留原生 Window Controls Overlay；App Shell 持有唯一一条全宽顶部 drag band，右侧保留系统最小化 / 最大化 / 关闭按钮，品牌区与业务 Surface 均为普通内容区，不再承担窗口拖拽；
- Windows 顶部 drag band 与应用内容之间使用主题 border token 绘制底部分隔线；
- Browser Preview 不创建 native window chrome；
- `AppNavigationRail`、Context Sidebar、Workspace 与 UChat runtime ownership 不因窗口 Chrome 改造而改变。

这层只定义窗口壳与平台窗口控制边界。Workbench P2、Native Browser P3.1–P3.4 与 Profile / 恢复 P4.1–P4.3 已进入当前实现；**P5.1 Observe、P5.2 Interact 已合并 dev；P5.3 人机接管已实现并完成真实模型纵切（#556），P5.4 独立浏览器配置页与账号级浏览器策略已实现**。旧 POC 保留历史设计，新的产品方向见 chujie-browser-p5-direction.md。

当前 macOS 与 Windows dev runtime 均已用于 Window Shell 实机验证。Windows 已验证原生 WCO 呈现与平台布局分流；如发布验收要求逐项证明 minimize / maximize / restore / Snap 等原生行为，仍需单独记录对应 Windows runtime smoke 证据。

## App Shell

- `AppNavigationRail` 持有一级产品导航；Chat / Settings 的 Context Sidebar 由各自 workspace 提供内容。
- `WorkspaceShell` 只拥有布局与内容插槽；Context Sidebar track 宽度来自 `--mira-context-sidebar-width`，Sidebar 自身填满 track。品牌行与 UChat 标题 / 内容偏移共享 `--mira-workspace-header-height`。Chat 与 Settings 保留各自已有的 surface 样式。
- `SettingsNavigation` 持有 Settings 路由导航，不进入通用 WorkspaceShell；返回聊天使用现有一级导航。
- `ChatApplicationStateBoundary` 持有已登录应用级 `AppChatRuntimeProvider`。Chat / Settings view 可随路由卸载，不改变同一 session 内的 Thread、Draft 或 Run 生命周期，参见 `../uchat.md`。

## Workbench Runtime

当前 P2 Runtime 已建立应用会话级 Workbench 状态边界：

- `SurfaceDefinition` 描述可注册能力，`SurfaceInstance` 表示一次具体打开实例，`SurfaceGroup` 持有实例顺序与 active identity；
- 当前只有 `auxiliary` Group；一个 Definition 可产生多个 Instance。`instanceId` 只承担 Workbench Tab identity；每次真正 open 会分配独立 `occurrenceId` 作为该次打开的 lifetime identity，同一 `instanceId` close 后重开必须得到新的 occurrence；Provider 可为实例提供独立 `resourceAddress` 作为语义资源/target identity。Workbench 将该地址视为 opaque value，不从 `payload` 或 `instanceId` 推导，也不按地址做全局 Tab 去重；
- Chat 继续作为既有 Primary，不强行注册成 Provider；Chat workspace 通过 `WorkbenchSurfaceHost` 只渲染当前 active auxiliary instance；
- Application session 内建一个 `workbench-home:root` Home Surface：`keepAlive=true`、`closable=false`，默认作为 auxiliary Group 的 active instance 但保持隐藏；首次打开 Workbench 直接进入「开始」，而不是空容器；
- Surface Definition 可声明 `entry`（title / description / icon / order / optional stable instanceId）。Workbench Home 从 Registry 动态读取 entry，不硬编码 Browser / File / Git 等业务类型；未来 Provider 注册后即可自动出现在启动页；
- auxiliary Group 隐藏时保持原有 Single 布局，显示时使用 Split-right。辅助区默认 420px、最小目标 320px、最大不超过当前 Workbench 宽度的 50%，分隔条支持指针和键盘调整；
- G08-B 文件 Provider 通过同一应用级 Registry 注册，Home 动态出现「文件」入口；原始文件引用与当前 Thread 工作区分别受限解析，Workbench 继续拥有 occurrence/Session 与 checkpoint，系统动作通过具名 preload capability。现行资源合同见 [TOOL_CURRENT_TRUTH.md §0.17](../TOOL_CURRENT_TRUTH.md)，IPC 边界见 [ipc-and-preload.md](ipc-and-preload.md)。
- P2.1 将 `instanceIds[] + activeSurfaceId` 显式呈现为 Chrome 式 Workbench Tab Strip：固定「开始」Tab 不可关闭，普通 SurfaceInstance 各占一个 Tab，`+` 回到「开始」；关闭 active Tab 优先切到右邻，无右邻时回到左邻；
- Chat Header 右上角提供 Workbench toggle，作为 app-owned `HeaderCorner` slot 渲染在明确的 `no-drag` seat；Workbench 收起时入口位于 Chat Header，展开后收起控件进入 Tab Strip 右侧。toggle 只渐变显隐 auxiliary Group，不关闭 Tabs / SurfaceInstance；
- `keepAlive` 目前只控制**当前 mounted Workbench Session 内**的 React body：同一 Session 切 Tab 时 keepAlive instance 保留挂载，非 keepAlive instance 可卸载。它不是跨 Thread 的资源生命周期真相；Session 切换导致的 React unmount 不等于 Surface dispose；
- Workbench Runtime 与 UChat Runtime 都由登录应用 session 持有，路由切换不重建；身份变化会重建并清理旧 Workbench；
- P2.2 在同一个应用级 Workbench Runtime 内按 Chat Thread 隔离 Workbench Session。当前 Thread 的 `instances / activeSurfaceId / visible / width` 存在 Zustand store，非当前 Thread 以 Runtime 内存 snapshot 保留；切回 Thread 时原样恢复；Surface Definition / Provider 注册仍是应用级，不复制到各 Thread；
- P2.3 第一轮为 Workbench 增加稳定只读观察面：`view(sessionId?)`、`tabs(sessionId?)`、`active(sessionId?)`。这些接口既能读取当前 Thread，也能读取仍在后台运行的已知 Thread Session；返回 `WorkbenchSessionView / WorkbenchTabRecord`，只包含 `sessionId / activeTabId / id / kind / title / resourceAddress`，不暴露 Provider `payload`、Zustand store 或布局内部结构。它是线程工作环境的语义 read model，不是 capability/permission contract；
- P2.3 第二轮建立正式 lifecycle contract：`subscribeLifecycle()` 发出 Session activate/deactivate/migrate、Surface open/activate/deactivate/dispose 与 Group show/hide 事件。Thread Session 切换只 deactivate/activate Session，**不会** dispose 其 Surface；Welcome 首次发送迁移为 `session-migrated`，不经过 destroy/recreate；只有 close、session reset/discard、provider unregister、runtime dispose 才产生 terminal `surface-disposed`。第三轮收口将 owner 修正为 `{ sessionId, instanceId, occurrenceId }`：`instanceId` 可在关闭后复用，而 `occurrenceId` 在一次打开生命周期内稳定、重开必换，因此 terminal dispose 不会被后续同名 Tab“复活”。`surface-activated` 只表示“在所属 Session 内被选中”，不等于全局可见；Native Surface 的实际 present 条件是 active Session × shown Group × active Surface。当前 lifecycle stream 是 edge-only，P3 首个 Native coordinator 必须在 native Surface 可打开前订阅；若未来允许晚挂载，则应增加显式 bootstrap snapshot，而不是从 React/UI mount 状态反推资源寿命；
- Welcome（`activeThreadId=null`）使用独立 transient Workbench Session。用户点击已有 Thread 时先预切到目标 Session，再由 UChat hydrate；Welcome 首次发送创建新 Thread 时，当前 Workbench Session 迁移到新 Thread，避免发送瞬间丢失 Tabs；重新进入“新对话”会创建干净 Welcome Workbench；
- P2.2 初版只保证当前登录应用会话内的线程级恢复；P4.2 增加跨应用重启的设备侧 durable Tab restore；
- P3.1 已建立 carrier-neutral Browser Core（`desktop/src/features/browser/core`）：`BrowserController` 负责地址校验、命令、occurrence lifetime 与 Session binding rebind；`BrowserFrame` 负责 live navigation state；`BrowserPresentation` 只负责 native bounds 的 present/hide；`BrowserTabState` 只保存可恢复 checkpoint。该层不依赖 Electron、IPC、Workbench Session、lease 或 DOM，也尚未注册任何可见 Browser Surface；
- P3.2 已建立 Electron Main Browser Host：每个页面由 Main 创建 sandboxed `WebContentsView`，P3 初版使用临时 profile，P4.1 改为经本地账号实例验证的持久 profile；Renderer 只通过 `window.desktopBrowser` 的 capability-specific bridge 持有 Main-issued lease 与 display-safe state，不获得 partition、`webContents.id` 或 generic IPC；正常业务消费者再经 `desktop/src/shared/platform/desktopBrowser.ts` 访问该 bridge。Main 对导航 / redirect / popup 重新校验 HTTP(S) target，permission check/request、download、HTTP auth 默认 fail closed；popup 只转成 lease-scoped open-request 事件。lease 与 Workbench `occurrenceId` 明确分离；
- P3.3 已建立 Native Presentation + Workbench lifecycle integration：Main Browser Host 新增 lease-scoped `present(bounds)` / `hide()`，present 将 Main-owned WebContentsView attach/reorder 到当前 BrowserWindow `contentView`、设置 DIP bounds 并 show；hide 只 `setVisible(false)`，不会 detach 或 destroy；terminal `release` 才 removeChildView + close。Renderer 的 `BrowserWorkbenchNativeCoordinator` 只为 `definitionId=browser` 的 native Surface 建立 occurrence → lease binding，并按 active Session × shown Group × active Surface × requested viewport × !occluded 决定 present/hide；Thread 切换、collapse、Tab 切换均 retain lease，Welcome → persisted Thread migration 保持同一 occurrence/lease；
- P3.3 同时提供 `DesktopBrowserFrame` carrier adapter，把 lease 的 display-safe native state 投影为 P3.1 `BrowserFrame`；`BrowserController` 本身也由 Workbench occurrence coordinator 持有，而不是由 React Surface mount 持有：Browser Provider 后续只 bind/rebind `initialUrl / checkpoint / createBinding(owner)`，Thread/route 导致 React body 卸载不会 dispose Controller。Frame dispose 只退订 state/open-request，lease release 仍由 Workbench occurrence coordinator 唯一负责；`BrowserNativeViewport` 将 renderer `getBoundingClientRect()` 投影为 BrowserWindow content coordinates，并监听 resize/scroll/transition；
- P3.4 在应用级 Workbench Registry 注册 Browser Provider，Home launcher 创建独立 Browser Tab；地址栏、前进后退、刷新/停止、系统浏览器打开、错误与 Profile 状态均由 React Chrome 消费 occurrence-owned Controller。Provider 通过 owner-scoped metadata 写入更新当前及后台 Session 的 title/resourceAddress；过期 occurrence 无权更新新 Tab。仅前台可呈现 Browser 的安全 popup request 可开新 Tab。Browser Preview 明确不可用，不模拟 native target。共享 Modal、Drawer、Radix menu/listbox 和显式 occluder 标记消费遮挡合同。P3.4 不接 Agent、触界或跨重启恢复；

- P4.1：Browser profile 归属于本地账号实例 UUID，由本地密码登录签发的 JWT claim 与 `browser_profile_identities` 当前记录同时验证；Main 经 `/account/browser-profile` 取得身份后选择独立持久 Electron Session。旧 JWT 需重新登录一次才能取得 Browser authority。退出登录或会话身份变化撤销全部 native lease 和在途 acquisition，不删除 profile。更多菜单的清除浏览器数据经 Main 原生确认，关闭全部 Browser instances（包括非当前线程）并清除当前账号的 native Session 数据；不影响其他 Provider、账号或 Cloud。跨重启 Tab 恢复仍为 P4.2。

- P4.2：Workbench Runtime 仍是 Tab membership、顺序、选中与布局唯一真相。正式 Chat Thread 使用账号实例 UUID 隔离的 renderer-origin localStorage，每个 Thread 一份版本化 checkpoint（最多 200 tabs、256 KiB 字符长度）；Welcome 与 bootstrap 不落盘，Welcome→Thread 迁移按既有 lifecycle 转移并立即提交。创建/关闭、选中、可见性、宽度及 owner-scoped metadata 变更同步保存，不依赖退出回调。删除线程清理未访问的 checkpoint；P4.1 清除浏览器数据亦移除全部未恢复 Browser 记录。关闭、删除、无效记录与存储故障不应复活旧 membership；失败显式提示且当前内存工作环境可继续。存储是设备侧 UI 状态，不进入 Chat DB、Cloud、Agent 或其他设备；旧 JWT 需要重新登录获取 P4.1 账号实例 claim。UUID claim 仅作 renderer storage namespace，不授权 native。
- Definition 可声明独立 recovery capture/restore 合同；只保存明确的 checkpoint，不序列化 payload、occurrence、lease 或 live resource。未知/不兼容 Provider 显示不可用占位并保留原始 checkpoint；临时 unregister 回收旧 occurrence 但保留 seat，重新注册生成新 occurrence。Browser v1 保存标题及 HTTP(S) URL，不保存 Chromium History、JS heap、表单或 Cookie（P4.1 独立管理）。恢复线程只采用 metadata；触界和文件面板先保持 dormant，页面可见、工作台展开且标签选中时自动恢复。Runtime 再校验 Session、实例和 occurrence，触界随后创建新的 lease，文件按原工作区范围重新读取。切换 Tab、切换线程、收起侧栏依然保留已启动 live page。
- 开发态 Electron 在现有 userData 单实例锁保护下采用稳定的 `chromium-dev-session` 目录，cache 仍按进程隔离；此前 PID 临时 sessionData 不迁移。此修正同时使 P4.1 持久 Partition 与 P4.2 localStorage 在真实开发端重启时成立。不同 renderer origin（例如切换 Vite 端口）不共享 localStorage。正式包原有 sessionData 路径不变。

- P4.3：浏览器失败状态与已提交 URL/checkpoint 分离。Main 只向 renderer 投影经过原 URL policy 校验的失败目标；错误/崩溃不覆盖成功 checkpoint，刷新或明确重试失败目标。网页进程 crash 可在原 carrier 上重试；acquire 失败、WebContents 已销毁时允许用户在当前可见前台 Tab 重试，由 occurrence coordinator 撤销旧 reservation 后重新走 Main 账号校验，不改 Tab/occurrence identity。销毁事件直接发布 terminal 状态、拒绝晚到事件并 detach，绝不读取已释放 native object。地址栏进入编辑时选中完整 URL，重试时禁止将未观察成功的 URL 当作外部打开目标。无需新增 Agent、通用 IPC、自动 LRU 或后台资源回收规则。

P2 的核心命名不使用 `RightSidebar` / `RightPanel`；split-right 只是当前 Placement 呈现，不是 Runtime 的永久结构约束。

## 触界浏览器 · P5 的当前边界（方向核对：2026-12-05）

P5.1 已接入本地 Agent 回合的 `chujie_look`，通过 Electron-owned child IPC 查询当前 Thread 的原生 Browser Surface 并观察页面。真实 Electron 隐藏 View 的四种观察模式已通过 Harness 联调；macOS 正式聊天 UI 与真实模型已验证 snapshot 读取随机页面文本、screenshot 识别仅绘制于 Canvas 的随机数字，均不改变隐藏状态。Windows 实机验证尚未覆盖。Managed Browser 保持独立，不能代替原生观察验收。

维护者已将 P5 定位收敛为「触界浏览器（Chujie Browser）」：主要供 Mira 使用的网页工作环境，人类可随时查看和接管。P4.1 的持久 Profile 可跨 Tab 与应用重启保存站点数据，但网站登录仍受 Cookie 类型、站点服务端有效期限制；P4.2 仅恢复 Tab/URL checkpoint，不恢复网页运行现场。

产品原则为 Mira 在任务授权范围自主工作，AI / Human 双态接管，控制权按 Tab、任务进度归 Agent；不堆砌前台/后台观看模式，不把触界做成 IDE、完整 Chrome 扩展市场或 UI 测试平台。P5.3 已实现逐 Tab 双态控制；P5.4 已实现独立配置、代理、网站数据管理与三档浏览器策略。网页操作仍受当前任务授权、身份边界及现行审批合同约束。

外接 Chrome 微应用已退役。升级与数据保留说明见 [退役设计](chujie-retirement.md)。


## 运行时边界

当前项目是一个“桌面壳层 + 本地 backend”的结构。

- renderer 负责 UI 与用户交互
- preload 负责暴露少量 native / runtime 信息
- backend 负责模型代理、线程、知识库、评测和工具运行时

renderer 不应直接持有 native 或 Node 级能力真相。

## 请求契约

当前统一遵守这些规则：

- 开发态 renderer 请求使用 `/api/...`
- `/api` 只是 Vite proxy 前缀
- backend route 本身不带 `/api`
- 生产态 renderer 通过 shared request/runtime adapter 访问 backend；Electron base URL 来自 `window.desktopRuntime.backendUrl`
- backend host / port 统一来自 `runtime.config.cjs`

## 进程模型

### 开发态

标准开发入口（`pnpm dev`）只有一个进程模型：

```text
renderer (Vite dev server) -- /api proxy --> Fastify backend
desktop shell
  └─ Electron Main -- private child IPC --> Node + tsx source Backend
```

Electron Main 是唯一启动 Backend 的进程，因此 Dev 与 packaged runtime 使用同一套
Cloud Relay Ticket / Host Grant 私有 IPC 边界。`electron/dev-launcher.cjs` 只启动
Vite 并等待其就绪，不再独立启动或复用 Backend；若配置的 Backend 端口已被占用，
标准开发启动直接失败，绝不复用无法接收私有 IPC 的独立进程。

Backend 源码热重载由 Main 负责：直接执行 `node <tsx>/cli.mjs src/index.ts`，
刻意不使用 `tsx watch`，因为 watcher 会插入一个无法继承 Electron child IPC 的
中间进程。Main 监听 `server/src` 的运行时代码变更（防抖并排除测试与构建产物），
终止旧子进程后启动新进程，并重新挂载 Ticket / Host Grant bridge。Vite renderer
仍由 Vite HMR 更新。若配置的 Vite 端口被其它 IPv4 服务占用，则分配独立的开发
端口而不复用未知服务；Electron 使用与 Vite 一致的 `127.0.0.1` renderer 地址，
避免 Windows 上 `localhost` 优先解析到另一个项目的 IPv6 loopback 服务。

直接通过其它方式启动 Electron、或由测试 harness 自行管理 Backend 时，该 Backend
没有 Electron-owned IPC channel，Cloud Host 会按既有契约失败关闭；只有标准
`pnpm dev` 入口提供 Cloud-capable development。
Cloud 功能直接由标准开发入口提供，不再保留额外启动别名。

官方 Cloud Relay 的 Backend WebSocket 仅在 Mira「通用」已配置 SOCKS5
Host/Port 时使用独立的 `socks5h` 代理连接（DNS 在代理侧解析）；未配置则保持原有直连，
已配置但代理失败时只报告 Cloud 传输不可用，不静默切换直连、Legacy Relay 或 Tailscale。
该代理不接管 macOS 系统网络、Electron Cloud OAuth、Backend 本机 HTTP 健康检查，
也不改变独立自建 Relay 的 WebSocket 连接策略。

本地 renderer 开发服务默认监听 `http://127.0.0.1:5757`。端口统一来自
`runtime.config.cjs`，需要覆盖时使用 `UI_CHAT_DESKTOP_PORT`，Electron 和 Vite 不分别维护端口常量。

### 打包态

```text
Electron desktop application (Windows EXE / macOS .app)
  ├─ Electron main process
  ├─ preload bridge
  └─ bundled Node backend (platform-native Node executable)
       └─ terminal -> platform-specific runtime / PATH resolution
```


Electron 使用平台原生的 `node-runtime/` staging 输入（Windows 为 `node.exe`，macOS 为 `node`），独立于 Electron 内嵌 Node。Windows 另有 `terminal-runtime/` 完整工具链；macOS 的终端能力与未提供的 bundled 组件按平台合同处理。桌面壳层只把 resources 根目录传给 Backend；终端 PATH 的组件校验、优先顺序和 system fallback 由 Backend 统一处理，不进入 renderer 或 preload 合同。详见 `../build/terminal-dev-runtime.md`。

## 当前稳定边界

- backend 是业务契约与运行时真相的主要落点
- preload 只暴露最小必要面
- renderer 不直接分支操作 host / port / native runtime
- 桌面壳层之间共享尽可能多的构建输入
- 模型调用前的上下文预算与审计应由 backend runtime 统一处理
- Main Agent、forked Skill Agent、private Runtime、审批恢复和 Parent recovery 的当前合同见 `multi-agent-execution-truth.md`

当前构建链支持 Windows x64、macOS Intel x64 与 Apple Silicon arm64，2026-11-24 的三平台 dev 安装包均已构建成功（历史构建证据，不代表当前提交的全平台验收）。Windows 保持既有正式发行基线；macOS DMG 尚未完成 Developer ID 签名、公证及当前候选包的干净机安装启动验收，不等同于已完成正式发行。构建与发布合同以 [Build](../build/README.md) 为准。Electron 开发态对 renderer 暴露宿主
`process.platform`，已验证 `win32` 与 `darwin`。

工作空间根目录由 backend 按宿主平台校验：Windows 接受盘符绝对路径或
UNC 路径，POSIX 宿主接受以 `/` 开头的绝对路径。renderer 使用同一
`desktopRuntime.platform` 合同做提交前校验，backend 保留最终校验责任。

## 适合什么时候读

这些场景建议先读这页：

- 改请求链路
- 改 backend host / port 来源
- 改 preload 暴露面
- 改 Electron 打包边界

判断并行行为时，先确定执行对象。

- 不同聊天线程各自发送、停止与重订阅，见 [UChat](../uchat.md#7-composer)。
- 同一线程的前台委派、后台团队和失败恢复，见 [Agent 执行合同](../AGENT_CURRENT_TRUTH.md#4-现行执行合同)。[团队面板](../uchat.md#智能体团队)负责展示、补充和控制。
- 独立到期的计划走[定时任务](desktop-schedules.md)，运行依据是已确认的计划。

## 相关文档

- `ipc-and-preload.md`
- `api-response-spec.md`
- `model-config-api.md`
- `context-budget-runtime.md`
- `chat-agent-fast-review-2026-06-27.md`
- `external-mcp-marketplace.md`
- [历史多智能体方案](multi-agent-execution-truth.md)（已归档）
