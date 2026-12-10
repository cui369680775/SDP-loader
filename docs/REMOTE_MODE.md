# Agent 手册（Linux 远程 Agent）

本文说明当前 SDP 压测工具的 Linux Agent 安装、服务管理、升级和排障方式。

> 端口说明：Manager 默认端口已从 `18081` 调整为 `60443`。本文后续命令中的
> `18081` 均为历史示例，请按实际 Manager 端口替换；Agent 自身端口缺省为 `60442`（旧版本 `18080`）。

推荐使用 **reverse 反向连接模式**：Linux Agent 主动连接 Manager，GUI 通过 Manager 调度 Agent。这样不要求 Manager 能直接访问 Agent 的 `60442` 端口，适合跨网段和生产环境。

## 1. 构建 Linux Agent 包

在 Windows 开发机执行：

```powershell
cd D:\性能脚本优化\quic-loader
powershell -ExecutionPolicy Bypass -File .\scripts\build-linux-bundle.ps1
```

输出目录：

```text
D:\性能脚本优化\quic-loader\dist\quic-remote-bundle-linux-amd64
```

发布包至少包含：

- `quic-remote-agent`
- `agentctl`
- `quic-loader`
- `business-loader`
- `seed-loader`
- `wg-loader`
- `install-agent.sh`
- `manifest.json`
- `SHA256SUMS`

## 2. 首次安装（推荐）

首次安装（agent.yaml 尚不存在）必须提供 Manager 的 enrollment token，否则 Manager 会拒绝注册。Manager 会自动生成并持久化这个 token；在 GUI“终端管理”里点击“Agent手册”或“复制安装/更新命令”即可拿到带 token 的完整命令，也可以直接访问 `http://<manager-host>:18081/api/bundle/info` 查看 `enrollment_token` 字段。

确保 Linux 节点可以访问 Manager 发布地址，然后执行（`<token>` 替换为上面拿到的 enrollment token）：

```bash
curl -fsSL http://<manager-host>:18081/api/bundle/install.sh -o /tmp/sdp-agent-install.sh
sudo env SDP_AGENT_ENROLLMENT_TOKEN='<token>' bash /tmp/sdp-agent-install.sh
```

例如：

```bash
curl -fsSL http://172.11.3.16:18081/api/bundle/install.sh -o /tmp/sdp-agent-install.sh
sudo env SDP_AGENT_ENROLLMENT_TOKEN='<token>' bash /tmp/sdp-agent-install.sh
```

安装脚本默认使用 reverse 模式，并创建以下目录和服务：

```text
安装目录：/opt/quic-remote
配置文件：/etc/sdp-perf-agent/agent.yaml
systemd 服务：sdp-perf-agent.service
本地健康端口：60442
```

首次安装默认使用 Linux 主机名作为显示名称。安装完成后可以在 GUI“终端管理”中修改显示名称；建议统一使用 `sdp-agent-xxx` 格式。

已有 `/etc/sdp-perf-agent/agent.yaml` 时，安装脚本会保留现有 Agent ID、认证信息和显示名称，只更新程序文件并重启服务。

## 3. 服务管理

当前正式服务名是 `sdp-perf-agent.service`，不是 `quic-remote-agent.service`。

```bash
sudo systemctl status sdp-perf-agent --no-pager
sudo systemctl restart sdp-perf-agent
sudo systemctl stop sdp-perf-agent
sudo systemctl enable sdp-perf-agent
```

查看最近日志：

```bash
sudo journalctl -u sdp-perf-agent -n 100 --no-pager
sudo journalctl -u sdp-perf-agent -f
```

本机健康检查：

```bash
curl -fsS http://127.0.0.1:60442/health
```

查看 Agent 自检信息：

```bash
sudo /opt/quic-remote/agentctl \
  -config /etc/sdp-perf-agent/agent.yaml status
```

## 4. 升级或重新部署

### Agent 在线

在 GUI 的“终端管理”中刷新 Agent，确认 Agent 在线后点击“更新”。当前发布版本为 `0.6.4`，升级判断比较三段语义版本（`major.minor.patch`）；`bundle_revision` 仅用于构建追踪和排障展示，不会因为同版本构建号变化而触发升级。

### Agent 离线或旧进程卡住

如果 GUI 显示 `reverse Agent ... is not connected`，或者更新前预检失败，请直接登录 Linux 节点执行安装脚本。若 `/etc/sdp-perf-agent/agent.yaml` 仍存在，安装脚本会保留其中的 Agent ID 和认证信息，不需要重新提供 enrollment token；若配置文件已被删除（等同于全新安装），必须带上 token：

```bash
curl -fsSL http://<manager-host>:18081/api/bundle/install.sh -o /tmp/sdp-agent-install.sh
sudo env SDP_AGENT_ENROLLMENT_TOKEN='<token>' bash /tmp/sdp-agent-install.sh
```

安装前如需确认是否存在手工启动的旧进程：

```bash
pgrep -af quic-remote-agent
```

如果确认是旧进程，可以先结束对应 PID，再重新安装：

```bash
sudo kill -9 <PID>
sudo env SDP_AGENT_ENROLLMENT_TOKEN='<token>' bash /tmp/sdp-agent-install.sh
```

## 5. 常见排障

### `Unit quic-remote-agent.service not loaded`

这是服务名不正确。请使用：

```bash
sudo systemctl status sdp-perf-agent
```

如果 `sdp-perf-agent.service` 也不存在，说明 Agent 没有按当前安装脚本部署，请重新执行安装步骤。

### Agent 显示离线

依次检查：

```bash
sudo systemctl status sdp-perf-agent --no-pager
sudo journalctl -u sdp-perf-agent -n 100 --no-pager
curl -fsS http://127.0.0.1:60442/health
```

如果本地健康正常但 Manager 仍显示离线，检查 Linux 节点到 Manager 的网络、防火墙和 DNS：

```bash
curl -fsS http://<manager-host>:18081/api/health
```

### 客户端业务执行后 Agent 离线或任务一直 `running`

若业务任务开始后出现 `reverse Agent ... is not connected`，并且 Agent 列表中的任务长期保持 `running`，先不要继续发起新的客户端池任务。请登录每台受影响的 Agent 节点，重新执行当前 Manager 的安装脚本：

```bash
curl -fsSL http://<manager-host>:18081/api/bundle/install.sh -o /tmp/sdp-agent-install.sh
sudo env SDP_AGENT_ENROLLMENT_TOKEN='<token>' bash /tmp/sdp-agent-install.sh
sudo systemctl status sdp-perf-agent --no-pager
curl -fsS http://127.0.0.1:60442/health
```

当前安装脚本会保留已有的 Agent ID、认证信息和显示名称；只要 `agent.yaml` 仍存在，提供的 enrollment token 会被忽略（不需要它）。旧进程停止后，若客户端池没有在 GUI 中完成清理，先查看遗留命名空间：

```bash
sudo ip netns list | awk '$1 ~ /^sdp-client-/ {print $1}'
```

确认没有正在执行且需要保留的客户端池后，再删除列表中的 `sdp-client-*` namespace，并重新检查 `/health`。遗留 namespace 会持续增加节点负载和调度延迟。

### 删除了 `/opt/quic-remote`

不要只删除目录后手工启动二进制。重新执行安装脚本即可恢复程序、配置引用和 `sdp-perf-agent.service`。如果配置文件（`/etc/sdp-perf-agent/agent.yaml`）也被删除，等同于全新安装，必须重新提供 enrollment token（见第 2 节），否则 Manager 会拒绝该 agent_id 的注册。

### 在终端管理中手动删除了某个 Agent 记录

如果在 GUI“终端管理”中手动删除了某个在线/离线 Agent 的记录（不是它自己下线），该 agent_id 会变成对 Manager“完全未知”的状态：Agent 进程本身仍在正常轮询重连，但会被 Manager 以 401 拒绝，且 GUI 的“恢复连接”按钮对未知 agent_id 不可用（它只能恢复已存在记录的过期凭据，无法恢复已删除的记录）。

恢复方式：重新在该节点上执行带 enrollment token 的安装命令（见第 2 节，GUI“Agent 手册”或“复制安装/更新命令”可直接拿到带 token 的完整命令），Agent 会以新身份重新入网。

### 遗留 WireGuard namespace

删除 `/opt/quic-remote` 不会删除 Linux 内核中已经创建的 network namespace。若 Agent 快照显示 namespace 数异常高，且确认节点上没有正在执行或需要保留的客户端池任务，先只列出默认前缀的 namespace：

```bash
sudo ip netns list | awk '$1 ~ /^sdp-client-/ {print $1}'
```

确认输出全部属于 SDP 压测后，再逐个删除：

```bash
sudo ip netns list | awk '$1 ~ /^sdp-client-/ {print $1}' | while read -r namespace; do
  sudo ip netns delete "$namespace"
done
```

删除后重新检查数量，并重启 Agent：

```bash
sudo ip netns list | wc -l
sudo systemctl restart sdp-perf-agent
```

不要删除不以 `sdp-client-` 开头的 namespace，它们可能属于其他业务或系统组件。

## 6. 卸载

确认不再需要该节点后执行：

```bash
sudo systemctl disable --now sdp-perf-agent
sudo rm -f /etc/systemd/system/sdp-perf-agent.service
sudo systemctl daemon-reload
sudo rm -rf /opt/quic-remote
sudo rm -rf /etc/sdp-perf-agent
```

卸载前请确认没有正在执行的压测任务，删除目录会同时删除本机 Agent 工作目录和任务输出。

## 7. Manager 与 GUI

在操作机启动 Manager：

```powershell
cd D:\性能脚本优化\quic-loader
powershell -ExecutionPolicy Bypass -File .\run-agent-manager.ps1
```

Manager 默认地址：

```text
http://127.0.0.1:18081
```

常用 API：

- `GET /api/health`
- `GET /api/agent/list`
- `POST /api/agent/refresh`
- `POST /api/agent/update`
- `POST /api/agent/deploy`
- `POST /api/agent/proxy`

GUI 使用流程：

1. 打开“终端管理”。
2. 确认 Agent 显示名称、在线状态和版本修订。
3. Agent 在线后，在专项执行中选择对应 Agent。
4. Agent 离线时先按本手册的服务检查和重新安装步骤恢复连接，再开始压测。

## 8. 旧的 direct 模式

direct HTTP 模式仍可用于受控内网环境，但需要 Manager 或 GUI 能直接访问 Agent 的 `60442` 端口。新部署默认使用 reverse 模式；除非有明确的网络隔离要求，不建议新节点继续使用 direct 模式。
