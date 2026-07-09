# 多 WireGuard 客户端模拟与验证说明

## 目标

SDP 真实访问链路由两部分组成：

1. 控制层：客户端登录、MFA、拉取授权应用、刷新 token、心跳等接口。
2. 业务层：已登录用户通过 WireGuard 隧道访问授权应用，形成真实业务吞吐。

当前工具已经支持控制层压测、业务层访问压测和 iperf3 隧道链路测试。多 WireGuard 客户端模拟的目标，是进一步接近“多个真实客户端各自建立隧道并访问业务”的场景。

## 当前支持的模式

### existing_tunnel

Agent 主机上已经存在 WireGuard 隧道，业务请求直接走现有路由。

适合验证：

- 授权应用访问是否可达。
- 业务 HTTP/HTTPS RPS、响应时间、错误率。
- 业务上传/下载吞吐。
- Agent 侧 WireGuard 网卡 TX/RX 吞吐。

限制：

- 只能代表一个 Agent 网络命名空间内的隧道流量。
- 不能证明网关可承载多少独立 WireGuard peer。
- 不能证明真实客户端建隧道、掉线、重连的容量。

### bind_ip_pool

通过 `wg-loader` 的 `-bind-ip` 能力，从 Agent 主机的不同本地源 IP 发起业务请求。

适合验证：

- 后端或网关是否按源地址维度处理流量。
- 多源地址下的业务访问行为。

限制：

- 仍然不等于多个 WireGuard peer。
- 需要 Linux/Windows 主机上提前配置好可绑定的本地 IP。

### namespace_validation

验证 Linux Agent 是否具备多 WireGuard 客户端模拟的基础能力。

Agent `/health` 会返回：

- `namespace_mode`: 是否具备基础验证条件。
- `ip_cmd_path`: `ip` 命令路径。
- `ip_cmd_error`: `ip` 不可用原因。
- `wg_cmd_path`: `wg` 命令路径。
- `wg_cmd_error`: `wg` 不可用原因。

GUI 的 Agent 管理列表会显示“多WG验证”：

- `可验证`: Linux Agent 同时具备 `ip` 和 `wg` 工具链。
- `未就绪`: 不满足 namespace 或 WireGuard 工具链要求。

### managed_namespace

Linux Agent 为每个虚拟客户端创建独立 network namespace，每个 namespace 内创建独立 WireGuard interface、地址和 AllowedIPs 路由。

这个模式需要网关侧配合：

- 每个模拟客户端需要唯一 WireGuard peer 配置。
- 每个 peer 需要唯一隧道地址或地址池分配。
- 网关路由、AllowedIPs、策略和授权应用需要与客户端身份对应。
- 压测结束后必须可靠清理 namespace、WireGuard interface 和临时路由。

当前版本已经接入 Agent 后端执行器：

- API: `POST /api/wireguard/clients/start`
- 状态: `GET /api/wireguard/clients/{jobId}/status`
- 停止: `POST /api/wireguard/clients/{jobId}/stop`
- 清理: `POST /api/wireguard/clients/{jobId}/cleanup`

执行器读取 `user_contexts.jsonl` 中每个用户的 `wireguard.private_key`、`peer_public_key`、`endpoint`、`address`、`allowed_ips`、`mtu`，按顺序创建前 N 个客户端。

每个客户端的命名规则：

- namespace: `<namespace_prefix>-001`
- interface: `<wireguard_interface_prefix>1`

为了符合 Linux interface 名称限制，`wireguard_interface_prefix` 会被限制在较短长度内。

## Linux Agent 基础要求

- Linux 系统。
- root 权限运行 Agent，或具备等价网络管理能力。
- 安装 `iproute2`，提供 `ip netns`。
- 安装 WireGuard 工具，提供 `wg`。
- 内核支持 WireGuard。
- 允许创建大量 namespace、UDP socket、路由和虚拟网卡。

Manager 生成的 Agent 安装/更新脚本会自动检测这些基础工具：

- Ubuntu/Debian：缺失时尝试安装 `iproute2` 和 `wireguard-tools`。
- CentOS/RHEL/Fedora：缺失时尝试安装 `iproute` 和 `wireguard-tools`。

如果企业内网软件源不可用，安装脚本会继续安装 Agent 本体，并在日志中提示手工安装命令。此时 GUI 的 Agent 管理和 WireGuard 客户端页会继续显示“多WG验证：未就绪”，直到 `ip` 和 `wg` 都可用。

手工验证命令：

```bash
ip -V
wg --version
ip netns add sdp-perf-probe
ip netns exec sdp-perf-probe ip link show
ip netns delete sdp-perf-probe
```

## wg-loader 手工验证

`wg-loader` 用于验证“通过已有 WireGuard 路由访问业务地址”的 HTTP/HTTPS 业务流量。

示例：

```bash
/opt/quic-remote/wg-loader \
  -url "https://10.0.0.10/health" \
  -method GET \
  -duration 60 \
  -concurrency 20 \
  -timeout 10 \
  -insecure \
  -output /tmp/wg-loader-result
```

如果需要绑定本地源 IP：

```bash
/opt/quic-remote/wg-loader \
  -url "https://10.0.0.10/health" \
  -bind-ip "10.10.10.21" \
  -duration 60 \
  -concurrency 20 \
  -output /tmp/wg-loader-result
```

输出文件：

- `summary.json`: 汇总指标。
- `timeline.csv`: 按采样时间输出的趋势数据。

## 指标解释边界

业务层容量指标可以说明“授权应用访问链路”的端到端承载能力，包括客户端侧、WireGuard 隧道、SDP 转发路径、后端应用共同作用后的结果。

为了证明 SDP 网关自身容量，还需要结合网关侧指标：

- 网关 CPU、内存。
- WireGuard peer 数。
- 网关侧连接数。
- 网关加解密吞吐。
- 网关转发吞吐。
- 策略匹配耗时。
- 丢包、重传、队列堆积。

因此工具中的业务层指标应表述为“业务访问链路容量”，而不是单独宣称“SDP 网关容量”。

## 后续实施建议

1. 先用 `existing_tunnel` 完成业务访问压测闭环。
2. 再用 `bind_ip_pool` 验证多源地址业务访问。
3. 然后用 `namespace_validation` 评估 Linux Agent 是否具备多客户端实验基础。
4. 进入 `managed_namespace`，由控制层成功登录结果提取每个用户的 WireGuard 配置，自动创建 namespace、interface、地址和路由。

正式接入 `managed_namespace` 前，建议先做独立实验开关：

- `namespace_pool_size`
- `wireguard_config_source`
- `tunnel_ip_pool`
- `namespace_cleanup_policy`
- `business_probe_url`

实验验证稳定后，再接入正式执行计划。
