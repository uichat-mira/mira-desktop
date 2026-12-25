# 飞书办公

Mira 复用飞书自建应用，以用户身份调用[官方 CLI](https://github.com/larksuite/cli/tree/v1.0.101)。消息连接和群历史仍走机器人。适配的 lark-base 和 lark-doc 技能随内置连接器分发，保留上游 MIT 许可。CLI 按次启动，版本范围为 1.0.101 至 2.0.0 之前的 1.x 版本。

## 本机授权

1. 确认启动 Mira 的环境能执行 `lark-cli --version`。缺少时可用 `npm install -g @larksuite/cli@1.0.101`。
2. 在飞书开放平台给自建应用开通所需用户身份权限并发布。表格、字段、记录查询和更新分别使用 `base:table:read`、`base:field:read`、`base:record:read`、`base:record:update`。文档使用 `docx:document:readonly` 和 `docx:document:write_only`。写入同时需要对应的读取权限以便回查。
3. 在「设置 → 集成 → 渠道 → 飞书」选中已启用的机器人，点击「飞书办公 → OAuth 授权登录」，在官方页面确认，回到弹窗核对实际权限。多实例可切换桌面默认应用。只在本机和绑定到同一应用的本人私聊披露。远程审批沿用已有的单独开关。
4. 可在同一弹窗重新检查或撤销。撤销立即停用工具并尝试注销该应用的本地 CLI 登录。若需核实平台授权，请在飞书侧检查。勿在对话或日志中粘贴密钥、登录链接或令牌。

## 联调

先在专用测试表按字段查询两条记录。明确指定第一条的记录 ID、字段 ID 和新值，先拒绝一次确认无变化，再批准并回查两条记录。将结果追加到获准测试文档前先取版本，更新后独立核对文档 ID、版本、正文及链接。仅在用户要求时经现有渠道投递工具交还链接。

写入状态不明时只读核对。相同身份和参数的请求在 15 分钟内只回查。不要通过换版本或参数绕开。验证服务端可在 server 目录运行 `pnpm exec vitest run src/integrations/feishu-office src/integrations/feishu src/integrations/pi-channel`。这些隔离测试不操作真实飞书资源。

## MPC-17 应用身份

连接中的飞书机器人在本实例群聊和私聊提供独立的 lark-bot 技能。使用同一官方 CLI 和机器人凭据，独立目录固定为 bot。无需个人登录。前文 7 个个人工具及其撤销仅针对个人 OAuth。

feishu_bot_search 通过官方 schema 发现接受 bot 的标准方法，并通过官方顶层帮助列出的业务域逐个读取域帮助，发现其中的快捷命令。没有手写的业务域或命令白名单；官方新增业务域或命令后无需修改 Mira 代码即可被发现。按 method 查询参数与风险，再调用 feishu_bot_read、feishu_bot_write 或 feishu_bot_manage。实际授权及文档协作范围由飞书判定。消息与群历史仍走原投递/历史通道（im 快捷命令域不进入办公目录）；带本机路径参数的快捷命令标记不对外提供；本地文件载体不通过此接口传入。

联调时先在未登录个人 OAuth 的私聊和群聊分别查日历、查询 docs.+create 的参数。只在获准测试位置创建文档，按返回标识读取正文，并核对请求者能否打开。再在测试多维表格新增一条记录并回查。拒批、停用、换应用后检查旧请求未写入。结果未知时用只读操作核对，不重复提交。


## MPC-24 个人身份的同一套发现

个人 OAuth 与机器人共用同一套官方目录发现和参数构造：`lark-cli schema` 的标准方法加官方顶层帮助列出的业务域帮助里的快捷命令，分别按 `_meta.access_tokens` / `--as` 身份筛选。个人身份新增 `feishu_office_search`、`feishu_office_read`、`feishu_office_write`、`feishu_office_manage` 四个通用工具，仍只向本人桌面与已核验本人私聊披露；原有 7 个专用工具保留，原有 6 项权限只是默认授权申请与固定工具的门槛，不再是个人能力上限。个人调用仍以 `--as=user` 执行，凭据与目录按 grant 隔离。

`feishu_office_search` 的搜索结果按官方声明标出可用性：`required_scopes`（全部满足）或 `scopes`（任一满足）与当前授权比较得出 `granted`/`missing`，没有 scope 声明的快捷命令为 `unknown`（待官方返回缺权）。描述结果给出官方参数、风险、建议工具与官方技能名（`guide`）。

桌面授权视图的 `requestedScopes` 是默认申请的 6 项；`grantedScopes`/`missingScopes` 只核对这 6 项。校验通过后 `actualScopes` 给出当前身份的实际 OAuth 授权（可能包含默认范围以外的 scope），`operations` 给出已接入 7 个固定工具的 `available` 与 `missingScopes`。未校验、授权失效或读取失败时不返回 `actualScopes`/`operations`，界面显示“暂无法判断”；默认 6 项、固定工具列表和目录可见性都不能证明全部权限或具体文档/表格可访问。

官方 CLI 内置 Skills（`lark-cli skills list/read`）已 staged 到 `official-skills/`，通过现有连接器技能机制（`builtin~feishu-official-skills`，机器人 `feishu_bot_search` 或个人 `feishu_office_search` 可用时披露）按需读取：模型用 `read` 读 `skill://<官方技能名>/SKILL.md` 及其 references。升级 CLI 后可用 `LARK_CLI=/path/to/lark-cli node scripts/stage-feishu-official-skills.mjs` 重新生成；`official-skills/manifest.json` 记录 CLI 版本与每个技能的文件数/哈希，供核对。`lark-base`、`lark-doc` 仍是宿主适配版（已清理过时的能力限制并指向通用工具）；`guide` 就是对应官方技能名。

快捷命令的必填项来自官方 `--dry-run` 校验信息；类型来自官方帮助。本机路径类参数（帮助中标注 local/path/directory）不进入参数表。消息发送/编辑/撤回、群历史类 im 快捷命令和 CLI 管理命令（auth/config/profile/update/api 等）不进入办公目录。
