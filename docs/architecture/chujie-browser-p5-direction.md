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
