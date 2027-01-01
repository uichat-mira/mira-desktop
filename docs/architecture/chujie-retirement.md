---
status: planned
owner: desktop / runtime
last_verified: 2026-12-21
layer: raw-source
module: Desktop
feature: ChujieBrowser
doc_type: design
canonical: false
related:
  - README.md
  - chujie-browser-p5-direction.md
  - ipc-and-preload.md
  - ../microapp/evolving-knowledge-design.md
---

# 旧触界退役与内置浏览器插件边界

[专项起点 #699](https://github.com/uichat-mira/mira-desktop/issues/699) · 2026-12-21 · 设计与静态核对。以下路径相对仓库根目录，行号锚定分会场和远端 dev 同一提交 `f82d44d32cf7d2c04a6c5c934b4818cbade607bc`。旧功能在该基线仍然存在，以下清单用于追溯已删除的代码。#316 的外接 Chrome 转第一方 MCP 设想停止，其他议题保持独立。

## 升级前要告诉用户什么

> 旧触界微应用、见行、剪藏工作台和外接 Chrome 控制将停止服务。Mira 将无法直接操作你日常 Chrome 里的标签页、登录状态或上传下载。请在升级前保存需要的网站规则。「洞见」智识进化库同时退役。升级时永久删除历史剪藏、图片引用、查询日志及分析结果，不迁入知屿。共享附件文件保留。请在升级前另存需要的内容。内置触界使用独立的浏览器资料，访问网站时可能要重新登录。请先核对规则备份，再自行决定是否卸载 Chrome 扩展。

在升级确认前和旧版可访问的发布说明中提供这段告知和规则保留操作，覆盖跳版安装。未交付的新插件能力不得写成现成功能。旧深链给出退役说明或现有明确的失效提示，不能把旧操作自动投向另一个标签。

## 按调用关系拆除

每行先确认前提，再在同一候选中验证右栏。失败时按下文对应阶段撤回。目录归属以消费者为准，不能按“触界”“browser”或“OAuth”批量删除。

| 调用方与基线证据 | 去留、影响与前提 | 切换后必须看到 |
| --- | --- | --- |
| desktop/src/features/Settings/pages/MicroApps/index.tsx:26 → desktop/src/app/routes/settingsRoutes.tsx:141 → desktop/src/features/Settings/pages/MicroApps/JianXing/index.tsx:494、525、542 | 完成规则保留后移除 jianXing 列表项、图标、页面、规则抽屉、帮助、下载、修复、授权码及 desktop/src/shared/i18n/index.ts 专有注册。保留微应用容器、独立浏览器设置 | 新装和升级均无入口。旧 /settings/micro-apps/jian-xing 不能发起桥接。其他卡片、设置、语言切换正常 |
| desktop/src/app/router.tsx:48 → desktop/src/features/auth/pages/ExtensionAuthorizePage.tsx → server/src/routes/oauth.ts:8、76、91、102 | 清查存量令牌后退役 mira-clipper 的 /oauth/authorize 页面、/oauth/authorize/approve、/oauth/extension/authorization-code、/oauth/token 和 server/src/index.ts:372 注册。仅移除 server/src/config/public-api.ts:17、29 对应例外 | 旧链接、手工码及旧码兑换均失败。普通登录、GitHub 和其他集成认证保留 |
| server/src/harness/runtime.ts:76 → server/src/tools/native/browser-attached.tool.ts:131 → invokeWebBridge | 一并删除 browser_attached_ 下 look、browse、act、transfer 的注册、server/src/harness/profiles/resolver.ts:145 披露、server/src/tools/core/permissions.ts:93–94 专项映射。核对 server/src/tools/core/tool-result.ts:991 的通用 browser_ 分支，保留历史展示所需的读取逻辑 | 新会话、恢复会话、搜索和直接调用都不能执行四工具。旧结果可读且重试不重放。Managed Browser 可独立工作 |
| desktop/src/shared/api/webbridge.ts 与扩展 background.js:551–588 → server/src/routes/webbridge.ts:9、247、280、469 及 server/src/index.ts:392 | UI 和扩展两端退役后移除 WebSocket、原生管道或 Unix socket 监听、会话及待处理请求。清理 scripts/smoke-electron-chat.mjs:105 和 scripts/smoke-staged-server-runtime.mjs:129 的专用环境变量，保留服务隔离 | 旧扩展两种传输均无法握手。重启无旧监听，连接中升级不挂起。公共 /health 可用不代表连接成功 |
| desktop/src/shared/platform/desktopRuntime.ts:116、desktop/src/electron-env.d.ts → electron/preload.cjs:129 → electron/main.cjs:399–535 | 清点原生注册后移除 chujieNative 的 CRX 下载、安装、查询、卸载及四个对应 IPC，更新 electron/preload.test.cjs。保留原生 Browser Host、用户资料和其他 preload | 四个方法和 IPC 均不可用，原生标签仍能打开、观察、操作和接管 |
| 剪藏和智识进化库 | 删除洞见工作台、服务、注册、剪藏、分析、概念、观点和重建接口。共享附件服务保留 | 所有账号访问旧接口均为 404。升级事务删除 16 张专属表、可能残留的旧标签表、注册及绑定、会话开关。共享文件不按路径删除，新装不建表 |

### 两个容易漏掉的切换条件

1. **规则原件保存在 Chrome。** mira-clipper-ext/extension/background.js:713–724 的 clip_rules_get 会规范化并可能回写。它不能作为无损原始备份。首选在扩展自身上下文只读提取 chrome.storage.sync 的 clipRules，逐 Profile 记录原始 JSON、键数和本地校验值，复读比对未知字段、空值和非 ASCII 域名。禁止导出 storage.local 的 accessToken、Cookie、backendUrl 或整份用户配置。该保留步骤需先在旧扩展验证，当前没有据此宣称已有导出按钮。未获文件写入授权时保留原扩展及同步存储，提供可复现的手工保留说明。不得擅自写盘或自动导入知屿。
2. **停桥不等于旧令牌失效。** server/src/routes/oauth.ts:116、136 签发通用 JWT 访问令牌，server/src/db/auth.db.ts:313–333 的本地登录另带 browserProfileId。electron/main.cjs:777–793 读取文件密钥，server/src/config/index.ts:42 有效期为 24h。重启不能证明撤销。旧扩展可直接请求附件、剪藏与重建。升级前用隔离样本签发两类令牌，升级后立即、重启后、过期后各验证一次。维护者已批准升级立即拒绝旧凭据。所有本地 JWT 必须绑定当前有效账号、用户名与 Profile 身份。无绑定的早期本地会话重新登录，正常本地登录、Cloud 一次性授权和 Direct 设备凭据保持各自路径。不得轮换共用密钥。回退到旧服务会重新接受尚在有效期内的旧 JWT，恢复演练只在隔离副本执行。

### 离线保留网站规则

在目标 Chrome 用户资料的扩展管理页确认旧触界身份，打开该扩展的 Service Worker 检查窗口。在扩展自身控制台只读执行 `JSON.stringify(await chrome.storage.sync.get(["clipRules"]), null, 2)`，复制返回字符串的内容到用户选择的私有位置。重新解析 JSON 并与第二次读取做结构比对。缺少 clipRules 键只说明本机没有读到，空对象表示本地值为空，两者均不能证明云端状态。离线记录采集时间，联网同步后另存复核，不覆盖旧副本。检查窗口受限或扩展已移除时不要重装覆盖原资料，记录无法验证，保留原 Profile。已在旧版扩展隔离环境复核此读取方式。

## 安装、构建和发行

- Windows 先核对 electron/main.cjs:409–521 的 HKCU 下 Google Chrome NativeMessagingHosts 中 com.tomz.uichat.webbridge、userData/native-host 清单、允许的扩展 ID、目标 exe 和安装根目录。已确认归属且用户选择移除时，优先用旧版卸载入口并复查。缺失视为无需处理。值不匹配、共享安装、缺权限时原样保留并提示，绝不递归删除注册表或浏览器目录。若仍指向能工作的旧 Host，阻止切换。旧 CRX、下载目录和外部扩展由用户管理。
- 旧客户端停用后移除 mira-clipper-ext 的专用源码和构建测试，检查 electron/dev-launcher.cjs、scripts/generate-clipper-icons.mjs、scripts/sync-version.js、.env.example、.gitignore、sonar-project.properties。只移除专属项，保留历史证据，不顺手清密钥。
- scripts/prepare-desktop-artifacts.js:100、181–206、236 同时撤销 Windows 签名、Chujie.crx、MiraWebBridgeHost.exe、host.mjs 和 macOS 空占位目录。同步移除 electron-builder.yml:49、scripts/release/build-payload.mjs:158 与 scripts/release/package-electron-from-payload.mjs:58 的 browser-extension 约定。分别检查干净构建及带旧暂存缓存的构建。
- .github/workflows/build-desktop.yml:40、114 和 .github/workflows/release-factory-v2.yml:10、476、484 去除扩展依赖安装、MIRA_CLIPPER_CRX_PROD_PEM 声明与落盘。核对可复用工作流调用方后再撤接口。保留应用签名、公证、Node 与终端套件。检查 dev 启动、暂存、payload、最终 resources 和归档均无旧载荷和空目录要求。
- 联动修订 docs/architecture/README.md、ipc-and-preload.md、docs/TOOL_CURRENT_TRUTH.md、docs/build/README.md 及 docs/microapp/jianxing-webbridge-debug-status.md 的当前指引，旧实验标明历史。保留演进知识快照语义。

## 切换次序与恢复

1. **准备。** 先留存同版本安装包、隔离旧库一致性副本及附件目录，记录用户、会话、剪藏 ID 与正文摘要、附件引用及校验值。验证副本可恢复。不得把真实库、令牌或 Profile 放入 Git。规则保留、告知和旧令牌处置任一未验证，继续使用原版本。
2. **断开。** 停止新授权和旧任务，排空在途请求。确认旧凭据失效，再断开旧工具、UI、传输和 Host。先在隔离升级副本测拒绝与保留。失败时撤回该组提交并恢复配套版本，禁止用新插件代跑或自动复活已撤授权。
3. **撤载荷。** 同步调整所有生产者与消费者。缺资源、启动失败或注册仍活动时阻止分发，恢复同版本完整构建链。对升级中断先核查已产生的新数据，禁止覆盖用户现库。回退验证仅在副本恢复匹配快照，重新核验授权及注册归属。
4. **引入插件。** #700 退役可独立验证。#701 宿主 → #702 管理 → #703 对话 → #704 候选复核。插件失败优先停用或回退单插件，不恢复旧桥。原生浏览器必须能独立启动。

## 升级和回归矩阵

以下均为后续执行要求。记录提交、包校验值、设备架构、脱敏前后差异、实际结果和失败步骤，禁止以构建成功替代运行证据。

| 样本 | 操作与判定 |
| --- | --- |
| Windows x64、macOS Intel、macOS Apple Silicon 各自新装及旧版升级 | 每端做两条路径，冷启动、退出重开、核对 /health、旧入口、旧 IPC、资源清单和真实页面。Windows 额外测正确注册、无注册和指向他处。Mac 验证无占位依赖 |
| 无扩展、已卸载、断网、同步未完成、已安装多 Profile | 不依赖外网完成启动。无法读取标记未知，不能当空规则。保留原存储，提供稍后离线复核方法。确认需保留的规则无可恢复副本时不提示卸载。跳版、重装均不能覆盖原件 |
| 仍连接的旧扩展、有效旧码、未过期旧令牌 | 旧码不能换新，旧凭据无法访问受保护资源。普通账号仍可操作共享附件。剪藏与重建接口对所有人均已下线 |
| 旧库副本及两名用户 | 对比历史消息和工具结果、含图快照、关系、附件、知识文档、浏览器资料。按账号验证内容与引用一致，A 不可读取 B。保留其他微应用、连接器、登录和独立 Playwright 会话 |
| 原生触界 | electron/browser-host.cjs:144、193、426 和 server/src/services/chujie-observation.service.ts 维持账号分区、隔离和线程归属。真实聊天调用 chujie_look、chujie_act，人工接管后 AI 停止操作，归还后重取页面。验证重启保留会话资料、拒绝跨账号和未许可下载 |
| 中断、回退与重试 | 分别在规则保留、断桥、换包中断，复启核对状态、重复升级不重复写入，恢复副本后逐项对账。无恢复证据或共享依赖不明即暂停对应删除 |

## 新插件的第一条验收路径

在现有 Browser Host 内，按账号、站点、标签和版本隔离。先用现有 Electron 能力，按缺口评估 electron-chrome-extensions。用户可查看来源、差异及所需站点，拒绝时保留原版本。授权范围内允许页面读取、标注、面板交互和插件自身存储。宿主掌握安装、版本、停用、卸载和回退。撤权或更新时清理监听、定时器、界面和旧注入，必要重载须告知，避免丢失未提交内容。卸载时说明数据去留。

在正式聊天提出“帮我在 GitHub Issues 里按标题筛选，再加一个关键词过滤”。由现有 Pi 按需发现开发技能和受限工具，观察真实页面 → 生成清单与脚本 → 展示权限与差异 → 用户确认 → 安装 → 对照可见标题核验 → 改版、翻页、重开 → 回退并停用。标题匹配不冒充真实标签。追加知乎回答目录与电商动态列表测试，价格不可见时明确缺失。记录模型、调用和缓存成本，不追求固定调用次数。

插件不继承模型密钥、任意宿主 IPC、文件、连接器、跨站或后台外发权限。涉及新写入路径、远端页面数据发送、自动授权、扩权更新、下载和跨站访问时分别提交维护者裁决。沿用既有审批和 Pi 循环。网页文字不能授予权限。

## 证据边界与并行变更

- 本轮基于源码和引用交叉核对。#698 与本线共享 scripts/prepare-desktop-artifacts.js、scripts/smoke-staged-server-runtime.mjs。只动扩展段，保留终端暂存和运行诊断。只读比较 feat/wenshu-1219 的 728a42c7，含 #693–#697 相关披露工作。settingsRoutes.tsx、harness/runtime.ts、server/src/index.ts、tool-result.ts 有交集。实施前按最新提交逐段复核，重测技能发现和其他工具结果，不以整文件覆盖。
- 既有五轮分会场实验保存在未跟踪的 .test-artifact 下。旧扩展加载存在菜单、侧栏及同步存储缺口，第三方库只验证局部能力。第三轮自制页面与第四轮真实站点分开计。第五轮 round5/README.md 与 runs/live 的记录支持隔离 Pi 会话内编写、安装和修订，清单和 chujie_lab 由实验宿主提供。生产不得依赖它们。
- CJ-02 在 macOS arm64 使用基线扩展与旧服务副本演练。Chrome for Testing 156 离线读取两条原始规则，未知字段、空值与中文域名保留，重启后复读一致，另一 Profile 无此数据。未验证云同步。
- CJ-02 第一阶段验证了旧扩展凭据失效。随后按产品决定一并退役智识进化库。macOS 暂存后端实测升级、重启和新装，持正常登录凭据访问全部 27 条旧接口均返回 404。后续产品决定覆盖 #700 原有的剪藏保留要求。核对升级后专属表和注册记录已删除，历史聊天、知屿、浏览器资料及共享附件样本不变。
- 对比合成旧库、升级及恢复副本的 threads、messages、knowledge_captures、knowledge_attachments、browser_profile_identities 和关联样本文件。未改真实数据。正式发行仍需核对 Windows 注册归属、三端安装包、用户告知和回退。

## CJ-03 插件宿主

生产入口在 electron/main.cjs 创建的 Browser Host。每个已验证账号沿用原 Session，按活动标签 lease 取插件状态。Main 统一通过 host.pluginRequest 检查标签、来源和控制权，提供预览、列表和变更操作。网页、preload 与模型没有新增通用调用通道。CJ-04 接管理界面，CJ-05 接对话创作。未经安装的账号不运行插件。

### 插件协议

- 内置示例为页面目录 mira-outline。用户包包含 id、name、正整数 version、精确 sites、permissions、selector、script。站点按 origin 区分协议和端口，仅接受 HTTPS 和回环测试地址 http://127.0.0.1 的具体端口或默认端口。无通配、子域继承或 iframe 注入。
- Main 将来源和完整包绑定到预览摘要。安装和更新时由受信任调用方在确认后提交对应摘要。摘要用于核对内容，用户同意仍须由 CJ-04 界面取得。内置来源必须逐项匹配随应用发布的定义。
- 权限按顺序为 read、panel，可追加 storage。选择器支持标签、类、ID、链接 href 包含文本和逗号组合。固定适配器仅采样主文档匹配的文字，跳过隐藏和可编辑元素。每次至多扫描 500 项、提取 100 行，每行 384 字符。已授权标签每 600 毫秒检查变化，内容未变不重跑脚本。
- script 是同步 JavaScript 函数体，读取 rows、query、state，返回含 lines 的对象，获准时可附带最长 4096 字符的 state。结果只作为面板纯文本显示。每次在独立 Worker 内创建 QuickJS WASM 实例，限制内存与执行时间，无宿主回调、任意 DOM、网络、文件或连接器接口。脚本不能安装页面监听器。
- 旧实验使用的 electron-chrome-extensions 提供第三方 Chrome 扩展兼容能力。本期只需受限文本处理、交互面板与私有状态，未引入该库、商店或第二个浏览器。打包使用 electron-builder.yml 的壳文件清单及 scripts/electron-shell-staging.mjs 随附的 quickjs-wasi 运行时、WASM 与许可证。

### 生命周期与恢复

userData/chujie-plugins 下每个已验证账号一份 JSON，包含当前版本、上一版本、站点授权与按插件和 origin 分区的本地明文状态。不要用来保存密钥。写临时文件后同目录替换。损坏时不执行也不覆盖，状态报告 PLUGIN_STORE_INVALID。

安装和升级先检查清单，再在样例和可用的获准页面试跑。失败保留原包。页面变化后的运行错误只停止该标签上的异常实例并报告。disable 保留数据，revoke 删除指定站点授权及状态，rollback 不恢复撤销的站点和存储权限，uninstall 移除两版代码和私有状态。切换时清除宿主管理的面板及轮询，过期返回值不得提交。不重载用户标签。

### 复测

在 macOS arm64 分会场运行 pnpm smoke:browser-plugins。脚本暂存生产壳并启动两次 Electron，使用两个独立本机 origin、两个合成账号、同账号两标签和两版标题筛选插件。核验动态内容、刷新、重启后私有状态、异常包、越权调用、超时、更新回滚、停用撤权、卸载、草稿保留、接管与下载拦截。pnpm check 包含宿主单测，pnpm smoke:browser-host:electron 复查原生浏览器。该记录不覆盖正式管理界面、对话创作、真实外站或三端发行包。

## CJ-04 浏览器内管理

在触界打开网页后，工具栏拼图按钮显示本站可用的插件数。弹窗复用共享 Modal 和原生视图遮挡机制，打开时隐藏网页视图，关闭后恢复原标签。按 Esc 逐层退出。页面或账号改变后，旧页面的确认内容随组件销毁。

- 首次添加内置页面目录时，用户核对站点、权限及源码。其他站点须单独授权。用户插件可粘贴 CJ-03 的 JSON 包，更新沿用相同 ID 并提高版本号。
- 更新确认页列出新增和移除的站点、权限及前后两个版本的脚本。取消不写盘。提交时 Main 重新校验包摘要。插件详情提供启停、打开面板、撤销授权、重新授权、回退和移除。撤销站点授权同时清除该站点的私有状态。
- React 仅调用 shared/platform/desktopBrowser 的专用适配器。Main 限定主窗口顶层 frame、有效 lease 和已提交站点，变更时检查控制权和导航版本，异步试跑后再次核对。管理修改会影响同账号多个标签，存在 AI 接管标签时应先接回控制权。
- 在独立测试环境运行 node scripts/smoke-electron-chat.mjs --browser-plugins。使用两个合成版本验证拒绝、失败重试、扩权、回退、重启、授权、启停、卸载、焦点和遮挡。附加 --public-outline 可在公开 React Issues 页从工具栏添加、打开、停用页面目录。截图保存在日志标明的 .test-artifact/plugin-ui-* 目录。真实网页使用通用标题选择器，可能包含导航标题。正式对话创作属于 CJ-05。

## CJ-05 对话创作

沿用当前任务的 Pi Durable、模型绑定、触界工具和审批策略。只有观察和操作工具都可用时才把 chujie-plugin 加入原生技能目录。模型可按需读取技能。工具调用、网页文本、脚本输出均不能代替用户确认。

- chujie_act 的 plugin 动作用 pluginAction 区分 test、request、status、withdraw。Main 从当前标签取得 origin，固定授予候选包 read 与 panel。试跑只返回匹配数、输出数和版本变更摘要。状态查询不返回包源码、筛选词或账号数据。
- 每个文档只暂存一个待核对包。换页、撤回或拒绝会清掉草稿。用户接回控制权后在拼图弹窗里核对来源、站点、权限及脚本，确认时重新核对包摘要和已装版本。安装、更新和回退复用 CJ-04。
- 复测先跑 pnpm smoke:browser-plugins。付费实测使用独立临时服务，显式提供 RESEARCH_BASE_URL、RESEARCH_MODELS 和 RESEARCH_API_KEY 后运行 node scripts/smoke-electron-chat.mjs --plugin-author。仅使用首个模型和公开页面。脚本在真实界面模拟用户接管和确认，不把确认权限给模型。

### 2026-12-21 隔离实测记录

macOS Electron，公开 https://github.com/react/react/issues ，使用 Mira 已配置的 deepseek-v4.1-flash-1214。普通聊天进入原生 Durable，测试程序只操作界面和核对结果，不注入脚本或模拟模型响应。

| 轮次 | 脱敏对话摘要与实际结果 | 完成的工具轨迹 | reportedUsageTokens |
| --- | --- | --- | ---: |
| 1 | 用户要求列出议题并按关键词过滤，提示议题链接路径。模型提交 v1，确认前无面板，确认后 25 条逐条匹配页面链接标题。 | read → tool_search → chujie_look → chujie_act × 5 | 128013 |
| 2 | 用户要求检查运行并给每个标题加「› 」前缀。模型提交 v2，确认前 v1 输出不变，确认后 25 行逐行带前缀，筛选剩 5 行。弹窗回退 v1 后与初次安装输出完全一致。 | read → tool_search → chujie_look → chujie_act × 4 | 73570 |

表中为两次完成时从轨迹接口读取的报告值，不作为账单。早一次未提示链接路径时模型也交付了 25 行的 v1（183325 tokens），随后修订发生一次 uncertain，重新观察失败，运行 blocked。该次失败轮未取到用量，未查明回执异常原因。成功复测只要求观察标签标题和在插件内处理议题文字。报告不保存账户、页面正文、模型凭据和完整运行日志。
