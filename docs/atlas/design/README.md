# 知屿 · Atlas 工作台设计

DSK-036 / ATLAS-04A · 第一版评审稿 · 2026-12-08

- 任务合同：[#597](https://github.com/uichat-mira/mira-desktop/issues/597)
- 技术基线：dev `e9c7891b76b6361b77549b155a1124e350ec4c0f`（ATLAS-02 已合并）
- 依赖：[ATLAS-03 #596](https://github.com/uichat-mira/mira-desktop/issues/596)；后续实现 [ATLAS-04B #598](https://github.com/uichat-mira/mira-desktop/issues/598)
- [交互原型](workbench.html)：下载 HTML 至本地，用浏览器打开；不需要启动服务，不读取本机文件，不持久化，不接模型。所有数据、检索片段及任务状态都是合成演示。顶部评审工具条、模拟任务完成、场景切换均不是生产 UI。

**产品主张：人类组织知识，智能体寻找知识，知屿提供知识。** 不是另一个 RAG 聊天室，也不是索引运维控制台。

## 1. 首屏与信息架构

在现有连接器「内部」目录中新增知屿 Atlas 导航项，保留旧知识库及其入口；现有 ConnectorCatalog 的内部项只是导航，不得标成已连接 MCP。提议独立路由 /atlas（待设计批准与实际路由确认）。使用 AppPageLayout、PageHeader 及其统一页边距和宽度，复用现有主题与共享组件。标题、说明、右侧精简索引摘要，下方三页签：**资料 / 检索测试 / 设置**。不在首屏放模型设置、数据仪表盘、技术术语或生成问答。

### 资料（默认）

![全部资料](preview/01-library-light.png)

左列约 210px：全部资料、集合列表、文档数、新建集合；集合禁用仍在管理导航中，明确停用。主列：集合名称/说明、文档名称搜索、索引状态筛选、导入资料、文档表格。行显示名称/类型、集合、索引状态、版本、更新日期和更多操作；状态以文字+点表达。全部资料的数量包含未删除但已排除的文档；MCP 的可访问集合统计另有含义，不能混用。

- 新建/编辑集合：名称、说明、标签。集合有非删除文档时不能删除；提示先处理其中资料，不提供隐式级联清空。
- 集合停用、启用与文档停用、启用是管理操作；停用立即退出 MCP 检索/阅读范围，原文仍可由管理面访问。启用可能需要重新索引。不要把停用称作删除。
- 删除文档须确认：删除知屿内原文与版本记录、立即停止消费，派生索引可能延后重建；不删除原始外部文件，不承诺安全擦除。
- 首屏不存在每份文档的单独任务进度百分比；当前任务是跨文档的索引代构建。

### 原文阅读 / 编辑

![原文阅读](preview/02-document.png)

点击文档标题，在主区进入原文阅读，不打开新窗口；左导航保留。标题、集合、媒体类型、版本、索引状态、来源路径与更新时间。提供编辑、版本记录、更多操作。使用共享 Markdown 安全渲染、MarkdownEditor 或纯文本阅读编辑；不执行文档内 HTML/脚本，不自动加载外部资源。编辑未保存离开时正式实现需确认。内容变化后版本增加、旧片段不可消费，资料回执与索引状态分开展示。仅标题变更不虚构新的内容版本。版本记录为只读历史，不提供一键恢复、跨集合移动等尚无接口的操作。

### 导入

![导入资料](preview/03-import.png)

主操作只有导入资料。Modal：选择文件、目标可用集合、确认导入；默认选择当前可用集合，否则由用户明确选择。首期 MD / MARKDOWN / TXT UTF-8；拒绝不支持格式、不可读文件、超出经工程确认的限制。多个文件逐项调用真实管理接口，区分保存成功与索引待处理；部分失败保留成功项，结果列出失败文件及原因并提供重新选择，仅重试失败文件。原型使用合成文件选择，真实 OS 文件选择、UTF-8 解码、限制及重复文件身份策略属于 #598 设计落地的接口前置。未经授权不得扫描文件夹或读旧库。

原文先保存；没有模型时只保存并明确提示。已有显式模型配置/外发授权时，资料保存后宿主驱动已存在的原生索引入口，具体驱动协调见第 5 节。不要求用户填写切片参数。

### 检索测试

![检索测试](preview/04-search.png)

独立于 Agent 的检索试验台；默认全部可用集合，指定集合可多选（选 1 个即单集合），无有效选择不得提交，范围失效不得自动扩大。查询与返回片段数（默认 8，最大 20），Enter 提交。结果按引擎实际全局排序；每条含文档、集合、版本、片段和来源入口。右侧摘要展示实际范围、排序、Rerank 状态、耗时、索引版本、生成调用数；高级详情可以展开实际 lexical/vector ranks、RRF score、各耗时及缓存统计，不把分数换算成准确率或百分比。没有真实响应不显示数字；原型检索是本地合成字符串演示，不是检索质量证据。

![来源定位](preview/09-source-location.png)

点击查看来源，以当前 documentId、chunkId、documentVersion 和 startOffset/endOffset 验证范围并定位原文，返回原查询和范围。片段预览截断明确标示；全文超限须提供可续读边界（ATLAS-03 待确认），管理面可在合法边界内读取完整原文。若文档已编辑、停用或删除，显示来源已变化并建议重新检索，不显示旧片段；管理入口仍可按管理权限查看当前原文。不能用管理读取绕过检索访问限制。编辑查询后清空上次结果或标明旧查询，避免将旧响应归到新查询；取消/并发请求需防止迟到响应污染。

### 设置

![目标模型失败与索引任务](preview/06-settings-failed.png)

单列分区，非卡片堆叠：
1. **索引模型**：Cloudflare Workers AI / OpenAI-compatible，实际模型标识与维度、必要供应商配置、受保护凭证引用、明确外发授权。测试连接仅在授权后使用合成文本。测试通过不等于索引已生效。模型配置与目标指纹、已生效指纹分离。
2. **索引与任务**：目标/已生效模型、当前可检索性、待处理、原生任务与业务回执的组合。重新构建、运行/恢复、取消、失败重试以真实 API 为准。模型变更确认后请求完整重建，失败保留最后有效代但不保证当前 provider 可使用该代。不得自动切回旧模型或混用向量。
3. **重排序**：可选，目前未配置；只有真实可验证的 provider 和合同存在后才允许启用。否则保持基础混合排序，不虚构重排成功。
4. **MCP 接入**：独立 stdio 客户端启动，共享数据库；ATLAS-03 确认实际 command/args 后生成可复制配置（不含明文凭证）、本次连接测试和三个实际工具的发现。未测试显示未测试，不显示常驻在线、连接数或公网地址。
5. **存储与隐私**：展示实际数据位置、库身份、schema 版本、存储量；只读展示，路径选择/迁移/删除整个库属于后续明确决策，不能从 UI 暗中初始化第二个数据库或读旧 RAG。外发授权关闭后不启动模型调用，原始资产仍可管理。凭证不进入普通日志、URL、renderer 可读配置、MCP 返回或复制内容。

## 2. 视觉与响应

![未配置模型](preview/05-no-model.png)

![深色](preview/07-library-dark.png)

![800px 窄窗口](preview/08-library-narrow.png)

- 基线采用仓库现有 warm-neutral 语义 token（surface-primary / soft / secondary / elevated、text、border、primary、success、warning、danger）；原型静态值从 colorThemes.ts 的 light/dark 对应角色抽取，生产不得硬编码这些值。适配所有现有主题。主色仅用于主操作、焦点和当前页签；标题沿用现有 serif 角色。
- 桌面主布局约 1180px 最大内容宽；1280px 与 800px 原型走查；狭窄窗口优先保留名称、状态和操作，表格区域自身滚动；740px 以下集合区域可折叠/换行，检索摘要下移。生产不新增一套全局导航或独立主题。
- 使用共享 Button / IconButton / Input / Select / Table / FileIcon / StatusIndicator / Modal / Alert / Result / Skeleton / DropdownMenu / MarkdownEditor。旧 KnowledgeBaseSidebar / DocumentTable 的纯 UI 模式可借鉴，不复用旧 RAG hook、mock、请求或 wizard。原型为静态 HTML/CSS/JS 交互，非这些组件的真实实现。
- 焦点可见、页签键盘左右切换，语义 label、表头、dialog、取消/确认操作、状态文字不只靠色彩。生产补完整焦点恢复、关闭浮层、键盘走查、i18n 文案及真实 Electron 缩放/长标题。原型不声称完整 WCAG 合规。

## 3. 数据状态映射（不是新状态机）

| 真实来源 / 判定 | 界面含义 | 允许的操作 / 禁止误导 |
|---|---|---|
| DocumentRecord.status active；documentIndexStatus indexed | 已索引（当前版本存在于活动代） | 阅读；是否可检索另由 provider 与活动代指纹决定 |
| active + pending | 待索引 | 已保存；不显示已可检索 |
| 文档 disabled 或集合 disabled；indexStatus excluded | 已排除 | 管理阅读/启用；MCP 不可消费 |
| deleted | 已删除 | 默认不列出，不从缓存重现原文 |
| 无 provider / 未授权 | 尚未配置模型 / 未授权外发 | 原文管理可用；阻止模型请求、检索和任务执行 |
| activeGeneration null | 尚未建立索引 | 配置后请求并执行；不称为空搜索结果 |
| activeGeneration.stale | 部分资料待更新 | 只展示有效版本结果；不是全部索引损坏 |
| providerDescriptor fingerprint 不匹配 activeGeneration | 当前模型与索引不兼容 | 显式重建/修复配置；不得偷偷降级 |
| indexTarget 与 activeGeneration 不同 | 目标已变，尚未生效 | 同时显示两者；旧代保留不等于当前检索可用 |
| IndexJob queued | 等待执行 | 运行队列；不显示原生 running |
| dispatched + nativeTask null | 等待投递确认 | 恢复/刷新；不编造 task ID 或进度 |
| nativeTask pending / running / waiting / sleeping / completing | 原生任务的实际阶段 | 依据真实执行所有权开放取消或继续；不另建轮询调度器 |
| business succeeded + native 非 terminal | 索引已发布，任务正在收尾 | 不重新提交，不回滚原子发布 |
| terminal completed + succeeded | 完成 | 展示真实回执与 generation |
| terminal failed + failed | 更新失败 | 脱敏原因；当前指纹匹配且允许时显式 retryJob |
| terminal aborted + failed/CANCELLED | 已取消 | 原代保留；重试是新 attempt |
| 已发布后迟到取消，业务 succeeded + native aborted | 已发布，取消未撤销 | 分别显示回执和终态，不误报回滚 |
| 目标已废止、源变化或跨进程 CONFLICT | 旧请求失效 / 资料变化 / 其他进程正在处理 | 刷新实际队列；禁止重复派工或强制抢占 |
| 数据库身份、schema、完整性异常 | 无法安全打开资料库 | 阻止写入/新库替换；显示错误和安全恢复指引 |

索引总览读取 indexStatus()，任务真实状态通过 inspectJobs()。不把 integrityCheck 高频轮询当轻量状态接口；管理面需有低成本读取和稳定快照。原型场景覆盖正常、空库、无模型、重建、失败、投递前后及取消；其余组合为设计合同，尚非原型已全部模拟。

## 4. 操作与错误映射

| 操作 | 已有可复用 API | 生产交付要求 |
|---|---|---|
| 集合创建/编辑/启停/删除 | manager.createCollection/updateCollection/setCollectionStatus/deleteCollection | 非空删除 CONFLICT；管理集合列表须含 disabled，不能只用 reader.listCollections |
| 文档列表/阅读/版本 | manager.listDocuments/documentVersions | 管理范围可读排除资料；列表只传必要元数据、详情按需获取，不全量把 content/normalizedText 送 renderer |
| 导入/编辑/启停/删除 | manager.importDocument/editDocument/disableDocument/enableDocument/deleteDocument | 逐项真实回执；保存版本检查；限制、文件身份及错误映射须确认 |
| 请求/驱动/取消/重试 | requestIndex/runNextJob({signal})/retryJob/inspectJobs | task owner 和业务目标 fencing；新 attempt，取消不能回滚有效代 |
| 检索 | reader.search({query,scope,limit}) | 范围精确、实测 score/ranks/timings/meta、stale；无模型时明确报错 |
| 来源 | reader.read({documentId,chunkId,maxChars}) | 校验当前版本与区间，截断/续读协议待 03 明确 |
| Provider | openAtlas({dbPath,provider/env})，providerDescriptor，indexStatus.indexTarget/activeGeneration | 独立配置输入、受保护凭证、明确授权；验证无效配置不得将数据面伪装为空库 |

错误：
- INVALID_ARGUMENT：定位具体字段，保留已输入内容；NOT_FOUND：资料/版本失效，重新加载；SCOPE_NOT_ACCESSIBLE：明确指出不可用范围，请重新选择。
- EMBEDDING_NOT_CONFIGURED：进入模型设置，原文仍可操作；INDEX_NOT_READY：请求/恢复索引；INDEX_FINGERPRINT_MISMATCH：显示目标/已生效指纹，不混用。
- EMBEDDING_FAILED / NATIVE_TASK_FAILED / INTERRUPTED / CANCELLED：展示真实脱敏失败或取消回执和可行重试；SOURCE_CHANGED / INDEX_REQUEST_SUPERSEDED / INDEX_TARGET_SUPERSEDED：刷新目标与后继请求，不复活旧 attempt。
- CONFLICT：明确冲突原因（非空集合或其他执行者），保持现有资料；DATA_INTEGRITY / DATABASE_IDENTITY_MISMATCH / UNSUPPORTED_SCHEMA_VERSION：阻止不安全操作，不自动重置库。
- 所有错误用户可见，详情只显示安全脱敏数据。正常结果为空、错误和未执行必须区分。

## 5. 待确认接口与边界（04B 不得自行猜测）

| 缺口 | 归属及处理 |
|---|---|
| MCP 正式入口/Schema、续读 cursor/offset、查询取消、结果/错误结构 | #596 先交付并核对。当前 Reader.read 只有 maxChars，没有 offset；原型原文定位为合成示例。不得发明真实续读参数。查询取消若未提供必须只忽略迟到响应，不能宣称已取消远端。 |
| 管理集合列表、文档轻量列表/详情、版本检查、批量导入身份/失败回执 | #598 实施前确认最小管理接口，在独立 Atlas 边界内复用实际 Store/Manager；禁止 renderer 直读 DB 或搬旧 RAG。管理读与 MCP Reader 访问语义不同。 |
| Desktop 安全配置和显式 DB 位置 | #598 提议复用现有本地服务/请求与配置机制；需核实凭证所有权、受保护存储、启动参数注入方式和数据路径，重大边界取舍交维护者。当前没有完整 Desktop 配置服务；不能把 env 示例当可直接写入 renderer 的配置。 |
| 资产保存后的自动索引驱动 | #598：宿主只在当前配置、已明确外发许可下驱动既有 runNextJob；单一 owner、并发 CONFLICT、原生 inspectJobs，重启/恢复通过现有入口。不得建立第二个 scheduler、lease、心跳或默认常驻守护进程。驱动生命周期、应用退出取消与关闭窗口是否继续执行需由维护者确认。 |
| 模型配置测试、切换与未授权 | #598：连接测试使用获授权合成文本；确认保存配置、显式 reopen/重新绑定 provider，再 requestIndex；失败不改变活动代。未配置/失效时显式 management-only 访问（provider:null），清楚暴露配置失败，不能静默替代真实模型。 |
| Rerank | #596 可选，未验证保持 not_configured。无真实合同不显示可用配置。 |
| 跨平台打包、实际成本/性能、真实模型/客户端 | #599 承担真实证据，不用原型截图代替。 |

本设计不变更 Atlas/Pi 运行边界；新入口不与 AGT-091/092 抢占旧 RAG/Agent 消费层。禁止改动旧知识库、生成式 Agent、权限审批、自动化流程、模型代理或打包。实施仅能在 #597 批准且 #596 所需接口交付之后开始。

## 6. 04B 验收清单

- [ ] 实际 Electron 从连接器内部进入独立知屿；旧知识库和其消费者保持可用。
- [ ] 无模型可创建集合、导入、阅读/编辑、版本查看、管理停用/启用及明确删除；不支持的文件和部分成功逐项可回看。
- [ ] 管理与独立 MCP 使用同一数据库身份/索引；文档编辑后旧版本、停用、删除立即不再消费；管理可读已排除原文。
- [ ] 已索引与可检索分别正确，目标/活动模型、原生状态与业务回执不混淆；索引失败、取消/恢复/重试、切换模型均走真实机制。
- [ ] 未明确外发许可不调用模型；安全配置和连接测试、密钥/路径权限、错误脱敏有实证。
- [ ] 检索全部/单/多集合、显式无效范围拒绝、无命中/错误、来源版本定位与截断；真实耗时/排序/重排状态，不生成回答。
- [ ] 明暗主题、现有主题切换、宽窄窗口、键盘焦点、长标题、未保存退出确认与危险操作均满足批准设计；截图对照及实际运行操作证据。
- [ ] 相关 T1/T2/T3 证据与候选 SHA 绑定；未以 mock、虚构状态、截图或 CI 通过代替实际功能验收。

## 7. 本轮验证与待裁决

Mac Chrome headless / Playwright Core 1.64.1；使用独立浏览器上下文，不访问网络或现有用户资料。原型交互验证通过：8 份合成资料，标题筛选，停用集合管理阅读，编辑后版本与索引状态，导入部分失败，检索指定范围及空结果，来源标记及返回检索，未配置模型限制，任务失败/重试/取消，明暗、800px 横向布局、空库新建集合；无 JS pageerror。截图为原型真实渲染（9 张），非 Electron 产品验收。

当前待维护者批准：三页签+默认资料布局、独立入口与旧页并存、目标/活动代状态措辞、宿主索引驱动及配置/外发边界。未实际运行 Electron、真实 API/MCP、云模型、全仓测试、打包；纯设计变更不要求这些验证，交给 #598/#599。未关闭 #597，未开始 #598。

复现（从仓库根目录；显式指向已有 Playwright Core 和本机 Chrome，不新增生产依赖）：

```sh
PW_CORE=/path/to/playwright-core CHROME_BIN=/path/to/chrome node docs/atlas/design/verify-prototype.cjs
```

默认验证截图写入 .test-artifact/atlas/design/preview；只有设计评审截图已归档。
