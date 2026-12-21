---
status: current
owner: runtime / integrations / desktop
last_verified: 2026-07-30
verified_against: dev@5543dda35787f710075e1fb8cafa735c00dff273
layer: wiki
module: MicroAPP
feature: MicroAppRuntime
doc_type: current-snapshot
canonical: true
related:
  - CURRENT_PRODUCT_TRUTH.md
  - TOOL_CURRENT_TRUTH.md
  - microapp/README.md
  - microapp/office-runtime-task-contract.md
  - microapp/wenshu-skill-runtime.md
  - microapp/github-capability-design.md
  - integrations/third-party-integration-architecture.md
---

# UIChat Mira MicroApp 当前真相

> 这页记录 `dev` 当前真实存在的 MicroApp 产品入口、严格运行时定义、独立 Studio、Integration binding、Tool / Skill 接入和成熟度。它不把同一个页面里的所有入口假装成同一种 Runtime。

## 1. 结论先说

Mira 当前同时使用了两个范围不同的“微应用”概念。

### 产品层：MicroApps Hub

设置页中的“微应用”是一个产品能力中心。它汇集：

- 企业集成 MicroAPP；
- 独立 Studio；
- 本地领域 Runtime；
- Skill 工作台；
- MCP / Tool 集成；
- 外部连接与授权入口。

它回答的是：

> 用户可以从哪里配置、调试或进入一项相对独立的能力。

### Runtime 层：`MicroAppDefinition`

`server/src/microapps/runtime.ts` 中的严格 MicroApp Runtime 是企业集成域的一套可绑定业务工作流协议：

```text
Integration Capability / AccessPoint
  -> MicroApp binding
  -> MicroAppDefinition
  -> invoke(...)
  -> reply / no_reply / error
```

它回答的是：

> 一个外部 AccessPoint 收到标准化请求后，应该调用哪条业务工作流。

这两层不能互相替代。

```text
MicroApps product hub
!= MicroAppDefinition registry
!= Studio HTTP routes
!= Harness Tool registry
!= Skill Runtime
```

## 2. 五个必须分别证明的层级

看到一个“微应用”时，必须分别判断：

1. **产品入口**：设置页是否有可进入页面；
2. **共享定义**：是否存在持久化 definition、runtime key 和 binding schema；
3. **领域 Runtime**：后端是否有真实 service、任务、Artifact 和失败语义；
4. **Integration invoke**：是否能被外部 AccessPoint 通过统一 MicroApp Runtime 调用；
5. **Agent access**：是否通过 Tool 或 Skill 明确进入 Agent，而不是只因为页面或 definition 存在。

因此：

```text
有卡片
!= 有 Runtime

有 definition
!= invoke 可用

有 HTTP route
!= 可绑定外部 AccessPoint

有 Studio
!= 已接入 Agent

进入 Agent
!= 可绕过 Policy / Approval
```

## 3. 严格 MicroApp Registry

严格注册表已无内置定义。运行时和数据库按同一份定义表筛选，历史记录不会重新激活。

## 4. 企业集成

当前没有可绑定的内置微应用。旧 knowledge_query 类型仅用于识别历史记录。

## 5. 独立入口

GitHub、Notion 与文枢使用各自的入口。

## 6. 独立 Studio / 服务成熟度

### 图像生成

图像生成已退出微应用注册表。唯一执行入口是 Pi 原生工具 `generate_image`。在「扩展 → 能力 → 图像生成」配置 OpenAI Images，普通智能体会话按需开启。角色聊天不再自动配图。聊天图片通过会话媒体接口读取。历史图片和任务保留。首次创建独立生图设置表时，事务迁走旧的 OpenAI Images 配置。生图不再读取微应用配置或绑定。

### Playwright### Playwright 浏览器能力

智控微应用及其 Chromium 下载、安装、版本管理和运行时管理 API 已退役。Playwright 仍作为独立的浏览器自动化能力存在，使用系统已安装的 Chrome / Edge（macOS、Windows 当前探测路径）；无可用浏览器时明确披露 unavailable。触界浏览器是独立能力，由 Agent 在可用时选择，不做静默切换或自动下载。

- 保留原子 Browser tools、隔离会话和现有审批约束；不改变工具协议。
- 运行状态以能力中心的真实 readiness 为准，不再提供独立微应用安装入口。
- 不清理用户磁盘上历史下载文件，不再读取其安装记录。

### 语音已迁出微应用

桌面端由「设置 → 语音」配置朗读与听写。UChat 直接调用[独立语音服务](speech/README.md)，历史音频通过会话媒体读取。详见 [聊天媒体](chat/persistence-and-media.md#12-tts)。

### 已退役的本地观澜

DSK-021：本地资讯服务、专属 Tool 和 MicroApp definition 已移除。旧资讯表由 DSK-024 升级迁移自动清理。云端观澜独立于 Desktop。

### 已退役的 CodeGraph

AGT-074：移除 Studio、托管运行时及专属工具。代码探索使用通用文件工具；用户工作区索引及历史执行记录保留，废弃的 SQLite 注册由 DSK-024 清理。

### 智识进化库

剪藏、洞见工作台、分析、概念、观点、重建和查询服务已退役。升级删除专属表、旧绑定和会话开关，保留共享附件文件，新装不创建相关表。

## 7. 产品中心中不属于 strict registry 的能力

本节列出独立入口和已退役的邮件中心。

### 已退役的本地邮件中心

DSK-022：本地邮件账户、SMTP/IMAP、缓存服务及专属 Tool 已退役。旧邮件表由 DSK-024 升级迁移自动清理。邮件业务由独立狐邮承接。

### 退役数据库迁移（DSK-024）

升级后的首次 backend 启动，在数据库初始化完成后、HTTP 路由开放前执行一次性迁移：事务内删除八张已退役的资讯/邮件表及其专属索引、news_hub/codegraph 注册和专属绑定。未知入向外键或相关共享表触发器、完整性/外键校验失败均中止启动并回滚本次迁移；保留其他业务数据、知识库索引和历史执行记录。

废弃对象全部不存在时直接跳过，不重复扫描全库，不创建迁移台账、备份文件或手动清理入口。已成功提交的删除不可通过降级自动恢复；退役旧版本后应移除本迁移代码。

### 文枢 / Office Suite

- 有 Office Studio；
- 有 `office-runtime.v1` 任务合同；
- DOCX / XLSX / PPTX / PDF 由 Skill-owned execution 和 private Runtime 使用；
- 不把 Office 原子操作扩散到 Main Planner 全局工具面。

文枢当前更准确的身份是：

```text
Product Studio
+ Domain Runtime
+ Skill-private Runtime
```

它不依赖微应用注册表。

### GitHub

- 微应用页面负责 Device Flow、installation、仓库授权范围和连接状态；
- Agent 能力由四个领域工具提供：`github_repository / github_issue / github_pull_request / github_actions`；
- GitHub 页面本身不是 Harness Tool，也不是 Integration MicroAPP。

### Notion

当前是部分实现：

- 连接配置、Token 校验、状态和部分 AccessPoint 资源能力已经存在；
- 完整 Agent Tool 投影、Policy / Evidence、知识库同步和前端完整管理仍未全部完成；
- 不能因为入口卡片存在就宣传为完整 Notion Agent。

## 8. Integration 子模型

企业集成继续使用：

```text
Platform
  -> Instance
    -> AccessPoint / Capability
      -> MicroApp Binding
        -> MicroAppDefinition.invoke(...)
```

当前事实：

- Provider 层目前只有 WeCom 标为 implemented；
- `wecom.smart_robot` 保留接入点类型；
- 一个 Capability 当前只有一条 MicroApp binding；
- definition 与 binding 都必须 enabled；
- AccessPoint 类型必须出现在 `supportedAccessPoints`；
- binding config 属于具体接入点，不写回 definition 本体。

这套模型不能直接套到 Image Studio、文枢或 GitHub 页面上。

## 9. 与 Tool / MCP / Skill 的边界

### Tool

Tool 是 Agent 能执行的 concrete action。一个 Studio 或 MicroApp 只有在独立注册成 Tool、满足 availability 并进入 Tool Exposure 后，Main Planner 才能调用。

### MCP

MCP 是能力发现和调用协议。MicroApp 可以消费或提供 MCP 相关能力，但页面存在、MCP connected 和 Agent Access 是不同事实。

### Skill

Skill 是领域知识与执行 Profile。文枢通过 Skill-owned SubAgent / private Runtime 工作，不需要把 Office Runtime 注册成全局 MicroApp invoke 或一排 Harness tools。

### Integration MicroAPP

旧协议保留了外部消息调用接口，目前没有注册的工作流。

## 10. 当前不变量

1. MicroApps Hub 不等于统一 Runtime registry；
2. definition seed 不等于 Runtime ready；
3. Studio route 不等于 external AccessPoint invocation；
4. 产品入口不等于 Agent access；
5. Agent access 必须来自明确 Tool 或 Skill contract；
6. Integration binding 不扩大 Main Planner ToolExposure；
7. private Runtime 不能绕过 Parent approval、workspace 和 audit；
8. 每项能力必须独立说明入口、Runtime、外部调用、Agent 接入和验证状态；
9. 旧 POC 不能覆盖已经落地的代码；
10. 真实 service 也不能被包装成已经生产成熟。

## 11. 当前文档阅读顺序

```text
current code + repeatable tests
  -> MICROAPP_CURRENT_TRUTH
  -> microapp/README
  -> concrete current contract / runtime notes / smoke guide
  -> project-control task / review / test evidence
  -> proposal / POC / historical archive
```

当前关键参考：

- `microapp/office-runtime-task-contract.md`；
- `microapp/wenshu-skill-runtime.md`；
- `microapp/computer-use-frontend-manual-smoke-guide.md`；
- `microapp/github-capability-design.md`；
- `microapp/notion-microapp-functional-design.md`。

## 12. 本轮不做

本轮只校正文档真相，不修改：

- MicroApp Runtime；
- Studio routes；
- Integration schema；
- Agent / Harness；
- Skill binding；
- 前端信息架构；
- 任何具体微应用功能。

后续若要统一产品术语或 Runtime abstraction，必须作为独立架构决策处理，不能靠改文档暗中完成。
