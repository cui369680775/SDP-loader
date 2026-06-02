# QUIC 压测工具阶段七验收清单

## 目标

阶段七把 WireGuard 隧道链路打流纳入现有远程 Agent 执行体系。第一轮验收只覆盖 iperf3 链路层指标：吞吐、UDP 丢包率、jitter、TCP retransmits。

## 前置条件

1. Linux Agent 已安装并在线。
2. Linux Agent 上 `iperf3` 在 `PATH` 中可执行。
3. WireGuard 隧道已建立，Agent 能通过隧道路由访问 iperf3 server。

安装 iperf3：

```bash
yum install -y iperf3
apt-get update && apt-get install -y iperf3
```

启动服务端：

```bash
iperf3 -s -p 5201
```

## UDP 隧道打流

1. 打开执行计划。
2. 开启远程模式并选择在线 Agent。
3. 启用“隧道链路测试”。
4. 协议选择 `UDP`。
5. 填写 iperf3 server 地址、端口 `5201`、带宽 `100M`、时长 `30s`。
6. 勾选至少一个 QUIC 场景并开始压测。

预期：

- 日志显示 `隧道任务ID`。
- 任务按拉取频率轮询状态。
- 结果展示页出现“隧道链路总览”。
- UDP 结果展示发送 Mbps、接收 Mbps、Jitter、丢包率、Lost/Total。

## TCP 隧道打流

1. 协议选择 `TCP`。
2. 填写 iperf3 server 地址、端口、时长、并行流。
3. 开始压测。

预期：

- TCP 结果展示发送 Mbps、接收 Mbps、Retransmits。
- 任务结束后状态为 `done`，失败时显示具体 Agent 和错误信息。

## 停止流程

1. 运行中点击停止压测。

预期：

- QUIC 任务和 iperf3 隧道任务都会收到停止请求。
- 已产生的隧道结果不被删除。
- 状态最终进入 `stopped` 或可解释终态。

## 导出报告

1. 执行完成后进入导出报告。
2. 导出 CSV、JSON、HTML。

预期：

- JSON 包含 `tunnelSummaries`。
- CSV 包含 `tunnel_agent,protocol,server,...` 隧道结果区。
- HTML 包含“隧道链路总览”表格。

## 当前边界

- 阶段七不自动部署 iperf3 server。
- 阶段七不自动配置 WireGuard peer。
- 阶段七要求显式填写 iperf3 server 地址。
- 业务 HTTP 层 `wg-loader` 编排放到后续阶段。
