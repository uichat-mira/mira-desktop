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
| `win32-x64` | `windows` / `x64` | 完整准备现有六个入口 |
| `darwin-x64` | `darwin` / `x64` | 独立后端 Node，套件待 DEV-02 |
| `darwin-arm64` | `darwin` / `arm64` | 独立后端 Node，套件待 DEV-02 |

`terminal-runtime.lock.json` 的 schemaVersion 为 2。每个目标从 `node-runtime.lock.json` 取 Node 归档，npm 和 npx 由同一归档提供。其余组件在 `targets[目标].components` 声明。值为 null 时，直接运行套件准备会报错。Mac 正常构建继续调用 `prepare-node-runtime.mjs`，该入口仅处理 Darwin 的 tar.gz。不得将后端 Node 可用当作整套工具可用。

DEV-02 应同时补齐两个 Mac 目标的归档、原生解包与暂存接线，复用后端 Node。DEV-03 在 Windows 现有资源上增补组件。新增入口时同步更新 `terminal-runtime-contract.mjs` 中的入口映射、版本与体积来源、私有 PATH 和验证用例。DEV-04 消费发行物中的 v1 清单，不需要读取构建锁。

### 清单样例

下列是 Windows 真实暂存的字段节选。完整文件另含其余五个组件、授权和体积数据。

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

## 固定组件

Node 的版本、下载 URL、许可证与 SHA-256 见 `scripts/node-runtime.lock.json`，其余归档见 `scripts/terminal-runtime.lock.json`。构建不请求 `latest`：

| Component | Version | Distribution | License |
| --- | --- | --- | --- |
| Node | 26.13.1 | 官方 Windows x64 archive | MIT |
| npm / npx | 11.20.0 | Node archive 内置 | Artistic-2.0（npm 自身） |
| Git | 2.55.0.windows.3 | MinGit 64-bit | GPL-2.0-only 与随包组件许可证 |
| uv | 0.11.31 | 官方 Windows x64 archive | Apache-2.0 OR MIT |
| ripgrep | 15.2.0 | 官方 MSVC Windows x64 archive | Unlicense OR MIT |

选择标准 MinGit，不使用 Portable Git。当前 MinGit 保留 `git-remote-http(s)`、OpenSSL/curl DLL、CA bundle、OpenSSH、Git Credential Manager、worktree 与 Git 子命令依赖，不提供完整 Git Bash 桌面环境、GUI 或文档集合。

Python 不随安装包预装。`uv` 在用户需要时下载并管理 Python；这不改变未来 `python_session` 或 managed Python sandbox 合同。

## 准备、缓存与校验

```bash
pnpm prepare:terminal-runtime
```

流程：

1. 从锁文件读取固定 archive。
2. 复用 `.local-runtimes/terminal-dev/<目标>/<组件>/<版本>/` 内的归档。自定义 `MIRA_TERMINAL_RUNTIME_CACHE_ROOT` 时仍追加目标目录。
3. 每次核对归档 SHA-256。损坏的缓存在线时重新获取，离线时报错。始终从已验证归档重新解压，不信任旧解压目录中的标记。
4. staging Node、npm/npx、MinGit、uv、ripgrep。
5. 校验原生入口的 PE x64 或 Mach-O 架构，再执行实际 `--version` 校验。复制到发行目录前后均核对目标、私有 PATH、入口与 SHA-256。
6. 生成 executable SHA-256、`manifest.json` 和 `THIRD_PARTY_NOTICES.md`。

设置 `MIRA_TERMINAL_RUNTIME_OFFLINE=1` 后只允许使用已通过校验的缓存，不会联网。构建阶段不会下载 `latest`，应用运行时也不会下载 Git、uv 或 ripgrep。

## 目录结构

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
      rg.exe
    git/
      cmd/git.exe
      mingw64/
      usr/bin/ssh.exe
      LICENSE.txt
```

`scripts/terminal-runtime-staging.js` 是 Electron 与 staged smoke 共用的复制与最终文件校验入口。Electron 把两棵 runtime 目录作为 `extraResources`，并通过 `UI_CHAT_DESKTOP_RESOURCES_ROOT` 向 Backend 传递 resources 根目录。

`server/build.js` 将 `node-pty` 作为外置 native dependency 复制到 Backend bundle，只保留 Windows x64 runtime 文件并删除 PDB；构建结束立即执行一次 `require("node-pty")`。

## PATH 与失败行为

Backend 中的 `server/src/tools/terminal/dev-runtime.ts` 统一构造：

```text
node-runtime
terminal-runtime/bin
terminal-runtime/git/cmd
terminal-runtime/git/mingw64/bin
terminal-runtime/git/usr/bin
system PATH
```

它不修改全局 PATH、不写注册表，也不需要管理员权限。即使调用者提供命令级 PATH override，Mira runtime 仍在该 PATH 前面。

运行时读取 manifest，并以 executable SHA-256 检查 bundled 命令。组件状态分为 `bundled`、`system`、`unavailable`，同时写入子进程环境变量 `UI_CHAT_TERMINAL_RUNTIME_COMPONENTS`。bundled 文件缺失或校验失败时，对应共享 PATH 目录会被整体移除，避免 shell 继续命中损坏文件；系统 PATH 仍可提供对应命令，两者都没有时状态为 `unavailable`。`rg` capability 探测与实际内容搜索都使用同一解析结果和 executable path。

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
