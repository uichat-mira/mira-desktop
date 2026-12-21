# Build

Status: Current
Owner: build
Last verified: 2026-11-24
Layer: raw-source
Module: Build
Feature: Packaging
Doc Type: current-contract
Canonical: true
Related:
  - ../../README.md
  - terminal-dev-runtime.md
  - ../developments/release-management.md
  - ../../scripts/build-dist.js
  - ../../scripts/prepare-desktop-artifacts.js

## 单点真相范围

这页是 Build 模块当前的主入口。

它统一说明：

- Electron release 打包命令
- `.artifacts/` 中间产物如何生成
- 测试报告如何进入 release 包
- release 输出目录和保留策略
- 本地模型包和 WASM runtime 资源入包规则
- Piper Windows 运行时入包规则
- Terminal Dev Runtime 的固定版本、PATH、staging 与分层验证规则
- 当前平台兼容边界
- 后续改造方向

以后涉及构建、打包、release 产物、测试报告入包、平台构建兼容性的设计和结论，优先记录在 `docs/build/` 下。

## 当前命令

当前宿主平台自动选择 Windows x64、macOS Intel 或 Apple Silicon：

```bash
pnpm build
```

显式 Windows release：

```bash
pnpm build win
```

macOS release：

```bash
pnpm build mac       # Intel x64
pnpm build mac-arm64 # Apple Silicon
```

macOS 打包要求宿主 Node 的平台与架构匹配目标（darwin/x64 或 darwin/arm64）；不支持混合架构或交叉打包，错误目标在 staging 前直接失败。

清理临时构建产物：

```bash
pnpm clean
```

同步版本号：

```bash
pnpm version:sync
```

`packages/deepagents-spike` 是保留研究证据的历史实验包，不再参与产品 workspace 安装、递归 typecheck 或构建；原始实验代码与报告保留在原路径。需要复现原实验时使用对应历史提交及其锁文件。

## Electron 原生模块封装边界

`electron-builder.yml` 设置 `npmRebuild: false`。Electron 仅提供 Main/Preload 桌面壳，`better-sqlite3` 等原生依赖属于独立捆绑的 Node Backend（`resources/node-runtime` 和 `resources/server`），由 Payload 生成、staged Node runtime smoke 和完整测试负责验证，而非由 electron-builder 针对 Electron ABI 重新编译。新版本正式打包须仍验证 Setup 与 blockmap 产物；禁止为了放行而取消 Node Backend 的 native smoke 或缺失 native 依赖。

AGT-090：后端图片输入使用 Pi Durable 原生图片适配器；staging 需包含 `@earendil-works/pi-images` 锁定版本及其 WASM 资源。CJS 后端从自身工作目录解析官方 WASM，使用官方 `createPiImages` 显式模块接口，保留实际模型输入探针，不以文件存在替代运行验证。

AGT-097：后端仍为独立 Node 运行的 `server.cjs`。Agent Skills 元数据通过现有 YAML 库及薄标准适配层处理，不分发 Pi Coding Agent 或专用 ESM 部署包。staging 必须用实际捆绑 Node 通过 SQLite、Forge、HTTP health、鉴权登录、标准 Skill 目录（含非法 manifest 排除）及原始 Skill 内容读取探针。对实际安装包提取后的 Resources 目录，用 `node scripts/smoke-staged-server-runtime.mjs "<Resources目录>"` 复验同一探针，记录候选 SHA、架构、Node ABI、启动耗时与产物体积；构建成功不能代替实际启动。

普通桌面打包与 Release Factory 的 Electron 壳层 staging 共用 `scripts/electron-shell-staging.mjs`，以 `electron-builder.yml` 的显式文件清单为唯一来源。新增 production Main/Preload 本地模块必须在此清单登记；开发专属模块及测试不入包。

`pnpm check:browser-host` 包含壳层 staging 与本地模块依赖回归测试，避免原生 Browser Host、Window Shell 或 Observe 等模块在开发态可用却被正式包遗漏。

## GitHub Actions 发布流程

桌面构建分为三个入口：

- `.github/workflows/build-desktop.yml`：Windows 环境分支包构建、测试与短期 Actions artifact，不写公共 R2。
- `.github/workflows/build-macos-intel.yml`：Intel macOS 环境分支包及短期 artifact，不写公共 R2；与 Windows workflow 独立并行。
- `.github/workflows/build-macos-arm64.yml`：Apple Silicon macOS 环境分支包及短期 artifact，不写公共 R2；与 Intel macOS workflow 独立并行。
- `.github/workflows/release-production.yml`：`v*` 标签正式发布；Windows 重型校验和打包由 `release-factory-v2.yml` 执行，并行调用 Intel 与 Apple Silicon macOS reusable build。

当前触发规则：

| 事件 | 行为 |
| --- | --- |
| Pull Request → `dev/test/prod` | 轻量检查；arm64 workflow 对其 paths 过滤匹配的构建相关改动额外执行 DMG 打包 |
| push → `dev` | Windows workflow 构建 Electron；独立 macOS workflows 并行构建 Intel 与 Apple Silicon DMG。macOS dev 构建跳过重复 release test-report 生成，三者互不等待 |
| push → `test` | Windows workflow 构建 Electron；独立 macOS workflows 并行构建 Intel 与 Apple Silicon DMG。macOS test 构建跳过重复 release test-report 生成，三者互不等待 |
| push → `prod` | Windows、Intel macOS 与 Apple Silicon macOS 使用独立 workflow 完整构建并保存短期 artifact，**不覆盖公共 R2 latest** |
| push → `v*` tag | Release Factory 完整校验 Windows 产物；并行构建 Intel 与 Apple Silicon macOS DMG。GitHub Release 保存 Windows + 两种 macOS 资产；R2 分别更新 `mira/latest/`、`mira/macos-intel/latest/` 与 `mira/macos-arm64/latest/` |

Windows 分支构建仍由 Electron 独立 job 执行；Intel macOS 已拆到独立 workflow，因此其长耗时不会延长 Windows `Build Desktop Apps` workflow。GitHub Actions 只上传最终桌面安装文件，不上传 `win-unpacked`、调试配置或整个 release 目录：

| 平台 | 分支包 / Release 资产 |
| --- | --- |
| Electron Windows | `*Setup*.exe`、对应 `.exe.blockmap` |
| Electron macOS Intel | `*.dmg`、对应 `.dmg.blockmap`；当前未签名，仅作为 Intel 兼容性 / 内部发板资产 |
| Electron macOS Apple Silicon | `*.dmg`、对应 `.dmg.blockmap`；当前未签名，仅作为 arm64 内部发板资产 |
| GitHub 自动生成 | Source code (`.zip`、`.tar.gz`，仅 GitHub Release) |

Actions artifact 为短期构建产物；GitHub Release 保存标签版本历史。

### Cloudflare R2 当前版本分发

公共镜像只由正式 `v*` 标签发布工作流 `.github/workflows/release-production.yml` 更新：

```text
mira/latest/                 # Windows Electron
mira/macos-intel/latest/     # Intel macOS Electron DMG
mira/macos-arm64/latest/     # Apple Silicon macOS Electron DMG
```

普通 `prod` 分支推送只构建和保存短期 artifact，不能写公共 R2。只有稳定的 `vX.Y.Z` Tag 能进入正式发布；不同新版本发布共享串行组，防止相互覆盖。正式发布必须等待 Windows Release Factory、Intel macOS 与 Apple Silicon macOS 构建都成功，且在更新 GitHub Release 前检查 R2 凭据。新的发布工作流拒绝非最新 Tag 覆盖公共 R2；**历史 Tag 自带的旧工作流不会被追溯修改，禁止重跑旧 Tag 发布工作流**。

Tag 发布等待三个构建 job 成功后，先校验并发布 Windows Setup 与 blockmap，再分别校验并追加 Intel、Apple Silicon DMG 与 blockmap；各平台校验文件名、版本及非零大小，并核对 GitHub Release 的对应文件和字节大小；R2 同步后还要检查各平台 latest 目录仅包含预期两个对象且大小匹配。Tauri 资产混入、文件缺失、尺寸不匹配或目录残留均阻断发布。Windows、Intel macOS 与 Apple Silicon macOS 三条发布链都通过后，整体发布状态才成功。

这三个前缀仍各自使用 `--delete` 清理本平台 latest 中的旧产物，不删除历史 GitHub Release / Tag。GitHub 与 R2 上传存在短暂先后窗口；若发生部分失败，工作流必须标红，由维护者重试或修复，不能把部分成功描述为完全发布。旧 `mira/previous/` 不再由工作流主动删除。

R2 所需 GitHub Secrets：

```text
R2_ACCOUNT_ID
R2_ACCESS_KEY_ID
R2_SECRET_ACCESS_KEY
R2_BUCKET
R2_PUBLIC_BASE_URL
```

Windows 公开镜像：`${R2_PUBLIC_BASE_URL}/mira/latest/<asset-name>`；Intel macOS 镜像：`${R2_PUBLIC_BASE_URL}/mira/macos-intel/latest/<asset-name>`；Apple Silicon macOS 镜像：`${R2_PUBLIC_BASE_URL}/mira/macos-arm64/latest/<asset-name>`。离线发布校验回归：`node --test scripts/release/verify-release-mirror.test.mjs`。

## Embedding / Rerank

DSK-023：构建不再下载、归档或携带内置 Embedding/Rerank 模型与 WASM runtime。Piper 独立语音运行时不受影响。

## macOS 本地听写

Apple 芯片版使用 macOS SDK 26 及以上版本的 Swift 编译器构建 `server/src/speech/LocalDictation.swift`。开发启动和打包均通过 `scripts/prepare-macos-dictation.mjs` 准备 `speech/mira-dictation`。安装包只携带程序，不含语音模型。运行时要求 macOS 26 及以上版本和已安装的系统识别语言。缺少 SDK 时构建会提示跳过本地听写，其余语音功能保持可用。

## Piper 运行时资源

Piper 由独立语音服务使用，仅随 Windows 版分发，运行时由应用内置，不要求最终用户额外安装 `piper.exe`。

当前构建输入和 staging 规则：

```text
.local-runtimes/piper/windows-amd64/<version>/
  piper_windows_amd64.zip
  extracted/piper/
    piper.exe
    onnxruntime.dll
    piper_phonemize.dll
    espeak-ng-data/
    ...

.artifacts/speech/piper/
  piper.exe
  onnxruntime.dll
  piper_phonemize.dll
  espeak-ng-data/
  ...
```

构建命令：

```bash
pnpm prepare:piper-runtime
```

当前行为：

- 固定下载官方 `piper_windows_amd64.zip`
- 先复用 `.local-runtimes/` 持久缓存
- 再复制到 `.artifacts/speech/piper/`
- `prepare-desktop-artifacts` 会自动执行这一步
- Electron resources 会带上 `speech/piper/` 目录

服务端运行时解析顺序：

1. 显式调试覆盖 `UIC_TTS_PIPER_EXECUTABLE`，指定文件不存在时直接报错。
2. 打包后由 `resources/node-runtime/node.exe` 启动，只读取 `resources/speech/piper/piper.exe`。
3. 开发环境先读取 `.artifacts/speech/piper/piper.exe`，然后检查 `.local-runtimes/piper/windows-amd64/<version>/extracted/piper/piper.exe`。

业务含义：

- 用户只需要配置 Piper 语音包路径
- `piper.exe`、依赖 DLL 和 `espeak-ng-data` 由应用负责提供

当前支持边界：

- 当前内置 `Piper` 运行时稳定支持 `phoneme_type=espeak` 的语音包
- `phoneme_type=pinyin` 的中文语音包当前不在稳定支持范围内
- 这不是打包路径问题，而是当前运行时兼容性边界
- 具体样例和技术债说明见：
  - `../speech/README.md`
  - `../developments/defect-log.md`

## Terminal Dev Runtime

Node/npm/npx、MinGit、uv、ripgrep 的固定版本、checksum、共享 Electron staging、终端 PATH 与低资源 smoke 规则见：

- `terminal-dev-runtime.md`

## Release 构建原则

默认普通打包执行完整测试流程并将生成的官方 JSON 报告随包保存；显式 `--notest`（包括 macOS dev/test 构建）不重新生成报告。Windows 正式 Tag 发行使用 Release Factory V2 独立验证清单，复用通过验证的报告。

这条规则的含义：

- release 包里的测试报告不能依赖开发过程中偶然留下的 `coverage/` 临时目录。
- client 和 server 都要有各自独立的官方报告目录。
- 日常开发时单独跑某个 test file，不应覆盖官方报告。
- dev 页面读取的是“最近一次完整测试留下的稳定报告”，不是“刚刚那次临时测试输出”。
- 如果完整测试连官方 JSON 都生成不出来，构建应直接失败。

当前实现采用两层产物：

1. `coverage/`

   Vitest 本次运行的临时输出，包含 HTML、lcov、`coverage-summary.json`、`coverage-final.json`、json reporter 输出等。

2. `test-report/`

   当前认可的官方稳定 JSON 报告目录，仅保存前端自定义渲染需要的 JSON 产物。

普通 `build-dist.js` 打包允许“测试有失败，但官方 JSON 已成功生成”时继续生成诊断安装包，包内开发页仍可展示失败用例；报告缺失或生成中断才阻断这条报告链。**打包成功不等于全量测试通过。** Windows 正式 Tag 发布的 Release Factory V2 另有独立验证清单，失败的验证不能生成合格发行 payload；macOS 正式 Tag 构建仍走普通打包报告链，不能将其报告生成成功误报为全量测试通过。

## Electron Release 流程

入口脚本：

```text
scripts/build-dist.js
```

当前流程：

1. 读取根目录 `package.json` 的 `version`。
2. 生成 release 输出目录名：

   ```text
   release/v<version>_<YYYYMMDD>_<HHMMSS>/electron/
   ```

3. 清理旧的 `.artifacts/electron-app`。
4. 执行 `pnpm version:sync`，同步 workspace 版本字段。
5. 执行 `pnpm internal:prepare:desktop-artifacts`。
6. 按目标平台解析 electron-builder flag。
7. 进入 `.artifacts/electron-app`，执行 `electron-builder --win` 或 `electron-builder --mac`。
8. 打包成功后清理 `.artifacts/`。
9. 按 `RELEASE_KEEP_COUNT` 清理旧 release 目录。

当前 Electron package 脚本只接受：

```text
win
windows
mac
macos
mac-arm64
macos-arm64
```

未指定目标时自动识别宿主平台与架构；未知平台会直接失败，不再静默回退到 Windows 包。

Electron staged app 位于：

```text
.artifacts/electron-app/
```

主要内容：

```text
.artifacts/electron-app/
  main.cjs
  preload.cjs
  package.json
  electron-builder.yml
  runtime.config.cjs
  desktop/dist/
  backend/
  icons/
  node-runtime/
  terminal-runtime/
```

最终 Electron 包中：

```text
resources/app.asar
resources/server
resources/node-runtime
resources/terminal-runtime
resources/runtime.config.cjs
```

后端由 Electron main process 启动：

```text
resources/node-runtime/node.exe resources/server/server.cjs
```

## 触界浏览器扩展产物

浏览器扩展的产品名为“触界”，包含“见行”和“剪藏”两项能力。开发版和生产版分别通过以下命令生成：

```bash
pnpm --dir mira-clipper-ext dev
pnpm --dir mira-clipper-ext dev:extension
pnpm --dir mira-clipper-ext prod
```

`dev` 保持 Windows 开发流程：先构建 `MiraWebBridgeHost.exe`，再打包开发版扩展。`dev:extension` 只打包开发版 CRX，不构建 Native Host；它仍要求有效的开发签名密钥。macOS Electron Core 开发命令不自动执行扩展打包，Native Messaging 在对应平台实现完成前保持明确不可用。

macOS 上的 `pnpm dev` 会在启动前执行 `scripts/prepare-electron-macos-dev.mjs`。该脚本只在 Darwin 上为 npm 下载的 `Electron.app` 补本机 ad-hoc 开发签名，用于通过本地 Gatekeeper 执行检查；它不会进入 release payload，也不能替代正式包的 Developer ID 签名、公证与 staple。

随后执行的 `scripts/prepare-node-pty-macos-dev.mjs` 只恢复当前 `darwin-${arch}` node-pty `spawn-helper` 的执行位，用于修复上游 npm 包权限缺失导致的 `posix_spawnp failed`。它不读取或修改 `win32-*` 预构建目录；正式打包时，`server/build.js` 独立将 macOS 暂存副本中当前架构的 `spawn-helper` 权限设为 `0755`。`scripts/smoke-staged-server-runtime.mjs` 使用随包 Node 通过 node-pty 启动系统 Shell 并核对退出码。

macOS 开发态 smoke：

```bash
pnpm smoke:electron:chat:mac
# 触界 / Workbench readiness (Windows use smoke:electron:chat:win)
pnpm smoke:electron:chat:mac --browser-workbench --workbench-recovery
pnpm smoke:terminal:mac
```

Electron Chat smoke 使用 `.test-artifact/` 下的隔离数据库、Workspace 和附件目录，并为 backend 与 Vite 分配动态端口。它验证真实 Electron 登录、Chat Composer、普通附件 Draft、鉴权上传与落盘，不要求配置外部 LLM，也不把 Provider 回复计入本项证据。Terminal smoke 单独验证 POSIX 临时命令、持久 PTY 会话复用与进程组清理。

触界联合 smoke 规格以 `scripts/smoke-browser-workbench-flow.mjs` 和 `scripts/smoke-workbench-recovery-flow.mjs` 为可执行真相源：

- 从辅助工作区的「新建工作面向」进入「打开 触界 / Open Reach」，使用真实地址栏与本地 HTTP 测试站点。
- 统一三点菜单验证系统浏览器入口、当前账号会话和明确禁用的扩展管理项（暂未开放）；菜单与真实 Modal 遮挡 native view，关闭后恢复同一载体。保留地址编辑、native bounds、表单/JS 状态、popup、新标签与关闭释放的断言。
- 注入导航失败、独立网页 renderer crash、native carrier destroy，分别验证显式重试/重新输入网址恢复，并检查 Tab 身份与 native 载体释放。
- 真实应用重启后先恢复休眠 checkpoint，不自动访问站点或创建 native view；显式恢复后验证页面与持久 Cookie，关闭后再次重启不得复活已关闭标签。

全部断言通过、命令退出码为 0 才记为联合 smoke 通过。仅使用隔离 userData、数据库和 loopback 站点；不涉及真实账号网页、扩展执行、模型调用或安装包验收。运行时若启用了代理，应为测试进程设置 `NO_PROXY` / `no_proxy` 包含 `127.0.0.1,localhost`。UI 变更应同步更新用户入口与相应断言，不以旧按钮不可见为产品故障，也不通过删除实际能力断言获得绿灯。

桌面端打包和用户下载统一使用 `Chujie.crx`，ZIP 产物使用 `Chujie.zip`。Electron 和 shared desktop artifacts 必须引用相同文件名。

改名不改变扩展身份：签名密钥路径、Chrome 扩展 ID、Native Host 注册名和 `MiraWebBridgeHost.exe` 文件名保持稳定，确保已有安装可以继续升级和连接。

## Shared Desktop Artifacts 流程

入口脚本：

```text
scripts/prepare-desktop-artifacts.js
```

当前流程：

1. 生成应用元信息：

   ```text
   server/app-meta.json
   .artifacts/server-bundle/app-meta.json
   ```

2. 强制生成 client/server 官方测试报告 JSON。
3. 构建 renderer：

   ```bash
   pnpm internal:build:desktop
   ```

4. 构建 backend bundle：

   ```bash
   pnpm internal:build:server
   ```

5. 把前端官方测试报告复制进 backend bundle：

   ```text
   .artifacts/server-bundle/client-coverage/test-report.json
   .artifacts/server-bundle/client-coverage/coverage-report.json
   ```

6. 把服务端官方测试报告复制进 backend bundle：

   ```text
   .artifacts/server-bundle/server-coverage/test-report.json
   .artifacts/server-bundle/server-coverage/coverage-report.json
   ```

7. 准备并复制 renderer dist、icons、runtime config、固定 Node/npm/npx 和 Terminal Dev Runtime。
8. 组装 `.artifacts/electron-app`。

## Backend Bundle 流程

入口脚本：

```text
server/build.js
```

输出目录：

```text
.artifacts/server-bundle/
```

当前内容：

```text
.artifacts/server-bundle/
  server.cjs
  app-meta.json
  package.json
  tools/
  static/
  node_modules/
  client-coverage/test-report.json
  client-coverage/coverage-report.json
  server-coverage/test-report.json
  server-coverage/coverage-report.json
```

`server.cjs` 由 esbuild 打包。`better-sqlite3`、`sqlite-vec` 和 `node-pty` 等 native 包不进入 bundle，而是复制到 `node_modules/`。

当前 native module 复制逻辑按构建宿主的 `platform-arch` 选择：

- `better-sqlite3`
- `@img/sharp-<platform>-<arch>`（Darwin / Linux 同时复制对应 libvips 包）
- `sqlite-vec` + 对应平台包（Windows 将 Node 的 `win32` 映射为包名使用的 `windows`）
- `node-pty/prebuilds/<platform>-<arch>`
- `bindings`
- `file-uri-to-path`

Windows x64、Darwin x64 与 Darwin arm64 均有历史 staged runtime 证据；每个候选版本仍需按目标架构独立验证，不能由其他架构结果代替。

## 测试报告入包规则

开发页当前读取以下静态文件：

```text
/client-coverage/test-report.json
/client-coverage/coverage-report.json
/server-coverage/test-report.json
/server-coverage/coverage-report.json
```

Fastify 后端会在启动时检测并暴露这些目录：

```text
client-coverage -> GET /client-coverage/
server-coverage -> GET /server-coverage/
```

Release 包内这些文件位于：

```text
resources/server/client-coverage/test-report.json
resources/server/client-coverage/coverage-report.json
resources/server/server-coverage/test-report.json
resources/server/server-coverage/coverage-report.json
```

当前 release 规则：

1. 构建前清理 client/server coverage 目录。
2. 强制运行 client tests with coverage。
3. 强制运行 server tests with coverage。
4. 从这次完整运行生成 client/server 官方 `test-report.json` 和 `coverage-report.json`。
5. 校验以下文件都存在：

   ```text
   desktop/test-report/test-report.json
   desktop/test-report/coverage-report.json
   server/test-report/test-report.json
   server/test-report/coverage-report.json
   ```

6. 再复制官方测试报告进入 `.artifacts/server-bundle/`。

实现入口：

```text
scripts/generate-test-report.js
```

当前脚本职责：

- 清理 `desktop/coverage` 和 `server/coverage`
- 运行 client/server 完整测试并生成 coverage 临时产物
- 从 Vitest json reporter 生成官方 `test-report.json`
- 从 `coverage-summary.json` + `coverage-final.json` 生成官方 `coverage-report.json`
- 把官方 JSON 写入 `desktop/test-report` 与 `server/test-report`
- 校验官方报告完整性

## 官方测试报告目录

前端：

```text
desktop/test-report/
  test-report.json
  coverage-report.json
```

服务端：

```text
server/test-report/
  test-report.json
  coverage-report.json
```

这两个目录是开发页和 release 包共同复用的稳定报告源。

> **报告时间性：** 这些 JSON 是最后一次完整生成留下的测试快照，不是当前 commit 的实时测试结论。源码变更后若完整 Vitest/coverage 生成失败，应保留原快照并在 PR 中披露失败用例，不能手工改动测试结果或把旧用例名当成当前支持能力的证据。尤其是 DSK-011 退役后的旧 Tauri 用例名，需要待完整测试恢复后由 `scripts/generate-test-report.js` 正式刷新；验证旧 Tauri runtime 注入被拒绝的负例仍应保留。

### `test-report.json`

用于承载测试结果本体，至少包含：

- 顶层 summary
- suite 列表
- case 级 pass / fail / pending / todo
- duration
- failure messages

### `coverage-report.json`

用于承载覆盖率本体，至少包含：

- overall summary
- file 级 summary
- statement / function / branch / line 命中数据
- 前端自定义渲染所需的原始 map / hits 信息

这份 JSON 不等于 HTML 报告，但它包含了前端自定义渲染出 Vitest/Istanbul 视图所需的核心结构。

### 当前体积债务

当前官方测试报告 JSON 已能满足开发页渲染和 release 入包，但体积明显偏大。

2026-07-02 本地实测：

- `desktop/test-report/coverage-report.json` 约 `11 MB`
- `server/test-report/coverage-report.json` 约 `10.8 MB`

同时，当前还会额外复制一份到：

- `server/client-coverage/`
- `server/server-coverage/`

这意味着测试报告链路目前存在两类可见债务：

1. 单个 `coverage-report.json` 体积过大，已进入 10MB 级别。
2. 官方报告目录与 backend 静态目录各保留一份，存在重复文件拷贝。

当前阶段先保留现状，原因是：

- 现在这份 JSON 结构已经能稳定支撑前端自定义测试报告页。
- 先保证“完整测试 -> 生成稳定 JSON -> 开发页复用 -> release 入包”主链稳定，比立即压缩结构更重要。

后续优化方向已明确：

- 用脚本把前后端测试报告合并成单一 JSON 载荷，而不是继续分散成多份平行静态文件。
- 合并时同步处理重复字段、共享 metadata、scope 分区和可选裁剪策略。
- 目标是减少磁盘重复拷贝、降低打包体积，并为后续前端按需加载打基础。

DSK-024：旧的 Git 跟踪报告已过期，移除版本控制中的生成快照。报告仍由现有生成器按实际源代码重新生成，release 仍按验证链路提供真实报告；没有报告时不得用历史数据冒充当前覆盖率。

如果某次完整测试在失败退出前没有产出 coverage artifacts，脚本仍会生成一个 `coverage-report.json` 占位文件，并显式标记覆盖率明细当前不可用；这样开发页和 release 包至少还能稳定展示该次测试结果本体。

## Dev 同步规则

入口脚本：

```text
scripts/generate-dev-coverage.js
```

规则如下：

1. `pnpm dev` 自动识别 Windows/macOS，只同步已有的 `desktop/test-report` 和 `server/test-report`。
2. 如果官方报告缺失，仅创建静态目录并明确提示；不运行全量测试，也不阻塞启动。
3. 只把官方 JSON 同步到：

   ```text
   server/client-coverage/
   server/server-coverage/
   ```

4. 日常单独执行 `vitest` 不会修改官方报告目录，除非显式运行：

   ```bash
   pnpm test:report
   ```

5. `pnpm test:report` 显式生成并同步真实完整报告；已启动的开发环境可以刷新页面读取新报告。没有报告时显示暂无报告，不使用伪造数据。正式打包和 Release Factory 的验证规则不变。

## Vitest 失败时的覆盖率策略

当前 desktop / server 的 Vitest 配置都显式开启了：

```text
coverage.reportOnFailure = true
coverage.reporter 包含 json 与 json-summary
```

这意味着：

- 测试失败时仍应尽量保留 `coverage-final.json` 与 `coverage-summary.json`
- `scripts/generate-test-report.js` 会优先把这两份 coverage 原始文件转换成官方 `coverage-report.json`
- 如果某次运行仍然没有 coverage 明细落盘，脚本才会写入一个“coverage 不可用”的占位 JSON，而不是让前端或打包流程直接断掉


## Release 输出和保留策略

release 输出根目录：

```text
release/
```

Electron：

```text
release/v<version>_<YYYYMMDD>_<HHMMSS>/electron/
```

默认只保留最近 `3` 个 release 目录。

覆盖保留数量：

```bash
RELEASE_KEEP_COUNT=5 pnpm build win
```

PowerShell：

```powershell
$env:RELEASE_KEEP_COUNT=5
pnpm build win
```

旧目录被 Windows 锁定时，清理应跳过该目录，不让 release 构建失败。

## 当前平台边界

正式 Release Factory V2 的 Windows Electron 发布以 Windows x64 为正式合同；R2 的 Windows 主分发前缀保持 `mira/latest/`，Intel 与 Apple Silicon macOS 包分别使用 `mira/macos-intel/latest/` 和 `mira/macos-arm64/latest/`。

Electron 另有独立的 Intel 与 Apple Silicon macOS CI / GitHub Release 路径：

- GitHub-hosted `macos-15-intel` runner 上执行 `node scripts/build-dist.js mac`；`macos-15` arm64 runner 上执行 `node scripts/build-dist.js mac-arm64`；
- server native module、bundled Node 26.13.1 与 staged runtime smoke 应分别按 `darwin-x64` 和 `darwin-arm64` 实际验收；Node 24 的历史验收不代表 Node 26 已验证通过；
- `dev/test/prod` 保存短期 Actions DMG artifact；其中 `dev/test` 为降低重复 CI 成本跳过 release test-report 重生成，`prod` 保持完整打包但不写公共 R2；
- `v*` tag 使用完整 Intel 与 Apple Silicon macOS 打包并把两个 DMG 追加到 GitHub Release；
- Intel 与 Apple Silicon DMG 当前**未做 Developer ID 签名与公证**；仅正式 `v*` 发布可同步到各自的 R2 前缀；
- Intel 与 Apple Silicon 是独立原生构建目标，互不替代实际运行和安装验收证据。

其余边界：

- 根命令 `pnpm build` 自动选择当前宿主平台及架构；显式 `pnpm build win`、`pnpm build mac`、`pnpm build mac-arm64` 与 CI 的 `build-dist.js` 参数等价；
- `build-dist.js` 接受 `win/windows/mac/macos/mac-arm64/macos-arm64`，未知平台直接失败。

## 改造优先级

### P0：Release 测试报告链路

状态：已落地第一版。

当前入口：

```text
scripts/generate-test-report.js
```

后续可继续补充：

- 报告生成耗时统计
- 输出 `.artifacts/reports` 作为 Electron 连续打包时的共享缓存
- 更清晰的失败摘要输出

### P1：Artifact 分层

目标：

- `reports`：测试报告生成与校验
- `stage`：准备 renderer/server/docs/runtime inputs
- `package`：Electron 调用各自打包器
- `release-output`：时间戳目录、保留策略、清理

这样可以减少 Electron 脚本里的重复逻辑。

### P2：平台显式化

目标：

- Windows 构建继续稳定
- 未支持的平台显式失败
- 未来支持 macOS / Linux 时再加入平台 native module 解析、Node runtime 命名规则

## 相关文档

- `../developments/release-management.md`
