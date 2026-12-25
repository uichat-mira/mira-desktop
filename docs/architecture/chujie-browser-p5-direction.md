---
status: planned
owner: desktop / runtime
last_verified: 2026-12-05
layer: raw-source
module: Desktop
feature: ChujieBrowser
doc_type: design
canonical: false
related:
  - README.md
  - mira-desktop-workbench-browser-poc.md
  - ipc-and-preload.md
  - ../CURRENT_PRODUCT_TRUTH.md
  - ../TOOL_CURRENT_TRUTH.md
---

# 触界浏览器 · P5 产品方向与接力（2026-12-05）

> **这是已讨论的产品方向与建议施工路径，不是已实现功能或正式 Issue 合同。**
> 实现真相见架构总览、IPC 合同和当前 dev 代码。2026-12-01 POC 的原始 Chrome 双载体 / Browser Broker 优先路线已被本轮方向讨论修订，不能直接照旧施工。

## 1. 已确定的产品方向

**触界浏览器（Chujie Browser）主要是 Mira 工作的网页环境；Agent-first，Human-accessible。**

- Mira 负责接任务、自己打开网页、查阅与操作，用户很少将触界当日常主浏览器；不追求成为完整 Chrome、Edge 或通用扩展生态。
- 它是 Mira 的第一方网页工作现场，而不是浏览器里再创造一个独立的 Agent。真实网页、登录态与人机接管比开发调试工具栏更重要。
- TRAE 的工具栏/交互作为参考，不照抄开发功能。触界不承担写代码、跑自动化 UI 测试的主要责任，这些由 Mira 其他工程工具负责。
- 不优先直接把现有 Chrome Extension 装入 Electron。现有外部 Chrome 触界是否长期保留或退役，尚未决定。
- 衡量价值的是**真实网页任务完成率、失败恢复和人类介入成本**，不是浏览器功能齐备程度或浏览时长。

## 2. 人机协作的产品原则

- **AI 接管 / 人类接管**：参照知薇式接管体验。AI 接管时自行操作；人类接管某页面后，AI 停止对该页面的新操作，明确交还后继续。
- **控制归 Tab，进度归任务**：接管一个 Tab 不必停止其他 Tab 的工作；Tab 的关闭和切换不等于任务生命周期结束。P5.3 已实现这一控制边界。
- **简单自由**：不增加「跟随 AI」「后台陪同」「前台/后台授权」等额外用户模式；用户查看 Tab 不构成接管。已交给 Mira 的页面可以直接在眼前发生变化。
- **自主工作但不无限授权**：2026-12-05 维护者在 #553 确认临时放行 browser_action 域的工具级审批（含 Managed / Attached），P5.4 将该临时决策收敛为按账号持久化的浏览器三档策略，默认自主执行。该决策不授予其他工具域、账号、Thread、工作区或站点权限，也不等于任务之外的付款、删除、发送、上传授权。
- **上下文与读取分开**：可让 Mira 发现工作区中的页面目标，但不把所有用户页面内容默认注入模型上下文。任务授权的细则要用真实 P5.1 验证，避免提前制造复杂逐 Tab 权限矩阵。
- **无需强制抢焦点**：Mira 应可以在用户不观看时继续网页工作；P5.2 已验证隐藏 WebContentsView 的原生交互及真实模型自主任务；以用户显示/收起同一工作页、任务连续为验收目标，不以所有 Chromium 渲染状态的完美为目标。

## 3. 已有实现基础（2026-12-05 对 dev 代码与文档核对）

| 能力 | 当前状态 | 重要界限 |
| --- | --- | --- |
| 原生网页 | Main-owned sandboxed Electron WebContentsView、受限 preload、opaque security lease、Workbench Browser Provider/Chrome（P3） | 不代表 Agent 已可读取或控制这个 WebContentsView |
| 站点身份 | P4.1 按本地账号实例 UUID 隔离的持久 Session/Partition，保留持久 Cookie 和站点存储 | 不承诺 session cookie、服务端登录有效期或跨设备同步 |
| Tab 恢复 | P4.2 保留正式 Thread 的标题/URL、Tab/布局 checkpoint；P4.3 导航失败和 Native Carrier 恢复 | 不恢复 DOM、JS heap、未提交表单或 Agent 任务状态 |
| 旧触界 | Chrome Extension + Native Messaging 外部 Chrome 路径仍存在 | 并未安装到内置 Browser |
| Computer Use | Managed/Attached Browser 工具已存在 | 不是内置触界 Target 已完成 Agent 集成的证据 |

当前锚点：electron/browser-host.cjs、electron/preload.cjs、desktop/src/features/browser/、desktop/src/shared/platform/desktopBrowser.ts、server/src/tools/native/browser-attached.tool.ts、mira-clipper-ext/、docs/architecture/ipc-and-preload.md。

**持久化分层：站点身份由 Browser Profile 保留；Tab 的 UI checkpoint 由 Workbench 保留；任务的执行进度由 Agent 保留。** 不先为 P5 另建通用 Browser Automation Platform 或任务数据库。

## 4. P5 纵切路线（2026-12-05 更新）

### P5.1 Observe —— Mira 真正看见网页

让 Mira 在真实 WebContentsView 上发现目标并获取 URL、title、selection、结构化快照、截图、元素引用。P5.1 本身兼做最小技术 POC，不另开漫长的概念验证阶段。

**验收**：无需复制 URL 或安装额外 Chrome 插件，Mira 能解释一个真实任务页面；元素引用在导航或关闭后会失效，网页内容不能冒充工具指令。

### P5.2 Interact —— Mira 真正使用网页

基于同一稳定 Target 做 navigate、click、fill、scroll、Tab 协作，利用已持久化的站点身份完成一个低风险真实任务；在现有执行、授权和可观测边界内实现，而非新建第二套 Agent Runtime。

**验收**：自主完成真实多步骤网站任务，并正确处理导航、元素失效、失败恢复。能用既有 API/MCP 更可靠完成的任务不应强制走浏览器，但自动选择的具体产品策略尚未冻结。

**2026-12-05 维护者明确的交付边界**：DOM 优先，视觉按需；从未呈现的 View 缺少可捕获的 display surface 等 Electron 上游缺陷，记录限制，不强制补偿、不另引入浏览器内核。无法截图必须如实报告，不能伪造观察结果。用户能显示、收起同一工作页且 Agent 任务连续才是产品验收目标。

P5.2 当前施工合同：[#553](https://github.com/uichat-mira/mira-desktop/issues/553)。临时审批决策见上文；产品验收以该 Issue 和真实运行证据为准。

### P5.3 Handoff —— AI / Human 接管

按 Tab 独立管理控制权，允许人工登录/验证、交还后 Agent 在同一站点身份继续工作。避免在途旧操作误写已交由人类控制的新页面。状态展示保持简洁，不引入额外观看模式。

**实现合同**：Main 逐 live lease 持有控制权；人类打开或恢复的 Tab 初始归 Human，Agent 新建后台 Tab 归 AI。查看、隐藏与切换不改变控制权。地址栏单一按钮完成双向交接；交接等待不是新用户模式。Human 期间屏蔽 Agent 读写和页面正文披露；交还后重新观察，同 Thread 用户回复触发继续原任务，不重放旧动作。详见 IPC 合同。

**验收**：#556 使用真实 macOS Electron、聊天界面、Agent 执行链和隔离 HTTP 登录服务，真实 DeepSeek V4.1 Flash 请求人工介入、人工原生输入登录、交还、同 Thread 继续并取得随机回执，未重建 View。此证据不代表所有第三方站点兼容或 Windows 实机覆盖。

### P5.4 Browser Settings —— 独立浏览器配置页

2026-12-05 维护者确认独立浏览器配置页与地址栏齿轮入口。当前实现：设置 → 浏览器与齿轮共用 /settings/browser；本地账号独立的系统/直连/HTTP/SOCKS5 代理，修改时拒绝存在 live Tab 的情况；清 HTTP 缓存保留登录态，清全部网站数据须原生确认并关闭当前账号 Browser Tab。浏览器策略按账号保存：自主执行（默认）、操作前确认、仅观察，覆盖明确列举的内置、Managed、Attached 浏览器工具；企业微信机器人保持旧行为。主 Agent 的批准与拒绝必须绑定当前浏览器 approval ID，恢复时以当前本地登录重新取得临时 native authority，不持久化 token；已有身份、Thread、Tab、ref 与接管边界不变。仅观察拒绝交互，即使存在旧批准。旧子 Agent Harness 适配器的同参批准重用风险经维护者决定留给新 Agent 架构统一处理，本轮不修改旧子 Agent。标签恢复配置、站点逐项管理、代理认证均未实现。

每一片都应从当时最新 dev 创建独立 feature branch、提交 PR 和定向测试，优先证明真实 Electron 运行时能力，再根据事实调整下一片。P5.3 工程合同见 #556；P5.4 配置页、代理、数据管理与浏览器策略已实现。

## 5. 接力需要调查的问题

1. 如何通过 Main-owned 限定执行通道读写真实页面；旧触界提取器、browser-attached 工具可复用什么，不直接向 Agent 暴露 Electron webContents、Cookie 或全局调试对象。
2. iframe、跨域、Shadow DOM、动态页面、元素引用、页面截图、目标导航与授权失效如何处理；真实网站验证，而不是只测 mock。
3. 在隐藏的 WebContentsView 上继续导航/操作是否可靠；资源、节流、崩溃、后台 Tab 及 native presentation 边界。
4. AI/Human 接管先关闭新动作入口、等待已派发原生动作结束并校验目标身份；不把取消等待当作撤销副作用。
5. 原 Chrome 触界是否保留、Browser 与 API/MCP 的选择策略、读取上下文的披露与外部副作用边界，均需后续证据与产品裁决。

## 6. 截止本轮的状态

- 已讨论确认：名称、AI-first 定位、网站登录态长期保存、人机双态接管与低心智、按 Tab 控制、避免把浏览器变为 IDE 或通用 UI 测试平台。
- P5.1 (#548/#549)、P5.2 (#553/#555) 已合并 dev；P5.3 实现与验收见 #556，P5.4 配置页、代理、数据管理与浏览器策略已实现。
- 下个线程：先读 Organization main AGENTS、Desktop dev AGENTS、架构总览与本页，再研究实际 Browser Host / Workbench / 旧触界代码，沿当前 Issue 合同核对 P5.3 证据，核对 P5.4 的交付证据及遗留限制。**不要重开已确认的产品定位，也不要把 P4 当成 P5 已完成。**

## 7. 2026-12-11 原生 DevTools 重构（维护者真人督工分支）

状态：维护者已授权先记录调查、退役旧实现，再按验证结果重建；非 dev/test/prod 验收。基线 dev `e958c5da`（#634）；现场分支 `feat/chujie-native-devtools`。本节为本轮设计、调查与实施计划的唯一入口；IPC 现行合同随实际实现更新，不复制另建方案。历史 P5.1–P5.4 仍作为产品及权限边界的依据，不作为旧技术实现必须保留的依据。

### 已裁决的技术方向

- Pi 负责运行，Mira 负责治理，UChat 负责表达。触界唯一网页载体仍是原有 Main-owned sandboxed WebContentsView，保留账号 Session、Thread/occurrence/lease、前台标签自动恢复及人机接管。
- 学习 Codex：原生 CDP 优先，按需复用固定版本的 Apache-2.0 Playwright 开源组件。不复制 Codex 私有源码、不新增 Chromium、Puppeteer、完整 DevTools MCP、公共调试端口、通用 Broker、独立执行循环或长期双实现。
- 先物理删除旧自研 DOM 遍历、角色推断、页面内引用 Map、合成 click/value/input/change 与相应旧实现约束。仅在督工分支允许暂缺 snapshot/click/fill/scroll；对模型撤下未实现能力、旧调用真实拒绝；人工浏览、Tab/身份隔离、现有安全保护继续保留。不得以该中间状态合并或宣称验收。
- 普通导航与读取的事实、真实未确认副作用和权限撤销须区分。通用 Durable approval/resume 与其他工具不在首轮清退范围内；先验证触界自身的导航和错误合同，再单独审议通用治理变更。

### 调查证据（Mac arm64，Electron 45.1.0 / Chromium 156.0.8078.49）

实际测试基线为此前验收 HEAD `09efc73d`；证据位于本机忽略目录 `.test-artifact/chujie-audit/`，隔离 profile、HTTP fixture，不含真实用户 DB 或账号数据。合并后需在当前候选复测，不把旧证据当新版本验收。

| 证据 | 实际结论 |
| --- | --- |
| native-fast.log / cdp-native.log | 旧导航 5s uncertain；早期 DOM/AX 可读而完整加载更晚；原生 Page 生命周期允许独立判断。旧实现遗漏 iframe/Shadow DOM；合成 click 可绕过覆盖物，isTrusted=false。 |
| cdp-guard-visible.log | 原生 AX、DOMSnapshot、DOM hit test、可信文本输入通过；从未呈现的 View 原生截图 1024×768、19094 bytes，非空白；原保护拦截原生鼠标。 |
| pptr-transport.log / pptr-throttling.log | Puppeteer Core 26.1.0 ExtensionTransport 通过限定单 Tab CDP 接通，含跨站 OOPIF AX；隐藏 Locator click/fill 超时，空 loaderId 与跨 frame 重复 backendNodeId 不可忽略。隔离依赖 25 包、32MB；不引入生产依赖。 |
| native-render-matrix.log / native-focus-isolated.log | 独立窗口复测，默认后台节流保持开启；Emulation.setFocusEmulationEnabled 后 350ms 内 rAF 36 次，View/窗口仍隐藏、窗口未取得系统焦点，Human 态可信 click/input 均通过；AI 态 rAF 与 input 通过、click 被既有 before-mouse-event 拦截。默认隐藏、关节流、screencast 均未证明出帧。不得直接移除人机接管保护。 |

Codex Desktop 已安装版本 26.1204.51411，@oai/browser-desktop 0.1.1；其实际分发模块存在 AX、DOMSnapshot、DOM.resolveNode、Page.createIsolatedWorld、Input、Page.captureScreenshot、Target.setAutoAttach 与 Emulation.setFocusEmulationEnabled 调用，以及 Playwright 风格注入脚本和 Accessibility WASM。只能证明这些机制存在，不能声称已知其完整私有实现或输入隔离机制。Mira 已有 playwright-core 1.61.1 (Desktop) / 1.64.1 (Server)，内部注入组件并非稳定独立 npm API；优先验证公开 API / 原生 CDP，若须复用源码，固定上游版本、记录 license/来源与维护面，验证实际打包增量。

公开参考：[Electron Debugger](https://www.electronjs.org/docs/latest/api/debugger/)、[CDP](https://chromedevtools.github.io/devtools-protocol/)、[Playwright](https://github.com/microsoft/playwright)、[Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp)。Google MCP 通过 Puppeteer Accessibility/Locator、TextSnapshot 与 WaitForHelper 提供高级能力；不适合直接代替触界现有资源与治理体系。DSH 的内置 WebView 与 Browser Use provider 不能混为一体。

### 施工顺序与验证门槛

1. 清退：删除现有 DOM 框架和合成操作，不迁移旧实现、不新增替代架构；保留窄 IPC/授权、人工浏览及 Tab 管理；不再披露未实现的模式。保留真实网页任务验收要求，记录暂缺功能。此阶段只允许定向验证，不要求完整旧交互 smoke 变绿。
2. 原生观察与导航：验证 CDP 单 Tab attach/detach 所有权、页面生命周期、早期 DOM ready、AX/DOMSnapshot、语义快照与原生截图；避免敏感表单值，采用 frame/session + document generation 的真实元素身份；测试 Shadow DOM、OOPIF、跨导航/交接旧 ref 失效。原始错误可达模型，普通加载未结束不等于未知副作用。
3. 原生交互：先做 AI/Human 输入隔离的独立实机验证（保留接管边界，不靠临时解除 guard）；按需要启停 focus emulation，验证不抢焦点、关闭/撤销/交接收口与资源影响；优先使用原生 Input/DOM，必要时复用成熟 Playwright actionability/selector 组件，不重写通用 Locator。验证真实点击命中、输入、滚动、遮挡、动态 DOM 与跨 frame，拒绝密码/file 等未授权操作。
4. 收敛实际调用：移除重复等待和无价值的失败分类；核对导航结果、IPC 超时、popup 与现有 Pi 不确定副作用合同。任何通用审批/恢复边界变更需另获明确裁决，不用前置全局锁代替浏览器事实。
5. 真人验收：隔离 macOS Electron + 正常 Pi/Harness + 真实低风险第三方网页（含 Google News）；慢资源、原生截图、登录态、人机交接、后台不抢焦点、隔离拒绝、错误恢复、模型调用成本与旧实现物理退役均有证据。Windows 实机及包装检查仍为缺口；最终 pnpm check 与定向测试、实际 packaged runtime 按风险验证。维护者在同一分支验收，未经授权不合并 dev。

### 首轮清退证据（2026-12-11，真人督工分支）

- 物理删除 `electron/browser-interact.cjs`、旧自研 DOM 语义遍历、页面内元素引用 Map 与合成点击/填写/滚动执行；`browser-observe.cjs` 仅剩窄页面 selection 读取、现有截图及超时 helper。保留旧 wire 参数校验只用于派发前明确拒绝，不保留旧操作实现。
- Harness 暂只披露 tabs/page/screenshot 和 navigate，旧 snapshot/元素操作拒绝且不发送 IPC；原本依赖快照的测试语义移至待恢复能力，权限/撤销/原生派发 drain 单测改用仍有效的页面读取及导航验证同一边界。原真实交互 smoke 不降级、不删除。
- Mac 定向 Native Host / IPC / shell staging 27/27，Server Chujie authority / Pi approval 27/27，Server typecheck 退出 0；日志 `.test-artifact/chujie-audit/retirement-{native,server,typecheck}.log`。
- 实际执行 `pnpm smoke:browser-host:electron --profile-login-only` 失败（`browser-session-login.smoke.cjs:34` 旧 snapshot viewport 不可用，未到登录动作）。日志 `retirement-profile.log`。这证明现有真实任务验收尚未满足，不能据此宣称新版本的登录态已验证。历史 smoke 原样保留；完整 `pnpm check` 和产品验收留待替代能力恢复，禁止合并该中间态。

### C01 原生观察与导航（2026-12-11，督工分支）

- 实施范围：现有 BrowserHost / browser-observe / Harness 披露与定向测试。单次只读事务独占该 WebContents 的 debugger，结束、取消、交接、关闭或崩溃时释放；不抢占已附加的外部 DevTools。以 Target iframe-only autoAttach、Page.getFrameTree、Accessibility.getFullAXTree 获取原生语义，按 frame/session/loader 比较观察前后的身份；OOPIF 切换时只重读一次原生拓扑，仍不稳定则真实失败。主文档可读不意味着子 frame 已就绪，空 frame 明确标记；输出只投影 AX 名称、角色与文字，不输出原始值、DOM 属性、可编辑子树或原生 ID。
- 截图使用 Page.captureScreenshot（原生 surface），保持 JPEG image block 合同；导航继续使用现有受限 loadURL，等 dom-ready 或原生完整加载实际完成，不等所有慢资源，也删除额外 3.5s settling 轮询。原始 native loadURL 仍跟踪以保护交接；新导航尚可能受前次在途 loadURL 限制，后续 C02/C03 再收敛。原生观察错误返回 detail，未知导航副作用与 Pi 原有 uncertain 合同保持。
- 技术取舍：C01 AX 已足够证明读网页，不为实现计划里的 DOMSnapshot 另造结构投影；DOMSnapshot、可操作 ref 生命周期及命中检查在 C02 需要时接入。frame 编号仅为展示，不是操作授权。click/fill/scroll 仍不披露，旧交互 smoke 原样保留，不属于本次可验收范围。未引入新依赖、通用 CDP 服务或开放调试端口。
- Mac Electron 真实 fixture：最终 `pnpm smoke:browser-host:electron --native-observe-only` 退出 0，导航 1601ms、主文档 AX 1739ms、跨站 OOPIF + 同源 iframe + Shadow DOM 2177ms、隐藏截图 2288ms、完整加载 8536ms；截图像素非空，敏感输入/textarea/password/contenteditable/hidden 夹具未进入快照。交接进行中的原生观察不返回，连接释放；外部 debugger 不被抢占。首次实验曾遇 frame ownership 移动及未就绪子 frame，现分别验证拓扑重读和显式空 frame。
- 真实 Google News：使用相同生产 BrowserHost、隔离 profile、未显示窗口，导航 3379ms、AX 3458ms 返回 8210 字符，含新闻标题/来源，未抢焦点。不是实时 Pi 模型任务完成的证据。真实 Electron → preload → Node child IPC → Harness 四模式通过（`--harness-observe-only`）；Native Host/IPC/staging 28/28、Server Chujie/Pi approval 27/27、Server typecheck 退出 0。日志位于 `.test-artifact/chujie-audit/c01-{smoke-final,harness,google-news,native-tests,server,typecheck}.log`。
- 尚未满足：真实模型 Google News 回合（隔离 RESEARCH 环境变量缺失，不读取生产凭据）、原生元素交互、人机输入隔离、跨平台和全量验收。C01 仅提交督工候选；C02/C03 后恢复历史真实登录/交互 smoke 与完整 pnpm check。未经维护者确认不合并 dev。

### C02 原生输入与接管（2026-12-11，督工分支候选）

- C01 原生 AX 观察恢复可操作 opaque ref；每一份 snapshot 在 Main 保存 frameId/loaderId/backendNodeId，模型仅见 snapshotId/ref/role/name/frame 序号。导航、交接、下一快照和动作使旧引用失效；动作前重新核实文档与节点连接状态。Editable 只披露原生 AX 标签来源，不披露 raw value/子树。最多 250 个原生操作引用；文本仍按 C01 有界投影。无页面内 ref Map。
- 原生 CDP `DOM.scrollIntoViewIfNeeded` / `DOM.getContentQuads` / `DOM.getNodeForLocation` 做位置与命中检查；跨站 OOPIF 额外核验所有父 target 中 iframe owner 的原生命中及几何（当前拒绝不支持的变换几何）。`Input.dispatchMouseEvent` 是桌面 mouse，不是 touch 或 DOM 合成；`DOM.focus` + 固定隔离世界 input.select() + `Input.insertText` 保留可信 input，并确认文本结果；密码、文件、非可编辑、禁用目标拒绝。滚动使用原生 mouseWheel 并读取根 viewport 实际移动。Focus emulation 只在操作事务开启并释放，不永久使 Tab 活跃。
- 人机隔离：显示的 AI Tab 使用 Main-owned 透明原生 View 作为同 bounds 的上层 pointer shield，不新建 renderer、不改页面；隐藏或未挂载 Tab 没有物理指针目标，键盘保护独立保留。缺失/错位遮罩时 mouse guard 继续拒绝。切换 AI 时同步挂载遮罩；Human 交接先关闭新调用、排空真实 CDP 在途操作（鼠标 press/release 为已派发的一次操作），再释放遮罩。观察事务仍可立即撤销，关闭 Tab/账号撤销释放资源。未改通用 Durable 审批/恢复。
- 原生输入调查：Chromium Input.setIgnoreInputEvents 会同时屏蔽普通输入和 CDP mouse/key；CDP touch 能产生可信 touch click，但不等于桌面 mouse，未采用。透明 native View 经隔离 macOS AppKit 窗口事件分发验证（不用系统事件投递权限）：普通 mouse 被遮罩阻断，CDP mouse 到达底层网页，移除遮罩后普通事件恢复，未抢系统焦点。测试专用 N-API addon 源码 `scripts/test-support/browser-native-input-mac.mm`，只在隔离 smoke 编译，不打包或引入生产依赖。Windows/native trackpad/触屏等物理输入路径仍需 C04 验证，不宣称跨平台安全已验收。
- 验证：Mac Electron 45.1.0、Chromium 156；Native Host/IPC/staging 28/28、Server Chujie/Pi approval 27/27、Server typecheck 0。历史 `--interact-only` 通过（跨 Tab、stale、fill/click、scroll、link、navigate、blocked scheme），`--profile-login-only` 两次 Electron 启动真实 HTTP 登录态及账号隔离通过；`--native-interact-only` 带 AppKit addon 实机通过（显示 AI view 的人工 mouse 拦截、原生 click、遮挡/密码拒绝、Shadow DOM、同源及跨站 frame 输入、父页面覆盖拒绝、动态 ref 失效、在真实 mousePressed 已发出时交接排空）。
- 全量 `pnpm smoke:browser-host:electron` 尚失败：历史 browser-host.smoke 在先显示再隐藏的 View 上 Page.captureScreenshot 5s timeout；从未呈现的隐藏截图及呈现时截图通过。独立复测短期 focus emulation、captureBeyondViewport+clip、默认 GPU 均未解决；不保留无效改动、不恢复双截图实现、不削弱验收断言。此缺口为合并阻断，C03/C04 前须解决。旧登录/交互 smoke 原样保留行为要求，仅增加诊断。
- 新增 smoke 命令（Mac AppKit 物理路由证据）：
  ```bash
  mkdir -p .test-artifact/chujie-audit
  clang++ -std=c++17 -fobjc-arc -bundle -undefined dynamic_lookup -I "$(dirname "$(dirname "$(node -p 'process.execPath')")")/include/node" -framework Cocoa -o .test-artifact/chujie-audit/c02-appkit-input.node scripts/test-support/browser-native-input-mac.mm
  MIRA_BROWSER_TEST_APPKIT_ADDON="$PWD/.test-artifact/chujie-audit/c02-appkit-input.node" pnpm smoke:browser-host:electron --native-interact-only
  ```
- 本轮不引入 Puppeteer/Playwright 新依赖，保留原生 CDP 单 Tab 事务。测试日志 `.test-artifact/chujie-audit/c02-{unit-final,server,typecheck,native-smoke-final,interact,login,full-smoke,host,host-gpu}.log`。真实模型联合任务、完整 pnpm check、Windows、实际包装及显示后隐藏截图待验收；不合并 dev。

### C03 第一切片：原生截图收口与调用减法（2026-12-11，督工分支）

- 截图遗留已修复：先开启仅覆盖当前事务的 Chromium Page.startScreencast（1×1、最低质量，不消费视频帧），仍只通过 Page.captureScreenshot 取得 JPEG，finally 停止 screencast，事务释放 debugger。无备用截图实现、无永久活跃 Tab、无窗口可见性改写。隔离矩阵证明 capturePage、fromSurface=false、后台节流、等待 screencast 帧均不能覆盖全部状态；短期捕获会话内单一 screenshot 在从未呈现、已呈现、隐藏后两次变色分别耗时 89/28/24/19ms。历史 BrowserHost smoke 现在通过，新增绿/蓝像素断言和 debugger 释放断言排除旧缓存画面。
- 导航：主文档 DOM ready 后允许明确的新导航取代旧慢资源加载；此前尚未就绪且 raw navigation 未结束的操作仍保护交接。真实 Electron fixture 新导航 15ms 返回并读取新文档 receipt，前次慢资源仍未完成。元素引用先判断是否失效，再判断当前页可用性；不要求模型等待已经无效的 ref。
- IPC：已确认尚未派发的无效 live Tab、不可创建后台 Tab、并发容量拒绝返回 rejected + 具体 reason，不再被 Server 当作 uncertain；真正失联、未知派发效果和交接边界不改。未增加新的治理层、重试器、审批或恢复逻辑。
- 测试证据：本轮 pnpm check 退出 0（最终小范围修正前）；Native Host/IPC/staging 29/29、Server Chujie/Pi approval 27/27。Mac 已锁屏（CGSSessionScreenIsLocked=Yes），全量 Electron smoke 前台 AppKit 基线及未带 addon 的前台出帧失败；显式呈现测试窗口并等待实际 renderer 帧仍失败，保留严格断言，不能宣称全量 smoke 通过。后台原生观察、隐藏截图、慢资源导航以及最终 --interact-only / --profile-login-only 均通过。登录测试订阅真实 did-finish-load，不将 click 派发当作新页面已就绪；仍验证真实 cookie、重启、跨 Tab 与账号隔离。
- 待完成：解锁后的前台物理输入复验及 Windows；C03 剩余后台 popup、超时层次和实际模型效率；通用 uncertain 限制仍需独立产品决策，不擅改 Durable。真实模型和实际包装未验收。日志 .test-artifact/chujie-audit/c03-{scoped-shot,host,navigation,unit,check,server,interact-final,login-final,native-action,full-final}.log。不得合并 dev。

### C03 施工收口（2026-12-11，督工分支，非最终产品验收）

- 维护者确认保留侧栏共享浏览器与持久 Cookie 的产品方向；审查不等于否定。保留既有账号、Thread、Tab、lease、前台人工操作及接管规则；未经另行明确裁决不改通用 Durable 审批、恢复和 uncertain 机制。
- 后台 popup：原先 hidden Workbench 丢弃 openRequested；现仅在后台 AI click 已派发后的原生动作事务内收集最多 4 项原生新窗口请求回执，HTTP(S) URL 继续按现有 Main policy 校验；向模型报告 native popup denied，而非宣称已创建 Tab。普通链接可由模型按任务需要明确调用既有 tabId=new navigate。POST 请求仅给不支持的 reason，不披露或重放 body；原生窗口仍拒绝，原 Tab 与前台/人工 popup 规则不变。异步晚到的 popup、依赖 opener/POST 的真实弹窗不在本切片支持范围；不新增自动开 Tab 调度器或跨 Thread 路由。真实 Electron → preload → Node child IPC → Harness GET/POST popup 回执、原 Tab 不变、POST secret 不进入回执，定向 interact smoke 退出 0。
- 慢主文档：真实 Google News 在 5s 超时处重现普通导航被错误标记 uncertain；已修正为仅在原生 did-start-navigation 主 frame 的 URL 与明确请求匹配、仍在加载且无取消/错误/接管/撤销时返回 dispatched + loading=true + documentReady + requestedUrl。url 仍是 Chromium 当前 URL，可能为空或是旧页面，不宣称新页面已完成；raw loadURL 持续跟踪交接。未知派发/断开等仍按原 uncertain 合同处理。真实隔离主文档延迟 6.2s，5.005s 得到加载中回执并最终读取新文档；原生 observe smoke 退出 0。Google News 复测（最终 URL 精确匹配收紧前）5.013s 加载中，14.643s 取得 AX，8,082 文本字符、65 refs、elements JSON 8,295 字符、总回执 16,771 字符；实际可访问性数据，不是模型任务或真实 token 计费证据。
- 超时与输出审查：Main 5s、Renderer 单次查询 1.5s、child 10s、Server 12s；后台新建另有 4s 等待 native lease，慢路径累计预算可能超出 child deadline。已删除旧 settling、慢资源阻断并修正普通导航失败分类；未观察到需改变各层超时值的独立实测证据，不扩大预算、不取消账号/Thread 复核、不改变新建 Tab 生命周期。快照文本和元素列表体积已测，保留可操作引用契约；真实模型调用成本与多步任务效率移至 C04 实测，不凭字符数估算 token 或为了压缩重写结构。
- C03 仅结束当前施工切片。接管发生在动作途中时 IPC 仍可能返回 uncertain，Durable 全局限制可能使当前 Run blocked；这是明确的已知缺陷，不作为本轮已修复或已验收事项，留待维护者独立裁决。C04 还需实际 Pi/Harness 真实模型网页任务、跨平台/打包和解锁后的前台物理输入验证。未授权合并 dev。日志 .test-artifact/chujie-audit/c03-{popup-final,slow-document-final,google-cost-final,close-check}.log。

### C04 第一轮联合验收（2026-12-11，候选 e3516f1a）

- 原样运行 T1/T2/T3：Native Host/IPC/staging 29/29；Server Chujie/Pi approval 27/27；--harness-observe-only、--interact-only、--native-observe-only 均退出 0。C03 最终 pnpm check 退出 0（同候选）。真实隐藏 Electron → preload → owned Node child IPC → Harness 观察/截图/输入/滚动/popup 回执成立，不能替代真实模型自主任务。
- 登录阻断：原样 --profile-login-only 共 4 次，1 成功、3 失败，失败均为 login-seed 的登录链接未完成导航。独立诊断 fixture 加入页面事件订阅后 5/5 成功，不能覆盖原始失败。使用原始 runner/fixture 的隔离副本只增加 Main 导航日志、HTTP 路径及动作返回日志，4 次中 2 成功、2 失败；失败均返回 outcome=dispatched，未收到 did-start-navigation，HTTP 仅有初始 /session-check，未收到 /session-start。定位到后台原生点击至导航派发链路，未证明具体 Chromium/输入时序根因；不是已证实的 Cookie 持久化故障。成功轮次仍验证跨 Tab/重启/账号隔离。保持原断言，不增加盲重试、等待补丁或替换生产机制。此项为实质性验收阻断。
- 当前 Mac 的 CGSSessionScreenIsLocked=Yes；未执行新的前台物理输入验收，Windows 实机及正式包装未验证。隔离真实模型 runner 所需 RESEARCH_MODELS、RESEARCH_API_KEY、RESEARCH_BASE_URL 在当前授权 shell 中均缺失；未读取业务 DB 凭据、未用假模型替代、未执行真实模型 Google News/视觉/Child 任务，未得实际 token 证据。已有 C03 Google News 原生页面证据不是 C04 模型验收。
- 证据：.test-artifact/chujie-audit/c04-{contract,server,harness-observe-only,interact-only,native-observe-only,profile-login-only,login-repro-1,login-repro-2,login-repro-3,login-diagnostic,login-exact-1,login-exact-2,login-exact-3,login-exact-4}.log。诊断脚本仅存在于忽略的测试目录。C04 未验收，不修改生产代码、不改变已批准的人机接管/登录态/Durable 设计、不合并 dev。

### C04 第二轮：真实模型正常节奏（2026-12-12，候选 37101abb，生产代码同 e3516f1a）

- 维护者明确要求优先真实模型验证，不以毫秒级脚本失败直接推导产品故障。复用此前明确授权的隔离科研连接 deepseek-v4.1-flash，真实 Pi Durable / Harness / Electron native View，独立 SQLite 与 disposable profile；不读取业务数据库凭据，不输出密钥，不替换生产实现。模型用量采用 native accounting 的 committedResponses 和 totalTokens，非估算计费。
- 原样 --durable-only：通过（58.57s，12 committed responses，53,546 tokens）。Main 亲自观察，Child 实际 fill 与 click 各一次且经真实审批；模型读到 Applied: DURABLE-9c12e4f3-698，Electron 独立 DOM 回执一致，run 87e7be21-008d-48a4-93ff-c16ad858583f completed。
- 同一登录链接的真实 Main 任务：通过（30.16s，6 committed responses，15,328 tokens）。仅批准当前 fixture Tab 点击，不允许直接导航登录 URL；HTTP 实际收到 /session-check → /session-start → /session-check，模型读到 Authenticated test session，Electron 独立验证一致，run 5f442b35-c428-4b07-b226-a37eaad0f76f completed。模型将实际 303 重定向误述为原地更新；结果正确、过程描述不准确。仅一次真实模型登录成功，不能据此宣称之前的间歇性失败已经消除，也不证明时间间隔是根因。
- 真实 Google News：第一次模型回合完成后未通过测试的快照取证断言（No real Google News snapshot reached model），未留存足够细节判定是工具表现还是模型选择；不算通过。第二次增加回执日志（未改变生产代码）通过，27.67s、5 committed responses、17,467 tokens，run 878de5e9-e95f-4afa-8e5e-e6cad3bb8e2a completed。模型实际工具发现、tabs、navigate、snapshot，只有一次被批准的导航，不重放，不点击外链；原生 View 最终 hostname 为 news.google.com。返回文本与实收 AX 快照有 4 项长度不少于 40 字符的逐字匹配，满足测试 >=3 条的断言；不能从该断言推导所有来源、新闻事实或 full-load 声称均已独立验证。
- 结论：现有证据证明 Main/Child 能在真实模型节奏下操作隐藏 native 浏览器，并完成登录链接及真实公开网页任务；不将毫秒级 fixture 的故障扩大为已证实真实模型故障，不擅自改变原生输入时序/接管/审批/恢复机制。原始快速点击间歇性失败仍记录；真实模型重复可靠性、视觉模型截图理解、前台物理输入、Windows 实机、实际包装仍未完成验收。当前仅为 C04 证据，不代表最终产品验收或合并许可。
- 日志：.test-artifact/chujie-audit/c04-real-{durable,login,news,news-diagnostic}.log；登录及第三方网页测试的隔离 runner 副本位于同一忽略目录，未提交测试密钥、临时数据库或生产代码改动。

### C04 交付验收判断（2026-12-12，候选 106b84fb，生产代码同 e3516f1a）

- 维护者明确授权验收，本判断为实施方自验收，非独立评审。核心产品能力通过，完整验收有条件通过，尚不满足无条件结项或发布门槛。旧自研 browser-interact.cjs 已物理退役；真实 Main/Child 观察、输入、点击、登录与 Google News 任务有上节证据；原生截图和后台不抢焦点、隔离拒绝有 T3 证据。
- Mac 前台原生输入隔离、跨 frame、遮挡/密码拒绝、人机交接：当前候选带 AppKit addon 的 --native-interact-only 退出 0；全量 Electron smoke 再次通过原生观察、原生输入与交接、presentation、Harness 观察/截图、Profile seed/verify、Harness interact（含 popup 回执），最终 login-seed 仍因 Login link did not complete navigation 退出 1。日志 c04-accept-native-interact.log、c04-accept-full.log。不能宣称全量绿，也不能断定快速点击失败仅是测试问题。
- 保留风险：毫秒级后台点击存在间歇性失败，真实模型登录已验证单次成功但重复可靠性不足；动作进行中接管的 uncertain 可能阻断当前 Run；真实视觉模型理解截图、Windows 实机及实际包装仍未验收。未获授权豁免这些条件。不为追求测试绿灯改变产品架构、审批/恢复机制或弱化断言。
- 验收候选与此前 pnpm check 通过的生产代码完全相同（e3516f1a..106b84fb 仅文档）。此次只记录验收判断，不关闭 Issue、不合并 dev、不发布；未决风险保留在原合同，不把核心可用等同于完整稳定性证明。


### PR #651 收敛（2026-12-14）

- 将 dev 的 DSK-045 Trajectory 合入原连续施工分支；不更改 Pi 通用审批、恢复、运行循环或人机接管权限。
- 真实 Windows PR 日志中，点击 Next fixture 后第一次 snapshot 与主文档导航竞争（server smoke 第 97 行）。Main 在同一已授权 live lease 确认主文档加载中时，先按 Electron dom-ready/加载终态等待（既有 5 秒上限），再绑定观察身份；采集前后仍校验原账号、控制 revision、Tab 及文档 revision。已开始的 stale observation 仍丢弃，不重放副作用。
- Mac 原始隐藏登录烟测 2/4 成功；仅补全 CDP buttons 位掩码后 3/6 成功。原生点击在聚焦及滚入视口后等待两次真实 renderer animation-frame 回调，再进行原生命中检查与 press/release；初步对照 8/8 登录 seed/verify 成功。最终候选为前置帧等待加上既有 5 秒上限，不能将有限样本宣称为所有页面或平台的稳定性证明，也不宣称已证实 Chromium 内部根因。未在页面/控制身份改变后强行向新目标补发 release。
- fill 的 dispatched 只证明原生输入已派发。valueConfirmed 不为 true 时，保留实际回执并报告 recoverable tool error；不重复填入、不披露实际敏感值，不改变通用 uncertain 处理。真实双 Tab Harness fixture 增加 maxlength 负例；Main/IPC 增加导航就绪及人工接管后拒绝用例。保留原所有验收断言。
- 修复候选与 Mac / Windows 复验状态以 #651 当前提交及其实际日志为准；真实模型多轮网页、视觉理解和实际 Windows 包装不由这组 fixture 证明。


### 2026-12-15 AGT-099 · 原生交互能力整改

维护者授权删除非必要限制，不保留旧滚动协议。当前采用同一 Electron WebContentsView 的 debugger/CDP Input；已核对 Electron 官方 Debugger、WebContents 和 Chromium CDP Input。Playwright 1.61.1 公共 connectOverCDP 接收浏览器 CDP endpoint，而 Electron 已有的 per-WebContents debugger 是 in-process API；不为了接库新建远程调试端口或另起浏览器。产品接口见 [IPC 当前合同](ipc-and-preload.md#p52-native-interact)。删除 ACTION_ROLES 白名单、滚动 snapshotId 强依赖、截图二次缩放/重编码。保留语义节点引用和同一 Tab 原生定位；文本节点定位到其真实元素，不以角色决定能否点击。新坐标/键盘/缩放入口是原生能力，不是兼容层。截图源使用既有附件存储，不再要求模型猜路径。保留账号、Thread/lease、原有浏览器审批、人机接管、目标失效、已派发动作的不确定回执；不改通用预算/审批/恢复或其他浏览器。当前原生 file chooser/密码录入仍为人工边界。
