# SDP 专项影响与兼容矩阵

更新时间：2026-08-04

## 1. 现场拓扑记录（截至 2026-08-04）

| 角色 | 地址 | 只读预检结果 |
| --- | --- | --- |
| 被测 SDP 控制面 | `https://192.168.91.243:60001` | HTTPS 首页可达；控制接口存在 |
| 发压 Agent A | `http://192.168.91.201:18080` | 在线，8C，版本 `0.5.45`，namespace worker pool、AgentValidity、WireGuard/iperf3 可用 |
| 发压 Agent B | `http://192.168.91.202:18080` | 在线，8C，版本 `0.5.45`，namespace worker pool、AgentValidity、WireGuard/iperf3 可用 |

两台现场 Agent 已滚动升级到统一发布版本 `0.5.45` 和同一安装包修订 `86e5b5b03eea43758221eb293916040e`。`/health` 包含 `host_metrics`、`capacity`、`agent_validity`、`namespace_business_pool: true`，`POST /api/preflight` 可用。自更新预检允许同版本或更高版本并拒绝降级；Manager/GUI 继续按语义版本判断更新，`bundle_revision` 只用于同版本构建差异诊断。

1000 在线用户最终采用 400/600 分配，启动前两台均为 `valid`，建议上限分别为 541/756。创建结果为 400/400、600/600 全部 Ready；60 秒 Token refresh 分别完成 1847/2521 次，失败均为 0，调度延迟平均 138.2/135.8 ms、最大 299/274 ms。运行期健康检查采用 64 客户端轮转采样，覆盖率为 64%/42.7%，全部已采样客户端 Ready；任务结束时两台 Agent 均恢复 `valid`。

控制面认证链已生成 1000 个有效且独立的 WireGuard 用户上下文，`authInfo/mfa/login/accessPolicy` 各 1000/1000 成功、失败为 0；各步骤 P95 分别为 201/137/523/443 ms。该结果证明控制链与上下文生成可用，不单独代表活跃业务容量。

在线客户端已完成 1、100、500、1000 阶梯。500 阶梯为 200/300，1000 阶梯为 400/600；所有客户端创建、握手、路由、在线 refresh 和清理闭环均成功。最终清理后 namespace 恢复到 2050/1760，Agent goroutine 恢复到 4、FD 恢复到 8、运行任务为 0。

现场同时发现并修复了 Manager 健康探测连接泄漏：旧实现每 5 秒新建允许 Keep-Alive 的 Transport，导致 Agent goroutine/FD 随探测持续增长；`0.5.45` 改为短连接并已连续采样验证不再增长。1000 规模在线观测改为“创建时全量基线 + 运行期轮转采样”，结果中显式报告采样规模和覆盖率，避免全量 namespace 系统命令反复扫描污染 Agent 资源数据。

## 2. 专项影响

| 专项 | 当前影响 | 是否需要改造 | 现场动作 |
| --- | --- | --- | --- |
| 控制层接口/场景 `/api/run/start` | 仍使用原 `load_plan` 和控制面请求语义 | 不需要立即改造 | 使用 SDP `192.168.91.243:60001` 做回归；确认 HTTPS/TLS 配置 |
| Seed/数据准备 `/api/seed/start` | 未接入新客户端运行时 | 不需要立即改造 | 按原专项回归 |
| iperf3 网络链路 | 使用独立 `/api/tunnel/iperf3`，与业务池解耦 | 不需要立即改造 | 可在 Agent 升级前后做对照，记录 Agent 资源影响 |
| WireGuard 客户端创建/观测 | 创建、namespace、握手保持；大规模观测改为轮转采样并报告覆盖率 | 已完成改造和 1000 阶梯复测 | 后续长稳按覆盖率、Refresh 失败和 AgentValidity 联合判断 |
| 独立业务 HTTP `/api/business/start` | 仍使用 `business-loader`；不消费 `ClientRuntime` 和新 Assessment | 暂不强制改造 | 明确标记为 legacy 业务专项，不能与活跃用户容量结论混用 |
| 混合真实业务 `/api/mixed/start` + `workload_plan` | 新入口消费 RuntimePlan、Agent preflight、统一 assessment | 必须升级 Agent | 两台 Agent 升级后再执行在线/活跃/混合矩阵 |
| WireGuard 客户端业务池 | 正式入口切换 namespace QUIC worker pool；统计口径和进程模型变化 | 必须重新基线 | 升级 Agent 后对比旧版业务成功率、P95、missed tasks 和内存 |
| 结果/历史/报告 | 新字段是增量字段；旧结果仍可解析 | 不需要迁移旧结果 | 缺少证据时显示“无法判断”，不回填为通过 |

## 3. 对其他专项的实际风险

### 3.1 不会改变业务语义的专项

控制层、Seed、iperf3、WireGuard 客户端创建/观测使用独立入口。新 WorkloadPlan 只由混合入口提交；这些专项不会因为 GUI 增加 WorkloadPlan 而自动改变并发、时长或请求路径。

### 3.2 需要重新基线的专项

混合真实业务和 WireGuard 客户端业务池的变化是有意的：

- 不再为每个客户端启动一个常驻 `business-loader` 子进程；
- 同一客户端任务不可重入；
- 业务统计改为流式聚合和有界失败样本；
- 结果新增 Agent 有效性、调度丢弃和数据完整性证据。

因此新旧版本的 TPS、平均延迟、P95、失败样本数量不能直接横向比较，必须用相同 CSV、Flow、并发、持续时间和 SDP 配置做一次基线对照。

### 3.3 仍保留的兼容路径

独立 `/api/business/start` 和部分旧 WireGuard 调度代码仍保留，用于历史项目和非 namespace 业务专项兼容。它们不是新活跃用户运行时；如果后续要求所有业务专项都统一到 `ClientRuntime`，应单独立项迁移并增加兼容开关，不能在本轮隐式切换。

## 4. 版本与现场升级前置条件

1. Agent 功能、接口契约或统计口径发生变化时必须提升 `agent_version`，Manager 和 GUI 使用语义版本判断是否需要更新。
2. `bundle_revision` 只用于识别同版本下的构建差异和排障，不把等于或高于期望版本的 Agent 自动判为可更新。
3. `192.168.91.201`、`192.168.91.202` 当前已部署 `0.5.45` 发布包；正式测试前仍需确认 `/health.version`、Manager 期望版本和发布清单版本一致。
4. 升级后确认 `/health` 包含 `host_metrics`、`capacity`、`agent_validity`、`namespace_business_pool: true`。
5. 对两台 Agent 分别按实际分配用户数执行 `POST /api/preflight`，确认状态不是 `invalid`；当前 1000 用户现场验证分配为 400/600。
6. 先执行 10 用户 smoke，再执行 100/500/1000 在线阶梯；业务活跃用户按 100/200/500 子集逐级增加。
7. 每次任务归档 `runtime_plan.json`、`agent_validity.json`、`result_summary.json`、`assessment.json` 和被测 SDP 资源监控。

## 5. 结论

本轮不需要对所有其他专项做同步重构。控制层和在线客户端 1000 阶梯已完成现场回归；混合真实业务和客户端业务池继续使用新运行时与新统计口径，独立 `business-loader` 业务专项保留“legacy”标签。真实活跃用户仍需业务方提供可达、授权且允许压测的应用 URL/Flow；8 小时长稳和故障注入也仍需独立执行，当前 60 秒在线结果不能替代这两项结论。

