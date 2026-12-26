<p align="center">
  <img src="desktop/src/assets/branding/uichat-logo-icon.png" width="88" alt="">
</p>

<h1 align="center">UIChat Mira</h1>

<p align="center"><strong>始于对话，终于相知。</strong></p>

<p align="center">
  <a href="https://github.com/uichat-mira/mira-desktop/releases/latest">下载桌面版</a> ·
  <a href="docs/provider/FIRST_MODEL_SETUP.md">接入第一个模型</a> ·
  <a href="https://mira.tomz.io">Mira 官网</a> ·
  <a href="docs/README.md">开发文档</a>
</p>

Mira 是一个住在你电脑里的个人智能体。你可以选择她使用的模型，告诉她你喜欢的表达方式，也可以把手边的资料交给她，一起查证、写作、做表。

有时，一段对话要过好几天才会有下文。

> 周一，你说：「我采访了六位街坊，他们对路口加装红绿灯有什么不同意见？」
>
> 周四，你回到这段对话：「上次说不用加红绿灯的那位改了主意。这是他刚发来的邮件，我们再看一遍。」
>
> 到了周五：「把两种意见都写进报告，保留原话。结论那一段，留给我写。」

你决定把哪一段交给 Mira，哪一段留给自己。

## 从第一句开始

> [!WARNING]
> **从旧触界升级前，请先备份。** 升级会永久删除「洞见」的历史剪藏、分析结果和图片引用。请先阅读[旧版升级说明](#从旧触界升级)。

1. [下载安装包](https://github.com/uichat-mira/mira-desktop/releases/latest)。Windows 选 `.exe`，Mac 根据芯片选 `arm64.dmg`（Apple 芯片）或不带 `arm64` 的 `.dmg`（Intel）。
2. **接入模型**。在「设置 → 语言模型」添加接入商，填入服务所需的凭据，确认模型出现在目录里。
3. **选好主模型**。打开「设置 → 智能体」，选择主模型并保存。回到对话，发出第一条消息。遇到问题可以对照[首次配置指南](docs/provider/FIRST_MODEL_SETUP.md)。

**本地优先**意味着你在自己的电脑上管理对话和工作区。使用远程模型时，请求会包含回答所需的上下文。知屿的向量服务另行授权，建立索引和检索时可能发送文档片段或查询。处理敏感资料前，请确认所选服务和授权范围。

## 和 Mira 一起做一件事

接着上面的访谈，来写一份城市步行调研报告。电脑里有访谈笔记，网上有最新公告，最后还得交一份能改的文档。可以从这三步开始。

### 知屿 · 找到那句话

把访谈笔记放进本地知识库，完成索引并授权后，试着问：「哪几位受访者提到了过街等待时间？把原话和出处放在一起。」从检索到的段落回到原文，看看前后还说了什么。

![知屿的知识库入口，以及浏览集合、检索资料和回读原文三项能力](docs/assets/readme/atlas.webp)

### 触界 · 一起核对网页

在对话右侧打开触界，让 Mira 去查市政公告。你可以看着她浏览，也能随时接手。遇到两份日期不同的公告，问她：「这两份分别是什么时候发布的？哪天开始实施？」

### 文枢 · 把结果交到你手里

「把核实过的日期整理成一张 Excel 表，再把访谈摘录写进 Word，按街区分节。」文枢也能制作 PowerPoint、提取 PDF 表格。打开右侧文件面板，就能查看工作区里的成果。

![文枢的 Word、Excel、PowerPoint 和 PDF 示例](docs/assets/readme/wenshu.webp)

*以上截图来自开发版，使用示例内容和模拟连接状态。已发布版本的入口和界面可能有所不同。*

想接入自己的工具？在「扩展 → 连接器」添加可信的 MCP 服务。启用本地服务可能执行命令，远程服务可能接收数据。只添加你了解并信任的配置。

## 从旧触界升级

外接 Chrome 控制、见行和剪藏工作台已退役。原先的 Chrome 标签页和登录状态不会迁入内置触界。「洞见」智识进化库一并退役。升级时会永久删除历史剪藏、分析结果和图片引用，不迁入知屿。共享附件文件保留。请在升级前另存需要的内容。旧扩展的授权立即失效，早期未绑定浏览器资料的桌面会话需要重新登录。

升级前请按[网站规则保留说明](docs/architecture/chujie-retirement.md#离线保留网站规则)逐份核对 Chrome 用户资料。Windows 用户仅在旧版显示已安装、确认属于当前安装且无其他安装共用时解除原生主机注册。提示需要修复或无法确认归属时保留原配置。桌面端不会卸载你的 Chrome 扩展或删除同步规则，确认备份后再自行卸载。

## 参与开发

本仓库包含 React 桌面界面、Electron 主进程、Fastify 服务和共享包。开发从 `dev` 分支开始，正式版本从 `prod` 发布。

使用 Node.js 和 pnpm。在仓库根目录运行以下命令，CI 使用 Node.js 26.13.1，pnpm 版本以 [package.json](package.json) 为准。

```bash
pnpm install
pnpm dev
```

[文档索引](docs/README.md) · [架构](docs/architecture/README.md) · [对话界面](docs/uchat.md) · [构建与打包](docs/build/README.md) · [反馈问题](https://github.com/uichat-mira/mira-desktop/issues)

<details>
<summary>项目结构、运行环境与模型配置</summary>

| 目录 | 内容 |
| --- | --- |
| `desktop/` | React + Vite 渲染进程 |
| `electron/` | Electron 主进程、预加载脚本与桌面外壳 |
| `server/` | Fastify 后端源码与构建脚本 |
| `packages/` | 工作区共享包 |
| `scripts/` | 构建和打包脚本 |
| `docs/` | [工程文档入口](docs/VAULT_HOME.md)与[文档结构约定](docs/WIKI_SYSTEM_SCHEMA.md) |
| `.artifacts/`、`release/` | 临时构建产物与桌面发行包 |

### 本地运行

`pnpm dev` 是 Windows 和 macOS 共用的开发入口。主机与端口见 [runtime.config.cjs](runtime.config.cjs)。后端端口必须空闲。Vite 端口冲突时会临时分配新端口。

开发时默认不自动打开独立 DevTools。需要随窗口打开时，在启动前设置环境变量 `UI_CHAT_OPEN_DEVTOOLS=1`，例如在 macOS 上运行 `UI_CHAT_OPEN_DEVTOOLS=1 pnpm dev`。

Electron 主进程启动和管理源码后端，通过私有 IPC 挂载 Cloud Relay Ticket 和 Host Grant。后端源码变更时会重启子进程并重新挂载 IPC，渲染进程保留热更新。通过头像菜单登录 Mira ID 后，可在远程访问中单独开启云中继，无需额外启动命令或设置 `UI_CHAT_CLOUD_PILOT`。登录会暂停 Tailscale 直连并保留配对，关闭云中继不会退出 Mira ID。

开发版和打包版均默认连接 `https://cloud-relay.tomz.io`，不依赖本机 `.env`。受控部署可通过 `UI_CHAT_CLOUD_RELAY_URL` 覆盖。旧地址 `relay.tomz.io` 和不安全配置会被拒绝。

### 语言模型与向量检索

- 语言生成：设置 → 语言模型管理接入商与模型目录，设置 → 智能体绑定 `main` / `utility`；详见 [语言模型配置](docs/LANGUAGE_MODELS_CURRENT_TRUTH.md)。
- Embedding：Atlas 使用独立的加密模型配置与显式外发授权，全局旧检索模型配置已退役；详见 [知屿配置](docs/ATLAS_CURRENT_TRUTH.md)。
- 不再内置 ONNX/WASM 模型包（DSK-023）。

### 健康检查

将下列占位符替换为实际的后端主机与端口。

```bash
curl http://<backend-host>:<backend-port>/health
curl http://<backend-host>:<backend-port>/db/health
```

</details>

<details>
<summary>测试、分支与打包</summary>

```bash
pnpm check        # 快速检查和专项检查
pnpm test         # Desktop 和 Server 的完整 Vitest 测试
pnpm test:report  # 生成完整报告，启动开发环境时无需预先生成
pnpm build        # 构建当前平台，也可指定 win、mac 或 mac-arm64
pnpm clean        # 清理构建产物
```

`smoke:electron:chat:mac` 和 `smoke:electron:chat:win` 使用隔离数据库、工作区、附件目录与动态端口启动真实 Electron，验证登录、输入框、附件上传及退出清理。追加 `--browser-workbench --workbench-recovery` 可验证浏览器故障重试和跨重启恢复。`smoke:terminal:mac` 验证中文与空格路径、临时 POSIX 命令、持久 PTY 续跑和进程清理。

[分支规则](.github/workflows/branch-policy.yml)规定以下合并路径。

```text
feat/* | feature/* | fix/* | hotfix/* | refactor/* | perf/* | docs/* | test/* | chore/* -> dev
dev -> test
test -> prod
hotfix/* -> test or prod
```

macOS 开发启动时会为 Electron 准备本机 ad-hoc 签名，并恢复 node-pty 的 `spawn-helper` 执行权限。未签名内部包可用 `pnpm build mac`（Intel）或 `pnpm build mac-arm64`（Apple 芯片）构建。正式发行仍需 Developer ID、公证和独立载荷验证。详见 [macOS 实施进度](docs/platform/macos-implementation-phases.md)。

</details>

<details>
<summary>Windows 本地语音与 Piper 运行时</summary>

Windows 包内置 Piper。把自己的 `.onnx` 语音包和配套的 `.onnx.json` 放在同一目录即可，无需单独安装 `piper.exe`。当前稳定支持 `phoneme_type=espeak`，暂不保证 `phoneme_type=pinyin` 中文语音包的兼容性。

构建时自动执行 `pnpm prepare:piper-runtime`，从固定版本的官方 Windows 包下载运行时，缓存到 `.local-runtimes/piper/`，再暂存到 `.artifacts/speech/piper/`，随独立语音服务一起打包。详见[语音文档](docs/speech/README.md)和[已知问题](docs/developments/defect-log.md)。

</details>

## 许可证

[MIT](LICENSE) · Tomz Dang
