# UIChat Mira

UIChat Mira is a local-first desktop workspace for chat, knowledge, tools, and docs.

It is built to help you:

- work with models, roles, knowledge, MCP, and tools inside one desktop app
- keep the project docs readable for both humans and AI
- keep the whole project aligned around one local runtime

## 从旧触界升级

外接 Chrome 控制、见行和剪藏工作台已退役。原先的 Chrome 标签页和登录状态不会迁入内置触界。「洞见」智识进化库一并退役。升级时会永久删除历史剪藏、分析结果和图片引用，不迁入知屿。共享附件文件保留。请在升级前另存需要的内容。旧扩展的授权立即失效，早期未绑定浏览器资料的桌面会话需要重新登录。

升级前请按[网站规则保留说明](docs/architecture/chujie-retirement.md#离线保留网站规则)逐份核对 Chrome 用户资料。Windows 用户仅在旧版显示已安装、确认属于当前安装且无其他安装共用时解除原生主机注册。提示需要修复或无法确认归属时保留原配置。桌面端不会卸载你的 Chrome 扩展或删除同步规则，确认备份后再自行卸载。

## Entry Points

- `docs/README.md`
- `docs/VAULT_HOME.md`
- `docs/WIKI_SYSTEM_SCHEMA.md`
- `docs/architecture/README.md`
- `docs/uchat.md`

## Project Layout

```text
root/
  desktop/          # React renderer
  electron/         # Electron main/preload and shell package
  server/           # Fastify backend source and build script
  packages/         # Shared workspace packages
  scripts/          # Build and packaging helpers
  docs/             # Central project documentation
  .artifacts/       # Temporary shared build artifacts (ignored)
  release/          # packaged desktop release outputs
  runtime.config.cjs
```

## Runtime

- React + Vite renderer
- Electron shell
- Fastify backend
- Host and port come from `runtime.config.cjs`

## Development

```bash
pnpm install
pnpm dev
pnpm build
pnpm test
pnpm check
pnpm test:report
pnpm clean
```

`pnpm dev` 是唯一标准开发入口，自动识别 Windows 或 macOS，并直接提供 Cloud-capable Desktop Host：Vite renderer 保持 HMR；Electron Main 作为唯一属主启动源码 Backend，并通过现有私有 child IPC 挂载 Cloud Relay Ticket 与 Host Grant bridge。因此登录 Mira Cloud 后无需额外的启动命令或 `UI_CHAT_CLOUD_PILOT` 开关。该入口要求 Backend 端口空闲，不会复用独立 Backend；若配置的 Vite 端口已被占用，会为本次启动分配独立的开发端口。Backend 源码变更由 Main 安全重启子进程并重新挂载私有 IPC，Vite HMR 不受影响。Cloud Relay 默认使用应用内置的官方 Cloud-only endpoint `https://cloud-relay.tomz.io`，开发与 packaged 运行时不依赖本机 `.env`；受控部署/联调仍可通过 operator-only `UI_CHAT_CLOUD_RELAY_URL` 覆盖，但 Legacy `relay.tomz.io` 与不安全配置会失败关闭。启动脚本不写死 endpoint。

macOS 上的 `pnpm dev` 当前用于 Electron Core 开发态验证。启动前会为 npm 下载的 `Electron.app` 准备本机 ad-hoc 开发签名，并恢复 node-pty macOS `spawn-helper` 的执行位；这些动作只用于本地开发，macOS 正式包仍需 Developer ID、公证及独立 payload 验证。未签名内部包可通过 `pnpm build mac`（Intel）或 `pnpm build mac-arm64`（Apple Silicon）构建，当前进度见 `docs/platform/macos-implementation-phases.md`。

`smoke:electron:chat:mac` / `smoke:electron:chat:win` 使用同一隔离数据库、Workspace、附件目录和动态端口启动真实 Electron，验证登录、Chat Composer、普通附件选择、鉴权上传、落盘与退出清理。可追加 `--browser-workbench --workbench-recovery` 验证 native Browser 故障重试与跨重启 checkpoint。`smoke:terminal:mac` 验证带中文和空格的 Workspace、临时 POSIX 命令、持久 PTY 续跑及进程清理。

`pnpm test` 执行 Desktop 和 Server 的完整 Vitest 测试；`pnpm check` 保留快速门禁与专项检查。启动时仅同步已有的官方测试报告；没有报告也能启动。需要完整测试报告时，单独执行 `pnpm test:report`。

## Branch Flow

`.github/workflows/branch-policy.yml` enforces the repository promotion path:

```text
feat/* | feature/* | fix/* | hotfix/* | refactor/* | perf/* | docs/* | test/* | chore/* -> dev
dev -> test
test -> prod
hotfix/* -> test or prod
```

`prod` is the GitHub default branch, but normal development still enters through `dev` and promotes through `test` before `prod`.

## Packaging

- `docs/build/README.md`

```bash
pnpm build              # 当前平台
# 可显式指定目标：win / mac / mac-arm64
```

## Embedding / Rerank

通过已配置的 Provider 使用 Embedding / Rerank；不再内置 ONNX/WASM 模型包（DSK-023）。

## Bundled Piper Runtime

Piper 微应用默认内置 Windows 运行时。

用户侧只需要提供自己的 `.onnx` 语音包文件和同目录 `.onnx.json`，不需要单独安装 `piper.exe`。

构建脚本会自动准备：

```bash
pnpm prepare:piper-runtime
```

默认行为：

- 从固定版本的官方 Piper Windows 包下载运行时
- 缓存到 `.local-runtimes/piper/`
- staging 到 `.artifacts/speech/piper/`
- 随独立语音服务资源入包

当前支持边界：

- 当前内置 `Piper` 运行时稳定支持 `phoneme_type=espeak` 的语音包
- `phoneme_type=pinyin` 的中文语音包当前不在稳定支持范围内
- 这是一条已确认的运行时兼容性技术债，详见：
  - `docs/speech/README.md`
  - `docs/developments/defect-log.md`

## Health Checks

```bash
curl http://<backend-host>:<backend-port>/health
curl http://<backend-host>:<backend-port>/db/health
```
