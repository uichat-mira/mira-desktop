---
status: planned
owner: desktop / runtime
last_verified: 2026-12-01
layer: raw-source
module: Desktop
feature: WorkbenchBrowser
doc_type: design
canonical: false
related:
  - README.md
  - ipc-and-preload.md
  - managed-browser-v1-tool-contract.md
  - ../uchat.md
  - ../TOOL_CURRENT_TRUTH.md
  - ../MICROAPP_CURRENT_TRUTH.md
---

# Mira Desktop Workbench & Browser Chrome POC

> 这份文档记录 2026-12-01 围绕 Mira Desktop 自定义 Window Chrome、Workbench 扩展模型、内置 Browser Chrome、触界与 Agent Browser 能力的调查与 POC 设计。
>
> **2026-12-05 更新：本 POC 原始 P5 Chrome 双载体 / Broker 优先方案已被 chujie-browser-p5-direction.md 修订；第 18–21 节仅供历史推导。第 24 节实施顺序及第 30 节 P5 工程包已按新方向修订，不再以 Target Broker 为施工前提。**
> 它不是当前实现真相，也不是正式任务合同。后续实施仍应以当前代码、GitHub Issue / task contract 与仓库规则为准。

## 1. 目标

本轮讨论最初来自两个 Mira Desktop 改造意图：

1. 让 Desktop 真正成为完整的 Electron 桌面应用：隐藏传统系统标题栏，让窗口控制、导航和应用界面形成统一的 App Chrome；
2. 引入现代 Agent 产品常见的高密度工作区体验，并进一步探索内置 Browser Chrome。

进一步调查后发现，这三个问题实际上属于同一个更大的设计问题：

> **Mira Desktop 是否应该从“带若干页面的 Electron 应用”进一步演化为一个可扩展 Workbench Runtime。**

Browser 并不是这一设计的唯一目标。

Browser、Files、Git、Artifacts、Tasks、Terminal、Mail、Remote Surface，以及未来插件提供的工作界面，都有机会成为同一种 Workbench Surface。

因此，本 POC 的真正目标不是“做一个浏览器”，而是验证：

> **Mira 是否可以建立一个稳定、可扩展、支持 Native Surface 的 Workbench 基础设施，并让 Browser 成为第一个复杂 Surface Provider。**

---

## 2. 调查范围

本轮主要调查四个来源：

1. 当前 Mira Desktop；
2. 当前 ChatGPT Desktop 本机安装包；
3. DeepSeek Harness（DSH）公开仓库；
4. Electron 当前官方 Web embed / custom title bar 文档。

---

## 3. 当前 Mira Desktop 事实

本地工程确认：

- Desktop 基于 Electron；
- 当前 Electron 版本为 **45.1.0**；
- 已存在独立的 `AppNavigationRail`；
- Chat 内另有 Context Sidebar / Thread Sidebar；
- Electron main、preload、React renderer 已有明确边界；
- 当前尚未使用 `WebContentsView` 承载产品浏览器；
- 已存在两类与浏览器有关的能力资产：
  - **触界**：通过 Chrome Extension + Native Messaging 接入外部 Chrome；
  - **computer-use browser**：服务端已有 managed Chromium / Playwright 相关的 browser actions、snapshot、tabs、navigate、click、fill、wait、screenshot 等能力。

因此 Mira 并非从零开始，但这些能力目前没有统一到一个用户可见的 Browser Surface。

---

## 4. ChatGPT Desktop 调查

### 4.1 Window Chrome

对当前本机安装的 ChatGPT Desktop bundle 进行了运行时与 bundle 检查。

macOS 主窗口使用了类似：

```text
titleBarStyle: hiddenInset
trafficLightPosition: ...
```

Windows / Linux 使用：

```text
titleBarStyle: hidden
titleBarOverlay: ...
```

由此确认其窗口策略并非完全重绘系统窗口按钮，而是：

> **隐藏传统 title bar，让应用 UI 占据整个窗口，同时保留原生 Window Controls。**

其顶部视觉结构更接近：

```text
Rail Chrome | Sidebar Chrome | Workspace / Tabs Chrome
```

而不是：

```text
Native TitleBar
----------------
Application
```

Electron 官方当前文档同样支持 `hiddenInset`、`trafficLightPosition` 与 Windows/Linux 的 `titleBarOverlay`。

### 4.2 内置 Browser

本机 ChatGPT Desktop bundle 中确认存在：

- `WebContentsView`；
- `open-browser-tab`；
- Browser Host / Browser page lifecycle；
- Tab 创建与选择；
- browser session；
- `webContents`；
- debugger / CDP 相关 Browser Use 能力。

因此其内置 Browser 不是 iframe，也不是把外部 Google Chrome 嵌入应用。

其基本形态是：

```text
React Browser Chrome
        +
Electron Chromium WebContentsView
```

用户看到的 Tab、地址栏、工具栏属于应用自己的 Browser Chrome；真正网页由 Electron Chromium 承载。

---

## 5. DeepSeek Harness 调查结论

调查基线：

`deepseek-ai/deepseek-harness`

重点阅读：

- `docs/subsystems/sidebar-right.md`
- `packages/client/ui-sidebar-right/README.md`
- `packages/client/ui-dockkit/README.md`
- `packages/client/ui-sidebar-browser/README.md`
- `.agents/notes/implemented/feature/2026-09-16-sidebar-browser.md`
- `.agents/notes/implemented/feature/2026-09-20-desktop-browser-webview.md`
- `.agents/notes/implemented/architecture/2026-09-20-sidebar-retained-tab-layout.md`
- `apps/desktop/src/browser-guests.ts`
- `apps/desktop/src/main.ts`
- `.agents/notes/implemented/architecture/2026-10-14-plugin-entry-customization.md`

### 5.1 核心发现：DSH Sidebar 是可扩展 Workbench Runtime

DSH 当前 Right Sidebar 中的 Files、Git、Terminal、Browser、Code Review、Tasks、Side Conversation、Session Inspector 等能力，并不是一个大组件里的硬编码功能列表。

DSH 建立了公开的 Tab Type Registry：

```ts
ctx.sidebarRightTabs.register({
  id,
  kind,
  patterns?,
  priority?,
  canOpen?,
  title,
  guide?,
  keepMounted?,
})
```

实际页面再通过 Slot Seat 注册。

其思想是：

```text
Workbench Runtime
       │
       ├── Tab Type Registry
       ├── Slot / Seat
       ├── Resource Resolver
       ├── Navigation
       └── Lifecycle
               │
            Provider
```

Provider 主要回答：

> “我是什么，我能展示什么。”

Workbench Runtime 回答：

> “你放在哪里、怎么打开、怎么关闭、怎么分栏、怎么恢复、怎么活。”

这套设计的重要性不在于 DSH 当前有多少个入口，而在于 **新的 Provider 可以继续进入同一套 Workbench，不需要核心布局层知道每一种业务能力。**

### 5.2 扩展能力不限于“注册一个页面”

DSH 的扩展模型至少包含以下层次。

#### Page Provider

例如：

```text
browser
files
terminal
session-inspector
```

可以按 `kind` 打开。

#### Resource Provider / Resource Claim

Provider 可以声明自己能够处理的资源，例如：

```text
*.md
*.ts
dsh-resource://file/**
```

Runtime 根据 `patterns`、`canOpen`、`priority` 选择真正的 Provider。

其优先级模型包含：

```text
extension
builtin
fallback
```

一个 `kind` 可以同时存在 builtin 与 extension。

extension 生效期间可以接管 builtin；extension 注销后 builtin 自动恢复。

这意味着其扩展机制并不是简单的“插件加菜单”，而具有：

> **资源能力认领和 Provider 替换能力。**

#### Guide Entry

开始页入口同样来自扩展贡献。

各 Provider 可以贡献自己的 Guide Entry，因此 Workbench 不需要提前知道未来会出现多少种 Surface。

#### Command / Context / Action 扩展

DSH 还允许 Provider 或其他插件继续贡献 Tab Menu Item、Header / Toolbar Action、Guide Action、Commands、Resource opener 与其他 Slot Seat。

因此其扩展模型更接近：

```text
Plugin
├── Surface
├── Resource Handler
├── Entry
├── Command
├── Action
└── Context contribution
```

### 5.3 DockKit 的关键设计

DSH 把布局能力进一步抽离到 `ui-dockkit`。

DockKit 本身并不知道 Browser、Files、Terminal、Git 这些业务概念，只认识：

```text
Tab
Pane
Split
Float
Layout Operation
```

因此：

```text
DockKit
   ↓
不知道 Browser

Sidebar Runtime
   ↓
知道 kind = browser

Browser Provider
   ↓
知道 URL / Navigation / Web page
```

这种边界是其可以持续扩展的重要原因。

### 5.4 Lifecycle 与 Recovery 必须分开

DSH Desktop Browser 当前使用 Electron `<webview>`。

由于 `<webview>` 属于 DOM，其 DOM ancestor 一旦被卸载或重组，guest 可能 detach/reset。

因此 DSH 为 Browser 设计了严格的 `keepMounted`。

Browser 页面在 Tab switch、Session switch、Sidebar collapse、Dock、Float、Move 等操作中都尽量保持原来的 DOM 身份。

原因是：

> 保存 URL 并重新打开，不等于保存浏览上下文。

重新加载无法保留完整的 Form state、Scroll、JavaScript memory、sessionStorage、native navigation history 与页面运行状态。

DSH 因此明确区分：

```text
Retention
≠
Recovery
```

这一点应直接进入 Mira Browser 设计。

### 5.5 DSH Guest Security / Lease 设计值得吸收

DSH 的 Desktop Browser 不允许 Renderer 自己决定 guest security。

其 Main Process 为 Browser guest 分配：

```text
opaque lease
+
approved partition
```

并在真正 attach 时重新验证 owner、lease、partition 与 single attachment，随后由 Main Process 强制写入 security preferences。

这个思想值得 Mira 使用。

但在 Mira 中，对象应该升级成更通用的：

```text
Surface / Browser Target Capability
```

而不是简单复制 `<webview>` lease。

### 5.6 Browser 默认不进入 Model Experience

DSH 当前 Browser 将浏览状态与模型体验隔离。

用户浏览页面不会自动进入 Session log、模型请求或 Agent tool surface。

同时其 Desktop Browser 设计明确指出：

> future automation provider requires an authenticated, target-scoped broker rather than access to every application target.

这一点与 Mira 未来的 Browser Target Broker 方向高度一致。

---

## 6. 为什么 Mira 不建议复制 DSH 的 `<webview>` Carrier

Electron 当前官方文档明确提醒 `<webview>` 存在架构变化风险，并建议优先考虑 `WebContentsView` 等方案。

而 `WebContentsView`：

- 属于 Main Process；
- 不属于 DOM；
- 可以加入 Window `contentView`；
- 拥有独立 `webContents`；
- Main Process 负责 position / size；
- 可以与其他 View 组合。

因此 Mira 应吸收 DSH 的 Controller、Provider、Lifecycle、Security、Registry，但不照搬其 `<webview>` carrier。

建议：

```text
DSH Workbench architecture
           +
WebContentsView carrier
           +
Mira capability model
```

---

## 7. Mira Workbench 总体设计

建议建立以下概念：

```text
Mira Desktop
│
├── Window Shell
│
├── AppNavigationRail
│
├── Context Sidebar
│
└── Workbench Runtime
       │
       ├── Surface Registry
       ├── Surface Host
       ├── Placement
       ├── Lifecycle
       ├── Commands
       ├── Extension Seats
       ├── Resource Resolver        [later]
       └── Native Surface Coordinator
               │
               ├── Chat
               ├── Browser
               ├── Files
               ├── Git
               ├── Artifact
               └── future providers
```

---

## 8. 三层导航职责

现有 `AppNavigationRail` 不应删除。它和未来 Workbench 是不同层级。

### 第一层：AppNavigationRail

回答：**我现在在哪个 Mira 产品空间？**

例如 Chat、Forge、Remote、Extensions、Settings。

### 第二层：Context Sidebar

回答：**我当前正在处理哪个工作上下文？**

Chat 场景例如 New conversation、Search、Workspace、Recent conversations。

### 第三层：Workbench Surface

回答：**在这个工作里，我现在同时在看什么？**

例如：

```text
Chat | Browser
Chat | File
Chat | Git Diff
Chat | Artifact
```

这三层不能混为一谈。

---

## 9. Window Shell

Mira 不建议走 `frame: false` 加完全自行模拟系统窗口按钮。

第一选择应为：

### macOS

```text
titleBarStyle: hiddenInset
trafficLightPosition
```

### Windows

```text
titleBarStyle: hidden
titleBarOverlay
```

这样可以得到：

```text
[ Rail Chrome ][ Sidebar Chrome ][ Workbench Chrome ]
[ Rail        ][ Sidebar        ][ Workbench        ]
```

而不是单独存在一条传统 TitleBar。

---

## 10. Workbench Surface Registry

Mira 第一版无需复制 DSH 全套插件平台，但 POC contract 必须允许未来扩展。

示意接口：

```ts
interface WorkbenchSurfaceDefinition {
  id: string
  kind: string

  title: string | (() => string)
  icon?: SurfaceIcon

  keepAlive?: boolean
  closable?: boolean
  nativeSurface?: boolean

  entry?: WorkbenchEntry

  create: (
    context: WorkbenchSurfaceContext
  ) => WorkbenchSurface
}
```

Workbench Runtime 负责 Open、Close、Focus、Tab identity、Placement、Restore、Lifetime、Layout。

P2 从第一版就区分 Definition、Instance 与 Group，避免把辅助区写死成单值 `rightPanel`：

```text
SurfaceDefinition
      ↓ open
SurfaceInstance
      ↓ belongs to
SurfaceGroup
      ├─ instances[]
      └─ activeSurfaceId
```

一个 Definition 可以产生多个 Instance。P2.3 起，`instanceId` 只承担 Tab identity，不再兼任 Resource identity；第三轮收口再引入 `occurrenceId` 作为一次真实 open 的 lifetime identity：同一 `instanceId` 在仍打开时重复 open 仍是 focus，但 close 后重开会产生新的 occurrence。Provider 可为 SurfaceInstance 提供独立的 `resourceAddress` 表达语义资源或 target。Workbench 将 `resourceAddress` 作为 opaque value 保存，不从 `payload` 推导，不规定 URI scheme，也不按地址做全局去重，因此同一资源可以由多个 Tab 实例引用。P2.1 仍把 Group 的 `instanceIds[] + activeSurfaceId` 产品化为 Workbench Tab Strip：只渲染 active instance，其他 instance 保留 Tab identity；不再把 Tabs 延后到 Browser Chrome。

当前 P2 只建立 `auxiliary` Group。它的 UI placement 是 split-right，但 Runtime 命名不使用 `RightSidebar` / `RightPanel`，避免把 Surface 生命周期绑定到当前视觉方位。

Workbench 同时内建一个 `workbench-home:root` Home Surface。Home 是真实 SurfaceInstance，而不是 Host 的 empty state：`keepAlive=true`、`closable=false`，默认 active 但辅助区隐藏。Surface Provider 可通过 `entry` 声明启动页入口；Home 从 Registry 动态读取 entry，因此 Browser / File / Git / Artifact 后续接入时不需要修改 Home 的业务分支。P2.1 中 Home 已成为固定的第一个 Workbench Tab。

P2.2 将 Workbench Session scope 绑定到 Chat Thread，而不是把整个应用只当成一套 Tabs。Runtime 仍只有一个应用级 Definition Registry；当前 Thread Session 的 `instances / activeSurfaceId / auxiliaryVisible / auxiliaryWidthPx` 保持在 active store，非当前 Thread Session 以 Runtime 内存 snapshot 保存。切换 Thread 时只交换 Session state，不重注册 Provider，也不要求 Provider 把 threadId 拼进自己的 instanceId。

P2.3 第一轮增加一个与内部 snapshot 分离的语义 read model：`view(sessionId?)` 返回 `WorkbenchSessionView`，`tabs(sessionId?)` 返回有序 `WorkbenchTabRecord[]`，`active(sessionId?)` 返回该 Session 当前 active Tab。显式传入 `sessionId` 时可以读取非当前、但仍属于 Runtime 的后台 Thread Session；这是为了让 Thread/Agent 未来不依赖“当前屏幕正在看哪个 Thread”。Read model 只暴露 Tab identity、kind、title、resourceAddress 与 activeTabId，不暴露 Provider `payload`、布局树、width 或其他 UI 内部状态。

P2.3 第二轮把资源生命周期从 React mount/unmount 中独立出来。Runtime 通过 `subscribeLifecycle()` 发出三类边缘事件：Session 的 activate/deactivate/migrate，Surface 的 open/activate/deactivate/dispose，以及 Group 的 show/hide。Thread A → B 只产生 Session deactivate/activate，A 的 SurfaceInstance 继续由 A Workbench Session 持有；collapse 只产生 Group hide；Tab switch 只改变 Surface active identity；只有 close、Session reset/discard、Provider unregister 或整个 Runtime dispose 才产生 terminal `surface-disposed`。Welcome → 首次持久 Thread 使用 `session-migrated` 原地改 owner，不 destroy/recreate。第三轮将 Provider owner 收紧为 `WorkbenchSurfaceContext.owner = { sessionId, instanceId, occurrenceId }`：session migration 改 sessionId 但保留 occurrenceId，同名 Tab close/reopen、或不同 Thread 使用相同 instanceId 时都必须是不同 occurrence。`occurrenceId` 只是 Runtime-local lifetime identity，不是安全 lease、capability 或 durable ID。`surface-activated` 只表示该 Surface 在自己的 Session 内被选中；Native Surface 真正可 present 需要同时满足 active Session × shown Group × active Surface。P2.3 lifecycle stream 目前是 edge-only，因此 P3 首个 Native coordinator 必须先于 native Surface open 建立订阅；若未来允许 coordinator 晚挂载，应增加显式 bootstrap snapshot，而不是从 React/UI mount 反推资源寿命。P3 Native Surface Coordinator 应以 occurrence lifetime 区分旧、新 native resource，并以 lifecycle 事件而不是 React component unmount 决定 hide/retain/destroy；安全 lease 仍由 Electron Main 的 Native/Browser security contract 单独建立。

Welcome（`activeThreadId=null`）拥有独立 transient Session。选择已有历史 Thread 时先切到它自己的 Workbench Session，再触发 UChat hydration；Welcome 首次发送新建持久 Thread 时，将当前 Welcome Workbench Session 迁移到新 Thread。重新进入“新对话”则重置 Welcome Session。P2.2 不包含跨应用重启的 durable restore；这一层只保证同一登录应用会话内的 Thread 往返恢复。

---

## 11. POC 不应一开始复制完整 DockKit

DSH 当前拥有 recursive split tree、two-pane Sidebar layouts、float、dock、drag、layout history、replay、undo / redo、placement planners、resource claiming。

这些证明了它可以成长为大型 Workbench，但 Mira 第一阶段没有必要复制这种复杂度。

POC 只做：

```text
Single
Split-right
```

即：

```text
┌──────────────────────┐
│ Chat                 │
└──────────────────────┘
```

以及：

```text
┌─────────────┬─────────────┐
│ Chat        │ Browser     │
│             │             │
└─────────────┴─────────────┘
```

但设计时不应让 Browser 成为特殊代码。

---

## 12. Browser 应只是第一个复杂 Surface Provider

最终：

```text
WorkbenchSurfaceProvider
        │
        ├── Browser
        ├── Files
        ├── Git
        ├── Artifact
        └── future
```

不应出现 `if browser: workspace.split...`，而应该由 Workbench 接受统一的 Surface open 请求。

Browser 自己不拥有 Workspace Layout。

---

## 13. Browser Core、Chrome 与 Host 分离

P3.1 起 Browser 不再只拆成“Chrome / Host”两块，而是先建立 carrier-neutral Core：

```text
Workbench Surface occurrence
        │
        ▼
BrowserController
        │
        ▼
BrowserPage
   ├── BrowserFrame
   └── BrowserPresentation
```

当前实现位于 `desktop/src/features/browser/core`：

- `BrowserController`：地址校验、Back / Forward / Reload 命令、occurrence lifetime、saved checkpoint restore、Session binding rebind；
- `BrowserFrame`：live navigation state 的统一接口；P3.2 的 WebContentsView carrier 只能实现它，不能把 Electron 对象暴露给 Controller；
- `BrowserPresentation`：只接受 renderer-reported bounds，负责 present / hide / dispose；不负责导航、历史、权限或 occurrence lifetime；
- `BrowserTabState`：只保存可恢复 checkpoint；它不是 live page memory，也不承诺恢复表单、JS heap 或 Chromium history；
- `BrowserTarget`：Controller 层只接受规范化 HTTP(S) target；Main 在 P3.2 仍必须再次执行自己的安全校验。

P3.1 不依赖 Electron / IPC / Workbench Session / security lease / DOM。Workbench `occurrenceId` 将在后续 integration 层绑定 Controller；Main-issued lease 仍是独立安全身份。

Welcome → persisted Thread 迁移时，Controller 不销毁；`rebind()` 会把 persistence 与 source-tab open binding 一并迁移，并立即把当前 checkpoint 投递给新 binding。

### Browser Chrome

React UI：Tabs、Address Bar、Back、Forward、Reload、Page title、Security / status、Chujie entry、Agent state。

### Browser Host

Electron Main：

```text
BrowserHost
│
├── BrowserProfile
│
├── BrowserTab
│    ├── tabId
│    ├── WebContentsView
│    ├── profileId
│    ├── url
│    ├── title
│    ├── loading
│    ├── history state
│    ├── bounds
│    └── lifecycle
│
└── BrowserSecurityPolicy
```

Renderer 不直接拥有 Electron `webContents`。

---

## 14. Browser Host API

P3.2 已实现 capability-specific `window.desktopBrowser` bridge。Renderer 只看到 Main-issued lease，不看到 Electron objects / ids / partition，也不持有 generic IPC channel：

```ts
desktopBrowser.acquire()
  -> { lease, profileId: "default", state }

desktopBrowser.release(lease)

desktopBrowser.navigate(lease, url)
desktopBrowser.goBack(lease)
desktopBrowser.goForward(lease)
desktopBrowser.reload(lease)

desktopBrowser.present(lease, { x, y, width, height })
desktopBrowser.hide(lease)

desktopBrowser.getState(lease)
desktopBrowser.subscribe(lease, listener)
desktopBrowser.onOpenRequested(lease, listener)
```

display-safe state：

```ts
interface DesktopBrowserState {
  url: string | null
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  crashed: boolean
  error?: {
    code: number | string
    description: string
  }
}
```

P3.2 的 lease 是 Main-issued、随机、仅本进程有效的 native capability；它不是 Workbench `instanceId` / `occurrenceId`，也不是未来 Agent Browser target。P3.3 才负责在 Renderer runtime 中建立 occurrence → lease 的生命周期 binding。

业务/feature 代码不直接读取 `window.desktopBrowser`；P3.2 已提供 `desktop/src/shared/platform/desktopBrowser.ts` 作为 renderer 的唯一正常消费入口。Browser Preview 不创建假 lease 或 fake target。

Browser Host 是 native page / Electron Session / security lease 的单一真相源；P3.1 BrowserController 仍是 Browser 产品命令与 carrier-neutral state projection 的 owning layer。

---

## 15. Browser Profile 必须独立于 Tab

不要把 Cookie / Login state 的生命周期绑在 Tab 上。

抽象：

```text
BrowserProfile
     │
 Electron Session / Partition
     │
 Browser lease / WebContentsView
```

即：

```text
Tab / occurrence lifetime
≠
lease lifetime
≠
Storage lifetime
```

P3.2 当前只有 `profileId = "default"`。Main 在每次应用进程启动时创建一个随机、**不带 `persist:` 前缀** 的 partition；同一进程内所有 Browser leases 共享该 Session，因此关掉一个 Tab 不会顺便清空其它 Tab 的 Cookie / Storage。

Renderer 不获得 partition 名称。应用完全退出后，P3 当前不承诺保留 Browser 登录态；这是明确 policy，不依赖 Electron 偶然落盘。未来如增加 durable personal / work / temporary / agent-isolated Profile，必须单独定义 storage、migration、reset 与安全合同。

---

## 16. Native Surface Presentation / Coordinator

`WebContentsView` 不属于 DOM，因此 React `z-index` 不能天然覆盖它；但 Native Surface Coordinator 不应成为 Browser 的总 Runtime。

P3.1 已把 Browser lifetime 拆成 Controller / Frame / Presentation。P3.3 将 native placement 与 Workbench lifetime 正式接通：

```text
BrowserController      → navigation + occurrence lifetime
BrowserFrame           → live page/navigation state
BrowserPresentation    → requested bounds + present/hide
BrowserWorkbenchNativeCoordinator
                      → occurrence → lease
                      → Session / Group / Tab visibility
                      → occlusion
Electron Main Host     → contentView + WebContentsView + security lease
```

Main Browser Host 的 presentation contract：

- `present(lease, bounds)`：把对应 WebContentsView attach/reorder 到当前主窗口 `contentView`，设置 BrowserWindow content DIP bounds，并 `setVisible(true)`；
- `hide(lease)`：只 `setVisible(false)`，不 detach、不 reload、不销毁页面；
- `release(lease)`：terminal path，先 `removeChildView`，再 close WebContents。

Renderer coordinator 的真实 present 条件是：

```text
active Workbench Session
× shown auxiliary Group
× active Browser Surface
× Browser viewport mounted
× not occluded
```

Thread 切换、Workbench collapse、Browser Tab 切换与 React viewport unmount 都只改变 Presentation visibility，**不是** Browser occurrence 的 terminal lifetime。只有 Workbench `surface-disposed`（close / session reset / discard / definition unregister / runtime dispose）才 release lease。

Welcome → persisted Thread 的 `session-migrated` 只改 Session owner，保持同一 `occurrenceId` 与同一 Main lease，不 destroy/recreate Browser page。

`BrowserNativeViewport` 用 renderer `getBoundingClientRect()` 作为 BrowserWindow content DIP coordinates，并监听 ResizeObserver、window resize/scroll 与 transition 边缘；Main 对 bounds 再做有限、正尺寸校验，renderer 永远不能指定 parent View。

`DesktopBrowserFrame` 把 P3.2 display-safe native state / popup request 投影为 P3.1 Browser Core contract。P3.3 进一步让 `BrowserController` 本身也由 occurrence coordinator 持有：lease 与 Browser bind config 都就绪后创建一次，React Surface 后续 mount 只获取/重绑同一个 Controller；`session-migrated` 自动以新 owner 重绑，Thread / route unmount 不结束 Controller。只有 terminal `surface-disposed` 才 abort + dispose Controller，并 release lease。Frame dispose 只退订 native state，不拥有 native lifetime。

Modal、Command Palette、Fullscreen Overlay、Critical Dialog 等 React 浮层使用 coordinator 的 occlusion contract 统一 hide / restore。P3.3 只定义该 contract，不把具体 overlay 产品状态硬编码进 Browser Runtime。

Browser coordinator 只消费 `definitionId=browser` 且 `nativeSurface=true` 的 Surface，不把所有 future native surfaces 错当 Browser。P3.4 在此基础上注册真正可见的 Browser Provider / Chrome，复用 Workbench Home 与 Tab strip。
---

## 17. Browser Security Baseline

互联网网页默认属于不可信内容。

P3.2 的每个 Main-owned Browser `WebContentsView` 固定：

```text
sandbox = true
contextIsolation = true
nodeIntegration = false
webSecurity = true
allowRunningInsecureContent = false
experimentalFeatures = false
webviewTag = false
```

Main 使用双重边界，而不是相信 P3.1 Renderer Controller 的输入校验：

- Renderer `navigate(lease, url)` 到 Main 后再次只允许 credential-free HTTP(S)，并拒绝 Mira 当前 application origin；
- 页面自己的 main-frame navigation / redirect 也走同一 policy，非法 target 直接 `preventDefault()`；
- Browser profile 同时安装 Electron permission **check + request** handlers，默认全部拒绝；
- `will-download` 默认 `preventDefault()`，P3 不存在隐式下载；
- HTTP Basic Auth 明确取消；
- `setWindowOpenHandler` 永远返回 `deny`，不会创建 arbitrary native window；只有通过 policy 的 HTTP(S) URL 才以 lease-scoped `openRequested` 事件回到 Renderer，P3.4 再决定是否创建新的 Workbench Browser Tab；
- Main renderer crash / top-level reload / window close 回收全部现存 Browser leases，避免 renderer 丢失 controller 后遗留不可达 native guest；
- release 使用 `webContents.close({ waitForBeforeUnload: false })`，网页不能用 `beforeunload` 阻止 native lease 回收。

`occurrenceId` 不是 security lease。lease 也不是未来 Agent capability；Agent Browser Target Broker 仍属于后续独立合同。

P3.3 已允许受控 lease 进入主窗口 `contentView`，但只有 renderer coordinator 的三轴 Workbench visibility + viewport + occlusion 条件满足时才 present；其它时间保持 hidden/retained。P3.4 已接入用户可见 Browser Provider / Chrome，并通过应用级遮挡观察器消费共享浮层合同。

---

## 18. 触界的重新定位

今天触界链路大致是：

```text
Mira
 ↓
WebBridge
 ↓
Native Messaging
 ↓
Chrome Extension
 ↓
External Chrome
```

未来可以变成：

```text
              Chujie Capability
                    │
        ┌───────────┴───────────┐
        ↓                       ↓
   Mira Browser             External Chrome
WebContentsView          Extension + Native
```

因此：

> **触界不是 Chrome Extension。**

Chrome Extension 只是触界当前的一种 carrier。

触界真正应该代表：

> **Mira 对网页世界的观察、引用、选择和操作能力。**

---

## 19. Browser 不应默认进入 Model Context

用户浏览页面不会自动把页面内容送进模型。

Mira Browser 应满足：

```text
User browsing
≠
Model sees page
```

浏览器首先是用户 Surface，模型访问必须通过明确 capability。

---

## 20. Browser Target Broker

未来 Agent 不应获得所有 `webContents`。

应该增加独立：

```text
Browser Target Broker
```

Agent 获得一个受控 Handle：

```ts
interface BrowserTargetHandle {
  targetId: string
  capability: "observe" | "interact"
  lifetime: string
}
```

这使 Mira 可以区分 Human、Observe、Agent Control。

---

## 21. Human / Agent 控制模型

默认是 Human。

用户说“看看这个页面”时进入 Observe；Agent 可以读取授权范围内的页面信息，但不能操作。

用户明确要求“你来操作”才进入 Agent Control。

并且用户的人类输入拥有更高优先级。

这是长期交互原则，不要求在 Browser POC 第一阶段实现。

---

## 22. POC 真正需要验证什么

POC 不以“浏览器看起来像 Chrome”为成功标准。

第一阶段必须证明基础架构成立。

### POC-A：Window Shell

验证 macOS hidden titlebar、native traffic lights、Windows Window Controls Overlay、drag region、double-click title region semantics、maximize / restore、fullscreen、resize、Snap / platform-native behaviors。

### POC-B：Workbench Registry

至少注册两个不同 Provider：Demo Surface 与 Browser Surface。

验证：

- Workbench 不依赖 Provider 实现；
- Provider 可以 register / unregister；
- Provider 离开后 Workbench 不残留特殊分支；
- Surface identity、open、close、focus 由 Workbench Runtime 管理。

### POC-C：Single / Split-right

Provider 不自己管理布局。

能够实现 Chat 与 `Chat | Browser`，且未来 `Chat | Files` 不需要修改布局核心。

### POC-D：Browser Host Harness

第一版甚至只需要 Back、Forward、Reload、URL、Go，以及一个真正的 `WebContentsView`。

需要证明：

1. 页面正常加载；
2. URL / title / history 正确反馈；
3. Window resize 正确同步 bounds；
4. Sidebar / Split resize 正确同步 bounds；
5. hide/show 不 reload 页面；
6. Tab lifetime 与 React mount 解耦；
7. Browser crash 有明确状态与恢复路径；
8. 默认权限 fail closed；
9. popup 策略可控；
10. React overlay 与 Native Surface 不发生穿透错误。

### POC-E：Browser Profile

验证：

```text
Profile lifetime
≠
Tab lifetime
```

关闭 Tab 再开时，登录状态应按 Profile policy 决定是否保留。

应用重启后的行为必须由明确的 Profile policy 决定，而不是偶然由 Electron partition 名字决定。

---

## 23. 第一阶段明确不做

POC 不要求：

- Agent 自动控制 Browser；
- Playwright 与 Browser Host 合并；
- 完整触界迁移；
- 多 Profile 产品 UI；
- 任意方向无限 Split；
- Floating Pane；
- Layout Undo / Redo；
- 第三方插件市场；
- 完整 Resource Resolver；
- Extension takeover；
- 浏览器同步；
- Password Manager；
- 完整 Download Manager；
- 浏览器 Extension API。

这些属于后续阶段。

POC 的目的只是证明：

> **Workbench 的扩展模型和 Browser Host 的 native surface 模型成立。**

---

## 24. 推荐实施顺序

```text
01 Window Shell
        ↓
02 App Shell polish
        ↓
03 Workbench Runtime skeleton
        ↓
04 Surface Registry
        ↓
05 Single / Split-right
        ↓
06 Native Surface Coordinator
        ↓
07 Browser Host Harness
        ↓
08 Browser Chrome
        ↓
09 Browser Profile
        ↓
10 P5.1 Observe（真实内置 Browser → Agent）
        ↓
11 P5.2 Interact
        ↓
12 P5.3 Handoff
```

前九步均可在不改 Agent runtime 的情况下独立建设和验收。第 10–12 步为 2026-12-05 修订后的建议纵切，具体合同以 chujie-browser-p5-direction.md 和后续 Issue 为准。

---

## 25. 与 DSH 的关系

本方案不复制 DSH。

### 应吸收

- Provider registration；
- Surface 与 layout 解耦；
- Resource claim 思想；
- builtin / extension / fallback 思想；
- Guide contribution；
- Lifecycle ownership；
- Retention ≠ Recovery；
- Main-owned Browser security；
- capability / target scoped automation；
- Browser 默认不进入模型。

### 不直接复制

- `<webview>` carrier；
- 第一版就复制完整 DockKit；
- recursive split tree；
- float system；
- layout replay / undo；
- 完整 DSH Session / Cordis plugin model。

Mira 需要的是同样的扩展原则，不是同样的实现。

---

## 26. 与 ChatGPT Desktop 的关系

ChatGPT Desktop 给出的主要参考是终态体验与 Electron native surface 实践：

```text
custom App Chrome
+
native Window Controls
+
Browser Chrome
+
WebContentsView
+
Agent-aware Browser Host
```

Mira 不应直接复制其产品结构。

尤其 Mira 已经拥有 AppNavigationRail、Context Sidebar、Chujie、computer-use、MCP / application ecosystem，因此最终结构应属于 Mira 自己。

---

## 27. 当前总体判断

这轮调查后的核心判断是：

> **Browser Chrome 不是一个孤立功能。**

它暴露了 Mira Desktop 当前缺少的一个更基础概念：

> **可扩展 Workbench Surface Runtime。**

正确架构不是：

```text
Mira
├── Chat
├── Browser
├── Files
├── Git
└── ...
```

而是：

```text
Mira Workbench
        │
        ├── Surface Registry
        │       ├── Chat
        │       ├── Browser
        │       ├── Files
        │       ├── Git
        │       └── Future Providers
        │
        ├── Placement
        ├── Lifecycle
        ├── Commands
        ├── Extension Seats
        └── Native Surface Coordinator
```

Browser 是第一块足够复杂、足以逼出这套基础设施的 Surface。

---

## 28. POC 成功标准

POC 成功并不意味着 Browser 产品已经完成。

POC 成功意味着以下判断得到真实运行证据支持：

1. Mira 可以在不破坏现有 `AppNavigationRail` 与 Chat 生命周期的情况下完成自定义 Window Chrome；
2. Workbench 可以通过 Registry 接入不同 Surface，而不是在 Shell 中不断增加 `if/else`；
3. `Single / Split-right` 可以承载不同 Provider；
4. `WebContentsView` 可以稳定成为 Browser Surface 的 native carrier；
5. Browser page lifetime 可以独立于 React 生命周期；
6. Browser Profile 与 Tab 生命周期可以分离；
7. Native Surface 与 React Overlay 能可靠协调；
8. Main Process 可以成为 Browser security policy 的唯一事实源；
9. Browser 未来可以接入触界和 Agent，而不需要推翻当前 Browser Host；
10. 新 Provider 的加入原则上不需要修改 Workbench 核心。

如果这十项成立，Mira 就获得了继续向大型 Workbench 演化的地基。

---

## 29. 一句话设计原则

> **Mira Desktop 是窗口壳，Workbench 是可扩展工作环境，Surface 是能力提供者，Browser 是 Main-owned Native Surface，触界是网页感知能力，Agent 只能通过受控 Capability Broker 获取某个 Surface 的观察或操作权。**

POC 的目标不是一次把这座楼盖完。

它要先证明：

> **这块地基能让楼一直往上长。**

---

## 30. 实施计划

本 POC 不采用一条长期存在的巨型 Workbench 分支，而拆为六个可以独立实现、验证、回滚的工程包。

| 工程包 | 目标 | 刻意不做 | 主要验收 |
| --- | --- | --- | --- |
| P0 Window Shell | 建立自定义 Electron Window Chrome | Browser、Workbench Registry | macOS / Windows 原生窗口行为完整 |
| P1 App Shell | 精修 Rail、Context Sidebar、Workspace Chrome | 不改 UChat 状态与线程业务 | Desktop 壳层完成、现有功能零回归 |
| P2 Workbench Runtime | Surface Registry、Single / Split-right、Surface lifecycle | 不做 Native Browser、不做 Float / Dock | 新 Surface 可注册、打开、关闭、注销 |
| P3 Native Surface + Browser Host | WebContentsView、Profile、Security、Bounds、Lifecycle | 不做完整 Browser Chrome、不接 Agent | 真网页稳定运行，安全与生命周期成立 |
| P4 Browser Chrome | Tabs、地址栏、导航、状态、恢复 | 不接触界、不接 computer-use | Browser 成为可实际使用的人类 Surface |
| P5 触界浏览器（2026-12-05 修订） | P5.1 Observe → P5.2 Interact → P5.3 Handoff | 不先建通用 Broker，不迁移 Chrome Extension | 同一真实 Tab 的 Agent 观察、操作与人机接管逐片验证 |

### P0：Window Shell

第一刀只改桌面窗口壳。当前 BrowserWindow 仍使用普通系统窗口配置，目标为：

```text
macOS
→ titleBarStyle: hiddenInset
→ trafficLightPosition

Windows
→ titleBarStyle: hidden
→ titleBarOverlay
```

Renderer 只增加窗口 Chrome 所需的 drag / no-drag 区域，不自行重画系统窗口按钮，也不先增加 minimize / maximize / close 的自定义 IPC。

Window Shell 必须是应用级能力，不能只挂在已登录的 ChatApplicationStateBoundary 内，否则登录页、OAuth 错误页或其他未认证路由会形成不一致窗口结构。

验收重点是平台语义：traffic lights、drag、标题区双击、maximize / restore、fullscreen、resize、Windows Snap，以及未登录页面的窗口操作。

### P1：App Shell

保留现有三层结构：

```text
AppNavigationRail
      ↓
Context Sidebar
      ↓
Workspace
```

AppNavigationRail 不退役，也不改变其一级产品导航职责。

P1 只让 Rail、Context Sidebar 与 Workspace 从视觉和布局上真正组成 App Chrome。UChatThreadListSidebar 中 Workspace、搜索、线程、新建与删除等业务逻辑保留，仅调整 presentation 与 Shell integration。

必须保护当前 UChat 生命周期：

```text
ChatApplicationStateBoundary
  └─ AppChatRuntimeProvider
       └─ routes / Workspace
```

ChatWorkspace / SettingsWorkspace 当前的长生命周期边界不得因为视觉重构而被重新绑定到路由 mount / unmount。P1 是壳层重构，不是聊天 Runtime 重写。

### P2：Workbench Runtime

Workbench 第一版不强行把现有 Chat 改造成 Provider，先采用：

```text
Workbench
├─ Primary Surface
│    └─ Existing UChat
│
└─ Auxiliary Surface Group
     ├─ SurfaceInstance[]
     └─ activeSurfaceId
          ↓
     Auxiliary Surface Host
```

普通模式只有 Chat；Group 有 active instance 时变成 Chat | Surface。

第一版 Registry 保留最小 Definition contract：id、kind、title、keepAlive、nativeSurface、create(context)。打开 Definition 会创建独立 SurfaceInstance；调用方可提供稳定 instanceId 表达 Tab identity，而 Runtime 为每次真实打开分配独立 occurrenceId 表达 lifetime identity。P2.3 起资源身份由独立 `resourceAddress` 表达，同一 resource 可以对应多个 Tab；是否复用已有 Tab 由 Provider / navigation policy 决定，不由 Runtime 依据 resourceAddress 全局去重。

P2 的施工顺序调整为：

```text
Surface contract
→ Instance / Group state model
→ Registry + lifecycle
→ multiple-instance behavior
→ Single / Split-right Host
→ Demo providers verification
```

至少用两个不依赖 Browser 的 Demo Provider 证明：

```text
register A + B
→ open A
→ open B
→ switch active
→ close active
→ fallback to remaining instance
→ unregister provider
```

整个过程不要求 WorkspaceShell 知道 Demo 的业务类型。

P2.1 将 tab-capable Runtime 正式暴露成 Chrome 式 Workbench Tab Strip：固定的「开始」Tab 不可关闭，普通 SurfaceInstance 各占一个 Tab，`+` 回到「开始」，关闭 active Tab 优先切到右邻、无右邻时回到左邻。P2.1 不做拖拽排序、Tab 持久化、Float、Dock、Recursive split、Layout undo / replay、Resource resolver 或 Extension takeover。

Workbench toggle 作为 app-owned HeaderCorner 控件进入 Chat 自己的 Header，并由整块 `no-drag` corner seat 从窗口拖拽几何中扣除；不使用 fixed overlay 去覆盖 macOS traffic-light / Windows caption 热区。收起态入口位于 Chat Header；展开后，收起控件进入 Workbench Tab Strip 右侧。toggle 只渐变显示 / 隐藏 auxiliary Group，不等价于 close Surface。隐藏期间 Tabs、active identity 与 SurfaceInstance 保留。

### P3：Native Surface + Browser Host

Browser Runtime 必须由 Electron Main Process 持有：

```text
Electron Main
│
└─ BrowserHost
    ├─ BrowserProfile
    ├─ BrowserTab
    │   └─ WebContentsView
    └─ BrowserSecurityPolicy
```

Renderer 不获得 Electron webContents，只通过 preload 暴露的窄 Browser contract 操作 open / close / activate / navigate / back / forward / reload / setViewport，并订阅 tabId、url、title、loading、canGoBack、canGoForward、crashed 等状态。

新的 Browser API 不继续扩大泛化 electronAPI.invoke() 使用面；应暴露独立、限定范围的 preload wrapper，例如 window.desktopBrowser。

#### Native Surface Coordinator

WebContentsView 不属于 React DOM，因此必须同时建立 NativeSurfaceCoordinator。React 只保留 BrowserViewport anchor，报告 x / y / width / height / visible；Main Process 负责 setBounds、visibility、focus、occlusion、window resize、surface activation。

Sidebar resize、Split resize 与窗口 resize 都通过同一 geometry contract。

Modal、Command Palette、Fullscreen Overlay、Critical Dialog 等 React 浮层覆盖 Browser 时，由 NativeSurfaceCoordinator 统一隐藏或遮蔽 native surface，并在浮层退出后恢复。

#### Browser Profile

P3 同时建立 BrowserProfile 抽象，即使第一版只有 default，也必须保持：

```text
BrowserProfile
     ↓
Electron Session / Partition
     ↓
BrowserTab
```

即 Tab lifetime ≠ Storage lifetime。关闭 Tab 不等于清理 Cookie / 登录状态。

#### P3 安全基线

Browser WebContentsView 默认 sandbox=true、contextIsolation=true、nodeIntegration=false、webSecurity=true，并默认拒绝或受控 Node、Mira preload、Mira internal protocol、file:、camera、microphone、display capture、device access、HTTP auth、uncontrolled popup、automatic download 与 unknown schemes。

### P4：Browser Chrome

只有 P3 的 Browser Host Harness 稳定后才进入 Browser Chrome 产品化。P3 阶段允许只使用朴素的 Back / Forward / Reload / URL / Go 调试 UI。

P4 再实现 Browser Address Bar、Back / Forward、Reload / Stop、页面标题、Loading、Open in system browser、Profile 状态、恢复与错误呈现。Browser 不再维护第二套 Tab strip；每个 Browser 页面实例直接占用一个 Workbench Tab。

Browser Chrome 属于 React；真实网页始终由 WebContentsView 承载。

此时 Browser 通过统一注册进入 Workbench：

```text
Workbench.openSurface("browser")
```

而不是在 Chat 页面内增加 showBrowser 特判。

**P3.4 实现落点（2026-12-04）**：`BrowserWorkbenchRegistration` 在应用级 Provider 内注册 Browser Definition；Home 每次打开生成独立 Tab，不建立第二套 Browser Tab strip。Browser Chrome 消费同一 occurrence 的 Controller；工具栏采用紧凑导航组、弹性居中地址栏（非编辑态显示 host，编辑态完整 URL）、扩展入口与更多菜单。扩展入口明确未开放扩展运行时；系统浏览器打开与临时 Profile 状态收纳于更多菜单；P5 Agent 入口暂不显示。URL checkpoint 与页面标题通过 owner-scoped metadata 更新 Workbench read model，包括非当前 Thread；后台、收起或被遮挡页面的 popup 不抢占当前焦点。Browser Preview 使用不可用提示，不申请 native lease。P3.4 当时的 default profile 为本次应用运行内共享的临时 profile；P4.1 已改为本地账号实例隔离的持久存储，见 architecture README 和 IPC 当前合同。Native overlay observer 识别标准 Modal、Drawer、Radix menu/listbox 和显式 occluder 标记。真实 Electron 纵切可执行 `pnpm smoke:electron:chat:mac --browser-workbench`，验证 DOM/native bounds、表单与 JS heap 保留、实际 Modal 遮挡、popup 新 Tab 和 terminal close。


**P4.1 实现落点**：Profile lifetime 独立于 Tab 与进程。复用本地密码登录签发流程，为新登录增加账号实例 claim；Main 通过 Backend 验证该 claim 与当前活跃账号记录，按持久 UUID 创建独立 partition。退出登录关闭活页面但保留网站数据；清除网站数据须经 native confirmation。P4.2 恢复 Tab 记录与 live page，P4.3 产品验收；P5 不在本包。

**P4.2 实现落点**：采用 DSH 的 per-session layout checkpoint + Provider recovery；不另建 Browser tab store，不迁移聊天数据库。设备侧 localStorage 按本地账号实例与正式线程隔离；旧版本、无效记录隔离，Provider checkpoint 可版本化并在 Provider 暂不可用时保留。Native 恢复必须用户主动，Browser 只保存 URL/title，不恢复历史、JS heap 或未提交表单。重启与关闭语义使用 `pnpm smoke:electron:chat:mac --workbench-recovery` 验证。见 architecture README 的当前合同。开发态 sessionData 从 PID 临时目录改为同一 userData 锁保护下的稳定目录，保持临时 cache 分离。

**P4.3 实现落点**：补齐用户可主动触发的导航/原生 carrier 错误恢复，区分失败目标与成功 checkpoint，保持原 Workbench Tab 归属；修复原生销毁后的 terminal 状态与 late event 清理。使用同一套 Electron Chat smoke harness 在 macOS/Windows 验证 Browser Profile、Workbench 恢复、导航故障、renderer crash、carrier destroy、overlay、popup 和 terminal close。命令：`pnpm smoke:electron:chat:mac --browser-workbench --workbench-recovery` 或 `pnpm smoke:electron:chat:win --browser-workbench --workbench-recovery`；harness 使用隔离 userData、数据库与动态端口，平台证据以实际运行结果为准。没有建设 Browser Extension API、全局快捷键抢占、后台自动回收或 Agent capability。

### P5：触界浏览器（2026-12-05 修订）

原始「外部 Chrome + 内置 Browser 双载体优先 / 大型 Browser Target Broker」方案保留于本 POC 历史章节，不再作为默认施工顺序。当前产品定位是 Mira 主要使用、人类可介入的原生触界浏览器，具体已确认方向和开放问题以 chujie-browser-p5-direction.md 为准。

推荐 P5.1 Observe（最小真实网页 POC）→ P5.2 Interact（真实低风险任务）→ P5.3 Handoff（AI/Human 双态接管）；逐片验证、按运行证据修正。不直接移植 Chrome 扩展、不先造通用 Browser Automation Platform；不将浏览器工具等同于写代码和自动化 UI 测试。保留现有安全、授权与高风险审批合同。

---

## 31. 分支与集成策略

正式实施不得继续在历史工作分支上累积 Workbench 改动。推荐：

```text
fetch current dev
      ↓
P0 feat branch
      ↓
验证 / PR / merge dev
      ↓
从最新 dev 创建 P1 feat branch
      ↓
……
```

六个工程包均从当时最新 dev 创建独立 feature branch。避免建立长期存在的 feat/workbench-browser-everything。

每个包都应 concern 单一、diff 可独立 review、verification 与改动面匹配、可独立 revert。

POC 文档应在第一张正式工程包中带回当前 dev，后续卡片只引用它，不各自复制架构说明。

---

## 32. 验收门槛

### P0

必须有真实 Electron 平台运行证据：Window controls、Drag、Double-click、Maximize / Restore、Fullscreen、Resize、未登录与已登录路由。

### P1

必须证明 AppNavigationRail 功能无回归、Context Sidebar 原有 Thread / Workspace 能力无回归、Chat runtime 在路由切换中保持既有生命周期，且 UI 继续遵循 shared semantic tokens。

### P2

必须证明至少两个不同 Surface 可以通过 Registry 进入同一 Auxiliary Surface Host，且 Shell 不依赖具体 kind。

### P3

必须用真实 Electron WebContentsView 验证页面导航、URL / title / history、resize / bounds、hide / show 不 reload、crash / recovery、popup policy、permission fail-closed、Profile storage lifetime，以及 React overlay 与 native surface 协调。单元测试不能替代这些 native runtime 证据。

### P4

必须证明 Browser 是人类可正常使用的 Workbench Surface，而不是只在 demo 页面中可操作。

### P5

Observe 与 Interact 分开验收。不允许用“已经能通过 CDP 操作页面”替代产品层 capability / authorization 验收。

---

## 33. 关键实施原则

> **先改壳，不碰 Chat；再建 Workbench，不碰 Browser；再建 Browser Host，不碰 Agent；Browser 成为成熟的人类 Surface 后，触界和 Agent 才通过 Broker 接进来。**

这样每一层都可以从真实运行证据判断是否成立，也避免 Workbench、Browser、Agent 三个高复杂度主题在第一期同时耦合。

---

## 34. 调查参考

### DeepSeek Harness

- https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/sidebar-right.md
- https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-sidebar-right/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-dockkit/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-sidebar-browser/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/notes/implemented/feature/2026-09-20-desktop-browser-webview.md
- https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/notes/implemented/architecture/2026-09-20-sidebar-retained-tab-layout.md
- https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/src/browser-guests.ts

### Electron

- https://www.electronjs.org/docs/latest/tutorial/custom-title-bar
- https://www.electronjs.org/docs/latest/tutorial/web-embeds
- https://www.electronjs.org/docs/latest/api/web-contents-view
- https://www.electronjs.org/docs/latest/api/webview-tag

### ChatGPT Desktop

本轮通过本机安装的 `/Applications/ChatGPT.app` bundle 进行静态与运行时检查；相关观察只作为本 POC 的实现参考，不作为 Mira 当前实现事实。
