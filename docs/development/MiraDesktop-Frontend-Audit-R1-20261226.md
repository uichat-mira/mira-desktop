---
status: active
owner: desktop
last_verified: 2026-12-26
layer: raw-source
module: Desktop
feature: FrontendPerformance
doc_type: checklist
canonical: false
related:
  - ../uchat.md
  - ../chat/README.md
---

# Mira Desktop · 第一轮前端全量审计

2026-12-26 · Mac mini 主会场 · [dev 快照 37e5e632](https://github.com/uichat-mira/mira-desktop/commit/37e5e632cbca1fc49a90b4d07718c7be77316e7f) · 工作分支 `feat/frontend-perf-1226`

> **后续安排（2026-12-26）** 角色模块留待重构，本页涉及角色编辑器的建议暂缓。启动性能以[服务端与 Electron 对照实测](./MiraDesktop-Runtime-Performance-R1-20261226.md)为后续排查依据。以下保留首轮审计时的判断。

**建议先修账号切换时模型配置串写，再统一工作区创建入口。** 启动优化的第一个对照项选角色编辑器。一次延迟导入就能把入口的静态 JS 减少 1,340,809 字节。16 个入口不可达文件都没有进入本次生产构建，清理收益主要在维护成本。

## 1. 本轮判断

|顺序|发现|证据强度|建议动作|
|---|---|---|---|
|1 · P1|登录 B 后，A 的迟到响应能覆盖 B 的模型与供应商列表|真实 Provider、路由守卫与请求层，合成账号，已复跑|先保护会话与请求顺序，再合并重复刷新|
|2 · P2|聊天框创建工作区成功，侧栏仍看不到它|同屏挂载两个真实组件，控制工作区接口，已复跑|共用创建操作和工作区列表，统一成功、失败与刷新|
|3 · P2|部分加载、错误和附件文案直接显示翻译键|分别调用真实中英文资源验证|修正三个键的归属，加入真实资源断言|
|4 · 启动|角色编辑器和低频页面进入启动依赖|同一 Vite 配置的三组内存构建|先量 Electron 冷启动和首次打开编辑器的耗时|
|5 · 兼容性|工具流对 CRLF 分隔的完整事件计数为 0|合成字节流对照，当前服务端示例使用 LF|复用已有分帧函数，保留各协议的事件处理|
|6 · 规模|500 条历史加一条流式回复，挂载 6,062 个元素|真实消息视图，受控 JSDOM 样本|在 Electron 确认布局、绘制和内存成本后再决定是否做窗口化|

P1、P2 是本轮建议顺序。未改动业务源码、依赖清单或锁文件，未创建远程任务或提交。构建改写与额外试验只在内存中生效。没有使用真实账号执行登录切换，也没有调用付费模型。

### 主会场与验证范围

- `feat/frontend-perf-1226` 从 `764e0fc1` 快进到 `mira-org/dev` 的 `37e5e632`，包含 [PR #739](https://github.com/uichat-mira/mira-desktop/pull/739)。重建本地 `@ui-chat-mira/pi-channel` 后重启 `pnpm dev`。Electron 主窗口可见，Vite 首页、后端 `/health` 及代理 `/api/health` 均返回 HTTP 200，两条健康检查的 `success` 均为真。
- `desktop/src` 下 691 个跟踪文件，600 个 TS/TSX 文件中有 381 个非测试业务源码、211 个测试、7 个声明和 1 个测试初始化文件。业务源码共 68,199 行，计入注释与空行。覆盖 14 个功能目录、应用层和共享层，另核对 5 份 CSS、生产构建资源、Electron 终端装配与相关服务端路由。
- `desktop` 的 `pnpm typecheck` 通过。`pnpm test` 全部 **211 个测试文件、1,354 项测试通过**，耗时 165.77 秒。另加未使用声明检查得到 12 条 TS6133。测试日志仍有 13 次本地 3000 端口拒绝连接、33 次 React `act` 告警，以及媒体暂停模拟缺失，适合单独清理测试环境。
- 全量指源码、依赖与现有前端测试覆盖范围。对高风险路径另做组件验证。未逐页操作所有产品功能，未测安装包冷启动、真实账号、Windows 客户端、屏幕阅读器或长时间内存曲线。

## 2. 需要先处理的用户可见问题

### 2.1 账号已切换，旧模型配置仍能回写

[应用根节点](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/main.tsx#L43) 把模型配置放在路由外。[RoleModelConfigProvider](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/app/providers/RoleModelConfigProvider.tsx#L40) 随登录态变化刷新，[进入聊天页](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/app/Layouts/BaseLayout/chatRuntime.tsx#L15) 也会刷新。每次刷新并发获取 bindings 和 providers，成功、失败与 finally 都会写状态。登出会清空当前值，但已经发出的请求仍能写回来。

**复现方法。** 用真实 AuthProvider、RequireAuth、RoleModelConfigProvider、聊天路由刷新组件和 Axios 请求层，使用内存路由与观察组件。仅在传输层控制模拟响应顺序。没有启用 StrictMode。

|操作|观察|
|---|---|
|恢复 A 的会话，进入 `/chat`|出现两组相同请求，bindings 两次、providers 两次|
|先返回后一组，再返回前一组|界面从 A-latest 回退到 A-earlier|
|触发 A 的另一轮刷新，保持请求挂起，登出并登录 B|B 的请求完成后为 B-only|
|最后释放 A 的请求|身份仍为 B，模型为 A-late，供应商 ID 为 A|

**影响边界。** 同一客户端的后一位用户可能看到前一个账号的模型配置元数据，也可能得到错误的可用性判断。[服务端路由](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/server/src/language-models/routes.ts#L11) 仍按归属读数据，[公开数据结构](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/server/src/language-models/repository.ts#L15) 不返回 API 密钥。实验没有发现密钥泄露、服务端越权或实际调用被计入另一账号。

**修复与验收。** 给每次刷新关联当前会话代次和请求序号，在成功、异常、结束三个出口统一判断。登出和切号立即使先前请求失效。同一会话首次进入聊天时合并重复的在途请求，保留保存设置后主动刷新及回到聊天时刷新。覆盖旧请求晚成功、晚失败、旧请求先结束但新请求仍在加载、登出后返回、A→B→A 五种顺序，检查列表、主模型、错误和加载状态。

### 2.2 工作区创建分成两套，侧栏状态失步

[聊天框创建](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/chat/components/UChatThread.tsx#L370) 与 [侧栏创建](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/chat/components/UChatThreadListSidebar.tsx#L176) 都处理名称与平台路径校验、调用创建接口、关闭弹窗。侧栏额外刷新列表，聊天框没有通知侧栏。[侧栏初始化](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/chat/components/UChatThreadListSidebar.tsx#L66) 仅在挂载时拉一次。

|同屏组件实验|模拟接口中的工作区数|列表累计请求次数|新增项在侧栏可见|
|---|---:|---:|---|
|从侧栏创建 FromSidebar|1|2|是|
|从聊天菜单创建 FromComposer|2|2|否|
|重新挂载两组件|2|3|是|

使用真实菜单、表单和 Workbench 测试容器，复用现有平台及会话夹具，替换列表与创建接口，没有在磁盘创建工作区。两处 catch 还会把无关异常统一显示为路径无效。侧栏若创建成功、刷新失败，也可能引导用户重复创建。

**修复与验收。** 在现有聊天域共享一份列表和创建成功的更新操作，共用校验与表单。两个入口都要在不重挂载、不跳页面的情况下立即可见，且只创建一次。保留 Windows 与 macOS 各自路径规则、系统默认工作区隐藏、线程绑定和排序。分开处理创建失败与列表重试。侧栏按工作区逐次过滤全部线程的逻辑可在此处改为一次分组，再按组排序。

### 2.3 真实翻译资源会直接返回键名

对入口可达源码中的 1,499 个静态翻译调用做资源匹配，筛出 19 个在两种语言中都无法直接解析的调用点。含默认值的键另算，多语言复数后缀不计为错误。以下三个键用真实 `zh-CN` 和 `en-US` 的 `getFixedT` 调用，均原样返回键名。

|键|命中位置|处理|
|---|---|---|
|`common.status.loading`|[智能体设置](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/Settings/pages/Agent/index.tsx#L124)、[工作区选择](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/chat/components/UChatThread.tsx#L611)、[侧栏](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/uchat/ui/UChatSidebarView.tsx#L423)|两种语言共用一份通用加载文本|
|`chat.sidebar.workspaceLoadFailed`|[工作区拉取失败](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/chat/components/UChatThread.tsx#L612)|对齐已存在的 `chat.sidebar.tools.workspaceLoadFailed`|
|`chat.thread.actions.imageAttachment`|[图片没有文件名时](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/uchat/ui/UChatThreadView.tsx#L1397)|统一附件文案位置，补齐英文资源|

[记忆设置](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/Settings/pages/Personalization/index.tsx#L252) 的部分默认值为中文，英文环境调用其 loading 键会得到“正在读取”。现有侧栏测试为加载键提供了模拟文案。建议增加一组加载、失败、无文件名及英文记忆页面的真实资源测试。动态拼接的键和运行时数据仍需人工核对。

## 3. 首次加载与长会话

### 3.1 两个独立的生产构建对照

在 Node 26.13.1、Vite 5.4.21 下加载仓库配置，设置 `write:false`。从 HTML 入口沿静态 imports 去重遍历，统计压缩后的 JS 代码 UTF-8 字节数。gzip 为每块压缩后相加，便于比较。Electron 使用本地资源时应优先关注实际解析、编译与执行时间。JS 总量统计 Rollup chunk，不含以 asset 形式输出的 worker 等文件。

|构建|入口静态 JS 字节|相对原版|入口 gzip 字节|全部 JS 字节|总块数|
|---|---:|---:|---:|---:|---:|
|原版|5,512,955|基线|1,660,932|21,647,062|503|
|只延迟角色 Markdown 编辑器|4,172,146|−24.32%|1,240,534|21,636,392|506|
|只延迟两个路由表的 18 个页面导入|3,473,994|−36.98%|1,031,220|21,651,324|545|

- **先做小改动。** [RoleFieldDrawer](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/Settings/pages/Personas/components/RoleFieldDrawer.tsx#L7) 静态导入 MarkdownEditor，只有打开编辑抽屉时才需要它。延迟这一个导入，就得到 18 项路由实验约 66% 的入口减量。建议用局部加载态，验证首次打开、焦点、关闭重开、未保存文本和加载失败重试。
- **再按业务域拆。** [设置路由](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/app/routes/settingsRoutes.tsx) 与 [独立路由](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/app/routes/standaloneRoutes.tsx) 共 18 个页面同时延迟时，入口少 2,038,961 字节，整包 JS 反而增加 4,262 字节。两次实验分别对原版做，收益有重叠，不能相加。实验用空占位，产品实现必须保持导航和工作台可用。
- **CSS 仍在入口。** 三组入口 CSS 都是 228,180 字节。[main.tsx](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/main.tsx#L7) 中 Milkdown 的两条样式仍然全局加载。下一轮需检查延后加载时的样式顺序、首次绘制与闪动。
- **已具备的延迟路径。** 工作区文件的 PDF 和 Word 模块在需要时才加载。按本次静态依赖计算，额外 JS 分别为 500,383 和 304,524 字节，未含 worker、字体或 WASM。应继续保留离线预览能力。

### 3.2 不把安装体积当作启动开销

本次构建得到 297 个非 chunk 资源，共 66,434,254 字节。两套中文字体共 42,898,352 字节，占这些资源约 64.6%。[四套欢迎页主题图](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/uchat/ui/UChatWelcomeEmptyState.tsx#L14) 共 7,712,454 字节，运行时按主题选取。离线 PDF 配套资源为 3,369,297 字节。

保留中文衬线和完整字符覆盖。先用资源时间线核对当前主题实际加载了哪些图、字体和预览依赖，再决定是否压图或提供压缩字体。源文件体积不能推导出常驻内存。测量安装体积时还要另看 Electron 壳、原生依赖与安装格式。

### 3.3 聊天长列表的实际增长

使用 [UChatThreadView](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/uchat/ui/UChatThreadView.tsx#L623) 的现有夹具。历史消息对象、回调和 slots 保持稳定，仅替换末尾的一条流式回复，连续更新 9 次。每轮统计容器中的全部元素和消息扩展插槽调用。

|历史条数|实际气泡|DOM 元素|历史插槽追加调用|流式插槽追加调用|
|---:|---:|---:|---:|---:|
|20|21|302|0|9|
|200|201|2,462|0|9|
|500|501|6,062|0|9|

在这组简单消息里，每多一条历史约多 12 个 DOM 元素。更新时已有复用生效。真实 Markdown、工具轨迹、文档来源、流式变更及父级对象重建可能有不同成本。JSDOM 不提供真实布局和 GPU 绘制数据。

下一轮把首次打开长线程、连续输出、上滚阅读、切线程再返回分别录制。对比 20、200、500 条混合消息的主线程长任务、提交时长、DOM、堆与滚动锚点。若需窗口化，可参考 [Trajectory 已使用的 Virtuoso](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/trajectory/TrajectoryView.tsx#L152)。回归必须覆盖选择复制、搜索定位、审批按钮、折叠活动、朗读和用户主动离开底部后的滚动位置。

## 4. 重复实现和组件复用

比较运行可达源码，去掉纯空白、独立注释、导入起始行及无字母数字的行，以连续 8 个相同有效行为起点，排除语言资源后得到 69 对候选片段。候选有重叠，包含声明和解构，按行为区别筛选后，优先处理下列位置。

|位置|确认的重复或分歧|建议边界|
|---|---|---|
|[聊天框](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/chat/components/UChatThread.tsx#L641) 与 [侧栏](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/chat/components/UChatThreadListSidebar.tsx#L259)|创建逻辑和弹窗都重复，刷新不一致|先共用操作、状态和表单，再整理外观|
|[普通调用](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/Extensions/Capabilities/hooks/useCapabilities.ts#L380) 与 [浏览器调用](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/Extensions/Capabilities/hooks/useCapabilities.ts#L535)|两段取回工具记录、轨迹、错误及合并状态的代码有 30 个相同有效行|提取查询及结果合并。审批锁、终端记忆、浏览器句柄和代次判断保留各自语义|
|[Input](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/ui/Input.tsx#L51) 与 [Select](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/ui/Select.tsx#L34)|基础样式、尺寸、标签、提示和错误结构重复|在 shared/ui 内共用表单外壳与样式，保留 Radix 编码、键盘、空选项及 endAction|
|[工作区线程](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/uchat/ui/UChatSidebarView.tsx#L366) 与 [普通线程](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/uchat/ui/UChatSidebarView.tsx#L448)|运行中图标、标题、动作菜单和禁止操作重复|共用一行的内容，缩进留给父布局，测试两组运行中线程都不能误删|
|[来源抽屉](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/uchat/ui/UChatRagSourceDetailDrawer.tsx#L27) 与 [进度抽屉](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/uchat/ui/UChatRagProgressDetailDrawer.tsx#L22)|部分展示壳相同，内容与历史兼容用途不同|低优先级。保留老会话可读能力，避免扩展为通用渲染框架|

JSX 标签计数为 Button 283、IconButton 36、原生 button 141、TextInput 88、原生 input 42、Modal 20、ModalShell 18、Drawer 15。计数含组件内部实现，不能直接换算为违规数。[Forge 终端弹窗](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/forge/components/terminal/ForgeTerminalModals.tsx#L42) 管理焦点、键盘、Escape、滚动锁和 portal，迁移前要验证焦点归还、嵌套与终端输入。

### 4.1 一处流式协议差异

[聊天分帧](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/chat/core/protocol.ts#L280) 和 [公共分帧](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/lib/sse.ts#L1) 都会规范化 CRLF。日志和轨迹使用公共实现。[工具执行](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/api/tools.ts#L522) 在找帧尾时只识别连续两个 LF。用同一条含中文的 `invocation:start` 事件逐字节送入实际工具流函数，并将完整文本交给公共分帧函数，结果如下。

|帧尾|工具回调次数|公共分帧数|
|---|---:|---:|
|LF LF|1|1|
|CRLF CRLF|0|1|
|无结束空行|0|0|

两条能力调用路径都依赖 start 事件中的 invocationId。若中间层改写换行，可能出现“未收到调用 ID”。[服务端现有输出](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/server/src/mcp/routes.ts#L1258) 使用 LF，本轮没有观察到生产故障。建议只统一完整帧提取，按协议分别保留数据校验、取消、重连、尾帧和审批语义。加测跨分块的 CR/LF、UTF-8、多行 data、心跳、断流及重复终态。

### 4.2 UChat 与宿主边界

[UChat 约定](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/docs/uchat.md#L40) 要求 UI 不直接请求后台。[DocumentSources](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/uchat/ui/DocumentSources.tsx#L15) 在用户点开引用后直接调用 Atlas API。将版本读取通过现有宿主适配器或插槽传入，UI 继续负责选择与展示。保留文档 ID、版本、偏移校验、快速切换时忽略旧响应及失败时不展示错误文档的行为。不要在 UI 再实现一套运行循环。

### 4.3 工作台与轮询

- [工作台宿主](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/app/workbench/WorkbenchSurfaceHost.tsx#L94) 会保留部分未显示页面。终端、触界、工作区文件有持续保活的业务需要。用户终端已有 surface-disposed 释放路径。仅凭保活配置无法认定泄漏。
- [Atlas 设置](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/Atlas/pages/SettingsPage.tsx#L213) 每 5 秒获取状态和任务，上次请求未完成时仍可开始下一轮。下轮用慢响应和页面切换检查重叠、旧值覆盖与后台请求。可参考 [渠道设置](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/Settings/pages/Integrations/Channels/useChannels.ts#L55) 的代次与可见性判断。[Forge](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/forge/hooks/useForgeWorkspace.ts#L468) 有自己的运行条件，保留各自节奏。
- 工作台验证应分别测隐藏和真正关闭。重复开关终端、触界和文件预览，跟踪原生视图、监听器、定时器、堆与后台请求，观察回收后是否持续增长。

## 5. 入口、依赖与清理清单

### 5.1 全模块覆盖

以 `desktop/src/main.tsx` 为根，使用 TypeScript AST 查静态导入、重导出、字符串动态导入和显式类型边。下表“运行可达”包含动态导入，不含显式类型边。“入口不可达”连同显式类型边都没有路径。“构建有代码”表示该源码在 Rollup 中的 renderedLength 大于零。“入口有代码”只看入口静态依赖块。各列存在包含关系。

|模块|源码数|行数|静态可达|运行可达|入口不可达|构建有代码|入口有代码|
|---|---:|---:|---:|---:|---:|---:|---:|
|根入口|2|96|2|2|0|2|2|
|app|36|4,717|34|34|1|34|34|
|features/Atlas|15|5,550|15|15|0|15|15|
|features/Extensions|26|7,081|25|25|0|25|25|
|features/Help|13|1,359|13|13|0|13|13|
|features/MobileAccess|9|1,648|9|9|0|9|9|
|features/Settings|57|10,862|51|51|5|51|51|
|features/auth|1|417|1|1|0|1|1|
|features/browser|15|2,105|11|11|1|11|11|
|features/chat|24|4,995|24|24|0|24|24|
|features/forge|21|4,646|20|20|0|20|20|
|features/home|3|194|3|3|0|3|3|
|features/system|1|203|1|1|0|1|1|
|features/trajectory|7|751|7|7|0|7|7|
|features/user-terminal|1|76|1|1|0|1|1|
|features/workspace-files|8|593|6|8|0|8|6|
|shared/api|29|3,596|27|27|2|23|23|
|shared 其余模块|22|2,371|17|17|4|15|15|
|shared/i18n|3|2,248|3|3|0|3|3|
|shared/uchat|33|7,430|30|30|2|25|25|
|shared/ui|55|7,261|54|54|1|43|43|
|合计|381|68,199|354|356|16|334|332|

- 354 个模块静态可达，含两处本地动态导入后为 356，再含显式类型引用为 365。未发现本地静态运行依赖环。4 个超出 src 范围的引用指向仓库元数据、许可证和更新记录。按语法判断的可达性不能识别所有反射、外部消费者和类型擦除。
- 运行图中有 22 个文件没有贡献本次构建的有效代码，包括类型、重导出和被 tree-shaking 去掉的组件。`MicroFrontend`、`CompactAudioPlayer`、`AccessPointPreviewDrawer` 等应核对导出承诺再动。
- 重量集中在聊天消息视图 1,654 行、能力 hook 1,248 行、Atlas 设置 1,236 行、Atlas 库 1,199 行和 UChat runtime 1,183 行。只有确认有独立行为边界或重复逻辑时才拆分。

### 5.2 从入口走不到的 16 个文件

路径均相对 `desktop/src`。6 个没有已发现的测试引用，共 211 行。10 个仍能从测试入口走到，共 733 行。合计 944 行。下表的“测试”含间接引用。**16 个文件全部未进入原版构建。** 建议优先核对两对内容完全相同的副本。全表是核查清单，不宜批量删除。

|文件|行数|测试|处置建议|
|---|---:|---|---|
|[features/Settings/components/Divider.tsx](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/Settings/components/Divider.tsx)|7|无|与 shared/ui/Divider.tsx 完全相同，优先清理旧副本|
|[features/Settings/components/SettingsStatBlock.tsx](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/Settings/components/SettingsStatBlock.tsx)|43|无|核对设置页及外部演示入口|
|[features/Settings/pages/General/HealthCheck/index.tsx](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/Settings/pages/General/HealthCheck/index.tsx)|34|无|只评估旧页面，保留仍被使用的健康检查 hook|
|[features/Settings/pages/General/LogsButtons/index.tsx](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/Settings/pages/General/LogsButtons/index.tsx)|105|无|与 Help/Development 在用实现完全相同，优先清理旧副本|
|[features/browser/core/index.ts](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/browser/core/index.ts)|6|无|导出入口，先检查仓库外使用者|
|[shared/utils/prompt-injection/index.ts](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/utils/prompt-injection/index.ts)|16|无|导出入口，和下一项一起评估|
|[app/route-guards/CatchAllRedirect.tsx](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/app/route-guards/CatchAllRedirect.tsx)|9|有|核对现行路由兜底和深链的回归覆盖|
|[features/Settings/components/SettingsSubPageLayout.tsx](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/features/Settings/components/SettingsSubPageLayout.tsx)|11|有|将仍需保留的布局断言转到现用容器|
|[shared/api/chat.ts](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/api/chat.ts)|109|有|核对旧标题生成请求与当前服务端职责|
|[shared/api/chatRag.ts](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/api/chatRag.ts)|24|有|核实旧检索入口，保留历史消息阅读|
|[shared/providerCatalog.ts](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/providerCatalog.ts)|25|有|核对当前模型目录的契约测试|
|[shared/uchat/index.ts](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/uchat/index.ts)|4|有|导出入口，避免破坏外部消费方|
|[shared/uchat/ui/ragParsers.ts](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/uchat/ui/ragParsers.ts)|11|有|区分旧解析测试与当前历史执行轨迹|
|[shared/ui/CollapsiblePanel.tsx](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/ui/CollapsiblePanel.tsx)|59|有|与现有展开组件核对行为及可访问性|
|[shared/utils/file.ts](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/utils/file.ts)|18|有|检查工具方法在脚本和下游的使用|
|[shared/utils/prompt-injection/promptInjection.ts](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/utils/prompt-injection/promptInjection.ts)|463|有|核对注入检测责任和现行测试归属，避免丢失行为样本|

[历史执行轨迹](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/desktop/src/shared/uchat/ui/UChatThreadView.tsx#L1078) 仍可由缺少 Durable 部件的历史消息触发。旧请求模块不可达，不能据此删掉历史展示。另做 `tsc --noEmit --noUnusedLocals --noUnusedParameters` 时发现的 12 个未用声明单独记录在 `unused.log`，包括遗留导入、未使用的 index 参数和两个未使用的内部定义。

### 5.3 依赖的实际用途

`desktop/package.json` 有 39 个生产依赖和 23 个开发依赖。9 个生产依赖未由业务 TS 直接导入，按入口和构建用途分成四组。

|依赖|核查结论|
|---|---|
|`@xterm/xterm`、`@xterm/addon-fit`|[Electron 终端](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/electron/user-terminal-view.cjs#L7) 和 [打包装配](https://github.com/uichat-mira/mira-desktop/blob/37e5e632cbca1fc49a90b4d07718c7be77316e7f/scripts/electron-shell-staging.mjs#L29) 有独立消费路径，保留|
|`mermaid`、`@mermaid-js/parser`、`markdown-table`|构建产物中有传递使用。移除顶层声明与减小产物是两个问题|
|`@milkdown/kit`|pnpm why 显示 Crepe、React 包均依赖它。先核对直接声明的必要性和编辑器版本约束|
|`@radix-ui/themes`、`qweather-icons`、`npm`|当前清单中为直接依赖，未发现前两者在仓库内的业务调用。终端打包脚本从 Node 发行包取 npm。三者适合逐项做移除实验，分别验干净安装、生产构建与打包后的终端|

反向核对发现 `@silurus/ooxml`、`dompurify`、`katex`、`mammoth`、`pdfjs-dist` 列为开发依赖但用于业务源码。Vite 预打包和资源复制会改变运行时需要的内容，需用实际离线安装包验证。构建中同时出现 KaTeX 0.16.47 与 0.17.0、marked 16.4.2 与 17.0.6。先追查各自依赖路径并回归数学公式、图表、编辑与只读展示，再判断能否合并版本。

## 6. 复核与下一轮

Mac mini 的复跑材料保存在本次主会场忽略目录。以下命令对基线版本进行检查，输出进入新建的 replay 子目录，不覆盖第一次结果。脚本依赖本机现有的 Node 运行时和桌面依赖。请在 Mac mini 上执行。

```sh
cd /Users/tao/Desktop/personal/uichat-mira
sh .test-artifact/frontend-perf-1226/audit-37e5e632/replay.sh --build
```

不带 `--build` 可只运行扫描和组件实验。实验通过表示成功重现基线行为，修复时应将相应断言改成期望结果并放入正式测试。标准前端检查单独在 `desktop` 执行 `pnpm typecheck` 与 `pnpm test`。

|保留的证据|用途|
|---|---|
|`graph.json`、`duplicates.json`、`i18n.json`|逐文件引用图、候选重复片段、翻译缺口|
|`auth.log`、`test.log`、`scale.log`、`sse.log`|跨账号响应顺序、工作区可见性、消息规模、工具分帧和真实翻译结果|
|`build-base.json`、`build-editor.json`、`build-routes.json`|入口、各块、依赖版本、资源明细与实验处理的模块|
|`tsc.log`、`vitest.log`、`unused.log`|标准检查、前端全套测试与附加诊断|

完整复跑后，三份构建数据、依赖图、重复片段和翻译扫描共六份 JSON 均与首次结果逐字节相同。报告不附运行时日志或账号信息。

**下一轮建议。** 先把账号切换和工作区双入口做成能阻止回归的测试。对启动性能，用相同硬件、相同登录态和同一份合成数据，交替运行基线与按需加载版本。冷启动与热启动分组，分别记录主进程启动、窗口可见、聊天输入可交互、首次打开角色编辑器四个时点，报告中位数和慢样本。只有入口节省能反映到可交互时间，且首次编辑和离线打开没有明显退步时，再扩大路由拆分范围。
