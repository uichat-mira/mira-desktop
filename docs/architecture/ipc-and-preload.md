# IPC 与 Preload 指南

Status: Current
Owner: runtime
Last verified: 2026-12-01
Layer: raw-source
Module: Develoments
Feature: NativeBridge
Doc Type: current-contract
Canonical: true
Related:
  - README.md

## 单点真相范围

这页文档统一说明：

- renderer 与 native capability 的边界
- preload 当前暴露的最小契约
- 什么情况下该用 IPC，什么情况下该直接走 backend HTTP

相关概念：

- [[CONCEPT_RUNTIME]]
- [[CONCEPT_PLATFORM]]
- [[AREA_MAP_RUNTIME]]

## 基本原则

renderer 代码是不受信任的。native 能力和 runtime 配置应通过 preload 暴露，而不是直接在 renderer 开 Node API。

当前项目使用 HTTP 访问 backend API。IPC 只保留给桌面 / native 能力，以及少量 runtime 信息暴露。

renderer 应通过 shared platform adapter 读取 host / runtime 细节，而不是在业务代码里直接读取 preload globals 或按 `file:` URL 分支。

## 当前 preload 契约

Electron preload 只暴露具名、按 capability 划分的最小 surface：

- `window.desktopRuntime`
  - `hostKind`
  - `platform`
  - `isPackaged`
  - `backendUrl`
- `window.desktopShell`
  - `openExternal(url)`
- `window.chujieNative`
  - `downloadBrowserExtension()`
  - `installNativeMessagingHost()`
  - `getNativeMessagingHostStatus()`
  - `uninstallNativeMessagingHost()`
- `window.cloudAccount`
  - Cloud Account 的既有窄能力合同；账号凭据仍只由 Electron Main 持有

`window.desktopApi` legacy runtime bridge 与 `window.electronAPI` generic IPC passthrough 已退役。renderer 不应知道或拼写 `desktop:*` / `cloud-account:*` channel；这些 channel 只是 preload 与 Electron Main 之间的内部实现细节。

Electron 直接暴露 Node 平台值，Windows 为 `win32`、macOS 为
`darwin`。renderer 通过 shared platform adapter 消费统一的 `desktopRuntime` 合同；业务代码不直接读取 preload globals。

### Native Messaging 状态

触界的 Native Messaging Host 是本机集成能力，由桌面壳层检查，不由 renderer 推测或缓存：

- preload 内部 IPC：`desktop:get-native-host-status`
- preload surface：`window.chujieNative.getNativeMessagingHostStatus()`
- renderer shared adapter：`getNativeMessagingHostStatus()`

返回状态为 `installed`、`not_installed`、`repair_needed` 或 `unsupported`。检查会验证 Chrome 注册表、Native manifest、Host exe 和同目录 `host.mjs`；页面进入、安装和解除注册后都重新读取该状态。

## Dev Backend private IPC ownership

标准开发入口（`pnpm dev:electron:win` / `pnpm dev:electron:mac`）不通过 preload
或 renderer 暴露 Cloud 凭证。`electron/dev-launcher.cjs` 只启动 Vite；Electron
Main 以唯一属主启动源码 Backend，并使用 `stdio: ["ignore","pipe","pipe","ipc"]`
建立仅供该子进程使用的私有通道。Cloud Relay Ticket 与 Host Grant 的请求/响应
只在这条 child IPC 上传输，不会进入 renderer、preload、HTTP、SQLite 或日志。
DSK-018 另有一条单向、非机密的 Cloud Session 模式投影（`signed_out` /
`signed_in` / `restoring` / `unknown`）供 Backend 的 Direct 准入与 Tailscale
Serve 收放使用；它不包含账号、票据或 scope。只有明确 `signed_out` 才等价于允许
Direct，恢复中或未知状态一律失败关闭。

标准开发启动要求 Backend 端口空闲且由 Main 启动；没有该 IPC channel 的独立
Backend 会让 Cloud Host 按既有契约失败关闭。`tsx watch` 会插入无法继承该通道的
中间进程，因此 Backend 源码热重载由 Main 的受控重启循环负责：停止旧子进程、
启动新子进程并重新挂载私有 bridge；Vite HMR 保持独立。

## DSK-005 Cloud Account native boundary

Electron main process exclusively owns the Mira Cloud OAuth 2.0 Authorization
Code + PKCE transaction and the OS-encrypted Cloud Session record. The
renderer only receives redacted status and the user-selected Remote V1 scope
labels; it never receives a bearer token, authorization code or PKCE verifier.
The local Desktop JWT, user database, workspace ownership, Provider/MCP keys,
Remote V1 Tailscale pairing and cloud account remain separate.

- Native callback: `mira-desktop://oauth/callback`, checked for exact URI,
  one pending state, and single use. Packaged Electron declares the scheme via
  `electron-builder.yml`. The supported macOS development entry
  (`pnpm dev:electron:mac`) prepares Electron.app with a dev-only Mira bundle
  identity and the same `CFBundleURLTypes` scheme, re-signs it ad hoc, refreshes
  LaunchServices, and then registers the handler in Electron main. Bypassing that
  preparation fails closed instead of starting an OAuth flow that cannot return.
- Native Electron IPC: `cloud-account:status`, `cloud-account:login`,
  `cloud-account:read-host-policy`, `cloud-account:update-host-policy`,
  `cloud-account:cancel-login`,
  `cloud-account:retry-host`, `cloud-account:reset-credentials`,
  `cloud-account:logout`; preload exposes only the narrow
  `window.cloudAccount` wrapper and redacted subscription. Updating an
  existing Host scope ceiling is exclusively a verified owner action: Electron
  revalidates the current Desktop-local JWT through the native Backend, matches
  the user ID to the OS-encrypted Cloud Host owner and first reads the current
  authoritative Cloud Auth grant-policy scopes and revision. The renderer
  receives only these display-safe scopes and the revision for the edit form,
  never the Cloud Session. Save re-reads the server snapshot, rejects stale
  revisions, and **Electron Main** shows a native confirmation dialog whenever
  the submitted policy would *widen* the current SERVER scopes (including after
  out-of-band narrowing). A cached wider renderer status cannot waive native
  confirmation. The optimistic revision-checked policy PUT runs only after
  the verified owner confirms; cancellations, account changes and stale
  revisions fail closed. This never gives Cloud Auth tokens to the renderer
  or bypasses per-Mobile grant overrides and Host Gateway scope checks. Host-setup retry uses the existing encrypted Cloud Session
  and the original encrypted scope selection; server-side Host policy remains
  authoritative. A broken encrypted local record can be reset **only by an
  explicit user action**, which cannot claim remote session revocation.
- Cloud Auth source: `https://cloud-auth.tomzlab.cn`; credentials must never
  be written to React storage, the backend SQLite database, or logs.
- Cloud Auth requests use Electron's Chromium network stack (`net.fetch`),
  not Node/undici `fetch`; certificate verification stays enabled with
  platform defaults. **Historical diagnosis (Electron 31 / Chromium 126 /
  Node 20):** the then-current edge reset Node TLS 1.3 ClientHellos before an
  HTTP response, while Chromium could negotiate the required hybrid key exchange.
  This observation explains the original transport choice, not the current TLS
  capability of Electron 45 / Node 24 or the edge configuration. Validate any
  renewed handshake failure against the actual installed versions and endpoint.
- Desktop sign-in requests the external system browser, exchanges the OAuth code,
  registers its installation as a Cloud Desktop Host, and sets the owner's initial
  Host scope ceiling. No hosted Relay ticket or Tool execution authority is
  derived from this alone.
- If Cloud Auth identifies a revoked Desktop installation during token exchange,
  Main saves that state in the encrypted record and offers re-enrollment. Main
  confirms the action in a native dialog and starts fresh browser authorization.
  It reuses the candidate identity on retry and makes it current after a
  successful exchange. The new Host uses the normal initial permission setup
  and never inherits the old Host grants.
- The OS secret store must be available; plaintext fallbacks are forbidden. If
  Cloud is unreachable, the local Desktop account and its other transports remain
  usable. Cloud credential revocation is not reported as confirmed if the server
  could not be contacted.
- Manual packaged-app callback smoke remains required on Windows/macOS before
  claiming native end-to-end acceptance.

## 什么时候该走 HTTP

这些场景优先走 backend HTTP：

- 业务 API
- 健康检查
- 模型配置
- 线程、消息、知识库、评测等产品能力

一句话说：只要本质上是 backend route，就不该包装成 IPC。

## 什么时候该走 IPC / preload

这些场景才适合走 IPC 或 preload：

- 原生窗口能力
- 本地文件 / shell / 桌面集成
- runtime 环境信息暴露
- 不适合直接暴露给 renderer 的 native capability

## 当前禁止事项

- renderer 直接访问 Node API
- 在业务组件里直接读取 `window.desktopRuntime`、`window.desktopShell` 或 `window.chujieNative`；这些能力统一经 shared platform adapter 消费
- 扩大 `window.cloudAccount` 到非 Cloud Account / Remote Access owning feature；其现有专属 surface 本卡保持不变
- 暴露 `invoke(channel)` / `send(channel)` / `on(channel)` 这类 generic renderer IPC passthrough
- renderer 持有或拼写 native IPC channel 字符串
- 用 IPC 包一层普通 HTTP 路由
- 把 host / port 常量写死在前端代码里

## 相关文档

- `README.md`
- `api-response-spec.md`
- `model-config-api.md`
