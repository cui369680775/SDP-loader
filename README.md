# SDP Loader

SDP Loader 是面向 SDP / 零信任产品的性能测试工具，覆盖控制层接口压测、业务访问压测、WireGuard 客户端池、网络链路专项、真实业务场景仿真和结果展示。

当前发布候选分支：`release/v2.0.0-rc`

当前发布候选标签：`v2.0.0-rc3`

## 界面预览

以下截图取自 v4.0.0 在真实测试环境中的运行界面（被测端 + 多台 Linux 压测 Agent），覆盖环境配置、Agent 管理、压测编排、结果分析与报告导出。

### 测试环境与账号数据

![测试环境](docs/images/readme/01-environment.png)

统一维护被测端地址、管理端口、TLS 校验与 CSV 账号数据；接口调试、控制层压测、业务访问都引用同一份环境配置，修改后点击「应用到执行配置」生效。

### 终端管理

![终端管理](docs/images/readme/02-agents.png)

集中展示各压测节点的在线状态、版本、CPU/内存/磁盘、能力标签和任务数；支持手动接入、Token 接入与 SSH 托管，并给出在线节点、版本达标、多 WG 能力和 iperf3 可用性的汇总。

### 控制器专项

![控制器专项](docs/images/readme/03-control-run.png)

按接口库与场景库配置控制层压测：固定用户规模或阶梯负载、目标在线用户、爬坡与稳定保持时长、连接复用方式、每个 VU 独立 HTTP/3 连接开关，以及多 Agent 分压权重。

### 真实业务场景

![真实业务场景](docs/images/readme/04-real-business.png)

按真实用户行为组合在线用户：在线保持、业务访问、登录登出循环、访问后退出可同时启用，各组用户数相加即本次在线用户总数，并支持执行时长、爬坡时间和阶梯负载。

### 流程树编排

![流程树编排](docs/images/readme/05-flow-tree.png)

在真实业务场景中编排每个用户的动作顺序与嵌套关系：客户端登录、创建 WireGuard 客户端、等待隧道握手 Ready、保持在线会话、退出登录、清理客户端资源等动作可拖拽组合，也可插入已有的控制层场景、业务接口和客户端动作。

### 控制层结果

![控制层结果](docs/images/readme/06-control-result.png)

压测结束后给出结论、实测 TPS / P95、失败样本、全局分位指标与链路逐跳成功率，并可按步骤筛选失败归因；历史任务可从「历史对比」一键恢复。

### 趋势采样

![趋势采样](docs/images/readme/07-control-trend.png)

按采样窗口展示吞吐量与响应时间、吞吐量与并发量的双轴曲线，并列出每个窗口的样本数、成功/失败数、TPS、平均、P95、P99 明细。

### 专项报告

![专项报告](docs/images/readme/08-report.png)

汇总当前专项的结论、证据覆盖度和原始数据，支持导出 HTML、Markdown、JSON、CSV 四种格式；截图中一次控制层压测包含 5,832 个样本和 13 个趋势点。

### 目标验收：最大在线用户数

![目标验收](docs/images/readme/09-acceptance-online.png)

内置最大隧道吞吐量、最大在线用户数、最大并发连接、新建连接数/秒四项容量验收；以最大在线用户数为例，页面给出目标规格、全链路流水线预览（登录 → 策略 → 建链 → 稳态保活）和客户端池就绪状态。

## 核心能力

- 控制层专项：按接口库和场景库执行登录、认证、策略、登出等控制面请求。
- 业务访问专项：按业务接口/场景执行 HTTP 业务访问压测。
- 客户端专项：在 Agent 上创建 WireGuard namespace 客户端池，观测握手、路由、RX/TX 和池内业务执行。
- 网络链路专项：基于 iperf3 做 TCP/UDP 链路吞吐、丢包和 Jitter 验证。
- 目标验收：以一个入口执行最大隧道吞吐、最大在线用户、最大并发连接或新建连接速率，并展示可追溯的实测证据和结论。

最大隧道 UDP 故障复测顺序、保留的诊断脚本与当前发布端阻断见 [`docs/最大隧道吞吐排障记录.md`](docs/最大隧道吞吐排障记录.md)。
- 真实业务场景：按用户配置的动作链执行控制层、客户端层、业务层组合场景，用压测模型统一调度真实场景并发。
- 分布式 Agent：支持普通 Agent、SSH 托管 Agent、Agent 名称管理、版本/能力检测和多 Agent 分片执行。
- 结果展示：按专项和真实业务场景展示总览、阶段、场景、错误归因、原始数据和报告导出。

## 仓库结构

```text
cmd/
  quic-loader/          控制层压测执行器
  business-loader/      业务访问压测执行器
  wg-loader/            WireGuard namespace 内业务验证执行器
  seed-loader/          铺底数据执行器
  quic-remote-agent/    远端 Agent，负责接收 GUI/manager 调度
  quic-agent-manager/   本地 Manager，负责 Agent 管理、SSH 托管、安装包分发
gui-modern/             Tauri + React 桌面 GUI
samples/                默认 CSV 样例数据
scripts/                构建、验证、发布脚本
tools/                  可选离线依赖和辅助工具
docs/                   设计、计划、验收和版本管理文档
```

## 环境要求

- Go `1.22+`
- Node.js / npm
- Rust + Tauri 构建环境，桌面包构建需要 Windows 环境
- Linux Agent 如需客户端专项，需要 `ip`、`wg`、`ip netns`、可用的 WireGuard 内核支持以及对应权限（通常使用 root；网络操作需要 CAP_NET_ADMIN，namespace 挂载还需要 CAP_SYS_ADMIN）。Agent 启动时实际创建临时 namespace / WireGuard 网卡，执行 `wg show` 后清理，检测失败不会再上报多 WG 可用。
- 检测遇到 `Unknown device type` 等内核不支持错误时，启动与建池预检尝试 `modprobe wireguard` 后重试；不会自动安装内核包、升级内核或重启系统。若匹配模块不存在，终端管理显示原始错误，需运维安装与当前运行内核匹配的模块。
- 终端管理的“检测 / 加载 WireGuard 模块”操作可手动重新验证。对应受 Agent Token 保护的 `POST /api/wireguard/preflight`，请求 `{"load_module":true}`；返回真实检测结果、模块加载结果与清理错误。`/health` 仅检测并缓存结果（成功 5 分钟、失败 30 秒），不会主动执行 modprobe。
- 网络链路专项需要目标 Agent 可使用 iperf3；Windows portable 包可携带 `tools/iperf3.exe`，Linux Agent 可使用系统 iperf3 或打包内置二进制

## 快速开始

```powershell
git clone https://github.com/cui369680775/SDP-loader.git
cd SDP-loader
git checkout release/v2.0.0-rc
```

安装前端依赖：

```powershell
cd gui-modern
npm install
cd ..
```

运行前端开发服务：

```powershell
cd gui-modern
npm run dev
```

运行 Tauri 桌面开发模式：

```powershell
cd gui-modern
npm run tauri dev
```

## 本地 Manager / Agent

开发环境可直接运行：

```powershell
powershell -ExecutionPolicy Bypass -File .\run-agent-manager.ps1
```

脚本会按需构建并启动：

- `bin\quic-agent-manager.exe`
- `bin\quic-remote-agent.exe`
- `bin\quic-loader.exe`
- `bin\business-loader.exe`
- `bin\seed-loader.exe`
- `bin\wg-loader.exe`

默认 Manager 端口为 `60443`，Agent 监听端口为 `60442`（旧版本分别是 18081 和 18080）。

## 构建 portable 桌面包

```powershell
.\build_desktop.bat
```

或：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build_desktop.ps1
```

输出目录：

```text
dist/desktop-windows-amd64/
dist/sdp-perf-v<GUI版本>-agent<Agent版本>-windows-linux.zip
```

交付时只发 `windows-linux.zip` 一个文件：

- Windows 解压后运行 `sdp_perfload.exe`（桌面模式）。
- Linux 解压后在包根目录执行 `sudo bash install-linux.sh`（Web 模式），
  安装源是包内的 `dist/sdp-agent-v<版本>-amd64/`（含 `web/` 与 `install-manager.sh`）。

也可以直接复制整个 `dist/desktop-windows-amd64` 目录，内容与 zip 相同；
不要只复制 `sdp_perfload.exe`。

## 验证

后端核心测试：

```powershell
go test ./cmd/quic-loader ./cmd/quic-remote-agent ./cmd/quic-agent-manager ./cmd/business-loader ./cmd/seed-loader -count=1
```

前端构建：

```powershell
cd gui-modern
npm run build
```

portable 包验证：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-desktop-portable.ps1
```

发布检查：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-release.ps1
```

## 默认 CSV

默认样例用户数据位于：

```text
samples/users_base_info.csv
```

GUI 默认读取 `samples/users_base_info.csv`。打包脚本会把该文件复制到 portable 包的 `samples/` 目录。

## Agent 在线更新

- Agent 管理中的更新操作通过现有连接下发自更新任务，由远端 Agent 从 Manager 拉取发布文件；不要求开放远端监听端口，但远端必须能访问 Manager 发布地址。
- 在线安装/更新先读取 `SHA256SUMS`，逐个校验安装目录中的组件。内容一致的文件在远端本地复用；变化、损坏或缺失的组件才下载。首次安装没有可复用文件时下载完整所需组件。
- 这是文件级增量传输，不是 Go 可执行文件内部的函数热更新。例如仅修改 Agent 内的监控代码，仍需传输新的 `quic-remote-agent` 整个文件，但无需重传未变化的其他执行器。
- 元数据和安装脚本每次重新获取；所有所需文件暂存并校验成功后才运行安装器。日志显示下载的组件文件数、字节数及本地复用数。
- 自更新保留现有安装目录、配置路径、用户态模式和监听地址（例如 `:18082`），安装阶段仍会重启 Agent，更新前应停止压测与监控任务。
- 此能力需要配套的新 Manager 与 Linux 发布包（含更新后的 `install.sh`）；SSH「自动上传/更新运行文件」和手动离线包安装不属于这条增量下载链路。

## 监控回传端口

- `60442` 只是 Agent 安装时的默认监听端口，不是所有节点的固定端口。Categraf 同机回传使用该 Agent 实际上报的监听端口；例如安装时使用 `--listen :18082`，回传到 `127.0.0.1:18082`。其他节点仍按各自配置运行。
- 旧 Agent 未上报端口时，可从完整 HTTP(S) 地址读取端口；反向 Agent 既未上报端口也无完整监听地址时，配置验证会明确报错，不会猜测 `60442`。SSH 托管使用远端监听地址的端口，而不是 Manager 电脑上的隧道转发端口。
- 跨机回传使用所选接收 Agent 的可达地址和端口，仍要求采集端能访问该地址；改端口并不能让互相隔离的环境连通。

## SSH 托管 Agent

当客户压测机只开放 SSH 端口时，可以在 GUI 的压测环境中开启 SSH 托管 Agent：

- GUI 通过 SSH 建立本地端口转发，把远端 `127.0.0.1:60442` 映射为本机端口。
- 非 root 用户默认远端目录为 `$HOME/quic-remote`。
- Agent 进程可由普通用户启动。
- 客户端专项涉及 WireGuard namespace、路由、`wg` 操作，仍需要 root 或 CAP_NET_ADMIN。

## 重要文档

- [场景模型与重构总体计划](docs/SDP压测场景模型与重构计划.md)
- [Agent 平台化架构与开发计划](docs/Agent平台化架构与开发计划.md)
- [Agent 手册（Linux 远程 Agent）](docs/REMOTE_MODE.md)
- [客户端生命周期专项需求与开发计划](docs/客户端生命周期专项需求与开发计划.md)
- [流程树编排改造计划](docs/流程树编排改造计划.md)
- [资源监控集成技术设计](docs/资源监控集成技术设计.md)
- [资源监控与历史结果专项化交接计划](docs/资源监控与历史结果专项化交接计划.md)
- [SDP 规格验收技术设计与开发计划](docs/SDP规格验收技术设计与开发计划.md)
- [项目建设历史与需求设计素材](docs/SDP压测工具建设历史与需求设计素材.md)

## License 授权

平台采用**离线时间授权**：只校验签名与有效期，不绑定机器、不限功能。Manager 与 Agent 在**启动时**校验，以下任一情况直接拒绝启动：

- 许可证文件缺失，或内容无法解析
- ed25519 签名校验失败（文件被改动）
- 当前时间不在 `not_before` ~ `not_after` 区间内（到期日当天仍可用）
- 系统时间比上次记录的时间回拨超过 24 小时

### 许可证文件位置

与 `agent.yaml` 同目录，Manager 与 Agent 共用一份：

| 平台 | 路径 |
|---|---|
| Windows | `%ProgramData%\sdp-perf-agent\license.dat` |
| Linux | `/etc/sdp-perf-agent/license.dat` |

Agent 可用 `-license` 指定其它路径，Manager 侧用 `-license` 覆盖默认位置。

### 签发

私钥 `license-private.key` 位于仓库根目录并已加入 `.gitignore`，**不得提交**；公钥 `license-public-key.txt` 入库，`scripts/build_desktop.ps1` 会据此生成 `internal/license/publickey_generated.go` 编译进二进制，`scripts/verify-release.ps1` 会校验两者一致。

```powershell
# 首次或密钥轮换：生成密钥对（私钥不入库）
go run ./cmd/licensectl keygen -private license-private.key -public license-public-key.txt

# 签发：-days 365 表示含首尾共 365 天；也可用 -until 2027-09-28 指定到期日
go run ./cmd/licensectl issue -private license-private.key -customer "客户名" -days 365 -out license.dat

# 校验与查看
go run ./cmd/licensectl verify -in license.dat -public license-public-key.txt
go run ./cmd/licensectl inspect -in license.dat
```

### 导入

GUI 右上角问号 → **License授权**：页面展示激活日期、生效日期、到期日期、剩余天数与授权记录，可导入 `license.dat` 并重启本地服务。许可证缺失或过期时，GUI 在启动阶段弹出授权提示，且不会启动 Manager/Agent。

### 授权管理工具（GUI）

签发与授权记录管理有独立目录 [`cmd/license-tool/`](cmd/license-tool/)，是一个带浏览器界面的单文件工具（Go 后端 + 内嵌前端，无 Node 依赖），与 `cmd/licensectl` 共用同一套 `internal/license` 签发/验签逻辑：

```powershell
go build -o dist\license-tool.exe ./cmd/license-tool
.\dist\license-tool.exe            # 默认监听 127.0.0.1:8790 并自动打开浏览器
```

四个页面：**签发授权**（填客户名/生效日/有效期即生成 `license.dat`，签完自动与程序内嵌公钥自校验并可直接下载）、**授权台账**（本地 `data/license-ledger.json` 持久化记录授权 ID、客户、有效期、剩余天数、状态、密钥指纹与备注，支持搜索、导出 CSV、撤销、移除、重新下载）、**校验报告**（粘贴授权内容给出签名与有效期报告）、**密钥状态**（私钥路径、公钥、是否与内嵌公钥一致、生成密钥对）。详见 [cmd/license-tool/README.md](cmd/license-tool/README.md)。

## 版本管理

当前 `v2.0.0-rc1` 是发布候选版本。验收通过后建议：

1. 从 `release/v2.0.0-rc` 创建 PR 合并到 `master`。
2. 在合并后的 `master` 上打正式标签 `v2.0.0`。
3. 后续修复使用 `v2.0.1`、`v2.0.2`；新增压测模型或执行引擎能力使用 `v2.1.0`。

不要提交以下内容：

- `dist/`
- `result/`
- `results/`
- `remote-jobs/`
- `manager-data/`
- `gui-modern/dist/`
- `gui-modern/src-tauri/target/`
- `gui-modern/public/build-info.json`
- 根目录临时 `*.exe`、日志、缓存和 `.tmp-*`
