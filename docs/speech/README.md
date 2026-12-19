# 桌面语音运行时说明

Status: Current
Owner: desktop / speech
Last verified: 2026-12-19
Layer: raw-source
Module: Speech
Feature: TTS / STT
Doc Type: design
Canonical: false
Related:
  - ../README.md
  - ../build/README.md
  - ../developments/defect-log.md
  - ../project-control/decisions/TD-TTS-01-piper-phoneme-compatibility-gap.md

入口为「设置 → 语音 → 语音输出」。Windows 可选系统语音和 Piper，macOS 使用系统语音。两端都可使用 OpenAI 兼容服务。聊天直接使用独立语音服务，历史音频经 ChatMedia 回放。语音不注册 MCP，也不向智能体披露工具。

## 当前运行时边界

UChat 通过 `/speech/settings`、`/speech/voices`、`/speech/preview/:providerId` 和 `/speech/syntheses` 管理朗读。听写单独使用 `/speech/input` 和 `/speech/transcriptions`。旧版配置只在首次创建语音设置时迁入，运行期间不读取微应用表。

### 聊天朗读与输入设备

「自动朗读新回复」默认关闭，只对本机当前账号的可见聊天生效。语音输入区按系统报告显示输入设备及权限状态，响应设备变化。打开设置和刷新设备均不采集声音、不发起麦克风授权，也不向服务端提交设备信息。

「语音输入」和聊天共用录音控制。选择「macOS 本地听写」后，客户端只列出 Apple SpeechTranscriber 已安装且支持的语言。录音结束后在内存中转换为单声道 16 kHz PCM，经桌面服务传给本机识别程序。识别程序不下载语言资源，失败时不会切换到 API。切换引擎保留已有 API 设置和各自的语言选择。

选择 OpenAI 兼容服务时，桌面服务向录音开始时选定的 `/audio/transcriptions` 提交一次 WebM。保存配置后旧录音不可再提交。录音在内存中保留，最长 15 分钟，WebM 最大 25 MiB。录音时取消不上传，识别中取消会中止请求并丢弃结果，无法撤回已发出的音频。

测试结果只在设置页显示。聊天听写将文字插入当前输入框，不自动发送。切换会话会释放麦克风并忽略迟到的识别结果。

### 试听和保存

- 试听只使用当前表单和固定中英文短句。POST /speech/preview/:providerId 返回试听音频，临时目录随请求清理，不新增聊天记录或合成任务。
- 生成期间可以取消，播放期间可以停止。切换页面终止本次试听。取消不保证上游撤销已收到的请求或费用。
- 选择「保存并使用」后，后续聊天朗读读取同一引擎和音色。打开页面和保存不发起合成。
- API 仅在地址与已存地址一致时复用已存密钥。更换地址会清空输入框中的密钥。

### macOS 系统语音

使用系统自带的 /usr/bin/say 列出已安装音色并按选择生成单声道 PCM WAV。文本经标准输入传递。明确指定的音色在生成前必须存在，缺失时提示重新选择。系统默认音色只用于用户选择系统默认的情况。

### Windows 内置语音

当前支持：

- 枚举系统已安装语音
- 直接合成中英文文本
- 保存默认 voice / rate / volume

### Piper

当前项目内置的是：

- `rhasspy/piper`
- `windows-amd64`
- 版本：`2023.11.14-2`

当前资源目录：

```text
.artifacts/speech/piper/
```

当前支持：

- 用户只提供 `.onnx` 和同目录 `.onnx.json`
- 应用内置 `piper.exe`、依赖 DLL 和 `espeak-ng-data`
- `phoneme_type=espeak` 的语音包
- 单 speaker 和显式 `speaker id`

当前不支持：

- `phoneme_type=pinyin` 的语音包

已确认可用示例：

- `zh_CN-huayan-medium`

已确认不兼容示例：

- `zh_CN-xiao_ya-medium`

### API 服务商

语音设置独立配置服务地址、模型和密钥。只使用 OpenAI 兼容的 `/audio/speech`，不按域名切换协议。旧专用协议的凭据不复用。保存配置不代表已验证合成成功。

## Piper 兼容性技术真相

当前 `Piper` 问题不是“模型路径填错”。

也不是“所有中文模型都能跑，只是文本里不能带英文”。

当前已确认的真实边界是：

- `espeak` 包可以稳定工作
- `pinyin` 包会在当前内置运行时链路下失败

典型失败表现：

- `"[piper] [error] \"ai\" is not a single codepoint (ids=30,)"`

这说明当前问题属于运行时兼容性，不属于页面表单或 provider 持久化问题。

## 当前产品约束

如果目标是“当前版本稳定可用”，那当前产品约束应理解为：

- `Piper` 路线只承诺支持 `phoneme_type=espeak`
- 需要稳定中英文时，优先选 `espeak` 型中文包和英文包
- `pinyin` 型中文包不能作为当前版本的稳定能力承诺

## 已登记技术债

当前已确认的技术债：

- 内置 `Piper runtime` 还不能稳定支持 `phoneme_type=pinyin` 的中文语音包
- 因此当前“Piper 稳定支持中英文”的能力边界并不完整
- 如果产品后续要求 `Piper` 路线稳定覆盖更多中文语音包，需要单独升级运行时兼容策略，而不是继续在 UI 层修补

相关台账：

- [defect-log.md](../developments/defect-log.md)
- [TD-TTS-01-piper-phoneme-compatibility-gap.md](../project-control/decisions/TD-TTS-01-piper-phoneme-compatibility-gap.md)
