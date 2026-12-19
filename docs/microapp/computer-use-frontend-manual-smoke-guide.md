# Playwright 浏览器能力人工验收

1. 在能力中心确认 Playwright 工具可用性与实际系统 Chrome / Edge 状态一致。
2. 有可用浏览器时，通过 Agent 执行网页读取或交互，核对实际结果。
3. 无可用浏览器时，确认 Playwright unavailable，不下载安装 Chromium；在触界可用时验证 Agent 可使用触界。
4. 微应用列表不得展示智控，不再存在运行时安装入口。
