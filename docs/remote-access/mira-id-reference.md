# Mira ID 桌面消费端验收记录

[DSK-099 · #777](https://github.com/uichat-mira/mira-desktop/issues/777) · 2026-12-27

验证基线为 `feat/frontend-perf-1226` 的 `3d916a6b`，桌面 0.107.1、Electron 45.1.0、后端 Node 26.13.1、Pi MCP 1.8.0。两端核对了相同的账号、IPC、直连及 MCP 核心源码和新增参考用例。Windows 使用同版相关源码和原生依赖，未制作安装包。

> 本文保留原构建的验收结果。后续 [#773](https://github.com/uichat-mira/mira-desktop/issues/773) 已改为登录自动配置 Cloud Relay，移除独立开关。下文的手动启停验证仅适用于原构建。

## 真机与打包态

| 项目 | Mac mini · macOS 26.6 arm64 | Windows PC · Windows 10 Pro 19043 x64 |
| --- | --- | --- |
| 回调 | 系统定向打开测试包，收到 `open-url` | 启动第二个 Electron 进程，首进程收到 `second-instance` |
| 本机凭据 | 钥匙串支持的 Electron safeStorage，跨进程恢复通过 | Windows safeStorage，跨进程恢复通过 |
| 旧配对 | 登录和恢复时均为 403，退出后原凭据返回 200 | 同样为 403、403、200 |
| 定向回归 | Electron 88 项、后端 135 项、旧配对及跨应用用例各 1 项通过。主会场 `pnpm check` 通过 | 相同定向用例通过。旧配对首次超过默认 5 秒，单次放宽到 20 秒后约 6.5 秒通过 |

使用独立数据目录、两个合成本地身份和一个测试云身份。系统回调、窗口、预加载、IPC 和加密实际运行。授权码、身份接口、云端目录与 Host 响应由测试端提供，未改默认协议处理器。

1. 登录 A，检查没有自动登记 Host，加密文件中没有明文会话。构造缺少设备标识的旧版加密记录，退出进程再启动，确认补全设备信息、轮换会话并保持原属主。
2. 明确打开中继，切到 B，确认账号和 Host 不可见。切回 A 后关闭中继，确认仍登录。退出后才恢复直连资格。
3. 在隔离 SQLite 中用同一条已配对凭据请求聊天路由。登录和恢复期间拒绝直连，两个本地和云端对照请求均成功，退出后原凭据可用。Tailscale CLI 与 Serve 使用测试替身，未变更系统配置。
4. Mac 通过 electron-builder 生成独立标识的验收包。未重签副本无法使用安全存储，给测试包做本机 ad hoc 深签后通过。包内原版主进程用随包 Node 拉起 `server.cjs`，健康检查 200，私有 IPC 收到 MCP 就绪。中继开关、撤权刷新、退出均生效，子进程退出码 0。最终一次从测试入口启动到断言完成约 4.0 秒。

测试包使用专用入口隔离协议注册和云端请求。因 Git 组件下载超时，未纳入终端工具链，也未带语音资源。未验证正式签名分发、默认浏览器选端、真实手机跨网连接或公网中继传输。

## 真实服务与模拟范围

- 线上只读获取狐邮、观澜、穿云的公开 `/.well-known/mira-application`，清单修订分别为 1、3、1。将公开字段投影为带模拟授权修订的目录后，桌面和手机目标都选出 `mail`、`news`、`cloudpiercer`，无终端能力时为 0。三个线上端点对未带凭据的 `server/discover` 均返回 401。
- 狐邮另跑实际 MCP 服务实现，使用本地签发的测试票、合成邮箱和模拟模型。发现 11 个工具，搜索及打开指定邮件均返回 200。未访问私人邮件。
- 未使用生产账号完成三家的授权调用或门户撤权。下面的跨应用读操作、故障和修订变化均为可重复的本地模拟，耗时不代表公网延迟。

## 可重复的 V1 样本

[参考用例](../../server/src/mcp/cloud-services.reference.test.ts) 把 Electron 目录处理器接到受管后端的 Pi MCP 客户端，使用[共享测试票](../../electron/fixtures/cloud-ticket.cjs)。终端声明为 `mcp`、`streamable-http`、`2026-07-28`。实例地址使用保留的测试域名。

| 阶段 | 预期及实测 |
| --- | --- |
| 冷启动 | 无能力不展示也不请求。就绪后取目录 1 次，未启用前取票 0 次 |
| 启用 | 4 个应用，5 个合格服务。新应用同时声明两个 MCP、手机专属服务和会话服务，只选前两个。按实例和服务各取票 1 次，携带资源及预期授权修订 7 |
| 发现 | 每个健康服务依次发 `server/discover`、`tools/list`。新应用的索引服务首请求返回 503，其余 4 个服务可独立调用同名工具。共 9 次 MCP 请求 |
| 首次读 | 调用前复查目录，再发 `tools/list`、`tools/call`，结果披露前再复查目录。没有二次取票，发现过程不调用模型 |
| 失效 | 撤销狐邮、观澜清单修订 3→4、新应用授权修订 7→8。三份旧工具均无法再次发请求，穿云保持可用。退出后无可用工具 |

从目录开始到 4 项就绪和 1 项失败，单次内存模拟耗时 Mac 29.58 ms、Windows 29.78 ms。首个读调用连同披露前复查分别为 1.72 ms、2.12 ms。计时不含用户审批、模型与公网往返。

在仓库根目录复跑关键用例。

```sh
node --test electron/cloud-account.test.cjs electron/cloud-services.test.cjs electron/cloud-relay-ticket-ipc.test.cjs electron/preload.test.cjs
pnpm --dir server exec vitest run src/mcp/cloud-services.reference.test.ts src/mcp/cloud-services.test.ts src/agent/durable-runtime/cloud-turn.integration.test.ts
pnpm --dir server exec vitest run src/routes/proxy-provider/chat.routes.test.ts -t "paired Direct credentials" --testTimeout=20000
```
