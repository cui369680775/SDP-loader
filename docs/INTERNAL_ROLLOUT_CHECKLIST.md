# SDP 压测工具内部推广验收清单

本清单用于每次交付给测试组前做防回退检查。重点覆盖之前反复出问题的链路：桌面入口、Agent 更新包、登录变量传递、执行状态、结果回填、隧道链路、报告导出。

## 1. 发布前必须执行

```powershell
cd D:\性能脚本优化\quic-loader
powershell -ExecutionPolicy Bypass -File .\scripts\verify-release.ps1
```

该脚本会检查：

- 桌面入口必须使用 `gui-modern/src/AppShellJmxV5.tsx`
- 前端必须包含隧道压测、Agent 版本校验、接口调试等关键能力
- 前端 TypeScript 必须通过
- Windows 三个 Go 二进制必须能编译
- Linux Agent bundle 必须重新编译
- `manifest.json` 内的 SHA256 必须与 bundle 二进制一致
- 便携式桌面包目录必须包含 `sdp_perfload.exe` 和 `tools/` 运行时

如果当前本机 manager 已启动，可以额外验证 manager 下载包接口：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-release.ps1 -ManagerUrl http://127.0.0.1:18081
```

## 2. 登录链路冒烟

登录链路冒烟用于验证 `authInfo -> mfa -> login` 的变量传递，重点检查 `preTicket` 和 `token` 是否正确提取。

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-login-debug.ps1 -HostName 192.168.91.249 -Port 60001 -CsvPath .\users-platform-password.csv
```

通过条件：

- 日志包含 `authInfo_1 ok`
- 日志包含 `mfa_2 ok`
- 日志包含 `extract preTicket=...`
- 日志包含 `login_3 ok`
- 日志包含 `extract token=...`
- 输出目录生成 `summary.json`

也可以在发布校验里一起执行：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-release.ps1 -RunLoginSmoke
```

## 3. Agent 安装与自动上线验收

Agent 管理页中的安装/更新命令应从当前 manager 下载最新 bundle。安装脚本必须具备三点：

- 使用临时目录下载，再替换 `/opt/quic-remote` 下的二进制，避免 Linux 覆盖运行中进程时报 `Text file busy`
- 安装后自动重启 `quic-remote-agent`
- 安装后主动回连 manager 注册，并触发一次 Agent 状态刷新

Linux Agent 安装后检查：

```bash
curl http://127.0.0.1:18080/health
```

返回中必须包含：

```json
{"version":"0.2.0"}
```

如果页面仍显示旧版本，执行完整卸载后重新安装：

```bash
sudo systemctl stop quic-remote-agent || true
sudo systemctl disable quic-remote-agent || true
sudo rm -f /etc/systemd/system/quic-remote-agent.service
sudo systemctl daemon-reload
sudo rm -rf /opt/quic-remote
curl -fsSL http://<manager-ip>:18081/api/bundle/install.sh | sudo bash
curl http://127.0.0.1:18080/health
```

通过条件：

- Agent 管理页刷新后出现对应 Agent
- Agent 状态为在线
- Agent 版本号与前端期望版本一致
- 如内置 iperf3 存在，Agent 健康检查中显示 `iperf3_available=true`

## 4. 执行与结果验收

发布前至少做一次本地或远程小流量压测：

- 执行计划勾选一个登录场景
- 并发设置为 `1` 或 `5`
- 时长设置为 `10s`
- 日志拉取频率设置为 `5s`

通过条件：

- 开始后必须显示任务 ID
- 状态必须从 `starting/running` 进入 `done` 或 `failed`
- 到达终态后按钮必须恢复可点击
- 结果展示页必须出现总览数据
- 场景结果必须只包含本次勾选的场景
- 失败明细如有失败，必须展示接口名、错误类型和错误报文摘要
- 导出 CSV/JSON/HTML 按钮必须能生成文件

## 5. 隧道链路验收

隧道链路测试依赖 Agent 端 `iperf3`。新版 Agent 优先使用与 `quic-remote-agent` 同目录的内置 `iperf3`，其次使用系统 `PATH`。

发布包内置 iperf3 的放置路径：

```text
tools/iperf3/linux-amd64/iperf3
tools/iperf3/windows-amd64/iperf3.exe
```

重新生成 bundle：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-release.ps1
```

Linux bundle 的 `manifest.json` 中应显示：

```json
{"iperf3_bundled": true}
```

Agent 健康检查应包含：

```json
{
  "iperf3_available": true,
  "iperf3_path": "/opt/quic-remote/iperf3",
  "iperf3_source": "bundled"
}
```

UDP 冒烟：

```bash
iperf3 -s -p 5201
```

在执行计划中开启隧道链路测试，填写服务端地址和端口。通过条件：

- 隧道任务有独立任务 ID
- 隧道结果在“隧道链路结果”中单独展示
- 每次日志拉取频率对应一行采样数据
- UDP 显示发送/接收 Mbps、jitter、丢包率
- TCP 显示发送/接收 Mbps、retransmits

## 6. 便携式桌面包验收

构建后必须生成规范目录：

```text
dist/desktop-windows-amd64/
  sdp_perfload.exe
  tools/
  result/
  scripts/
  config/
  logs/
  README.txt
```

验证命令：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-desktop-portable.ps1
```

需要做本地运行时冒烟时执行：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-desktop-portable.ps1 -StartRuntime
```

通过条件：

- 目录可整体复制到其他 Windows 机器
- 不需要单独复制 `quic-agent-manager.exe`、`quic-remote-agent.exe`、`quic-loader.exe`
- 本地模式能通过 manager 自动拉起本地 agent
- 缺少依赖时，GUI 运行自检能明确提示缺失项
