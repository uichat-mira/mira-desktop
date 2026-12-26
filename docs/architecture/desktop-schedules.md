# Desktop 定时计划

本机 Server 保存计划和触发事实。正式消息、审批和 Run 继续由 Host 与 Pi Durable 持有。时刻统一为 UTC 毫秒，展示使用计划时区。应用退出和设备休眠期间无法执行，重新就绪后按同一规则判断。

## 管理接口

路由使用现有本机登录 Bearer 凭据。归属取自认证账号，禁止远程设备和 Cloud Caller。开发环境的 /api 前缀由 Vite 代理处理。响应沿用平台 success(data)。跨账号查询返回 404，版本冲突或同请求 ID 不同定义返回 409。

| 方法与路径 | 输入与语义 |
| --- | --- |
| POST /schedules/preview | 提交定义，返回校验后的 definition 和未来最多三个 upcoming 时刻，无持久化 |
| POST /schedules | requestId 与 definition。相同账号相同请求和原定义返回同一计划，重放不复活已结束计划 |
| GET /schedules | 当前账号计划列表 |
| GET /schedules/:id | 计划及其版本、状态、下次时间 |
| PUT /schedules/:id | version 与完整 definition。规则变化时重新从现在计算，改标题不挪动时点 |
| POST /schedules/:id/pause 或 resume | 携带 version。暂停只管未来，恢复从当前时刻之后开始 |
| POST /schedules/:id/skip 或 end | 携带 version。跳过一个尚未到期的时点，或结束计划并保留历史 |

示例为请求创建一份只读周报草稿。执行条件和交付能力取决于当前接入的宿主。

```json
{
  "requestId": "weekly-draft-01",
  "definition": {
    "title": "稳定性周报",
    "instructions": "根据已授权来源整理本周稳定性草稿，标明数据截止时间",
    "purpose": "report",
    "rule": {
      "kind": "calendar",
      "zone": "Asia/Shanghai",
      "start": "2027-01-01T18:00:00+08:00",
      "frequency": "WEEKLY",
      "weekdays": ["FR"]
    },
    "notification": "local"
  }
}
```

- start 使用精确到秒、带明确偏移的本地时刻。偏移必须与 IANA 时区一致。once 执行一次，interval 以 everyMs 为间隔从起点递推，最短一分钟。calendar 支持 DAILY、WEEKLY、MONTHLY、YEARLY，every 指周期倍数，周选择用 weekdays，排除日期用 exclude，次数用 count。周期可设包含边界的 until。工作日指明确的星期组合。
- 迟到只合并到最近一期。morning 默认 3 小时，report 与 reminder 默认 24 小时。一次性可传 deadline 明确截止。一次性智能体任务没有截止时允许 60 秒计时偏差，过后待手动确认。monitor 核对一次变化。一次性到期后不再产生新自动时点。
- notification 为 local 或 silent。reminder 不接受 workspace 或 model。monitor 需要工作区文件。workspace 使用现有工作区接口返回的 target，包含 source、scopeKey、relativePath。传入的是授权引用，执行时仍需复核。不要在任务说明中放入密钥。

## 存储和迁移

在现有用户与线程表就绪后执行 initializeScheduleDatabase。幂等新增 schedule_installation、schedule_plans、schedule_occurrences 与索引，不回填已有对话。安装标识归当前本机数据库，不能用它证明物理设备的唯一性。整库复制不属于跨设备转移授权。

自动时点按账号、计划、原定 UTC 毫秒唯一。版本只用于拒绝过期操作。手动请求用独立 requestId。触发记录关联可选的 thread_id、run_id，保留合并起点与当时版本，不复制原生运行状态。回退到没有此功能的代码时停止调度，保留这些表及原有线程，不自动执行破坏性回退。
