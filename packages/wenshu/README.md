# 文枢

独立 stdio MCP 服务，与 Atlas 同级。宿主可导入 `@ui-chat-mira/wenshu` 的 `createWenshuServer({root, python})`，为每个会话创建实例并连接 SDK transport。关闭时调用 `await server.close()`。本包不依赖 Desktop 或 Agent。

## 运行

在包目录使用 Node 26.13.1+、pnpm 和 Python 3.11。仓库内从根目录运行 `pnpm install --frozen-lockfile`。单独复制本目录时执行下列第一行。

```sh
pnpm install --ignore-workspace --ignore-scripts
uv venv --python 3.11 .venv
export WENSHU_PYTHON="$PWD/.venv/bin/python"
uv pip install --python "$WENSHU_PYTHON" --only-binary :all: --require-hashes -r requirements.lock
node src/bin.js /absolute/authorized/workspace
```

将最后一行作为客户端启动命令，也可使用安装后的 bin 名 `wenshu-mcp`。将 WENSHU_PYTHON 传入客户端环境。IronCalc 重算 Excel，office2pdf-python 在本机导出 PDF 和预览 Office 页面。中文渲染需可用的 CJK 字体。Desktop 仅在用户点击文枢安装依赖时下载运行库，升级旧环境也需重新安装依赖。执行 `pnpm test` 运行完整测试。可用 WENSHU_TEST_DIR 指定临时目录，WENSHU_KEEP=1 保留证据。

## 随连接器提供的技能

`skills/wenshu-docx`、`skills/wenshu-xlsx`、`skills/wenshu-pptx`、`skills/wenshu-pdf` 分别维护 Word 审阅、Excel 建模、演示设计和 PDF 处理流程。每个目录的 SKILL.md 是独立 MCP 指南与 Mira 本地技能的共同来源。独立客户端通过 wenshu_guide 按格式获取，Mira 在文枢就绪、当前会话获准使用 read 和文枢指南工具时，从首轮展示技能摘要和位置，按需读取正文。修改工作流时只需维护对应的 SKILL.md。

## 调用

通过 tools/list 获取参数。只传工作区相对路径，父目录需要已存在。tools/call 示例为

```json
{"name":"xlsx_fill","arguments":{"input":"base.xlsx","output":"profit.xlsx","sheet":"Sales","range":"C2:C1001","formula":"=A2-B2"}}
```

- Word 用 docx_create 创建标题、章节、插图和目录。docx_review 按唯一正文锚点添加批注，可选修订替换。docx_read 返回正文及修订计数。
- Excel 用 xlsx_create 建表，含公式时默认经 IronCalc 验算后发布。支持普通与共享公式，拒绝数组公式、数据表公式及计算错误，显式 draft=true 仅保存未重算草稿。xlsx_fill 平移公式，xlsx_recalculate 另存重算副本，xlsx_read 对比公式与缓存。编辑后缓存可能过时。只对重算成功的副本使用结果。读取每次上限 2,000 格，填充上限 100,000 格。
- PPT 用 pptx_create 建可编辑文字和共享版式，pptx_read 查文本、对象与越界，pptx_replace 只替换指定页单一文本片段。几何检查无法证明没有遮挡。
- PDF 用 pdf_create 排版，pdf_read 提取所选页文本、表格与文档表单，pdf_fill 填文本框，pdf_split 抽取页面，pdf_merge 合并。同名字段冲突会中止。
- office_export 生成 PDF。Excel 在临时副本上重算并刷新图表缓存，支持单行或单列直接引用，每系列最多 100,000 格。多级分类、空系列、错误引用、转换器报告的内容缺失会中止导出。page_preview 逐页返回 PNG 引用和 MCP image。逐页查看截断、错字、遮挡，修正源文件后用新文件名重新生成。返回的 structuredContent.artifact 含相对路径和字节数。

## 专业脚本

需要原生图表、自定义布局、模板细改或样式时使用以下流程。独立客户端和内置 MCP 均提供四个只读工具。

1. 用 `wenshu_runtime({})` 获取本机 Python、Node 的 executable、包版本和 node.sdk。路径只适用于同机执行环境，不能跨主机使用。
2. 用 `wenshu_guide` 和 `wenshu_examples` 按 format 读取一份指南和脚本，格式为 docx、xlsx、pptx 或 pdf。保持脚本与文档在授权工作区，使用新文件名。示例用独占创建防止覆盖。
3. 仅通过已有授权的宿主执行工具运行脚本。Python 使用返回的解释器，Node 用返回的可执行文件运行 .cjs 并 require 返回的 SDK 绝对路径。不要假定全局 Node 模块可用。缺少宿主执行权限时明确告知限制。文枢不接受代码、命令或解释器参数。
4. 公式草稿先用 xlsx_recalculate 另存。用 `wenshu_validate({input})` 检查结构和页面可渲染性、Excel 缓存与重算差异、PPT 顶层对象越界。计算错误、解析失败会返回工具错误。valid 不代表没有重叠或裁切，仍需 page_preview 逐页检查，修改源脚本后另存并复验。工具不修改原文件。

## 边界

宿主选定可信工作区和程序。分阶段复制输入，拒绝路径穿越、链接和已有输出，在同卷以排他硬链接发布新文件。输入合计上限 128 MiB，单个压缩包声明的展开大小上限 256 MiB。调用限时 120 秒，转换也受同一调用时限约束。取消后清理暂存目录。当前只在 macOS arm64 实测。不要将宿主文件路径检查当作操作系统沙箱。处理敌意文档或存在并发不可信本地写入时需要宿主另行隔离。外链和宏检查保守，含普通外部超链接的 Office 文件也可能拒绝转换。

## 来源和升级

选型、固定上游提交及对照实验见 [WS-01](../../docs/architecture/wenshu-ws01.md)。沿用 OpenAI 的逐页渲染、Anthropic 的修订校验与公式缓存分离方法。采用上游库 API，未复制第三方技能包、字体、Office 二进制或旧文枢代码。

- npm 版本见 package.json 和根 pnpm-lock.yaml。[MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk)、[Zod](https://github.com/colinhacks/zod)、[PptxGenJS](https://github.com/gitbrent/PptxGenJS) 均为 MIT。
- PyPI 直接依赖见 requirements.txt。IronCalc 0.9.1（MIT 或 Apache-2.0）使用 Python 3.11 二进制包，升级时同步 requirements.lock 中各平台 wheel 的 SHA-256 并重跑 test/sheets.test.js。python-docx、python-pptx、openpyxl、pdfplumber 为 MIT，Pillow 为 MIT-CMU，lxml、pypdf 和 ReportLab 使用 BSD 系许可。pypdfium2 及 PDFium 需随发行方式核对上游 LICENSE、第三方许可及 NOTICE。office2pdf-python 0.4.1（Apache-2.0，上游 office2pdf 0.9.1）按需安装。
- 升级时逐项比对 API、依赖树和许可，重新生成锁文件，复跑独立安装、协议测试及 [12 题](VERIFICATION.md)，对比文件结构、公式缓存及页面。发布打包前单独核对二进制和字体再分发条件。
