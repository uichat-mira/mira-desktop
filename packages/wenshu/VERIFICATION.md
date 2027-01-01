# WS-02 独立服务验证

2026-12-19 · [#675](https://github.com/uichat-mira/mira-desktop/issues/675) · 基线 44a135b4。四轮恢复点依次为 160fe1c9、05b63c24、7f249f9b 和本文件首次提交。第四轮包含前三轮的格式化、中文字体、目录和进程清理修正。未接管桌面入口。

## 复现与口径

按 README 安装并设置两个程序路径。Mac arm64，Node 26.13.1、Python 3.11.16、LibreOffice 26.8.3.1。SDK 1.29.0、Zod 4.4.3、PptxGenJS 4.0.1。直接 Python 版本见 requirements.txt。

```sh
node --test test/word.test.js
node --test test/sheets.test.js
node --test test/slides.test.js
node --test test/pdf.test.js test/protocol.test.js
WENSHU_KEEP=1 pnpm test
```

T2 使用 SDK 客户端连接真实 stdio 进程，核对内存 transport 同一工具清单、取消、断开、缺解释器、非法参数、路径越界、目录链接、拒绝覆盖和失败清理。仓库内五组通过 18.18 s，独立目录安装后五组通过 25.93 s。根 pnpm check 通过，直接用包测试覆盖 JS 和 Python，Ruff 通过。

T3 由当前会话操作独立客户端，读取文本与真实页面，调整输入及实现后复验。主会场本地证据在 .test-artifact/ws02/model 和 release 下。DSH 两个模型路由均缺凭据，未完成独立外部模型自主调用测试，无模型账单数据。以下耗时为单次客户端调用，Token 为 o200k_base 对紧凑 JSON 的 name 和 arguments 计数，排除提示、工具定义、结果、图片及重试。

| 题目 | 对照 WS-01 的实测与限制 |
| --- | --- |
| W1 | 中文收入 120、成本 80、毛利 40、毛利率 33.3%。生成 221 ms / 75 tokens。首次导出中文缺字，私有配置引用系统字体后 PDF 回读、目视均正确。 |
| W2 | 旧版缺少图文目录。沿用 chart.png。新增标题缓存与书签，导出可见目录和正文，未验证 Word 客户端自动刷新页码。图文副本通过 Anthropic OOXML 验证。 |
| W3 | split.docx 跨加粗 run 的 30 days 改为 45 days，保留批注、删除、插入。110 ms / 41 tokens。Anthropic validate.py --original split.docx --author WS 通过。重复目标拒绝。 |
| X1 | 原 base.xlsx 填 C2:C1001，144 ms / 38 tokens。另用 2444 ms 重算 1000 格。自动化逐格核对等价样本，合计 40000。 |
| X2 | 原候选工作簿重算 1004 个公式，2306 ms。保留跨表和 1 张图，Summary 回读 40。原表打印分页切开图表，未修复模板排版。创建新图表需宿主脚本。 |
| X3 | 原四表样本重算 8 个公式，1431 ms。FCF 30，平衡差 0，DCF 382.5。另用 MCP 新建简化模型。除零中止，不发布结果。未验证多期模型。 |
| P1 | 单页利润介绍 243 ms / 59 tokens，标题、正文和页码均为对象，预览可读。 |
| P2 | 三页共用品牌版式，逐页查看标题、品牌、正文、页码。对象无越界。复杂图表及多版式创作需 PptxGenJS 脚本。 |
| P3 | 原 source.pptx 第三页 Template 改 Launch，229 ms / 35 tokens。只有 slide3.xml 内容变化。单文本片段替换，未验证复杂重排。 |
| F1 | ReportLab 创建简报 247 ms / 35 tokens，文本和一页渲染正确。未验证长文分页。 |
| F2 | 14 pt 字段值完整但图像截断，改为 7 pt 后全名可见。修正 203 ms / 33 tokens，预览 832 ms / 22 tokens。合并仍可读取字段，拆出普通页正确，同名字段拒绝。仅验证文本框。 |
| F3 | 原两页表格提取 483 ms / 20 tokens，Q1/Q2 北区销售 120/121。保留矩阵和空位，跨页表头语义仍需调用者判断。 |

静态公式检查与实际重算分别执行。计算引擎为 LibreOffice，未经 Microsoft Excel 交叉验证。仅有 MCP 的客户端目前无法组合全部库能力。宿主脚本方案沿用现有执行权限，本卡没有开放新执行入口。外部模型、复杂排版与纯 MCP 能力范围仍待验收。

# WS-03 内置 MCP 与安装包验证

2026-12-19 · [#676](https://github.com/uichat-mira/mira-desktop/issues/676) · 宿主接入 08e0a010，打包与公式修正见本节首次提交。

## 主会场真实对话

从隔离配置调用打包后端的 /proxy/chat/default，使用主会场已有对话模型与合成季度数据。测试结束后清除隔离库中的临时接入配置。没有改动用户的日常授权。

- 首轮模型将文字标签作为公式，又尝试原地重算。工具拒绝覆盖，模型仍给出了未验证工作簿的链接。现在 xlsx_create 对含公式的新表默认先经 LibreOffice 重算，逐格验证成功后才发布。仅显式 draft=true 允许跳过。加入错误公式拒绝发布的回归用例。
- 复跑由主智能体生成 report.docx、sales.xlsx、intro.pptx，Child 创建并回读 summary.pdf。持久化回复有四个工作区链接。独立回读确认收入 120、成本 80、毛利 40，工作表“核心数字”B4 保留 =B2-B3 和缓存值 40，幻灯片三个对象无越界。已查看四份渲染预览。未在桌面逐个点击链接。
- 复跑耗时 43.55 秒，主会话与 Child 共 8 次模型响应，合计 76,141 tokens，含缓存读取 31,232、输出 2,595。两轮提示不同，不能据此比较性能。此处统计整轮对话，不能与 WS-02 的工具输出计数直接比较。真实模型仅跑了上述组合任务。

## macOS arm64

- pnpm check 通过。服务端 8 个文件 76 项、桌面连接器 11 项通过。
- 本地未签名 0.107.1 DMG 校验、只读挂载、复制、卸载后，逐一比对后端、独立入口与工作进程资源。隔离启动 Electron，健康检查 2157 ms，自检 ready，agentEnabled 为 false。
- 使用主机 uv 缓存和外置 LibreOffice 26.8.3.1，在新数据目录执行 WENSHU_SMOKE_INSTALL=1 node scripts/smoke-staged-server-runtime.mjs "$RESOURCES"。启动未自动安装或授权。安装锁定依赖、自检、授权与撤销通过。冷启动曾超过 10 秒，已调整自检超时。
- 将 WENSHU_TEST_NODE 和 WENSHU_TEST_ENTRY 指向安装包 Resources 下的 node-runtime/node 和 server/wenshu-mcp.cjs，指定 WENSHU_PYTHON 与 WENSHU_SOFFICE 后运行 pnpm --filter @ui-chat-mira/wenshu test。协议与取消、Word、千行公式与 DCF、演示文稿、PDF 共 5 组通过。

未验证无预装依赖的全新操作系统、macOS x64、Windows x64、签名及公证。技能体系另行处理。

# WS-04 旧工作台退役与升级验证

2026-12-19 · [#677](https://github.com/uichat-mira/mira-desktop/issues/677) · 回退点 a061d7fb。

## 调用方和依赖

- 删除 OfficeSuite 卡片、设置路由、调试页面和前端专用 API，移除后端 11 个 HTTP 入口、四个旧工具及处理器、专用安装器和工具副本。四份只依赖旧工具的内置技能随包退役，没有添加替代技能或旧版适配器。
- 聊天输入框的技能建议改用通用目录。通用目录原由旧安装器挂载，改由同一鉴权路由组直接注册。保留用户导入、资源读取和启停。未操作实际用户目录。
- 服务端移除 docx、exceljs、@types/exceljs、pptxgenjs，xlsx 仅供 document-readers.test.ts 创建样本。文枢包使用固定版本 pptxgenjs，日志归档仍用 adm-zip。通用 read 保留格式识别和授权指引。office_export 是文枢 MCP 的格式转换工具。
- [#629](https://github.com/uichat-mira/mira-desktop/issues/629) 中两份旧文枢脚本依赖已删除的包和工具 ID。改由治理测试覆盖 Main、Child、拒绝写入和四格式交付，由独立测试覆盖修订、金额重算、模板替换及 PDF 编辑。其他 Durable 烟测入口保留。本轮没有再次调用外部模型。

## 主会场 macOS arm64

- pnpm check 通过。服务端 208 项加微应用路由 6 项通过，桌面 45 项通过。另跳过 Windows Vivliostyle 两项及缺少 pdftotext 的通用读取一项。11 个旧接口通过鉴权后均返回 404。通用目录未登录返回 401，登录后返回 200。
- 从未签名 DMG 复制应用，隔离启动 Electron，连接器就绪且授权关闭。检查 app.asar 和 server.cjs，office-suite、officeSuite、wenshu-office 和四个旧工具 ID 均为零，builtin~wenshu 仍存在。旧工具及四个技能目录下的文件数由 55 降至 0。server.cjs 从 20,895,245 降至 15,816,720 字节。DMG 从 305,027,473 降至 302,665,420 字节。
- 新数据目录用主机 uv 缓存和外置 LibreOffice，安装、自检、授权与撤销通过。另用 WS03 安装包建立隔离数据，保留同一数据库、测试密钥、用户技能、私有 Python 环境和工作区，切换 WS04 包内后端。首次测试因脚本每次生成新密钥导致启动失败。固定测试密钥后无须重装，原授权保持关闭，技能目录与文件读取通过。
- 用 WS04 包内 MCP 回读上轮真实模型生成的四个合成文件，逐一核对 SHA-256 不变。Word、PDF、PPT 均含 120、80、40，Excel 保留 =B2-B3 和缓存值 40。独立包与 DMG 内入口分别执行 5 组测试。未验证真实用户资料迁移、桌面点击、macOS x64 或 Windows x64。

## WS-06 第一轮 · 2026-12-20 · #679

基线 73808436，macOS arm64，Node 26.13.1，Python 3.11.16。隔离环境通过 uv pip install --only-binary :all: --require-hashes -r requirements.lock 安装。IronCalc 0.9.1 的 CPython 3.11 wheel 在 macOS arm64、macOS x64、Windows x64 分别为 3321473、3426005、3451484 字节。仅首个平台实测，安装后新增文件合计 8875025 字节。WS05 渲染资源另计 15.11 MiB。未测安装包差值。

- 在包目录设 WENSHU_PYTHON 指向隔离解释器，执行 `WENSHU_SOFFICE=/nonexistent node --test test/sheets.test.js`，3 组通过。千行、跨表、图表、共享公式、中文工作表和过期缓存均走 stdio。DCF 510 → 892.5，NPV 按两笔独立贴现值核对。错误值、错误同名文本和外部公式分别验证。数组与数据表公式拒绝重算。
- 配置真实 LibreOffice 后，包内 pnpm test 7 组通过。server 目录 pnpm exec vitest run src/wenshu/builtin.test.ts 两组通过，含内置建表、引擎核对及文件引用。根目录 pnpm check 通过。整组自检仍需要 LibreOffice。
- 隔离对照使用 office2pdf 0.12.1（Apache-2.0），arm64 CLI 77370848 字节，strip -x 副本 64781496 字节，未加入发行依赖。对照 sheets.test.js 的千行样本，对原件与仅替换 xl/charts/chart1.xml 的副本执行 office2pdf。副本用 openpyxl NumData 将 Sales!A1:A4 的 120、121、122、123 写入系列 numCache。两份均返回成功、28 页，第 28 页原件空框，副本显示四根柱子。仅验证该系列，未验证通用图表缓存生成与失效处理。
- 主会场 .test-artifact/ws06 下 cache.py、visual.py、pdf/ 及 compare.jpg 保留对照与逐页栅格。8 份输出 64 页通过非空检查。非空不能证明排版正确。未完成无 LibreOffice 的内置启动、全部版式保真及三平台安装验收。

## WS-06 第二轮 · 2026-12-20 · #679

基线 85cacc19，macOS arm64，Node 26.13.1、Python 3.11.16。采用按需安装，50 MiB 限额用于主安装包增量。下述结果取代第一轮的转换器选型与自检结论。

- 通过既有安装动作获取 office2pdf-python 0.4.1（Apache-2.0，绑定 office2pdf 0.9.1），不携带原生 CLI。Python wheel 下载字节数按 PyPI 元数据分别为 macOS arm64 30157075、macOS x64 30126346、Windows x64 29509802。首个平台隔离安装后模块与元数据 75145182 字节。另两平台仅核对发行物和哈希，未做运行验收。
- 生产 Vite 输出相对 WS05 前从 72060021 增至 87905773 字节（+15.11 MiB）。渲染资源和 server-bundle 均无 IronCalc 与 office2pdf 二进制。未测签名发行安装包差值。
- 根目录 pnpm check、node server/build.js 通过。配置 UV_CACHE_DIR、UV_PYTHON_INSTALL_DIR 后执行 WENSHU_SMOKE_INSTALL=1 node scripts/smoke-staged-server-runtime.mjs。干净配置首次检查报告缺少 Python，显式安装后状态 ready，默认未授权，授权和撤权通过。
- macOS sandbox-exec 禁止读取和执行 /Applications/LibreOffice.app，验证系统 soffice 不可访问。WENSHU_PYTHON 指向按锁文件安装的解释器。独立测试通过 WENSHU_TEST_NODE 和 WENSHU_TEST_ENTRY 指向 .artifacts 下的 node-runtime/node 与 server-bundle/wenshu-mcp.cjs，包内 node --test --test-concurrency=1 test/*.test.js 8 项通过。server 目录 pnpm exec vitest run src/wenshu/builtin.test.ts src/agent/durable-runtime/governance.test.ts 22 项通过，含本地 Pi 模拟模型调用。desktop 的 Connectors 和 workspace-files 共 21 项通过。
- 主会场 .test-artifact/ws06/nolo 下报告、合同、演示、千行图表、表格导出共 34 页，逐页栅格非空，关键页对照见 rendered.jpg。报告保留目录、中文与插图，合同显示修订后的 45 天，三页承接母版，表格有内容与边框。无缓存跨表图表第 28 页含四根实色柱，输入仍无缓存。错误公式及损坏文件不交付。未覆盖所有 Excel 图表或复杂字体版式。

## WS-07 · 2026-12-20 · #680

主会场 macOS arm64，基线 1abe8a6c。工具数 17 → 21。新增 4 项只读。源代码与打包入口均通过包内协议回归 9 项，内置连接器及 durable-runtime/governance.test.ts 共 22 项通过，pnpm check 和打包服务烟测通过。测试在主会场 .test-artifact/ws07 保存日志和合成样本。

- 构建用 node server/build.js。独立验证设置 WENSHU_PYTHON 为 WS06 锁定环境，WENSHU_TEST_NODE、WENSHU_TEST_ENTRY 指向 .artifacts/node-runtime/node 和 .artifacts/server-bundle/wenshu-mcp.cjs，在 packages/wenshu 运行 pnpm test。test/professional.test.js 通过 MCP 取得示例并由测试宿主执行。验证图表、公式、样式、表格、页面渲染，检查过期缓存、计算错误、越界、损坏文件、额外命令参数和越权路径。SDK 与快捷工具共用模块，打包后 pptx-sdk.cjs 731927 字节，deck.cjs 2416 字节，原单入口约 696 KiB。未测完整安装包差值。
- 隔离真实模型 deepseek-v4.1-flash-1214，通过打包服务对话接口，禁用系统 Office 访问。第一次在 SDK 去重前运行，99.4 秒。模型通过宿主脚本修复越界标题并导出 PDF。独立回读原文件字节未变、中文标题与图表在页内，四季度数据完整。page_preview 生成图片，因模型不接收图片，宿主投影返回错误。人工复核渲染图，未验证模型视觉能力。
- 去重后再次构建，同模型 26.2 秒。工具发现 → 运行时、示例、指南 → 宿主写入和执行 .cjs → 验证并返回工作区链接。回读 trend.pptx 为原生 LINE_MARKERS，内含 Excel 工作簿，Q1–Q4 为 18、32、46、75。未在 Windows 或 Intel Mac 运行。独立客户端自行提供执行环境。
