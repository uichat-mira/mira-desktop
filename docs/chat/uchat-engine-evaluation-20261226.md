---
status: planned
owner: chat
last_verified: 2026-12-26
layer: wiki
module: Chat
feature: UChatReplacement
doc_type: research
canonical: false
related:
  - ../uchat.md
  - assistant-ui-replacement-evaluation.md
  - ../development/MiraDesktop-Frontend-Audit-R1-20261226.md
---

# UChat 前端引擎选型与替换实验

2026-12-26 · Mac mini · [代码基线 37e5e632](https://github.com/uichat-mira/mira-desktop/commit/37e5e632cbca1fc49a90b4d07718c7be77316e7f) · 本页是设计建议和实验记录，尚未改变产品实现。

**首选方案是替换消息列表的挂载与滚动实现，复用项目已有的 react-virtuoso。** 保留 UChat 对线程、草稿和消息的管理，保留 Mira 对 Pi Durable 事件的处理。assistant-ui 0.16.0 能在现有桌面环境运行，可作为重新设计交互或多端复用时的候选。若目标是减少长会话开销，本次对照支持直接在 UChat 上接入虚拟列表。

[上轮研究](assistant-ui-replacement-evaluation.md) 评估了 0.15.32，主要依据文档和源码。这次在隔离的 Electron 窗口运行了 0.16.0、实际 UChat 消息行及 AI SDK 的默认流式客户端。旧文档中的单 Run 限制早已不适用。以 [独立线程 #637](https://github.com/uichat-mira/mira-desktop/issues/637)、[有序流与恢复 #570](https://github.com/uichat-mira/mira-desktop/issues/570) 与当前代码为准。

## 1. 可以换掉哪些部分

|当前责任|建议|具体原因|
|---|---|---|
|消息挂载、窗口外回收、位置测量、跳转|优先让 Virtuoso 承担|[UChatThreadView](../../desktop/src/shared/uchat/ui/UChatThreadView.tsx) 仍遍历全量消息。已有 [Trajectory](../../desktop/src/features/trajectory/TrajectoryView.tsx) 在用同一开源库|
|Markdown、数学公式、代码、图表|继续使用 [MarkdownText](../../desktop/src/shared/ui/MarkdownText.tsx)，版本升级单独回归|现有实现已用 Streamdown，静态历史和流式末条使用不同模式。它还负责隐藏内部标记|
|气泡、输入框、复制、编辑、附件|按需要单独选用无样式组件|assistant-ui 可提供组合式交互，Mira 的工作区、技能、语音、图片和本地文件操作仍要由宿主提供|
|线程状态、欢迎页草稿、发送、终止、编辑和重新生成|保留 [UChat runtime](../../desktop/src/shared/uchat/core/runtime.ts)|操作按 threadId 隔离，欢迎页的操作会迁到正式线程。停止单个线程、登出清理及覆盖线性历史的语义不同|
|有序正文、子智能体、审批、断线恢复|保留 [协议适配器](../../desktop/src/features/chat/core/protocol.ts) 与 [公开事件转换](../../desktop/src/features/chat/core/durable-public-adapter.ts)|客户端需要对账账号、线程、Run、Stream 和序号。恢复同一个 Run，不能重发聊天请求。审批绑定确切的 runId 与 approvalId|
|持久化和执行|继续由 Mira 服务端和 Pi 持有|更换前端不应引入第二条模型请求、第二个审批队列或第二套会话存储|

**可行的结构**　Mira 的公开事件先变成 UChat 规范消息，再把可展示部分交给列表。列表只决定哪一行挂载、何时滚动。切到后台仍应继续接收事件。输入、上传、审批和朗读的生命周期不应绑定到滚出视口就被销毁的行组件。

## 2. 真实消息行的 Electron 对照

### 方法

- Mac mini，Electron 45.1.0，Chromium 156.0.8078.49，React 18.3.1，Vite 5.4.21，Tailwind 3.4.19，Streamdown 2.5.0。单独的隐藏窗口，关闭后台节流，隔离浏览器会话，不使用主会场登录信息或 API。
- Vite 编译时只给原有 `UChatScopedMessageRow` 补一个实验导出。三组共用真实消息行、主题、翻译、Tailwind、Markdown 和同一组稳定回调。外层是测试容器，未载入实际应用的输入框、聊天后台或完整工作台。
- 720 × 560 像素视口。500 条中英文合成历史和 1 条流式回复，含粗体、列表和不同长度的文本。增加 200 像素的预渲染范围，虚拟列表按实际内容测量高度。每种模式先预热，再轮换测试顺序。分两批，每批每种方式 6 次，共 36 个正式样本。
- 全量组使用与当前代码一致的逐条渲染，渲染后立即置底。两个虚拟组都用同一 Virtuoso 版本、初始末条定位和相同消息行。额外引入 assistant-ui 的组经过 ExternalStoreRuntime 和 MessageByIndex，再将宿主消息传回原行组件，测试的是这层接入代价。没有使用 assistant-ui 的成套外观。
- “末条就位”从触发渲染开始，要求连续两次动画帧都能找到末条文本，末行在窗口中且距列表底部不超过 2 像素。该指标包含框架调度和布局等待。流式样本逐次替换末条 9 次，计同步 React 提交和一次强制布局，先取每轮中位数，再跨轮取中位数。

|方案|末条就位中位数|观测范围|底部挂载消息|容器内元素|末条更新中位数|
|---|---:|---:|---:|---:|---:|
|原消息行全量挂载|141.45 ms|130.8–247.7 ms|501|6,508|0.90 ms|
|原消息行 + Virtuoso 4.18.26|75.50 ms|62.5–163.6 ms|8|111|0.85 ms|
|assistant-ui 0.16.0 + 同一 Virtuoso + 原消息行|93.75 ms|79.4–110.0 ms|8|111|3.05 ms|

**判断。** 两种虚拟列表把当前挂载数量降到相同水平。直接接 Virtuoso 的末条就位中位数最低，两个批次分别为 69.65 和 80.00 ms。额外经过 assistant-ui 是 96.35 和 93.70 ms。极值有重叠，单次排序可能不同。全量组末条更新已经很轻，不能据此声称流式输出快了一倍。第一轮审计中的 6,062 元素来自 JSDOM 的另一套夹具，不与这些数字直接对比。

**定位风险已复现。** 两个虚拟组停在末尾时都查不到第 2 条历史消息，按索引跳到顶部后都能找到。当前 UChatThreadView 的定位逻辑直接查询 DOM，元素不在时就返回。直接换列表会破坏从轨迹回跳历史。要先根据消息 ID 找到索引，滚到对应行，等它挂载、展开目标过程，再按活动或文本 ID 聚焦。目标已被替换时不要跳到同名活动。

### 超长单次回复

另用一条含 500 个交错片段及 1 个尾部文本的合成回复验证分段。Mira 的 [projectActivity](../../desktop/src/shared/uchat/ui/durableActivityPresentation.ts) 搭配 Virtuoso，以及 assistant-ui 的 `createThreadRowsSelector`、`ThreadPrimitive.Row` 搭配 TanStack Virtual，都能在固定 40 像素行高下只挂载末尾 18 行，并显示第 9 次更新。这个实验仅验证分段可行性。一次生成内真实动态高度、连续活动成组、子智能体缩进、审批固定位置和折叠动画仍需单独设计。

建议先按消息虚拟化。若单条巨大回复仍然卡顿，再考虑将其长过程按语义分段。已有 [UChatProcessViewport](../../desktop/src/shared/uchat/ui/UChatDurableActivity.tsx) 和 [过程折叠选择](../../desktop/src/shared/uchat/ui/UChatProcessDisclosure.tsx) 需要保留，避免两个滚动容器竞争跟随。

## 3. assistant-ui 是否可以承担更多

[官方版本记录](https://www.assistant-ui.com/changelog/2) 与 [npm](https://www.npmjs.com/package/@assistant-ui/react) 显示本次使用的 0.16.0 发布于 12 月 24 日。配合 @assistant-ui/core 0.3.47，其 [ExternalStoreRuntime](https://www.assistant-ui.com/docs/runtimes/custom/external-store) 可消费外部消息。使用无样式原语可在本项目 React 18 和 Tailwind 3 环境运行，无需先整体升级前端。

|验证项|本次观察|上线仍缺什么|
|---|---|---|
|消息顺序与重新连接|真实 Mira 转换器处理合成快照和增量，先“查验中 → 等待审批”，后“查验中 → 工具完成 → 临时”。切去 B 后只见 B，重新接入 A 后“最终”取代“临时”，末尾保留 answered|跨账号退出、多个真实 Run 并行、真实审批及网络故障|
|重复和错误归属|重复提交、错线程提交和重复终态在进入展示层前均返回 0 个增量|去重来自 Mira 的转换器。删掉它就失去本次验证依据|
|本地图片|标准 convertMessage 路径中，用户消息保留相对附件地址和本机 HTTP 地址。助手消息过滤这两类，保留 HTTPS、blob 和图片 data 地址|实验仅检查转换后的内容，未下载图片。必须使用受控的宿主媒体组件，验证真实离线加载、预览与错误处理，不能放宽全局 URL 策略|
|网络与隐私|没有配置 Assistant Cloud。实验窗口禁止外联，未记录 HTTP、HTTPS 或 WebSocket 请求|仅覆盖这两条展示实验，不能外推到云端功能、附件、工具或生产包|
|样式和交互|同一套 Mira 消息行可以保留，标准 primitives 成功挂载|未验成套主题、快捷键、中文输入法、上传、听写和朗读|

[官方虚拟化指南](https://www.assistant-ui.com/docs/guides/virtualization) 使用行选择器和另一个虚拟化库组合。直接渲染 ThreadPrimitive.Messages 的简化对照中，2,001 条简单消息仍有 2,001 个挂载项，接上虚拟列表后为 18 项。仅安装 assistant-ui 无法自动回收长历史。

**依赖代价。** 单独以 Vite 构建保留相应导出的最小入口，React 和 ReactDOM 基线 140,889 字节。Virtuoso 增量 60,025 字节，assistant-ui 的外部状态、消息与 provider 原语增量 297,779 字节，另含行选择器和 TanStack Virtual 的组合增量 362,020 字节。这里并未构建完整的替代产品，也未扣除最终可删除的旧逻辑。主项目已经引用 Virtuoso，以上差值不能当作正式入口体积变化。

## 4. 直接换成 AI SDK UI 的验证

用 `@ai-sdk/react 4.0.216`、`ai 7.1.20` 的真实 Chat 和 DefaultChatTransport，替换 fetch 为本地构造的 Response。使用 [服务端序列化函数](../../server/src/services/chat-stream-events.ts) 和 [Durable 传输代码](../../server/src/agent/durable-runtime/chat-transport.ts) 的现有帧顺序。每个用例只发起一次模拟传输，不调用模型。

|输入|结果|
|---|---|
|Mira 绑定、公开快照、兼容正文增量、终态、结束|读到两类 data 帧后，在第一条 text-delta 报缺少 text-start，Chat 进入 error|
|同一组，实验中为正文补上 start 和 end|进入 ready，得到正文和自定义 data 部件|
|只有绑定、公开快照、终态及结束|进入 ready，只有 data 部件，没有自动生成可展示正文|
|标准文本流对照|进入 ready，正文正确|

[AI SDK 流式协议](https://ai-sdk.dev/docs/ai-sdk-ui/stream-protocol) 对文本使用有身份的开始、增量、结束序列。Mira 的兼容正文和公开事件服务不同消费者。补一个开始帧只解决本例的解析问题。自定义 [ChatTransport](https://ai-sdk.dev/docs/reference/ai-sdk-ui/use-chat) 仍要处理快照替换、去重、原 Run 恢复、审批、取消、持久化对账与线性编辑。不能同时从兼容正文和快照追加一遍文本。

因此，整体替换有技术路径，但当前看不到能安全删除的同等规模职责。若目标改成跨客户端统一聊天协议，应另行给出待退役的模块清单，验证没有重复准入，再比较维护成本。

## 5. 其他选项

下表依据 2026-12-26 读取的 npm latest 元数据及官方资料筛选。仅前述两条候选接入路径做了运行实验。

|候选|适合解决的问题|对 Mira 的取舍|
|---|---|---|
|[React Virtuoso](https://virtuoso.dev/) 4.18.27|可变高度长列表、[按索引定位](https://virtuoso.dev/scroll-to-index/)|实验特意复用现有 4.18.26。MIT 基础列表与另行商用授权的 Message List 是不同产品，本建议只用基础列表|
|[Streamdown](https://streamdown.ai/docs/usage) 2.8.4|Markdown 和流式内容|已有 2.5.0，并已区分 static 与 streaming。升级收益待回归代码、数学、图表和工作区链接|
|[TanStack AI React](https://tanstack.com/ai/latest/docs/api/ai-react) 1.5.0|聊天状态与客户端，[自定义 UI 适配](https://tanstack.com/ai/latest/docs/ui/custom-adapters)|协议替换成本仍在。TanStack Virtual 3.15.4 可单独用，不需要引入 AI 客户端|
|[AI Elements](https://elements.ai-sdk.dev/docs/setup) 1.9.1|按需引入 React 交互组件|官方安装基线包含 React 19、Tailwind 4、shadcn/ui 等，与现有工程不同。可借鉴局部设计|
|[Ant Design X](https://ant-design-x.antgroup.com/components/bubble) 2.10.0|受控气泡、输入、提示组件|依赖 antd 6.x。会增加一套控件和样式体系，不能消除 Durable 状态映射|
|[CopilotKit](https://docs.copilotkit.ai/agent-spec/concepts/architecture) / AG-UI|跨 Agent 框架的 UI 协议与联动|应由跨产品协议需求驱动。只做列表优化时无需增加协议桥|
|[OpenAI ChatKit](https://developers.openai.com/api/docs/guides/custom-chatkit)|交给成套嵌入式聊天界面或自托管聊天服务|需评估 ChatKit 服务契约、Mira 本地身份与离线边界，超出本轮目标|
|[Pi Web UI](https://registry.npmjs.org/@earendil-works%2fpi-web-ui/latest) 0.75.3|Pi 相关的 Web 组件|npm latest 发布于 5 月 18 日，peer 指向 Lit 与 mini-lit。采用 Pi 的执行能力并不要求把现有 React 桌面端改为 Lit|

## 6. 我的实施建议与停止条件

1. **保留交互外观，先换列表。** 让现有消息对象继续由 UChat 提供，窗口按稳定 ID 与展示键回收。把定位改成“按 ID 查索引 → 挂载目标 → 展开过程 → 精确定位”。打开聊天时预留末条空间。用户上滚时不夺走阅读位置。
2. **验真机体验。** 用 [#652](https://github.com/uichat-mira/mira-desktop/issues/652) 的窄屏和长消息样本回归。补充图片加载、长代码、跨屏复制、查找、键盘焦点、切线程恢复、待审批、取消、重连、[朗读](https://github.com/uichat-mira/mira-desktop/issues/668) 和 [听写](https://github.com/uichat-mira/mira-desktop/issues/669)。在两个线程同时运行时验证后台流不丢，定位不误跳，无额外聊天 POST。离屏项不在 DOM 内，浏览器原生查找和跨屏复制需专项验收。
3. **再评估重做交互层。** 若要统一输入体验、引入可交互工具卡或多端组件，再对 assistant-ui 做同功能的交互原型，列出能够删除的本地实现与额外依赖。若只能多包一层状态、丢掉媒体、改变审批或恢复语义，停止这一方案。产品方向和运行时替换尚未获批。
4. **单独处理已有缺陷。** [第一轮审计](../development/MiraDesktop-Frontend-Audit-R1-20261226.md) 的账号配置回写与工作区刷新属于宿主的状态同步问题。换列表无法自动修复。

### 本地证据

在本次 Mac mini 工作树根目录执行下列命令。需要本机保留的隔离实验目录和依赖，不随 Git 提交分发。

```sh
sh .test-artifact/frontend-perf-1226/uchat-research-37e5e632/replay.sh --build
```

同目录下 `first/real.json` 与 `second/real.json` 保留两批原始结果。`measure.json` 是消息、图片和固定行测试，`sdk.json` 是传输对照，`sizes.json` 是最小导入测试，`registry.json` 保存版本与依赖。复跑会更新顶层结果。实验目录不含用户会话或真实聊天内容。

本轮没有变更桌面业务代码、应用依赖、锁文件、服务协议、审批或发布配置。以上实验不替代完整产品、Windows 安装包和生产环境验收。
