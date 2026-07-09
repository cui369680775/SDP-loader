# 真实业务仿真万级压测前置自检清单

> 适用范围：真实业务仿真专项的 1000/5000/10000 级并发压测。
> 目标：确认工具自身不会先成为瓶颈，并确认测试结论具备可解释证据。

## 1. Agent 自检

必须确认：

- Agent 版本与 GUI 期望版本一致。
- 所有参与 Agent 状态为 online。
- Linux Agent 具备 `ip`、`wg`、`curl`。
- 需要业务访问时，Agent 具备 `business-loader`。
- 需要 WireGuard namespace 时，Agent `namespace_mode=true`。
- 每个 Agent 的 CPU、内存、磁盘空间满足压测规模。
- 每个 Agent 的系统限制满足预期：
  - file descriptors
  - process/thread limit
  - network namespace 数量
  - ephemeral port 范围

建议记录：

- `/health` 返回内容。
- Agent 机器 `ulimit -n`。
- Agent 机器 CPU/内存基线。
- Agent 安装目录剩余磁盘空间。

## 2. CSV 与账号自检

必须确认：

- CSV 中账号、密码、devId、devFp 等字段存在。
- 多 Agent 分片后账号不重复。
- CSV 前 N 行账号在服务端真实存在。
- devFp 与设备清理策略一致。
- 压测前清理历史设备绑定，避免旧设备关系影响登录和策略。

建议记录：

- CSV 总行数。
- 每个 Agent 分配的行号范围。
- 抽样 5 个账号做单用户旅程调试。

## 3. 旅程与动作自检

必须确认：

- Journey 中动作顺序符合真实业务：
  - 登录/认证
  - 获取策略与密钥
  - 创建客户端
  - 等待隧道 handshake Ready
  - refreshToken 周期续期
  - 业务访问或在线保持
  - logout/cleanup
- 每个动作的 inputVars 都能由上游动作产出。
- `wait_ready` 必须等待 handshake 成功后再进入业务访问。
- `refresh_token` 使用 interval action，不是特殊模型。
- 业务访问是否启用取决于测试目标：
  - 最大在线用户数：可不启用业务访问。
  - 最大业务访问用户数：必须启用业务访问。

建议记录：

- `journey_debug.json`。
- 单用户调试的 action 输入/输出变量。
- 第一个失败动作和失败原因。

## 4. 日志与快照自检

正式压测默认：

- `log_mode=compact`。
- GUI 拉取日志尾部，不拉取全量日志。
- Agent 输出 `journey_snapshot.json`。
- Agent 输出 `summary.json` 和 `live_summary.json`。

排障时：

- 临时切换 `log_mode=debug`。
- 降低并发复现。
- 采集 `journey_debug.json`、失败样本、服务端日志。

不允许：

- 万级压测时长期保持 debug 日志。
- 通过累计旅程数推导在线用户数。
- 用业务应用失败直接等同 SDP 产品失败。

## 5. 指标证据自检

结果必须包含：

- `metric_model.user_states`
- `metric_model.journey_metrics`
- `metric_model.action_metrics`
- `metric_model.capacity_model`
- `capacity_model.blocking_reasons`
- `failure_top`
- `failure_attribution`
- Agent 分片结果

容量解释必须区分：

- 峰值并发：压测模型配置的目标并发。
- 容量用户数：满足阈值时的候选容量。
- 最大在线用户数：登录有效、策略有效、隧道 Ready、refresh 正常的同时在线用户。
- 最大业务访问用户数：业务访问成功率和延时满足阈值的用户规模。
- 累计旅程数：只用于吞吐和完成量，不用于在线用户数。

## 6. 分阶段压测建议

建议顺序：

1. 单用户旅程调试。
2. 10 并发 smoke。
3. 100 并发验证日志、快照和指标口径。
4. 1000 并发验证工具自身资源。
5. 5000 并发阶梯压测。
6. 10000 并发前再次确认 Agent 资源、CSV 分片和服务端监控。

每一轮必须保存：

- GUI 导出的结果报告。
- Agent summary 和 snapshot。
- 服务端监控截图或导出数据。
- 失败样本和归因。

