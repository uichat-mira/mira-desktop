# Mira ID 桌面消费端验收记录

[DSK-099 · #777](https://github.com/uichat-mira/mira-desktop/issues/777) · 2026-12-27

## 登录自动启用 Cloud Relay 的复验

2026-12-27，桌面 0.107.1，提交 `6d22282e`。按 [#773](https://github.com/uichat-mira/mira-desktop/issues/773) 的新交互，原生会话模块完成校验和持久化，登录回调随后协调中继配置。续期沿用原配置。下面的历史记录保留旧版独立开关的测试结果。

Mac mini 和 Windows PC 使用同一提交的相关源码。核对了 Electron、移动访问页面和后端关键文件的摘要。Windows 使用本机依赖运行，未制作安装包。

| 验证项 | macOS 26.6 arm64 | Windows 10 Pro 19043 x64 |
| --- | --- | --- |
| 系统回调 | 系统定向打开验收包，收到 `open-url` | 第二个 Electron 进程触发首进程的 `second-instance` |
| 自动中继 | 首次登录自动登记，保存所选的读取会话权限 | 相同 |
| 退出和恢复 | 进程退出再启动，读回加密凭据并续期，切号隔离、故障重试及退出撤销通过 | 相同 |
| TS 原配对 | 同一凭据在云登录和恢复期间被拒，退出后可用 | 相同 |
| 定向测试 | 90 项 Electron、123 项后端和 1 项原配对请求通过 | 相同 |

Mac 使用独立应用标识和数据目录。Electron 45.1.0 本机签名包拉起随包 Node 26.13.1 和 `server.cjs`，健康检查成功，收到 MCP 就绪通知。登录时先通知后端云账号已登录，Host 配置完成后中继才可用。刷新已撤权的目录后服务消失，退出云账号后票据和手机授权失效，受管进程以 0 退出。此包未带开发套件和语音资源。

这轮使用合成身份、定向回调、模拟云端响应和隔离数据库。打包测试关闭了公网中继传输，只验证到后端收到可用和撤销通知。TS 使用测试替身，未修改系统设置。线上重新读取狐邮、观澜、穿云的公开清单，修订分别为 1、3、1，按桌面能力筛选得到 `mail`、`news`、`cloudpiercer`，无对应能力时均不展示。

## Windows 线上只读复验

2026-12-27，Windows 10 Pro 19043 x64，沿用 `6d22282e` 的主进程、预加载和受管后端。验收入口使用独立数据目录、空白数据库和临时本地账号，通过预加载接口操作。此次使用真实 Mira ID，未覆盖完整设置页和 Windows 安装包。

1. 在系统 Chrome 里用已有登录确认 OAuth。Windows 将回调交给第二个 Electron 进程，首进程收到回调并登录成功。核对系统协议处理命令已恢复为测试前的值。
2. 仅选 `threads:read`。桌面自动登记 Host，未另开中继开关。从观察到 `signed_in` 到公网 Cloud Relay 返回握手确认约 5.6 秒，状态从 `connecting` 变为 `connected`。
3. 真实授权目录返回 4 个应用。仅在隔离环境启用穿云、观澜、狐邮做发现，三者均完成 `server/discover` 和 `tools/list`，分别就绪 3、3、11 个工具。从启用到三者全部就绪约 5.6 秒。两处计时均按状态采样估算，包含轮询等待。
4. 三个服务的 `allowAgent` 均为 `false`。未调用线上业务工具、读取邮件或向模型发送服务数据。
5. 北京时间 16:05，Android 真机状态栏显示 5G 和 VPN，Mira Cloud 亮绿点，页面显示“暂无会话”。核对手机端 `dev` 的 `RuntimeRegistry.listSessions` 和 `CloudHostRuntime.listSessions`，云端列表请求成功且连接仍有效时才标记已连接。结果与空白测试库一致。截图未显示 Host 标识，桌面未记录单次请求，未独立比对设备 ID。
6. 16:06:57，隔离实例退出 Mira ID，返回 `signed_out` 且无警告。约半秒后后端中继为 `stopped`，随后主进程和子进程均已退出，系统协议处理命令仍与测试前相同。

退出后未观察手机刷新的离线提示。以上步骤验证到 MCP 工具发现。

## 观澜线上读取一条新闻

2026-12-27 16:30（北京时间），在 Windows 隔离副本运行桌面 0.107.1。与 Mac mini 的 `6d22282e` 核对了主进程、云账号、服务目录、MCP 客户端和 Pi 云工具调用及结果交付模块的源码摘要。使用真实 Mira ID，单独的本地测试账号和空白数据库，远程访问权限为空。

1. 按桌面 `AuthProvider` 的逻辑同步本地登录。系统 Chrome 完成 OAuth。仅为观澜 `news` 打开本机启用和智能体使用。发现 3 个工具。
2. 经 `/proxy/chat/default` 发起本机主对话。Pi Durable 首轮只披露观澜能力，`tool_search` 后匹配到真实的 `guanlan_news_recent` 及整数参数 `limit`。模型侧使用本机回环测试程序指定这一查询并把实收标题和链接组成回答。未测试通用模型自主选工具的能力。
3. 运行进入 `waiting_approval`，核对运行、服务绑定、工具、唯一参数 `limit=1`、观澜域名与本机接收方。通过原有审批接口放行一次。观澜返回 `count=1` 和 1 条结构化记录。审批响应到本机收到结果约 2.2 秒，包含调用前后复核。未调用消费决策工具。
4. 运行转为 `completed`。从本地回答接口读回标题与链接，均与返回记录一致。随即撤回智能体权限、停用测试连接器并退出测试登录。确认 `signed_out` 无警告、中继 `stopped`，原系统回调设置已恢复。

试跑时有一次受管后端在审批前退出，原因未确定，之后本地对照和最终实测均完成。另一次浏览器未回调，取消后重新登录成功。早期测试入口漏了正式桌面的本机登录同步，未获云工具，补齐后通过。这些试跑均未批准业务查询。验收记录不保存真实账号标识、票据或新闻内容。

## 首轮双平台记录

验证基线为 `feat/frontend-perf-1226` 的 `3d916a6b`，桌面 0.107.1、Electron 45.1.0、后端 Node 26.13.1、Pi MCP 1.8.0。两端核对了相同的账号、IPC、直连及 MCP 核心源码和新增参考用例。Windows 使用同版相关源码和原生依赖，未制作安装包。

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

## 首轮真实服务与模拟范围

- 线上只读获取狐邮、观澜、穿云的公开 `/.well-known/mira-application`，清单修订分别为 1、3、1。将公开字段投影为带模拟授权修订的目录后，桌面和手机目标都选出 `mail`、`news`、`cloudpiercer`，无终端能力时为 0。三个线上端点对未带凭据的 `server/discover` 均返回 401。
- 狐邮另跑实际 MCP 服务实现，使用本地签发的测试票、合成邮箱和模拟模型。发现 11 个工具，搜索及打开指定邮件均返回 200。未访问私人邮件。
- 首轮未使用生产账号完成三家的授权调用或门户撤权。下面的跨应用读操作、故障和修订变化均为可重复的本地模拟，耗时不代表公网延迟。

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
