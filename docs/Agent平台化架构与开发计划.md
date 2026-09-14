# Agent 平台化架构与开发计划

更新时间：2026-08-05

## 1. 文档定位

本文档统一以下新增需求，并作为下一阶段 Agent、Manager、GUI 和命令行工具改造的开发基线：

- Agent 所在网络不能被 Manager 直接访问，但 Agent 可以主动出访；
- 只开放 SSH 22 端口时的安装、升级和故障恢复；
- 手动复制离线包安装，以及后续重新指定 Manager 地址；
- Agent 部署在被测服务节点后，复用内部 Prometheus 或托管 Categraf 采集资源；
- Agent 作为 iperf3 客户端或服务端参与网络专项；
- GUI 按 Agent 能力、用途策略和标签筛选不同专项的可用节点；
- Manager 通过公网域名、反向代理或专用部署服务管理跨网络 Agent。
- 无 GUI 环境通过精简命令执行本机、单 Agent 或 Agent 集群测试，并生成与 GUI 一致的结果和报告。

本计划扩展的是统一 Agent 基础设施，不改变在线用户、活跃用户和 Flow 的业务语义。现有专项继续使用自己的执行器，通过统一任务调度层选择 Agent 通信方式。

## 2. 方案审查结论

整体方向可行，现有代码也已经具备可复用基础，不需要重写全部 Agent。但实施时必须固定以下边界。

### 2.1 能力、用途和标签必须分离

- `capabilities`：Agent 自动探测到的真实能力，例如 iperf3、WireGuard、Categraf、namespace。
- `allowed_roles`：管理员允许该节点承担的用途，例如压测执行端、资源采集端、网络服务端。
- `labels`：用户维护的环境、区域、业务和资产标签，只用于管理和筛选。
- `assignments`：一次任务运行时实际分配给 Agent 的角色。

不能只靠手工标签判断节点能否执行任务，也不能因为 Agent 安装了某个二进制就自动授权它在生产节点发压。

### 2.2 连接方式与节点用途必须分离

连接方式回答“Manager 如何控制 Agent”：

- `direct`：Manager 主动访问 Agent HTTP API；
- `ssh_tunnel`：Manager 通过 SSH 本地端口转发访问 Agent；
- `reverse`：Agent 主动建立到 Manager 的长连接。

节点用途回答“Agent 可以执行什么”：

- `load_generator`：压测执行端；
- `monitor_collector`：资源采集端；
- `network_client`：网络测试客户端；
- `network_server`：网络测试服务端。

两组字段不能合并成一个 `agent_type`。

### 2.3 控制通道不能代替测试数据通道

反向连接可以承载任务指令、状态、日志、资源指标和结果文件，但不能自动打通 iperf3 的测试流量。

网络专项仍需验证：客户端到服务端测试端口的路由、防火墙、监听地址、目标网卡和实际经过链路。只开放 22 端口时，除非两个测试节点在同一可达网络，否则不能把 SSH 转发后的吞吐当作真实链路吞吐。

### 2.4 被测节点上的采集开销必须成为证据

采集 Agent 和 Categraf 会消耗被测节点资源。工具必须记录采集进程自身 CPU、内存、队列和磁盘占用，并在结果中保存采样间隔、缺口、时钟偏差和采集来源。资源证据缺失时不能输出“服务端资源正常”。

### 2.5 首期不建设通用插件平台

首期使用清晰的内部执行器接口收敛现有能力，不引入第三方动态插件、脚本市场或任意远程命令。先把当前控制层、业务层、客户端、监控和 iperf3 能力稳定接入统一运行时。

## 3. 当前实现基线

| 能力 | 当前状态 | 可复用部分 | 主要缺口 |
| --- | --- | --- | --- |
| Agent 注册 | 已支持稳定 ID、direct 注册和 reverse enrollment | 注册重试、版本/角色/标签上报 | WSS 尚未替换当前 HTTPS 长轮询 |
| Manager 调度 | 已统一 direct/reverse Dispatcher，专项接口无需感知连接方式 | 现有专项接口和鉴权头 | SSH 日常控制仍保留兼容路径 |
| SSH 托管 | 支持 SSH 测试、上传 bundle、启动 Agent、端口转发和自动恢复 | 安装包上传、远端命令、健康检查 | 自动恢复依赖持久化 SSH 凭据；不适合大量 Agent 长期控制 |
| Agent 更新 | Manager 调用 Agent 自更新接口 | 语义版本检查；bundle revision 仅用于诊断 | 反向网络下 Manager 无法直接调用 Agent |
| Prometheus 采集 | Agent 可访问 Prometheus API并归一化指标 | 运行级状态、指标白名单、结果落盘 | GUI 模型仍偏“协调 Agent”，缺少采集角色和反向回传 |
| Categraf | 已支持 Agent 本机托管和 SSH 临时部署两条路径 | 指标归一化、运行令牌、官方包校验 | 仍需在真实节点验证长期队列和采集开销 |
| iperf3 | 已支持 client/server 能力、服务端端口租约和冲突保护 | 二进制探测、启动/停止和结果接口 | 跨网络数据面预检仍需现场验证 |
| 无 GUI 调度 | 已提供 `sdp-perf` TestSpec、单/多 Agent、停止、报告和退出码 | 现有执行器、场景文件和结果落盘能力 | 结果聚合仍需继续接入更丰富的业务摘要 |
| GUI Agent 管理 | 已展示能力、用途策略、标签并筛选压测/采集 Agent | Agent 列表和诊断入口 | 角色策略的批量管理和不可选原因还可继续细化 |

当前发布基线为 Agent `0.6.4`。后续任何 Agent 协议、配置、能力字段或统计口径变化都必须提升 Agent 版本，并同步最低兼容版本和发布清单。

### 3.1 本轮已交付的基础能力

- `agent.yaml` 稳定身份、Manager 主备地址、direct/reverse 传输模式和角色标签配置。
- Manager `AgentDispatcher` 统一 direct、SSH 兼容和 reverse 长轮询；反向命令带过期时间、幂等 ID、结果上限和会话代次。
- enrollment token 首次接入后换发独立 Agent token，并动态更新本地鉴权。
- Agent/Manager Categraf 本机托管、SSH 临时部署、独立目录和停止清理接口。
- iperf3 服务端端口自动分配、租约 TTL、冲突保护和停止释放。
- `agentctl` 运维入口及 `sdp-perf -h`、TestSpec、单/多 Agent 调度和报告入口。
- Linux 离线安装包、Manager 在线安装脚本和 SHA256SUMS 校验。

## 4. 目标架构

```text
GUI / sdp-perf CLI
  |
  | HTTPS
  v
Manager / Agent Gateway
  |-- 任务、Agent 清单、身份、版本、历史和结果
  |-- direct 调度适配器
  |-- ssh_tunnel 调度适配器
  `-- reverse 会话调度适配器
        ^
        | HTTPS/WSS 主动连接
        |
Agent Core
  |-- 身份、配置、心跳、更新、离线队列
  |-- 本地任务调度、进程托管、资源配额
  |-- 控制层/业务层/客户端执行器
  |-- Prometheus 采集适配器
  |-- Categraf 托管适配器
  `-- iperf3 client/server 执行器
```

GUI、CLI 和 Agent 都只依赖 Manager 的稳定服务地址。短期 Manager 可以随桌面端启动；长期允许把 Manager 独立部署在中心机房、DMZ 或云环境，GUI 和 CLI 作为管理客户端连接它。

## 5. Agent 领域模型

### 5.1 稳定身份

Agent 首次安装生成稳定 `agent_id`，不能继续使用 `IP:端口` 作为主身份。IP、端口、主机名和连接方式都是可变化属性。

```json
{
  "agent_id": "agt-7f8213...",
  "display_name": "sdp-node-01",
  "transport": "reverse",
  "capabilities": [],
  "allowed_roles": [],
  "labels": {},
  "manager_endpoint": "https://sdp-manager.example.com"
}
```

### 5.2 能力模型

首期固定能力枚举，不开放任意字符串执行器：

- `control_load`
- `business_load`
- `client_runtime`
- `wireguard_namespace`
- `resource_prometheus`
- `resource_categraf_managed`
- `iperf3_client`
- `iperf3_server`
- `reverse_channel`
- `self_update`

能力由 Agent health/preflight 自动上报，并携带可用状态、版本、路径和失败原因。

### 5.3 用途策略

管理员在 GUI 中授权：

- 压测执行端；
- 资源采集端；
- 网络客户端；
- 网络服务端。

允许多选，但部署在被测生产节点上的 Agent 默认使用 `monitor_collector`，不默认授权 `load_generator`。

### 5.4 标签

自定义标签使用键值形式，例如：

```yaml
environment: production
zone: shanghai-a
service: sdp-gateway
owner: security-test
```

标签用于搜索、批量选择和计划分组，不直接授予执行权限。

### 5.5 运行期租约与冲突

每个任务启动前由 Agent 创建运行租约。首期冲突规则：

- 同一 Agent 默认不同时执行高压力负载和资源采集；管理员显式启用混合用途时仍要显示风险。
- iperf3 服务端按任务租用端口并设置 TTL，任务结束或 Manager 失联后自动清理。
- 自更新与运行中任务互斥。
- Categraf 托管实例使用独立目录、配置、PID 和任务标识，不影响客户生产监控进程。

## 6. Manager 公共入口与跨网络连接

### 6.1 显式公共地址

Manager 增加明确配置：

```yaml
manager:
  listen_address: 0.0.0.0:18081
  public_url: https://sdp-manager.example.com
```

安装命令、升级地址、Agent 回连地址和 Categraf 回传目标都从 `public_url` 生成，不再根据 HTTP `Host` 或本机网卡猜测。

### 6.2 反向连接

推荐 Agent 使用 HTTPS/WSS 443 主动连接：

```text
wss://sdp-manager.example.com/api/agent/session
```

会话至少支持：

- 身份认证和能力注册；
- 心跳与连接代次；
- 命令下发、ACK、幂等任务 ID；
- 状态、日志增量和结果事件；
- 有界文件/指标批次上传；
- 断线重连、游标续传和过期命令拒绝。

Manager 内部增加统一 `AgentDispatcher`，上层专项不感知 `direct`、`ssh_tunnel` 或 `reverse`。

### 6.3 代理和部署形态

- 当前桌面模式：公网反向代理或 FRP 映射到桌面端内置 Manager，适合试用和小规模环境。
- 企业内网：域名/VIP、专线或 VPN 指向中心 Manager。
- 长期形态：独立 Manager/Agent Gateway，GUI 可关闭或更换电脑，Agent 不失联。

公网代理只暴露 Agent Gateway、安装/升级和必要 Manager API，不直接暴露无认证的桌面 GUI。

## 7. 安装、配置和地址迁移

### 7.1 配置文件

Linux 默认配置路径建议为：

```text
/etc/sdp-perf-agent/agent.yaml
```

systemd 只引用配置文件，不把 Manager URL、Token 和全部参数硬编码到 `ExecStart`。

### 7.2 安装方式

1. GUI SSH 安装：预检、SFTP/SCP 上传、写配置、安装 systemd、启动并等待主动回连。
2. 手动离线包：复制完整 bundle，运行 `install.sh --manager-url ... --mode reverse`。
3. 在线安装命令：从 Manager 下载固定版本和 manifest，校验后安装。

SSH 是安装和恢复通道，不是 reverse Agent 的日常控制依赖。SSH 密码和私钥默认不持久化；确需托管时使用凭据引用或操作系统安全存储。

### 7.3 agentctl

提供最小运维命令：

```text
agentctl status
agentctl diagnose
agentctl manager test <url>
agentctl manager set <url>
agentctl roles show
agentctl config validate
```

### 7.4 Manager 地址迁移

迁移优先级：

1. 使用稳定域名，只修改 DNS/VIP；
2. 旧 Manager 在线时，发送带版本的迁移命令，Agent 先连接新 Manager，成功后提交；
3. 旧 Manager 不可用时，通过 SSH 原子修改配置并重启；
4. 完全手动执行 `agentctl manager set`。

Agent 配置支持主地址和有限备用地址，但首期不实现多 Manager 同时接管同一任务。

## 8. 资源采集架构

### 8.1 复用内部 Prometheus

采集 Agent 部署在被测节点或可访问内部监控系统的网络中：

```text
内部 Prometheus -> 采集 Agent -> reverse 通道 -> Manager -> GUI
```

一台采集 Agent 可以只采本机，也可以作为监控网关覆盖多个明确配置的 `node_id`。Prometheus 凭据由采集 Agent 或受控凭据引用持有，不写入历史和报告。

### 8.2 Agent 托管 Categraf

目标链路调整为：

```text
Categraf -> 127.0.0.1 Agent Remote Write -> 本地归一化/缓存 -> reverse 通道 -> Manager
```

Agent 负责：

- 选择内置或已安装的 Categraf 二进制；
- 生成独立配置、启动、首样本校验、停止和清理；
- 上报版本、PID、最近样本、拒绝样本和队列积压；
- 网络中断时有限落盘缓存，恢复后按游标续传；
- 不修改或重启客户原有 Categraf 实例。

### 8.3 数据可信度

结果至少保存：采集 Agent、被测 `node_id`、数据源、采样周期、实际窗口、覆盖率、缺口、时钟偏差、采集进程开销和指标定义版本。

采集 Agent 是数据传输者，不等于被测节点。结果归属必须使用 `observed_node_id`，避免一台监控网关覆盖多节点时产生错误归属。

## 9. iperf3 网络角色

网络专项显式选择：

- `client_agent_id`
- `server_agent_id`
- 服务端监听地址和端口范围
- TCP/UDP、方向、时长、并发流和目标带宽
- 预期测试网卡或目标地址

服务端 Agent 生命周期：分配端口租约 -> 启动 iperf3 server -> 健康确认 -> 客户端连通性预检 -> 执行 -> 双端采样 -> 停止与清理。

结果同时保存客户端与服务端 Agent 资源、iperf3 版本、实际目标地址和数据面可达性。控制通道可用但数据面不可达时，必须在启动前失败并明确标注网络边界。

## 10. 无 GUI 命令行调度

### 10.1 命令职责

不继续把测试参数堆到 `quic-remote-agent`。建议新增统一控制程序 `sdp-perf`：

- `quic-remote-agent`：后台运行时，负责接收任务和执行；
- `agentctl`：安装、服务状态、诊断和 Manager 地址维护；
- `sdp-perf`：面向测试人员和 CI 的测试调度命令。

`sdp-perf` 必须调用与 GUI 相同的 Manager、WorkloadPlan、RuntimePlan、Dispatcher 和结果接口，不能再直接拼装 `quic-loader`、`business-loader`、`wg-loader` 的大量底层参数。现有 loader 命令保留为内部调试和兼容入口。

### 10.2 参考 JMeter 的使用方式

核心体验参考 JMeter 非 GUI 模式：一个测试计划、一个执行命令、一个结果位置，可选远端执行和报告生成。

本机单 Agent：

```bash
sdp-perf run -t online-1000.yaml -l results/online-1000
```

指定一个远程 Agent：

```bash
sdp-perf run -t active-users.yaml \
  -m https://sdp-manager.example.com \
  -R agt-201 \
  -l results/active-users
```

Agent 集群执行并生成报告：

```bash
sdp-perf run -t mixed-scene.yaml \
  -m https://sdp-manager.example.com \
  -R agt-201,agt-202 \
  -l results/mixed-scene \
  -e -o reports/mixed-scene
```

`-n` 可以作为兼容 JMeter 使用习惯的可选别名，但 `sdp-perf` 本身就是无 GUI 程序，不要求用户必须填写。

### 10.3 首期命令集合

```text
sdp-perf validate -t <plan>
sdp-perf run      -t <plan> [execution options]
sdp-perf status   <run-id>
sdp-perf stop     <run-id>
sdp-perf report   -l <result> -o <report-dir>
sdp-perf agents   list [--selector <label-selector>]
sdp-perf doctor   [-m <manager-url>]
```

首期不加入大量专项子命令，例如 `run-control`、`run-business`、`run-iperf`。专项类型由测试计划决定，避免重新形成多套命令语义。

### 10.4 核心参数

| 参数 | 含义 |
| --- | --- |
| `-t, --test-plan` | 版本化测试计划 YAML/JSON |
| `-m, --manager` | Manager 地址；缺省使用配置文件或本机 Manager |
| `-R, --agents` | Agent ID 列表、标签选择器或 Agent 清单文件 |
| `-l, --result` | 本次运行结果目录/结果 bundle |
| `-e, --report` | 运行结束后生成报告 |
| `-o, --report-dir` | 报告输出目录 |
| `--set key=value` | 覆盖少量计划字段；`-Jkey=value` 可作为 JMeter 风格别名 |
| `--detach` | 提交后返回 run ID，不等待终态 |
| `--timeout` | CLI 等待 Manager/任务终态的超时，不改变业务请求超时 |

普通用户不再通过命令行逐项填写 host、port、CSV、并发、时长、场景、WireGuard 和监控参数；这些内容统一写入测试计划。CLI 参数只负责选择计划、执行环境、结果和少量自动化覆盖。

### 10.5 统一测试计划

GUI 导出的计划和 CLI 使用同一份版本化 `TestSpec`：

```yaml
apiVersion: sdp-perf/v1
kind: TestRun
metadata:
  name: online-1000
spec:
  environmentRef: sdp-test
  specialty: client
  workload:
    template: online_users
    targetOnlineUsers: 1000
    rampUpSec: 300
    holdSec: 1800
  execution:
    agentSelector:
      matchLabels:
        purpose: load
  monitoring:
    enabled: true
    collectorSelector:
      matchLabels:
        purpose: collect
```

TestSpec 只引用或嵌入现有 Environment、WorkloadPlan、Flow、AgentPolicy、Monitoring 和 AcceptancePolicy，不建立第二套业务字段。

### 10.6 单 Agent 与集群行为

- 未指定 Manager/Agent 时：连接本机 Manager 和本机 Agent；必要时按配置启动本地运行时。
- 指定一个 Agent 时：提交单 Agent 计划并保留完整 Agent 证据。
- 指定多个 Agent 时：由现有 AgentPolicy/RuntimePlan 做确定性分片，CLI 不自行计算另一套并发比例。
- `-R` 显式参数优先于计划中的 selector，但运行产物必须保存最终解析后的 Agent 清单。
- 集群中部分 Agent 不可用时，严格执行计划中的 `fail_fast/continue_partial`，不能由 CLI 静默忽略。

### 10.7 终端输出与退出码

默认输出保持简洁，类似 JMeter summary：运行 ID、阶段、目标/实际用户、吞吐、成功率、错误、Agent 状态和剩余时间。详细日志通过 `--verbose` 或结果目录查看。

建议退出码：

| 退出码 | 含义 |
| --- | --- |
| `0` | 执行有效且满足目标，或未配置验收结论但执行成功 |
| `2` | 执行有效但不满足目标 |
| `3` | 无法判断，Agent/监控/数据证据无效或不完整 |
| `4` | 计划、参数或版本不合法 |
| `5` | Manager、Agent、网络或外部依赖故障 |
| `130` | 用户中断 |

按 `Ctrl+C` 第一次发送受控 stop 并等待清理，第二次才强制退出。Token 使用环境变量、配置引用或系统凭据，不允许直接出现在命令历史中。

## 11. GUI 设计与专项筛选

### 11.1 Agent 管理页

Agent 行展示：

- 在线状态和连接方式；
- Agent 版本和安装包修订；
- 管理地址和最后心跳；
- 系统能力标签；
- 管理员授权用途；
- 自定义标签；
- 当前任务、资源余量和不可用原因。

主要操作：SSH 安装、生成部署包、诊断、修改用途、编辑标签、重新指定 Manager、升级、停用和删除。

### 11.2 专项选择规则

统一候选规则：

```text
在线
+ 版本兼容
+ 具备专项能力
+ 已授权对应用途
+ 当前任务不冲突
+ 资源有效性允许
= 可选择
```

- 压测专项不展示或禁用 `monitor_collector` only Agent；
- 资源监控只选择具备采集能力的 Agent；
- iperf3 服务端只选择 `iperf3_server + network_server`；
- 不可选节点保留可见时，必须显示具体原因，不只显示灰色。

## 12. 安全与可靠性

- 首次安装使用短期一次性 enrollment token；注册成功后签发每 Agent 独立凭据。
- 生产环境使用 TLS，具备条件时启用 mTLS；不允许长期裸 HTTP 跨互联网控制。
- Token 不放在进程命令行、普通日志、GUI 本地存储或报告中。
- Agent 命令带任务 ID、过期时间、配置版本和幂等键。
- 本地离线队列设置时间、条数和磁盘上限；超限时丢弃必须计数并影响数据完整性。
- Agent 更新使用签名或摘要校验、原子替换和失败回滚。
- SSH host key 需要校验，不能在正式方案中继续无条件忽略。

## 13. 对现有专项的影响

| 专项 | 业务逻辑影响 | 必要调整 |
| --- | --- | --- |
| 控制层 | 场景和统计语义不变 | 调度调用改走统一 Dispatcher；按用途筛选 Agent |
| 客户端在线/活跃 | WorkloadPlan、ClientRuntime 不变 | Agent 选择增加能力/用途约束；结果保留连接方式 |
| 独立业务访问 | 执行器不变 | 接入统一任务通道和版本能力检查 |
| CLI/CI | 新增统一入口，不改变各专项业务语义 | 与 GUI 共用 TestSpec、RuntimePlan、Dispatcher、结果和评估协议 |
| 资源监控 | 数据模型继续复用 | 协调 Agent 模型升级为采集 Agent；Categraf 改为本地托管和反向上传 |
| iperf3 网络链路 | 指标语义不变 | 增加 client/server 角色、端口租约和数据面预检 |
| 历史/报告 | 保留旧结果解析 | 新结果增加 Agent 身份、角色、连接方式和数据质量字段 |

改造必须保留 direct 和 ssh_tunnel 兼容路径，不能要求已有 `192.168.91.201/202` 环境立即切换为 reverse 才能继续测试。

## 14. 分阶段开发计划

### A0：合同冻结与保护网

目标：在修改通信主链路前冻结现有行为。

工作项：

- 固定当前 Agent `0.5.47` 的 health、注册、任务、监控和 iperf3 API fixture；
- 增加 direct、SSH tunnel、Prometheus、Categraf 和 iperf3 的兼容测试；
- 定义 AgentIdentity、Capability、AllowedRole、Label、Transport 和 Assignment 的 Go/TypeScript 合同；
- 建立旧 `IP:端口` ID 到稳定 Agent ID 的迁移规则。

验收：不改变现有任务行为；旧 Agent 列表和历史数据仍可读取；新合同 fixture 在 Go 和 TypeScript 两端一致。

### A1：稳定身份、配置文件与公共 Manager 地址

目标：移除地址猜测和 systemd 硬编码，为安装和反向连接打基础。

工作项：

- Agent 生成并持久化稳定 `agent_id`；
- 增加 `agent.yaml` 解析、校验和敏感字段权限；
- Manager 增加 `public_url`；
- 安装脚本、bundle info 和自更新统一使用显式公共地址；
- 增加 `agentctl status/diagnose/manager test/set`。

验收：多网卡、NAT 和反向代理环境不会生成内网错误地址；修改 Manager 地址不需要重新安装 Agent。

### A2：SSH 安装、离线包和重新配置

目标：覆盖只开放 22、只能手动复制和无法在线下载三类环境。

工作项：

- GUI SSH 预检与 SFTP/SCP 安装；
- 生成可独立复制的 Linux bundle、install/uninstall/agentctl；
- 支持在线、离线和 reconfigure 模式；
- SSH 凭据默认仅本次使用；
- 安装结束等待 Agent 注册/回连并校验版本和修订。

验收：全新 Linux amd64 主机可分别通过 SSH 上传和手动复制完成安装；Manager 地址修改、重启和卸载均可重复执行。

### A3：Agent 主动回连与统一 Dispatcher

目标：让无入站端口的 Agent 完整执行任务，而不只是注册在线。

工作项：

- 实现 WSS 长连接、认证、心跳、命令 ACK、结果事件和断线重连；
- 实现 Manager 会话注册表和 per-Agent 有界发送队列；
- 增加 `direct/ssh_tunnel/reverse` Dispatcher；
- 将 health、任务启动/状态/停止、自更新优先接入 Dispatcher；
- 保留现有 HTTP API 作为 direct/SSH 兼容入口。

验收：Agent 只允许出站 443、无可访问 18080 时，控制层 smoke 可完成启动、实时状态、停止、结果和自更新；Manager 重启后 Agent 自动恢复。

### A4：能力、用途、标签与 GUI 筛选

目标：形成统一 Agent 资源池，避免错误节点进入专项。

工作项：

- Agent 自动上报结构化能力和失败原因；
- Manager 持久化 allowed roles、labels 和禁用状态；
- GUI Agent 管理页增加连接方式、用途和标签编辑；
- 抽取统一 `eligibleAgentsForSpecialty` 选择规则；
- 所有专项显示不可选原因和版本门槛。

验收：采集专用 Agent 不能被提交到压测任务；缺少 iperf3、WireGuard 或版本不兼容的 Agent 会被准确拦截。

### A5：统一无 GUI CLI

目标：使用一条稳定命令调度本机、单 Agent 和 Agent 集群，并与 GUI 保持同一执行和结果语义。

工作项：

- 新增 `cmd/sdp-perf`，实现 validate/run/status/stop/report/agents/doctor；
- 定义版本化 TestSpec YAML/JSON，并复用现有 WorkloadPlan、Flow 和 Monitoring 合同；
- CLI 调用 Manager Dispatcher，不直接调用专项 loader；
- 支持本机默认、Agent ID、标签选择器和多 Agent 清单；
- 支持等待/后台提交、受控中断、简洁 summary、报告生成和稳定退出码；
- GUI 增加“导出 CLI 测试计划”和“复制等价命令”，但命令中不包含 Token。

验收：同一 TestSpec 在 GUI 和 CLI 生成相同 RuntimePlan、Agent 分片、结果摘要和 assessment；本机、单 Agent、双 Agent 三种命令均可重复执行；CI 能根据退出码区分通过、不满足和无法判断。

### A6：采集 Agent 与 Categraf 深度集成

目标：在生产监控接口不出网时，由被测网内 Agent 完成采集和回传。

工作项：

- Prometheus 模式绑定采集 Agent 与 observed node；
- 监控数据通过 reverse Dispatcher 分批上传；
- Agent 本地托管 Categraf，Remote Write 只绑定 loopback；
- 增加 Categraf supervisor、首样本、缓存、续传、状态和清理；
- GUI 将监控协调 Agent 改为采集端/监控网关表达；
- 保存采集开销、时钟偏差和数据质量。

验收：Prometheus 仅内网可达或 Categraf 只能写 localhost 时，GUI 仍能获得完整资源曲线；断网恢复后不重复样本，缺失范围准确标记。

### A7：iperf3 网络角色硬化

目标：让 Agent 可靠承担网络客户端和服务端角色。

工作项：

- 增加网络角色授权和 client/server 选择过滤；
- 实现服务端端口租约、TTL、冲突检测和遗留进程清理；
- 增加数据面连通性、目标网卡和防火墙诊断；
- 关联双端 Agent 资源和 iperf3 版本；
- 明确 SSH 隧道测试与真实网络链路测试的结果标签。

验收：TCP/UDP、单向/反向、多流测试均能自动准备和清理服务端；控制通道正常但数据面不通时在发压前失败。

### A8：批量管理、安全和 Manager 独立部署

目标：支持多地点、多 Agent 和 GUI 地址变化。

工作项：

- Agent 分组、批量标签、灰度升级和批量 Manager 迁移；
- 一次性注册令牌、每 Agent 凭据、吊销和审计；
- TLS/mTLS、代理部署样例和 WebSocket 运行手册；
- Manager 独立运行模式和 GUI 登录/连接配置；
- 双阶段 Manager 地址迁移和失败回滚。

验收：至少 20 个模拟 Agent 可分批迁移和升级；关闭 GUI 不影响独立 Manager 下的 Agent 在线和运行任务。

### A9：性能、长稳和真实拓扑验收

目标：证明 Agent 平台自身不会成为压测或采集瓶颈。

工作项：

- 100/500/1000 Agent 会话模拟和命令吞吐基准；
- 8 小时 Manager/Agent 断线重连与离线队列长稳；
- 采集 Agent + Categraf 默认 10 秒周期资源基准；
- direct、SSH、reverse 三种连接模式专项回归；
- 跨内网公网代理、只开放 22、只允许出站 443、内部 Prometheus、Categraf、本地 iperf3 服务端真实拓扑矩阵。

初始资源门槛：空闲 Agent + Categraf 在 10 秒采样下，宿主机平均 CPU 不高于 2%，合计 RSS 不高于 150 MiB；若真实环境无法达到，必须用基准数据调整门槛并记录原因，不能静默放宽。

验收：形成可复现的拓扑验收记录、资源基准和故障注入报告；任何数据不完整、Agent 过载或测试数据面不通都能输出“无法判断”或明确失败原因。

## 15. 依赖顺序

```text
A0 -> A1 -> A2
          `-> A3 -> A4 -> A5
                    |-> A6
                    `-> A7
A3 -> A8 -> A9
A5 -------> A9
A6 -------> A9
A7 -------> A9
```

A1/A2 可以先交付安装和地址修改能力；A3 是跨网络执行的关键主链路；A5-A7 必须建立在统一 Dispatcher 和能力用途模型之上。

## 16. 验收矩阵

| 场景 | 必须验证的结果 |
| --- | --- |
| Manager 可直连 Agent | 现有专项和更新功能无回归 |
| 仅开放 SSH 22 | GUI 可上传安装；SSH tunnel 兼容可用；安装后可切 reverse |
| 手动复制离线包 | 不依赖目标机访问 Manager 下载接口即可安装 |
| 仅允许 Agent 出站 443 | Agent 在线、任务、日志、停止、结果、更新完整闭环 |
| GUI/Manager 位于不同内网 | 公共域名和代理可建立稳定 WSS，会话地址不使用 GUI 内网 IP |
| Manager 地址变化 | 域名、在线迁移、SSH 修改和 agentctl 四条路径可恢复 |
| 内部 Prometheus 不出网 | 采集 Agent 内网查询并回传，GUI 不访问 Prometheus |
| Agent 托管 Categraf | localhost Remote Write、缓存、首样本、停止和清理闭环 |
| 采集专用 Agent | 不出现在压测 Agent 候选中，结果归属到 observed node |
| iperf3 服务端 Agent | 自动租约端口、数据面预检、双端结果和进程清理 |
| 无 GUI 本机执行 | 一条 `sdp-perf run -t ...` 完成执行、停止、结果和报告 |
| 无 GUI Agent 集群 | 同一 TestSpec 可按 Agent ID/标签执行，分片和 GUI 一致 |
| CI 自动化 | 退出码可区分满足目标、不满足目标、无法判断和基础设施失败 |
| Agent/Manager 断线 | 自动重连、幂等命令、数据缺口和队列超限可见 |
| 版本升级 | Agent 版本提升、修订一致、旧版兼容或明确阻断 |

## 17. 完成定义

每个阶段只有同时满足以下条件才可标记完成：

1. Go/TypeScript 合同和版本已同步；
2. 聚焦单元测试和跨进程集成测试通过；
3. direct/SSH 兼容路径未被隐式破坏；
4. GUI 能解释不可用、部分可用和权限不足；
5. Token、SSH 凭据和监控凭据不进入日志、历史或报告；
6. Agent 资源、队列、断线和数据质量有界且可观测；
7. 发布版本、bundle revision 和最低兼容版本同步更新；
8. 对应安装、运维、代理和故障恢复文档已经更新。

## 18. 建议开工顺序

下一开发阶段从 A0 开始，不直接先写 WebSocket。先冻结当前 API 和 Agent `0.5.47` 行为，再完成稳定 Agent ID、配置文件和 Manager `public_url`。这三项是 SSH 安装、手动部署、地址迁移、主动回连和采集 Agent 的共同前置条件。
