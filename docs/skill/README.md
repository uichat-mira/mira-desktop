---
status: current
owner: skill-runtime
last_verified: 2026-12-20
layer: wiki
module: SKILL
feature: SkillSystem
doc_type: current-contract
canonical: true
related:
  - ../AGENT_CURRENT_TRUTH.md
  - skill-discovery-layout-contract.md
  - skill-context-design.md
  - skill-package-runtime-contract.md
  - ../harness/agentgraph-harness-protocol.md
---

# Skill 模块当前合同

## 发现与选择

管理端和对话端共享宿主配置的系统与用户安装根。目录布局见[技能发现合同](skill-discovery-layout-contract.md)。打开工作区不会自动扩大扫描范围。

- 管理端通过 `SkillScanner` 和 `SkillRegistry` 列出技能。安装、编辑、启停、迁移和卸载后刷新目录。
- 对话端通过 [discoverNativeSkills](../../server/src/agent/durable-runtime/skill.ts) 枚举已安装包，检查可见性、启用状态、声明及可用工具，生成目录和本次读取范围。
- 普通请求由模型从名称、描述和 `skill://` 位置选择。宿主读取清单并计算绑定哈希，目录不含正文或附件。不会根据关键词或上一轮回答强选主技能。
- 消息开头的 `/skill:name`、`$name` 和输入框在句中提交的 `$name` 都能点名。多个技能按首次出现的顺序去重。命令指向缺失包、点名已停用包或没有 read 权限时拒绝加载。句中无法对应安装记录的变量保留为普通文本。
- 点名时，Main 使用已校验的同一份清单内容，去掉 frontmatter，将正文和 `skill://<name>/` 资源基址放到当前用户输入副本前，再计算上下文预算。用户参数、附件、原始会话及历史消息不改写。已展开的技能从 Main 待选摘要中移除，参考资料仍按需读取。
- Child 使用委派任务和原有作用域内的目录，不自动附加 Main 本轮展开的正文。恢复复用 Durable 已提交输入并校验包绑定，不再次拼接。

## 读取与恢复

[Main](../../server/src/agent/durable-runtime/candidate.ts) 与 [Child](../../server/src/agent/durable-runtime/delegation.ts) 在 read 可用时使用 Pi Durable 的 skills Section。技能声明不能授予工具权限或决定是否启动 Child。

[read](../../server/src/tools/native/read.tool.ts) 在 Durable 作用域中使用 [readScopedSkill](../../server/src/skills/native-read.ts) 校验包和资源，记录读取回执。恢复时检查目录绑定和实际读取的资源。作用域校验失败时不得改用管理目录读取。

无 Durable 绑定的资源请求只允许读取当前注册包列出的资源，按请求从磁盘读取。管理端目录可见性不能代替对话授权。

## 用户技能包

在「技能 → 导入技能」选择目录、ZIP 或 Markdown。标准包按清单名称安装，保留正文及相对资源的原始字节。普通 Markdown 仍生成清单。单次最多 1,024 个条目，上传及解压后均限 32 MiB，正文限 512 KiB。归档处理复用服务端 adm-zip，不引入客户端解压库。

- 目录通过 multipart 的 `path:<编码后的相对路径>` 上传。单文件使用 `file`。`POST /skills/import?preview=1` 返回标准包候选，选定清单路径后重传。更新须显式指定同名用户技能，停用包须先启用。普通 Markdown 直接导入。
- Pi 包读取根目录或单层外包装下的 package.json，仅从 pi.skills 声明的相对目录或 SKILL.md 路径选择，未声明时使用 skills/。只落盘所选技能子树，不运行 npm、安装钩子或扩展。脚本按文件保存。
- 暂存完成后替换原目录，重新发现并核对用户来源和入口。失败时恢复旧目录。停用包只在管理列表显示，启用、删除或更新后刷新聊天候选。通过 GET /skills/:id/export 导出用户技能 ZIP。
- [包测试](../../server/src/skills/skill-package.test.ts)覆盖二进制、BOM、换行、混合包选择、路径穿越、链接拒绝和发布后回滚。

2026-12-20 在 macOS 用正式构建产物启动隔离服务，认证后按目录导入、同名替换、导出、停启、卸载、ZIP 重装，逐文件对比安装根下的 内容创作/skill-creator。OpenAI skills 的 skill-creator 共 7 个文件、56,734 字节，Anthropic skills 的 skill-creator 共 18 个文件、224,992 字节，@howaboua/pi-skill-foundations@0.0.3 从三个候选中选取 skill-creator 共 1 个文件、3,910 字节。三组字节一致，未确认的同名覆盖返回 400，旧包保持原样。

## 内置资源与工作区副本

[分发清单](../../server/src/skills/bundled-files.json)按分类和技能目录列出正式构建文件。新增脚本、模板或参考资料时同步更新清单。构建只复制列出的文件，缺失或链接会使构建失败。打包烟测对照源码检查完整文件列表和 SHA-256，再从已登录的服务读取公众号脚本及参考资料。

- 文本用 read 读取。要把脚本或模板原样放进工作区，调用 write，传入 path 和 skillUri，省略 content。示例为 `{"path":"layout.py","skillUri":"skill://wechat-article-layout/scripts/build_wechat_html.py"}`。资源复制仅创建新文件，不转码、不返回源码差异。
- 调用方必须同时拥有当前技能的读取范围和 write 权限。复制走现有文件审批与工作区路径检查。恢复时按回执复核所用资源的原始字节。
- 执行仍须单独申请 terminal。公众号生成器仅依赖 Python 3 标准库。拒绝后停止，解释器或模块缺失时报告具体依赖，不自动安装。

在仓库根运行 `node server/build.js` 和 `node scripts/smoke-staged-server-runtime.mjs`。在 server 目录运行 `MIRA_SKILL_PYTHON_SMOKE=1 MIRA_SKILLS_ROOT="$PWD/../.artifacts/server-bundle/skills" node_modules/.bin/vitest run src/agent/durable-runtime/approval-gate.test.ts`，可在 macOS / Linux 对打包资源实跑公众号排版与缺模块诊断。

## 验证

- [技能包合同](../../server/src/skills/native-package-contract.test.ts) 覆盖自动目录、显式调用、隔离读取、资源更新和停用。
- [委派与恢复](../../server/src/agent/durable-runtime/delegation.test.ts) 覆盖主子会话作用域、审批和已读资源变更。
- 正式包还应检查实际资源是否存在。仅验证目录条目无法证明脚本已随包交付。

旧的[匹配与披露设计](skill-context-design.md)和[子智能体执行设计](pi-skill-agent-execution.md)只用于追溯历史。文枢通过内置 MCP 提供文档能力。生育评估及报告生成仍暂停注册。
