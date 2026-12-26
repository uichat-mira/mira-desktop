# Terminal Dev Runtime 打包

Status: Current
Owner: runtime
Last verified: 2026-12-21
Layer: raw-source
Module: Build
Feature: TerminalDevRuntime
Doc Type: current-contract
Canonical: true
Related:
  - README.md
  - ../architecture/README.md
  - ../../scripts/terminal-runtime.lock.json
  - ../../scripts/prepare-terminal-runtime.mjs
  - ../../scripts/terminal-runtime-staging.js

## 范围

Terminal Dev Runtime 只为现有 `terminal_session -> host_spawn / PTY -> Windows Job Object -> host runtime` 提供随包开发工具。它不改变终端工具合同、PTY 持久会话、进程树归属、workspace、approval、Harness、Planner 或 Agent Graph。

## 目标与接入状态

| 锁键 | manifest 平台 / 架构 | 当前准备入口 |
| --- | --- | --- |
| `win32-x64` | `windows` / `x64` | 九个入口，默认 PowerShell，显式 Bash |
| `darwin-x64` | `darwin` / `x64` | 共用后端 Node，九个入口 |
| `darwin-arm64` | `darwin` / `arm64` | 共用后端 Node，九个入口 |

`terminal-runtime.lock.json` 的 schemaVersion 为 2。每个目标从 `node-runtime.lock.json` 取 Node 归档，npm 和 npx 由同一归档提供。其余组件在 `targets[目标].components` 声明。值为 null 时，直接运行套件准备会报错。三个目标统一调用 `prepare-terminal-runtime.mjs`。macOS 从同一个 Node 归档提取后端和 npm，复用原有 Node 缓存。

新增入口时同步更新 `terminal-runtime-contract.mjs` 中的入口映射、版本与体积来源、私有 PATH 和验证用例。DEV-04 消费发行物中的 v1 清单，不需要读取构建锁。

### 清单样例

下列是 Windows 真实暂存的字段节选。完整文件另含其余八个组件、授权和体积数据。

```json
{
  "version": 1,
  "platform": "windows",
  "architecture": "x64",
  "components": {
    "node": {
      "component": "node",
      "version": "26.13.1",
      "runtimePath": "node-runtime/node.exe",
      "architecture": "x64",
      "sourceUrl": "https://nodejs.org/download/release/v26.13.1/node-v26.13.1-win-x64.zip",
      "archiveSha256": "e2edda75bfb089654705cf65a13b58933bfd5f57148e8ebda916f58a2474f1f7",
      "runtimeSha256": "f5109dc868ec38703ad8f305e0aceece717cb60d4889873f434017af4e96cccb",
      "license": "MIT",
      "licenseUrl": "https://github.com/nodejs/node/blob/v26.13.1/LICENSE"
    }
  },
  "pathOrder": ["node-runtime", "terminal-runtime/bin", "terminal-runtime/git/cmd", "terminal-runtime/git/mingw64/bin", "terminal-runtime/git/usr/bin", "system"]
}
```

运行 `node --test scripts/terminal-runtime-contract.test.mjs`。三目标夹具只构造二进制头与脚本入口，用于验证目标选择、清单生成、复制、损坏拒绝和缓存隔离。真实归档需分平台单独验证。

## macOS 资源与复验

两个目标分别锁定原生 Node 26.13.1、Dugite Native 2.56.1、uv 0.11.31、ripgrep 15.2.0 和 jq 1.8.1。npm/npx 11.20.0 共用 Node，uvx 共用 uv 归档。系统提供 /bin/sh 和 /bin/bash。构建机的 otool 只供依赖审计。应用不安装 Homebrew、CLT、Bash 或 Python。

私有 PATH 依次为 `node-runtime`、`terminal-runtime/bin`、`terminal-runtime/git/bin` 和系统目录。Dugite 的默认 exec-path 为 //libexec/git-core。Git 启动脚本将 helper 和默认模板定位到包内，原生 Git 摘要另存为 binarySha256。保留相对链接、Git LFS 3.8.1 和 HTTPS helper，使用系统 libcurl，不分发可选的 Git Credential Manager 和 .NET。许可与源码表随包置于 `terminal-runtime/licenses`。正式分发前需提供对应 GPL 源码、补丁及构建脚本。

在匹配目标的 Node 环境中分别运行 `pnpm build mac` 或 `pnpm build mac-arm64`。仅开发套件调试可运行 `pnpm prepare:terminal-runtime` 后对 .artifacts 验证。终验用 DMG 中实际取出的资源目录，签名后复验同一份清单。任何改写原生入口的签名步骤都必须在生成其摘要前完成。

```bash
node --test scripts/terminal-runtime-contract.test.mjs
R="/path/to/UIChat Mira.app/Contents/Resources"
node scripts/smoke-macos-terminal.mjs "$R" https://github.com/octocat/Hello-World.git
node scripts/smoke-staged-server-runtime.mjs "$R"
codesign --verify --deep --strict --verbose=2 "$R/../.."
spctl --assess --type execute --verbose=2 "$R/../.."
```

HTTPS 参数可指向自有测试库并通过 GIT_SSL_CAINFO 指定 CA。离线省略 URL 时仅跳过 HTTPS。探针使用临时 HOME、中文空格路径、私有 PATH 和系统 Bash，不读取用户 shell 配置。DEV-04 负责在真实 Terminal 会话中消费清单。

### DEV-02 分会场验证记录（2026-12-21）

基线 bcd7a178，Electron 45.1.0，0.107.1 内部候选。两次打包均用同架构 Node 26.13.1、同版本 Electron 和相同打包选项，跳过内建测试报告。ARM64 为原生运行，Intel 为同机 Rosetta 下使用 x64 Node、原生依赖和 Electron，未验证 Intel 实机。部分上游归档由镜像补齐并按官方 SHA-256 核验。候选 DMG 沿用内部未签名流程。

| 目标 | 基线 → 候选（字节） | 增量 | Node 与套件暂存（字节） | DMG SHA-256 |
| --- | ---: | ---: | ---: | --- |
| arm64 | 307938683 → 353638518 | 43.58 MiB | 255005074 | `e5333130d21cd4996aa29857000d81158c0ce5629245e96f032247080e61efe4` |
| x64 | 313010485 → 361624786 | 46.36 MiB | 266751032 | `063f6538cf9d65ec4811ac5f7b868b380f8aa3f0eeb45ecf01b7e8f70f96bcca` |

从只读挂载的 DMG 复制应用，分别核对两个运行时目录的 2165 项文件与链接。内容、执行位和链接目标均一致。每包仅一个 node 文件。每套 17 个 Mach-O 可执行文件均为目标架构，otool 仅见 /usr/lib 与 /System/Library。两套 terminal-runtime/manifest.json 的 SHA-256 分别为 arm64 `05accd25a3232bf91d0494dc51d6c070029f1be0ba30cd0dda2f5ea7e5ec5141` 和 x64 `ccd40a15cb1e5185a7e9d6b6fd59c73bb8bc1c9105e2dc2f2b17d5f2f3170589`。

两端均通过 Bash 3.2、九入口版本、npm pkg、npx 离线本地命令、Git init/commit/worktree、模板、LFS、rg 和 jq。HTTPS ls-remote 在本地受信测试 CA、Gitee 和 kernel.org 均返回 HEAD，GitHub 直连超时。包内 Node ABI 147、SQLite、鉴权和技能目录通过，独立后端 health 分别为 3792 / 6465 ms。隔离用户目录和端口启动 Electron 到 /health 200 首轮约 7 / 40 秒，包含 Rosetta 首启开销。构建机装有 CLT，已隔离第三方 PATH，尚缺未装 CLT 的干净设备实测。pnpm check 与 11 项合同测试通过。

仅给外层应用临时签名无法通过嵌套 Helper 的严格检查。在提取的应用副本上执行本地 ad hoc 深签后，两端 codesign --verify --deep --strict、九入口回归和本地 HTTPS 均通过，两个运行时目录与暂存文件再次逐项核对一致。深签副本启动到 /health 200 分别约 6 / 49 秒。没有可用 Developer ID，未公证，不能作为 Gatekeeper 认可的发行包。真实 Terminal 联验留给 DEV-04。

## Windows 固定组件

Node 的版本、下载 URL、许可证与 SHA-256 见 `scripts/node-runtime.lock.json`，其余归档见 `scripts/terminal-runtime.lock.json`。构建不请求 `latest`：

| Component | Version | Distribution | License |
| --- | --- | --- | --- |
| Node | 26.13.1 | 官方 Windows x64 archive | MIT |
| npm / npx | 11.20.0 | Node archive 内置 | Artistic-2.0（npm 自身） |
| Git | 2.55.0.windows.3 | MinGit 64-bit | GPL-2.0-only 与随包组件许可证 |
| uv / uvx | 0.11.31 | 官方 Windows x64 archive | Apache-2.0 OR MIT |
| ripgrep | 15.2.0 | 官方 MSVC Windows x64 archive | Unlicense OR MIT |
| jq | 1.8.1 | jq-win64.exe | MIT 及随包声明 |
| Bash | 5.3.15 | PortableGit 2.55.0.3 x64 | GPL-3.0-or-later 及组件许可 |

Windows 以 MinGit 为主体，从同版 PortableGit 仅提取下列增量。MinGit 保留 `git-remote-http(s)`、OpenSSL/curl DLL、CA bundle、OpenSSH、Git Credential Manager、worktree 与 Git 子命令依赖，不提供完整 Git Bash 桌面环境、GUI 或文档集合。

Python 不随安装包预装。`uv` 在用户需要时下载并管理 Python；这不改变未来 `python_session` 或 managed Python sandbox 合同。

### Windows 精简清单

`scripts/terminal-runtime-contract.mjs` 的 portableGitFiles 和 minGitFiles 定义精简增量与复用依赖。构建先校验归档 SHA-256，再用 electron-builder 的 7za 按清单解包，不执行自解压程序。既有文件禁止覆盖。清单的 components.bash.files 记录 28 个文件的相对路径与 SHA-256，准备和暂存检查 x64 PE，复制前后校验内容。

- 新增 bash、chmod、cygpath、gzip、kill、patch、ps、sleep、tar、tee、unzip、which 和 msys-bz2-1.dll。新增程序与 DLL 共 3797227 字节。
- 复用 sh、grep、sed、awk、find、xargs 和 msys-2.0、msys-intl-8、msys-iconv-2、msys-pcre-1、msys-gmp-10、msys-mpfr-6、msys-readline8、msys-gcc_s-seh-1、msys-ncursesw6 DLL。保留 sh.exe，显式 Bash 必须使用 git/usr/bin/bash.exe。PowerShell 的 ps、kill、sleep、tee 别名不变。在 Bash 内需要外部同名程序时使用 .exe 后缀。
- 来源为 Git for Windows v2.55.0.windows.3。增量对应 bash 5.3.015-1、coreutils 8.32-5、msys2-runtime 3.6.9-2、gzip 1.14-2、patch 2.7.6-3、tar 1.35-3、which 2.25-1、unzip 6.0-3、bzip2 1.0.8-4。随包保留 MinGit 许可和 THIRD_PARTY_NOTICES.md，licenses/ 包含 GPLv3、unzip、bzip2 和 jq 文本。正式再分发前需配套对应源码、补丁和构建脚本，来源索引不能替代源码。

### DEV-03 隔离验证（2026-12-21）

Windows x64 同机对照基线 b49a0d66。两组均用 Electron 45.1.0、electron-builder 24.13.3、同一 electron-builder.yml 和相同壳文件（package.json、main.cjs、runtime.config.cjs），仅替换两棵 runtime 目录。部分下载通过镜像取得，摘要按官方发布值校验。这里测量真实 NSIS 压缩与展开差值，未引入桌面渲染资源、后端、Piper 或浏览器扩展，不能据此推断完整应用大小或启动结果。

| 资源 | NSIS 字节 | 展开字节 | Setup SHA-256 |
| --- | ---: | ---: | --- |
| 基线 | 193382540 | 661213143 | 4b13b7d6ccd11910a69d5de36d46ad2b8965da8d273672e0582f475c752f9ef9 |
| DEV-03 | 195377644 | 666431311 | 08864364bfb2ec234b29f7348f9f549456c47ff3dfa1860f3b0a4c43526f7123 |
| 增量 | 1995104 | 5218168 | 包含 jq、uvx、声明与清单 |

从 Setup 提取的 terminal-runtime/manifest.json SHA-256 为 `436a28f6f77ea779a7691251e7df2c1b6c4453a5853d46dc60440e84226fceb9`。九个应用入口全部解析到包内。Bash 输出 `BASH_VERSION=5.3.15(1)-release posix=off` 和 `/usr/bin/bash`。隔离 PATH 后 npm、npx 离线样例、Git 提交、worktree、中文空格路径、管道、cygpath、tar/gzip、unzip 和 jq 均通过。逐个移走 bash.exe、tar.exe、msys-2.0.dll、msys-bz2-1.dll 时校验拒绝，恢复后通过。实测设备已装 Git，未验证全新 Windows 镜像。完整应用和真实 Terminal 会话留给 DEV-04 与 #606。

```powershell
node --test scripts/terminal-runtime-contract.test.mjs
pnpm prepare:terminal-runtime
node scripts/smoke-windows-terminal.mjs .artifacts
# 对从对应 NSIS 解开的 resources 再运行一次
node scripts/smoke-windows-terminal.mjs "<解包目录>\resources"
pnpm check
```

## 准备、缓存与校验

```bash
pnpm prepare:terminal-runtime
```

流程：

1. 从锁文件读取固定 archive。
2. 复用 `.local-runtimes/terminal-dev/<目标>/<组件>/<版本>/` 内的归档。自定义 `MIRA_TERMINAL_RUNTIME_CACHE_ROOT` 时仍追加目标目录。
3. 每次核对归档 SHA-256。损坏的缓存在线时重新获取，离线时报错。始终从已验证归档重新解压，不信任旧解压目录中的标记。
4. 按目标暂存 Node、npm/npx 和对应的开发工具。
5. 校验原生入口的 PE x64 或 Mach-O 架构，再执行实际 `--version` 校验。复制到发行目录前后均核对目标、私有 PATH、入口与 SHA-256。
6. 生成 executable SHA-256、`manifest.json` 和 `THIRD_PARTY_NOTICES.md`。

设置 `MIRA_TERMINAL_RUNTIME_OFFLINE=1` 后只允许使用已通过校验的缓存，不会联网。构建阶段不会下载 `latest`，应用运行时也不会下载 Git、uv 或 ripgrep。

## Windows 目录结构

```text
resources/
  node-runtime/
    node.exe
    npm.cmd
    npx.cmd
    node_modules/npm/
    LICENSE
  terminal-runtime/
    manifest.json
    THIRD_PARTY_NOTICES.md
    bin/
      uv.exe
      uvx.exe
      jq.exe
      rg.exe
    licenses/
    git/
      cmd/git.exe
      mingw64/
      usr/bin/bash.exe
      usr/bin/ssh.exe
      LICENSE.txt
```

`scripts/terminal-runtime-staging.js` 是 Electron 与 staged smoke 共用的复制与最终文件校验入口。Electron 把两棵 runtime 目录作为 `extraResources`，并通过 `UI_CHAT_DESKTOP_RESOURCES_ROOT` 向 Backend 传递 resources 根目录。

`server/build.js` 将 `node-pty` 作为外置 native dependency 复制到 Backend bundle，只保留 Windows x64 runtime 文件并删除 PDB；构建结束立即执行一次 `require("node-pty")`。

## 三端 Terminal 解析与关于页查询（DEV-04）

认证后请求 `GET /app/terminal-runtime`，无请求参数，返回 success 信封，禁止缓存。查询使用后端当前工作区和进程环境，不能传入待执行命令或任意目录。它不读取已经打开的 PTY 内部状态，也不预测会话内后续执行的 activate、alias 或 PATH 修改。

- data 包含 platform（win32 / darwin）、architecture、manifestValid 和 components 数组。组件项包含 component、source、status，可选 version、executablePath 和 bundleIssue。来源为 bundled、project、system、uv 或 unavailable。状态为 available、unknown、unavailable、failed、timeout 或 not-installed。声明版本不作为探测成功依据。
- 已激活的虚拟环境和已有 PATH 内的工作区路径优先，然后是通过校验的私有目录，再保留系统路径。不会自动添加未选中的项目脚本目录。POSIX 启动文件可能重排 PATH，因此在启动后、首条命令前再次前置私有路径，复用会话不重复初始化。
- 工具缺失、摘要错误、目标不符或同组目录被禁用时，bundleIssue 与实际来源并列展示。Windows System32 的 bash 占位入口不能作为可用 Bash。关于页不得按清单推断可用性。项目工具和未验证的脚本入口只报告来源，版本未知，查询不执行项目脚本。
- python 表示 PATH 中的解释器，managedPython 表示 uv 离线清单中的安装。仅用 uv python list 查询已有安装，禁止下载。空清单为 not-installed，查询异常为 failed 或 timeout。此接口不记录过去的安装操作，也不主动获取 Python。

### 模型侧环境披露（AGT-191）

Pi Durable 的 `environment` section 复用同一探测模块，不经过 HTTP、不另设探测器。`server/src/tools/terminal/dev-runtime-facts.ts` 把 `probeTerminalRuntime` 的结果压缩为有界摘要：已验证的 bundled/system 组件与版本、仅存在但未验证的入口、不在 Terminal PATH 的组件、工作区本地未验证入口，以及 uv 管理的 Python 状态。摘要不包含绝对安装路径、完整 PATH、凭据或项目脚本执行结果；版本缺失或探测失败一律如实报告，不按清单推断可用性。

- 披露条件为「私有受众且当前 Agent 作用域实际持有 `terminal` Tool」。共享群聊、无 Terminal 权限的作用域，以及被撤回 Terminal 的后续请求都不披露；作用域变化由 Pi 原生 section 差分撤回。
- 一个 run 创建一个事实源实例，Main 与其委派 Child 共用一次探测；同一环境内的连续请求直接复用结果。快照键包含工作区、Shell 与 PATH/VIRTUAL_ENV/CONDA_PREFIX/资源根等环境输入，键变化才重新探测；新 run 重新探测，因此安装状态变化在下一 run 生效。不新增独立缓存服务。
- 实测（Darwin arm64 开发检出，无 bundled 资源根）：每次 run 的首次探测约 30–180 ms（冷进程首次 116–180 ms，随后 28–45 ms），命中后每次 render 0 ms；摘要 350 字符 / 5 行。登录启动文件仍可能重排 system 命令（见上一节），因此 system 来源的版本行标注该边界；快照只声明 Mira Terminal PATH 的解析结果，不冒充 PTY 会话内实时 PATH。

针对性证据见 `server/src/tools/terminal/__tests__/dev-runtime-facts.test.ts` 与 `server/src/agent/durable-runtime/dev-runtime-disclosure.test.ts`。

### 验证矩阵（2026-12-21）

| 环境 | 结果 |
| --- | --- |
| Windows x64，DEV-03 NSIS 提取资源 | PowerShell 5.1，包内 Bash 5.3.15，九个入口命中随包版本，隔离 PATH 下 Python 不可用，uv 管理的解释器未安装 |
| Darwin arm64，DEV-02 DMG 提取资源 | 八个包内工具版本一致，系统 zsh 5.9、Bash 3.2.57，uv 清单发现 3.13.15。一次性、首次持久和复用会话中的 Git、Node、jq 均命中包内路径 |
| Darwin x64，Rosetta，DEV-02 DMG 提取资源 | 八个包内工具及系统 Shell 一致，uv 管理的解释器未安装。三类命令命中包内路径。空 zsh 配置下完整会话测试通过 |

默认 zsh 配置下，Rosetta 续读测试在 350 ms 等待后只读到 oh-my-zsh 初始化警告，基线 6e872bbb 同样复现。单独延长观测至 2500 ms 后输出、取消、清理通过，未调整正式超时或会话控制。ARM64 暂存后端匿名请求返回 401，登录后返回 200。Windows 完整应用 PTY 和 Intel 实机仍需 #606 验证。

## Windows 私有目录顺序

Backend 中的 `server/src/tools/terminal/dev-runtime.ts` 统一构造：

```text
node-runtime
terminal-runtime/bin
terminal-runtime/git/cmd
terminal-runtime/git/mingw64/bin
terminal-runtime/git/usr/bin
system PATH
```

它不修改全局 PATH、不写注册表，也不需要管理员权限。命令级 PATH 中的项目环境按上述优先级保留。

运行时读取 manifest，并以 executable SHA-256 检查 bundled 命令。命令来源分为 `bundled`、`project`、`system`、`unavailable`，同时写入子进程环境变量 `UI_CHAT_TERMINAL_RUNTIME_COMPONENTS`。bundled 文件缺失或校验失败时，对应共享 PATH 目录会被整体移除，避免 shell 继续命中损坏文件；系统 PATH 仍可提供对应命令，两者都没有时状态为 `unavailable`。`rg` capability 探测与实际内容搜索都使用同一解析结果和 executable path。

现有 `grep` 与 read content locate 共用内部 ripgrep provider：优先 `bundled-ripgrep`，bundled 缺失或完整性校验失败时由 Terminal Dev Runtime resolver 选择 `system-ripgrep`，两者都不可用或执行失败时使用 `node-content-scan`。实际 provider 会写入搜索结果 artifact metadata；这不会新增 Planner-facing Tool，也不改变现有 grep/read Tool Contract。

Electron 生产 Backend 必须使用随包独立 Node；若该运行时缺失，显示启动错误并退出，不再回退到 Electron-as-Node。

## 分层验证

日常低资源验证：

```bash
pnpm smoke:terminal-runtime
```

它准备 runtime、构建 Backend bundle、构造 `.test-artifact/terminal-dev-runtime-staged/resources/`，并验证 bundled 命令来源、版本、Git helper、staged `node-pty`、真实 ephemeral/persistent `terminal_session`、Job Object 与 Backend `/health`。

完整 staged 开发流：

```bash
pnpm smoke:terminal-runtime:staged
```

它额外验证 HTTPS clone、Git status/diff/log/add/commit/branch/checkout/switch/fetch/pull/push/worktree、rg 搜索、npm install/build、uv Python install/venv/pip/run，以及 managed Python 脚本。

完整 Electron Installer 只在 Release Gate、CI 或人工明确批准后执行：

```bash
pnpm build win
```

## 2026-07-22 体积记录

MiB 使用 `1 MiB = 1,048,576 bytes`。Installer 增量没有通过完整 Installer build 实测；下表的压缩增量来自固定 archive 大小，以及 Node-only 与 Node-with-npm 的同算法压缩差值。

| Component | Download MiB | Staged / installed MiB | Estimated installer increment MiB |
| --- | ---: | ---: | ---: |
| Node core | 34.03 | 83.10 | 0（复用原有 node-runtime） |
| npm / npx | shared | 10.67 | 3.73 |
| MinGit | 36.99 | 89.53 | 36.99 |
| uv | 24.47 | 72.65 | 24.47 |
| ripgrep | 1.71 | 4.02 | 1.71 |
| Total new installer estimate | — | — | 66.90 |

`node-runtime + terminal-runtime` 的总 staged 体积是 259.98 MiB。相对旧流程只复制本机构建 Node executable，预计 installed 增量约 178.71 MiB。压缩后的 Installer 增量估计 66.90 MiB，低于约 80 MiB 的目标；最终数值仍以 CI/人工完整 Installer build 为准。

## 已知验证边界

- 2026-07-22 本机已通过 quick 与 full staged smoke。
- GitHub HTTPS 曾出现连接重置，同一 bundled MinGit 重试成功；通过用户临时提供的本机 SOCKS5 代理再次完成 GitHub shallow clone。最终可重复 smoke 使用小型公开 GitLab 仓库，避免单站点可达性影响 Runtime 判断。
- 完整 Electron Installer 未在本机执行。
- 源码态 `terminal_session` 在 Windows Job Object 清理后，`node-pty` 的 console-list helper 可能向 stderr 输出一次非致命 `AttachConsole failed`；命令结果、Job Object 模式、session registry 清理和进程退出均成功。该现象涉及现有终端清理语义，本任务没有修改 Job Object 或 PTY 合同。
