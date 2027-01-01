---
status: planned
owner: runtime
last_verified: 2026-12-19
doc_type: research
canonical: false
---

# 文枢 WS-01 选型实验

[#674](https://github.com/uichat-mira/mira-desktop/issues/674) · mira-desktop f82d44d3 · macOS arm64。本文记录实验，未切换产品。文枢重写，独立包放在 `packages/wenshu/`，与 Atlas 平级。旧实现只作对照，不继承旧接口、协议、工具别名、适配器或回退分支。

## 结论与待裁决项

建议让标准 Skill 保留原有工作方法，专业脚本在工作区内处理文件，MCP 负责发现、执行、验算、渲染和返回产物引用。模型可以把小段操作意图交给成熟库，无需把整个工作表从模型上下文搬回磁盘。不要把本次两条固定测试命令当成生产工具清单。

需维护者裁决：首版仅提供经审查的随包脚本，还是也让智能体通过已有授权执行环境组合自写脚本？建议保留后者，沿用既有执行权限，不把任意 shell 作为 MCP 能力。前者可独立分发，外部客户端缺少执行环境时，覆盖面小于完整 Skill。另需确定 Office 渲染和重算是否允许可选本机 LibreOffice，或需要随包供应；未证实跨平台成本前不绑定。

## 存量调用与去向

| 入口 | 实际行为 | 重写处理 |
| --- | --- | --- |
| desktop/src/features/Settings/pages/MicroApps/OfficeSuite、settingsRoutes、shared/api/officeSuite* | 样例、验证副本及 Skill 面板调用 routes/microapps/office-suite | 接管后移除界面和专属 HTTP；保留回归样本 |
| server/src/routes/skills/index.ts、skills/catalog.ts、registry.ts | 安装状态、资源定位关联旧 Pack | 移除文枢专用分支，独立包持有资源与依赖，统一 Skill 发现保留 |
| agent/durable-runtime/capability-projection.ts → harness/wenshu-office-capability.ts | 注册四个原生工具；Word 独立可用，另三个共用受管包就绪判断 | 由内置 MCP 发现替换。联查 harness/runtime、native-office-scope、tools/read/generic 的 office_owned 提示，避免旧路由截流 |
| tools/native/office-*.tool.ts → microapps/office-suite | DOCX 用 Node，PDF 创建用 pdf_create_runtime.py，其他操作用 pdf_runtime.py；演示用 PPTD，表格主工具用 xml_package_runtime.py | 不搬旧包装层；按格式复用独立上游。旧表格调试脚本不能代表主工具 |
| server/build.js | 整目录复制 tools；另复制 Skill 文本及特选 XLSX 模板和三个 Python 脚本 | 改由新包单点管理资源与许可，核对独立包与安装包的实际文件清单 |
| tools/native/office-spreadsheet.tool.ts → tools/core/invocations.ts | 暂存、检查、输出路径与 context.addArtifact，发出 invocation:artifact | 保留副本、来源和交付语义。新 MCP 结果经宿主转为通用产物，需在 WS-03 验证 UChat 端可打开 |

## 来源与复用

锁定的是本次查看的公开版本。脚本在隔离实验目录按需下载，未将外部源码引入产品。

- [OpenAI Skills](https://github.com/openai/skills/tree/49f948faa9258a0c61caceaf225e179651397431/skills/.curated/pdf) PDF 目录许可 Apache-2.0，强调 ReportLab、pypdf、pdfplumber 与逐轮渲染。[Plugins](https://github.com/openai/plugins/tree/9eb71b6f05d57134d5f7ec35875f9e6bf0338eb4/plugins/build-web-data-visualization/skills/reports-pdfs-and-slide-automation) 提及 PptxGenJS；只参考方法，未确认其单独分发条件。没有用公开示例代替商业版 Codex 的测评。
- [Anthropic](https://github.com/anthropics/skills/tree/c82f95bc9d46711013adb11f692bcd915f559ce0/skills) 四个目录 LICENSE.txt 均为 Apache-2.0。实跑 Word 批注定义、OOXML 与修订验证、PPT 文本回读和 PDF 填表。批注脚本需要 templates 和 helpers，生成批注定义后仍要定位正文。Excel 指南要求区分公式与缓存值。
- [MiniMax](https://github.com/MiniMax-AI/skills/tree/02853d885acb1abc157477ce00c4d98a8ed14a71/skills) 四份说明标注 MIT；根许可 MIT，另有 LICENSES。XLSX 解包、增列、打包实测见下。旧版引用 60aaae52。PPT 参考 pptx-generator 的生成与模板编辑分工。
- [Moonshot kimi-cli](https://github.com/MoonshotAI/kimi-cli/tree/9ab1286b8fe4e6bcd116949a27ce5e0ac3389c82) 本次目录调查未找到对应 PPTD 引擎。仅跑了仓库既有快照。[本地声明](../../server/tools/wenshu/pptx/KIMI_PPT_DSL_NOTICE.md) 说明缺授权文件，字体和大素材也未随附。新包不纳入该快照。
- 更新时固定提交，比较整包脚本、模板、引用及依赖差异，逐文件保留原许可、版权、适用 NOTICE 和修改说明。第三方字体、素材与二进制另核，不能从 Skill 许可推定。

## 12 题实测边界

合成数据 Northwind，收入 120、成本 80。旧路径直测领域函数或脚本，候选由本地实验脚本调用成熟库；仅 X1 和 F2 加跑真实 MCP。其余并非模型端到端结果。

| 题目 | 旧版与候选证据 | 结论与缺口 |
| --- | --- | --- |
| W1 经营简报 | createWordDocument 与 python-docx 回读相同标题和三项数据 | 基础样本成立，未测长报告分页 |
| W2 图文目录 | 旧 create 参数无图片和目录字段；候选含 1 个 TOC 域和 1 个 drawing | 首屏有图，目录域未刷新，不能算完整通过 |
| W3 合同修订 | 旧版普通 30 days 可改，数字加粗跨 run 后定位失败；候选保留两段删除、插入 45 days 与批注，Anthropic validate --original --author WS 通过 | 只验证已知锚点，未测多处同文消歧 |
| X1 千行利润列 | 同一 base.xlsx 两条路径 1000 个公式逐行一致。独立 MCP 再次回读 1000 行 | 公式正确但 Quick Look 显示 0，需重算写缓存 |
| X2 跨表图表 | 两条路径均回读两张表、1004 个公式、1 张图 | 只验证对象和引用，未验图表显示值 |
| X3 三表与 DCF | 两条路径 4 表、8 公式，formulas 1.3.4 独立计算 FCF 30、平衡差 0、永续价值 382.5 | 单期简化模型，缓存为空，未证明 Excel 或 LibreOffice 重算 |
| P1 产品介绍 | 旧 Kimi 快照与 PptxGenJS 都生成一页可编辑文字，回读标题和指标 | 单页基础验证 |
| P2 品牌演示 | 旧主题与新母版各两页，抽看首屏、检查页数及文本 | 未逐页做品牌质量验收 |
| P3 母版复用 | 旧接口只含 create/create_batch/validate/inspect。候选仅替换第 3 页 Template 为 Launch，解包比较仅 slide3.xml 变化，slide_text.py 回读成功 | 同模板文字替换成立，复杂重排未测 |
| F1 排版 | 旧创建脚本与 ReportLab 样本均回读单页标题与数值 | 未测复杂分页 |
| F2 填表合并 | 旧填表后可枚举字段，合并后页面仍有注释但 get_fields 为空；候选 Anthropic 填写加 pypdf 合并，2 页且值可读 | 只测单表单加普通报告；未测同名字段冲突 |
| F3 跨页合并表头 | 旧提取与 pdfplumber 的两页矩阵一致，Q1/Q2 北区销售 120/121 | 同底层库，不构成独立准确率；跨页表头还需语义还原 |

### 两项可重复的判断

1. X1 使用 o200k_base，旧 modify 紧凑 JSON 仅替换 sheet1.xml 需 63,461 tokens，等价 openpyxl 代码 JSON 为 67。两者都用同一个源文件并检查全部公式。仅比较输入载荷，排除模型上下文、脚本准备、返回和重试。最初估计的 50 tokens 是 MiniMax 命令，不能据此认定执行成功。MiniMax 原脚本把 /xl/worksheets/sheet1.xml 当磁盘路径；只改为相对关系后还依赖缺失的 sharedStrings.xml。XlsxWriter 的相对关系与共享字符串样本才完成 1000 行。失败后的打包文件可打开却有 0 个公式。
2. F2 用 Atlas 已有 SDK 1.29.0 启动独立 stdio Server，经 initialize、tools/list、tools/call 执行固定脚本。额外传入 path 被拒。相同公司全名从 14 pt 降至 7 pt，字宽从 200.7 降至 100.4 pt，可用 106 pt。PDFium 需初始化表单并渲染注释。实际对照裁切图确认从截断到全名可见。小字号仅证明修正回路，生产应优先调整布局。两次复跑 X1 433/237 ms，F2 草稿 796/1159 ms、修正 257/516 ms，含子进程启动，非服务吞吐测试。

## 分格式建议

| 格式 | 首选组合 | 切换成本 |
| --- | --- | --- |
| DOCX | 成熟库创建，已有文档定点 OOXML 修改，复用 Anthropic 验证 | 中高。跨 run、复杂域、样式与修订需专测 |
| XLSX | 常规分析与生成用 openpyxl / XlsxWriter；复杂原件保留局部 XML 编辑与公式验算 | 高。禁止把全量回写当作复杂文件保真承诺，需解决缓存、宏和图表 |
| PPTX | PptxGenJS 生成，模板局部修改与文本、视觉检查分开 | 高。字体、溢出和模板继承需独立验证 |
| PDF | ReportLab 创建、pypdf 表单和合并、pdfplumber 抽取、PDFium 复验 | 中。多表单冲突和跨页结构仍是风险 |

## 复验和后续边界

Mac 主会场仓库根目录下执行 `cd .test-artifact/ws01 && bash recheck.sh`。本地保留 sources.py、版本 .ref、freeze.txt、fixtures.py、word.ts、deck.cjs、compare.py、control.py、same.py、mcp.mjs、pdfcheck.py、verify.py、calc.py、proof.jpg、cut.jpg 及日志。重检复用本机样本，未将临时目录纳入版本控制。Python 3.11.16、Node 26.13.1，实验环境含额外研究依赖约 442 MiB，不能当作分发体积。未调用计费模型，不报告整轮用量。未跑 Windows、Intel、商业 Office 或生产打包。

后续按[内置 MCP 规范](builtin-mcp.md)共用服务定义。宿主只做装配、授权和生命周期；工作区文件引用、写入副本、失败不发布、取消清理、渲染预览和结构化诊断需逐项验证。自检应覆盖握手和真实样本读写、渲染及公式可用性，不让某格式缺依赖被误报为其他格式不可用。当前固定输入原型未验证任意文件隔离、Pi 自主选择或对话交付。
