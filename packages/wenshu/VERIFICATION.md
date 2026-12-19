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
