# 人格包 v1

适用范围为 [#785](https://github.com/uichat-mira/mira-desktop/issues/785) 的本地文件检查、预览与导出。实现位于 `server/src/persona-package/`。输入输出均为内容，检查不会创建人格、修改绑定、写入记忆或访问网络。

## 示例

把以下 UTF-8 文件放在 ZIP 根目录，文件名为 `manifest.json`。

```json
{
  "schemaVersion": 1,
  "packageId": "io.example.sylvie",
  "version": "1.0.0",
  "name": "希尔薇",
  "author": "Example Studio",
  "locale": "zh-CN",
  "files": {
    "soul": "SOUL.md",
    "identity": "IDENTITY.md",
    "style": "STYLE.md",
    "examples": ["examples/review.md"],
    "avatar": "avatar.webp"
  }
}
```

最小包只保留 `schemaVersion`、`packageId`、`version`、`name` 和 `files.soul`，附上 `SOUL.md` 即可。所有声明必须指向恰好一个实际文件，不允许额外文件、重复 JSON 键或未定义字段。

| 项目 | v1 规则 |
| --- | --- |
| 清单 | 至多 8 KiB，`schemaVersion` 固定为数字 1。包标识由英数、下划线、连字符组成，允许用点分段，最长 128 个字符。版本为三段数字，可带 `-` 或 `+` 后缀，最长 64 个字符 |
| 名称和作者 | 各 1–100 个字符，禁止首尾空白、控制字符、标签和远程地址。语言可填 `zh-CN` 等短标签 |
| 正文 | UTF-8，每份至多 256 KiB，保留换行、空白和 BOM。核心、身份、风格的文件名固定如上。拒绝空白正文、NUL、HTML 标签、嵌图语法和远程资源引用 |
| 示例 | 至多 12 个，放在 `examples/` 下。文件主体名为 1–64 位英数、下划线或连字符，后缀为 `.md`，排除 Windows 保留设备名。按清单顺序预览 |
| 头像 | 仅 `avatar.png` 或 `avatar.webp`，静态单帧。像素总量不超过 1,048,576，处理前后分别不得超过 1 MiB。验证并重新编码图像，去除 EXIF、注释等附加数据 |
| 容器 | 后缀 `.mira-persona`，单卷普通 ZIP，存储或 Deflate，至多 18 个条目含可选空目录记录 `examples/`。容器至多 2 MiB + 64 KiB，解压内容合计至多 2 MiB |

v1 要求普通 ZIP 本地头和中央目录路径与长度一致，禁止加密、分卷、ZIP64、扩展字段、数据描述符、注释、链接及特殊文件。路径按大小写折叠查重。先检查数量和大小，再按声明长度限制实际解压，核验字节数与 CRC。解包只在内存中进行。请优先用本模块生成 ZIP，通用压缩工具可能默认加入额外字段。

## 宿主调用

- `readPersonaFile(path)` 只读宿主已选中的常规文件，拒绝文件链接。调用方负责约束可选路径，不向人格或模型暴露任意本地文件访问。
- `readSoulDraft(buffer)` 只返回单文件草稿、字节数和 SHA-256。需要导出完整包时，由作者明确填写包标识、版本和名称。
- `inspectPersonaPackage(buffer)` 返回清单、保留原文的正文及示例、处理后的头像、原包 SHA-256 和逐项原始字节数及摘要。宿主以纯文本展示作者内容，不解析或执行其中的指令，不从正文加载资源。
- `exportPersonaPackage(input)` 接收显式选择的 `PersonaPackage`，返回新 ZIP 的 Buffer。只投影允许的清单字段和清单点名的素材，不遍历角色、聊天或账号目录。导出前应展示作者全文，手写的真实姓名、隐私或密钥也会原样带走。

包标识、作者和摘要均不能证明身份。[#786](https://github.com/uichat-mira/mira-desktop/issues/786) 安装时须重新读取并比对本人确认的原包摘要，对同一份已校验内容执行操作。文件更换后重新确认。不同打包时间可能产生不同原包摘要，内容对比可按条目路径和摘要定位变化。任何重名均不授予覆盖本地实例的权限。

## 复验

在仓库根目录运行 `pnpm --dir server exec vitest run src/persona-package/`。可复用样本在 `package.test.ts` 中的 `minimal`、`sample` 与 `makeZip`。测试使用合成数据和独立的 `.test-artifact/persona-785-*` 目录，检查合法往返、损坏输入、资源上限、动图和私人字段，并在重新打开文件后比对摘要。

## 桌面内置人格

人格工作室左栏的「Mira 内置」通过本机 `GET /roles/packages/builtins` 读取随应用分发的设定。每项保留 `packageId`、`name`、`identity`、`archiveBase64`，另含从同一份包解析的 `prompt`。如果当前账号已有内容一致的发布版，`installed` 提供其 `personaId` 和 `revisionId`。按全部条目（含清单）的路径及摘要匹配，不能仅凭同名或同包标识关联。仅在发布版仍一致时复用，保留停用状态。个人发布修改后，原版仍可从内置区找到。

浏览、收藏和隔离试聊均不安装人格或切换对话。首次点击「设为默认」或「在本对话使用」就是对该内置设定的明确使用指令。只在此时对同一份应用内置包执行预览和摘要确认，再按原有版本及代次规则应用到指定范围。选择「克隆为草稿」只创建本地草稿。文件导入保持独立，仍须预览并明确确认。

内置内容来自 `server/src/persona-package/builtins.ts`，使用同一 v1 导出器。希尔薇、知薇和小薇共用一份设定。更新内容时同步提升对应包版本。
