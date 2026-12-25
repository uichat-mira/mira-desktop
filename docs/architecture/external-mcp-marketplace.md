# MCP 连接器

Status: Current
Owner: runtime
Last verified: 2026-12-25
Layer: raw-source
Module: MCP
Feature: Connectors
Doc Type: current-contract

## 产品边界

连接器页面分为全部、内置、发现和我的。内置或用户添加表示来源，本地或远程表示运行位置。两者独立。GitHub 与 Notion 都使用官方远程 MCP。页面不请求 Registry，不再同步或读取市场缓存。历史安装记录沿用原 ID 和权限，升级时仅删除市场目录及同步状态两张缓存表。

- 内置连接器当前包含本机知屿与文枢。连接器与技能共用目录卡片和网格。点击知屿卡片，在详情顶部选择“打开知屿”进入 `/atlas`，可返回 `/extensions/connectors`。自检失败或未授权时仍可进入工作台。主服务管理其生命周期。页面通过 `GET /atlas/agent`、`POST /atlas/agent/check`、`PUT /atlas/agent` 复用知屿自检和账号授权。自检通过与授权分别展示。自检失败时服务端封闭工具。
- 我的连接器从 `GET /mcp/external/servers` 读取。包含配置完成、连接失败和停用的服务。第三方远程地址也归这里。服务名称、URL 或客户端传入的来源均不能取得内置身份。
- `POST /mcp/external/servers/import` 接受用户确认后的 `{ disclaimerAccepted: true, servers: [{ name, config }] }`。本地配置含 command、可选 args 和 env，远程配置含 url，可选 headers、auth 和 oauth。新增服务统一走此接口，批量写入一个 SQLite 事务。名称归一化后的 ID 冲突时整批拒绝。响应只返回 ID 列表。普通 HTTP 的 headers 和本地进程的 env 沿用本机存储方式。OAuth 配置与令牌分开加密。
- 导入接口只保存配置。普通服务确认后自动连接并发现工具。OAuth 服务保存后保持停用，用户点击「授权并启用」才打开系统浏览器，授权完成后发现工具并启用。外部连接器仅展示一个启用开关，启用状态取 enabled 与 agentEnabled 的交集。旧记录不会自动授权。停用时撤下工具并关闭会话。刷新工具不改变授权。Mira 沿用现有资格、披露、审批和调用校验。Pi 选择工具，UChat 呈现。配置记录或曾经连接成功均不足以证明本轮可用。

## 发现

「发现」读取随桌面端发行的本地模板，不联网拉取目录、不预装、不预授权。用户可查看服务方、认证和费用类型，在确认前编辑 JSON。只有 mcpServers 进入现有导入链路。添加后由「我的」管理，升级不覆盖已有配置。相同 URL 的已添加服务从「发现」进入详情，匹配仅用于展示，不参与鉴权。

新增远程服务时，在 desktop/src/features/Extensions/Connectors/catalog 放一份 JSON 和一张 PNG 或 SVG 品牌图标。每份文件只描述一项服务，mcpServers 的键与 name 一致。图标来自对应品牌，provider 区分官方与社区，publisher 标注实际服务方。社区托管的 Wikipedia 和 arXiv 查询会发给 cyanheads 的服务。Context7 使用匿名入口，有访问频率限制。

模板中的 `<PROJECT_REF>`、`<ORG_SLUG>`、`<APIFOX_ACCESS_TOKEN>` 等大写占位符只是待填位置。`parseCustomMcpConfig` 在 URL 或请求头值仍含这种占位符时返回 `cloudPlaceholderRequired`，用户替换前不能确认导入。已添加匹配通过 `catalogEntryMatchesUrl` 只把占位符段当作通配，其余 URL 必须一致；它仅影响「发现」页的展示和跳转，不参与鉴权。带 `Authorization` 的 PAT 模板标记为「自备令牌」，OAuth 与业务头组合仍要求 `validOAuthHeaders`。模板不含真实凭据，导入链路也不会替用户向服务请求授权或验证已填写的内容。

## 连接器目录扩容（2026-12-25）

本轮在原有 8 项之外新增 13 项本地模板，总计 21 项。全部是随桌面端发行的候选模板，不自动连接、不预授权。核验时间为 2026-12-25 10:30–10:45（Asia/Shanghai，本机普通网络），使用 `initialize`（请求协议 2025-06-18）、`tools/list` 和一次公开只读调用；不带凭据的请求仅用于确认匿名范围或 401 与元数据。OAuth 元数据来自厂商的 RFC 9728 资源元数据和 RFC 8414 授权服务器元数据。未注册任何账户、未购置套餐、未调用业务写操作。

| 模板 | 预设入口与认证 | 费用标签 | 本次核验与边界 |
| --- | --- | --- | --- |
| Gitee | 匿名 `https://api.gitee.com/mcp`；完整能力由用户在配置中加 PAT | 免费有限额 | 本机 `initialize` 200，协商 `2025-03-26`，`gitee-mcp-remote 1.0.1`，`tools/list` 25；匿名调用 `search_open_source_repositories` 查到 `oschina/mcp-gitee`（id 40047183）。未验证 PAT 下的读仓库、Issue 与 PR；厂商把全部工具标为破坏性/非只读，审批不因搜索而豁免。 |
| Hugging Face Hub | 匿名 `https://huggingface.co/mcp` | 免费有限额 | 本机访问 `huggingface.co` 超时（DNS 返回 162.125.32.9），本次未复核握手；沿用 12/24 云电脑记录：200、`2025-06-18`、`0.5.9`、`hub_repo_details`。仅承诺公开 Hub 查询；不含推理、Jobs、私有仓库。 |
| Microsoft Learn | 匿名 `https://learn.microsoft.com/api/mcp` | 免费 | 本机 `initialize` 200 / SSE，协商 `2025-06-18`，`1.0.0`，3 个工具；`microsoft_docs_search("dotnet build")` 返回官方文档正文。不是 Microsoft 365 账号数据访问。 |
| 阿里云云效 | OAuth + `X-Devops-Toolsets` 业务头，`https://openapi-rdc.aliyuncs.com/ai/mcp` | 按账号套餐 | 匿名 `initialize` 401；资源元数据与授权服务器元数据可读，提供 DCR、PKCE S256、revocation 端点。官方 OAuth 文档说明 scope 不支持限权、令牌权限与授权用户相同，因此预设不设 scope，描述明示含写操作；也可在配置中改用 PAT。未完成真实授权、调用与免费版读取。 |
| GitLab | OAuth `scope=mcp` + 只读工具集请求头，`https://gitlab.com/api/v4/mcp` | 按账号套餐 | 匿名 401；RFC 9728 资源元数据 scope 为 `mcp`，AS 提供 DCR 与 S256。官方文档要求用户属于已启用 MCP 的 Free 顶级组；只读头 19.7 起。预设保留 `core,repository,work_items,merge_requests,ci` 并设置 `X-Gitlab-Mcp-Server-Read-Only: true`。未完成真实授权与调用。 |
| Supabase | OAuth `projects:read database:read` + 项目 URL，`https://mcp.supabase.com/mcp?project_ref=<PROJECT_REF>&read_only=true&features=database,docs` | 按账号套餐 | 匿名 401；OAuth 元数据含 DCR 与范围列表。官方文档说明 DCR 客户端没有 scoped grants，`project_ref` 只限制本会话的工具，不缩窄令牌可覆盖的项目；因此仍要求用户只授权非生产项目。预设用 `read_only=true` 与 `features=database,docs`。未完成真实授权与调用。 |
| Linear | OAuth `read`，`https://mcp.linear.app/mcp/readonly` | 按账号套餐 | 匿名 401；RFC 9728 元数据 scope 为 `read`，AS 提供 DCR/CIMD 与 S256。预设固定只读端点并显式请求 `read`。未完成真实授权与调用；每个工作区独立授权。 |
| Sentry | OAuth，`https://mcp.sentry.dev/mcp/<ORG_SLUG>/<PROJECT_SLUG>` | 按账号套餐 | 本机匿名 401，返回 RFC 9728 元数据（云电脑此前为 Cloudflare 1010/403）；AS 提供 DCR/CIMD、S256、撤销。预设强制先填写组织与项目 slug，不加 `experimental=1`。官方 OAuth scope 包含写权限，写工具仍需逐次审批；未完成真实授权与调用。 |
| Apifox | `Authorization: Bearer <APIFOX_ACCESS_TOKEN>` + `X-Apifox-Api-Version: 2025-09-01` | 按账号套餐 | 本机无令牌 401（09:41 云电脑曾返回 201/HTML）；远程 MCP 仍是内测，未验证令牌后工具。公开站点规范导出的成功不当作远程认证证据。预设限定只读查询用途，不替代业务 API 调用审批。 |
| Postman | 美国区 OAuth，`https://mcp.postman.com/minimal` | 按账号套餐 | 本机匿名 401 + RFC 9728 元数据；AS 元数据提供 DCR/CIMD、S256。欧盟区只能 API key，需要在配置中改域名与请求头，不能自动跨区。未完成真实授权与调用。 |
| DeepWiki（增补） | 匿名 `https://mcp.deepwiki.com/mcp` | 免费 | 本机 `2025-06-18`，`DeepWiki 4.0.2`，3 个工具；`read_wiki_structure("modelcontextprotocol/typescript-sdk")` 返回文档目录。官方文档称其为免费、远程、免认证服务；仅公开 GitHub 仓库。 |
| MDN Web Docs（增补） | 匿名 `https://mcp.mdn.mozilla.net/mcp` | 免费有限额 | 本机 `2025-06-18`，`mdn 0.0.1`，`get-compat`/`get-doc`/`search`；`search("Array.from")` 返回 MDN 条目。官方 README 标明实验性、会保存查询，可用 `X-Moz-1st-Party-Data-Opt-Out: 1` 关闭第一方分析，服务可能撤回。 |
| Parallel Search（增补） | 匿名 `https://mcp.parallel.ai/mcp` | 免费有限额 | 本机 `2025-06-18`，6 个工具（`web_search`、`web_fetch`、`web_decisions`、`find_verticals`、`search_vertical`、`image_search`）；`web_search` 返回带 `modelcontextprotocol.io` 链接的结果。官方定价页将个人代理免费搜索列为无需账号；快速开始说明匿名仅限速的 fast 模式，`web_research` 需登录。 |

本轮调研还核对了未纳入目录的候选：Figma 远程 MCP（`https://mcp.figma.com/mcp`）有 OAuth/DCR 元数据，但其官方 README 要求 Professional 及以上计划的 Dev 或 Full 席位；Atlassian Rovo MCP（`https://mcp.atlassian.com/v1/mcp`）返回 401，授权服务器元数据提供 DCR 与 S256，但本机网络无法读取官方计费与可用范围页面，暂留候选；Google Developer Knowledge、ModelScope 与 Semgrep 的端点本次连接超时，未核实。Stripe、Airtable、Asana、ClickUp、Todoist、Neon、Vercel 等可发现 OAuth/DCR 元数据，但与现有能力重叠或涉及资金/计费操作，本轮不加入。

品牌图标来自 Simple Icons（CC0）或厂商官方站点：Gitee、Hugging Face、Alibaba Cloud、GitLab、Supabase、Linear、Sentry、Apifox、Postman、MDN 使用 Simple Icons；Microsoft Learn 使用 `learn.microsoft.com/favicon.ico`；DeepWiki 使用 Cognition 官方文档站的站点图标；Parallel 使用 `assets.parallel.ai` 的官方头像 SVG。模板与图标只作入口说明，不代表厂商为本产品背书。

## Mira ID 内置云连接器 v0 草案

本节只约定将来的接入边界。桌面端当前没有云端请求、虚拟卡片、凭证缓存或新增权限。

手机端依据为 `mira-mobile/src/cloud/cloudAuthConfig.ts` 与 `cloudAuthApi.ts`。沿用 OAuth 授权码与 PKCE S256、Cloud Auth 会话、应用服务目录 `/v1/application-services` 及按服务取得凭证的路径 `/v1/application-services/{appId}/{serviceId}/credential`。桌面端需要自己的客户端注册与回调。手机端的 Relay 凭证仅适用于 Relay。

以下是桌面端拟采用的内部映射，服务端字段、请求方法和 scope 仍需联调确认。

1. 仅从受信任的 Mira ID 应用服务目录识别当前账号获准的 MCP 服务。映射为 `{ appId, serviceId, displayName, transport: "streamable-http", endpoint }`。用 issuer、账号、appId、serviceId 隔离身份与授权。
2. 主服务按服务取得短期凭证，校验目标、有效期与权限范围。只向该服务的 HTTPS 端点发送专用凭证。Mira ID 会话令牌不交给 MCP 端点。凭证不进入渲染层、日志或模型上下文。
3. 复用现有 MCP 连接与能力发现。登录、可见、已连接、允许智能体使用分别判断。失效、撤销、退出或切换账号时撤下旧工具并关闭会话。禁止用手工连接记录或其他账号授权兜底。

## 通用 OAuth 配置

在「扩展 → 连接器 → 添加连接器 → 云端」粘贴服务的 JSON 配置。本地与云端编辑器初始为空，切换时分别保留当前草稿。以下示例需替换为服务方分配的客户端 ID、登记的回调和所需业务头。没有业务头时可省略 `headers`。

```json
{
  "mcpServers": {
    "example": {
      "url": "https://example.com/mcp",
      "oauth": {
        "clientId": "YOUR_CLIENT_ID",
        "callbackUrl": "http://127.0.0.1:8080/callback",
        "scope": "read"
      },
      "headers": { "X-Org-ID": "YOUR_ORG" }
    }
  }
}
```

`oauth` 对象表示使用 OAuth。原有 `"auth": "oauth"` 仍可直接使用。MCP 地址要求 HTTPS，本机测试可用 `http://127.0.0.1`。回调仅支持 HTTP 回环地址，主机可选 `127.0.0.1`、`localhost` 或 `[::1]`，不可带账号、查询或片段。未指定回调时使用 `http://127.0.0.1:<临时端口>/callback`。可用 `callbackPort` 固定端口，须与 `callbackUrl` 一致。`scope` 按服务约定用空格分隔，省略时由 Pi 按服务声明发起授权。

| 注册方式 | 配置与条件 |
| --- | --- |
| 预注册 | 指定 `clientId`。仅在注册方要求时配置 `clientSecret`。桌面客户端无法保证共享密钥的机密性，优先选支持 PKCE 的公共客户端。 |
| 自动 | 默认 `clientRegistration` 为 `auto`。没有预注册 ID 时，Pi 按授权服务器声明和已配置的公开文档选择 CIMD 或 DCR。指定 `clientName` 用于动态注册。 |
| 动态注册 | `"clientRegistration": "dcr"`。授权服务器须提供注册端点。缺少注册条件会提示提供客户端 ID 或可用的 CIMD。 |
| 客户端元数据文档 | `"clientRegistration": "cimd"` 并提供 `"clientMetadataBaseUrl": "https://identity.example.com/mira"`。强制 CIMD 时服务器不支持或发布校验失败会中止。 |

CIMD 要求授权服务器声明 `client_id_metadata_document_supported` 且允许公共客户端认证方式 `none`。支持授权响应 `iss` 时，在基址下发布 `client.json`。否则由 Pi 为不同服务选用 `<回调标识>/client.json`，回调路径也要追加相同标识。公开 HTTPS 文档应直接返回 JSON，包含与地址相同的 `client_id`、非空 `client_name`、`token_endpoint_auth_method: "none"` 和匹配的 `redirect_uris`。回环地址匹配时忽略端口。Mira 在打开浏览器前匿名校验文档。服务运营方负责发布并确保授权服务器可访问，示例地址仅供说明。

OAuth 业务头仅发往配置的 MCP 端点，不跟随重定向。认证、会话和协议头由 Pi 管理。授权端点收不到业务头。配置和授权绑定账号、连接器和目标地址。取消授权流程会关闭本机回调，撤销本机授权会清除令牌并停用工具，保留客户端配置供再次授权。删除连接器会清除其本机配置。

## 客户端协议协商

HTTP 与 stdio 共用 Pi MCP 客户端。Pi 先发 `initialize`，按双方支持的版本连接，遇到无状态协议协商时使用 `server/discover`。已验证 `2025-06-18`、`2025-11-25`、`2026-07-28`。连接器详情读取实际协商版本，无共同版本时连接失败。

Pi 在服务明确报告请求头不匹配时重新列工具并重发一次，也可带着服务返回的状态继续请求。缺少输入处理能力时报告所需输入。调用后超时或断线按结果未知处理，Mira 不自动重放，应先核对远端效果。现有工具准入和审批保持不变。

## 设备码授权与 GitHub 官方 MCP

在「扩展 → 连接器 → 发现」选择 GitHub，或在「添加连接器 → 云端」粘贴以下配置。保存后点击「授权并启用」，确认系统浏览器打开 `https://github.com/login/device`，输入 Mira 弹窗中的用户码并核对应用。关闭弹窗会停止轮询。设备授权无需监听本机端口，也无需配置应用密钥。

```json
{
  "mcpServers": {
    "GitHub": {
      "url": "https://api.githubcopilot.com/mcp/",
      "oauth": {
        "flow": "device",
        "clientId": "Iv23li60DOYKM6wpvuXn",
        "issuer": "https://github.com/login/oauth"
      },
      "headers": {
        "X-MCP-Toolsets": "default,actions"
      }
    }
  }
}
```

`flow: "device"` 显式选择 RFC 8628，要求预注册公共客户端。Pi 发现受保护资源与授权服务器，检查资源匹配。授权服务器跨源时须填入受信任的 `issuer`。服务未声明设备端点、明确不支持设备授权或签发方不匹配时中止。仅请求显式填写的 scope。GitHub App 的可用仓库和权限受应用安装范围与用户权限共同限制。`X-MCP-Toolsets` 选择工具集，不赋予账号权限。授权状态由本机连接器独立加密存储，续期使用 Pi。旧微应用凭据不迁入、不共享。

| 协作范围 | 连接器查找提示 | 验收边界 |
| --- | --- | --- |
| 仓库、分支、提交与文件 | `get_file_contents`、`list_branches`、`list_commits`、`push_files` | 以实际工具目录和目标 ref 为准 |
| Issue 与 PR | `issue_read`、`issue_write`、`pull_request_read`、`merge_pull_request` | 审批后回读，结果未知不重发 |
| Actions | `actions_list`、`actions_get`、`get_job_logs` | 单独请求 actions，按 schema 查找触发和取消操作 |
| Pages、任意提交比较、安装授权清单 | 尚未确认等价工具 | PR 文件差异不能替代任意提交比较，404 不能证明没有安装 |

GitHub 个人授权与组织安装分开管理。能搜索公开仓库不能证明有权写入。若写入返回 403，请检查组织安装、仓库选择和所需权限。只需连接一次，已有官方连接可继续使用。原来只在旧入口授权的用户需要在连接器中重新授权。

桌面工具及跨端目录变更见 [GitHub 协作](../TOOL_CURRENT_TRUTH.md#8-github)。

## Notion 授权

在「扩展 → 连接器 → 发现」选择 Notion，或通过「添加连接器 → 云端」粘贴配置。使用 `https://mcp.notion.com/mcp` 和 `"auth": "oauth"`，无需填写请求头。保存后点击「授权并启用」，在系统浏览器选择工作区并完成授权。

停用会保留授权。移除本机授权或删除连接器会清除本机凭据。若需在 Notion 端取消授权，请在 Notion 中管理连接。
