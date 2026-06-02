# WireGuard 隧道打流设计

## 目标

在现有 QUIC 控制层压测工具中补齐 WireGuard 业务访问层测试能力。最终能力分为两类：

- 链路层打流：使用 iperf3 测试 WireGuard 隧道吞吐、UDP 丢包率、jitter、长时间稳定性。
- 业务层访问：使用现有 `cmd/wg-loader` 测试穿过 WireGuard 路由后的 HTTP/HTTPS 业务 URL，统计 RPS、响应时间、错误率。

第一轮阶段七只实现链路层 iperf3 的远程执行和结果展示，业务层 `wg-loader` 先保留为后续阶段。

## 结论

不二开 iperf3 内核，不把 WireGuard 打流写入 `quic-loader`。采用 Agent 托管 iperf3 的方式：

- GUI 负责配置 WireGuard 测试项。
- Manager 继续代理 Agent 请求。
- Remote Agent 新增 iperf3 任务 API，负责启动 iperf3 server/client、停止任务、读取 JSON 结果。
- 结果页新增“隧道链路”指标区，与 QUIC 控制层结果并列展示。

## 方案对比

### 方案 A：直接集成 iperf3

Agent 调用系统或随包分发的 `iperf3` 二进制，并解析 `iperf3 -J` 输出。

优点：
- 吞吐、UDP 丢包、jitter 指标成熟。
- 实现周期短。
- 适合长时间稳定性压测。

缺点：
- 需要 Linux Agent 上存在 iperf3 或由安装包分发 iperf3。
- Windows GUI 本地模式不作为生产压测主路径。

### 方案 B：自研 Go 打流器

新增 Go TCP/UDP 打流器，自己统计吞吐、丢包、时延。

优点：
- 无外部依赖。
- 可以完全按工具数据结构定制。

缺点：
- UDP 丢包、jitter、跨平台网络行为容易踩坑。
- 验证成本高，不适合当前阶段。

### 方案 C：混合方案

iperf3 负责链路层，`wg-loader` 负责业务 HTTP 层。

这是推荐方案。第一版做 iperf3，后续把 `wg-loader` 纳入同一执行计划。

## 阶段七范围

阶段七实现：

- Agent 支持 `iperf3` 服务端启动/停止。
- Agent 支持 `iperf3` 客户端任务启动/状态/停止。
- 支持 TCP/UDP 两种模式。
- 支持配置：server 地址、server 端口、duration、parallel、bandwidth、reverse、udp。
- 支持读取 iperf3 JSON 并转成统一 tunnel summary。
- GUI 执行计划增加“隧道链路测试”配置区。
- 结果展示增加“隧道链路总览”。
- 导出报告包含隧道链路结果。

阶段七不实现：

- WireGuard 配置下发。
- 自动创建 WireGuard peer。
- 多 Agent 之间自动选择 iperf3 server/client 拓扑。
- 业务 HTTP 层 `wg-loader` 编排。

## 数据模型

GUI 保存配置：

```ts
type TunnelTestConfig = {
  enabled: boolean;
  protocol: "tcp" | "udp";
  serverUrl: string;
  port: number;
  durationSec: number;
  parallel: number;
  bandwidth: string;
  reverse: boolean;
};
```

Agent 返回 summary：

```json
{
  "kind": "tunnel_iperf3",
  "protocol": "udp",
  "server": "192.168.91.202",
  "port": 5201,
  "duration_sec": 60,
  "sent_mbps": 500.2,
  "received_mbps": 492.8,
  "jitter_ms": 1.8,
  "lost_packets": 12,
  "packets": 100000,
  "loss_percent": 0.012,
  "retransmits": 0,
  "raw_json_path": "output/iperf3.json"
}
```

## 执行拓扑

第一版采用显式 server 模式：

1. 用户在目标业务侧或对端 Agent 上启动 iperf3 server。
2. GUI 中填写 `serverUrl` 和端口。
3. 选择一个或多个压测 Agent 作为 iperf3 client。
4. 每个 Agent 独立执行 client 打流。
5. GUI 合并展示每个 Agent 的吞吐、丢包、jitter。

后续可以增加“选中一个 Agent 作为 server，其余 Agent 作为 client”的自动拓扑。

## 错误处理

- Agent 找不到 iperf3：返回中文错误，提示安装或使用随包分发版本。
- server 不可达：显示失败 Agent、server、端口、网络错误。
- UDP bandwidth 为空：默认使用 `100M`，避免无意打满链路。
- 任务停止：停止 iperf3 client 进程，不删除已有 JSON。

## 验收标准

1. 在 Linux Agent 上可启动 iperf3 client 任务。
2. GUI 能按拉取频率看到任务状态。
3. 执行结束后结果页显示吞吐、丢包率、jitter。
4. TCP 模式至少显示发送/接收 Mbps 和 retransmits。
5. UDP 模式至少显示发送/接收 Mbps、jitter、lost/total、loss percent。
6. 导出 HTML/JSON 报告包含隧道链路结果。
