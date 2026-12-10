# SDP 压测专项、验收口径与诊断规则（源自本仓库设计与代码）

## 1. 五个压测专项与测什么

| 专项 | 测什么 | 关键指标 |
|---|---|---|
| 控制器（控制层） | authInfo→mfa→login→accessPolicy 四步 QUIC/HTTPS | 成功率、TPS、P95；accessPolicy 独立限流 `accessPolicyRPS`（最重接口） |
| 客户端 | namespace/隧道创建容量 + 在线维持 | 计划数/创建成功/隧道在线/登录在线/失败原因/Agent 资源/网关握手；refresh 调度延迟 |
| 业务访问 | HTTP 请求质量 **或** 连接容量（hold_open），两口径互斥 | 请求模式：RPS/P95/错误率；连接模式：并发峰值/新建速率 |
| 网络链路 | iperf3 隧道吞吐 | 只用**接收侧最终汇总** Mbps/丢包/Jitter/重传；WireGuard TX/RX 仅交叉证据不可相加 |
| 真实业务场景 | 控制面+客户端生命周期+业务访问组合 | 同一稳定窗口内多指标同时成立；旅程动作集 login/access_policy/refresh/wait_ready/business_access 等 |

iperf3 在有 namespace 时经 `ip netns exec <ns>` 执行（流量真走 WG 隧道、受 RBAC 约束），
根网络栈结果不可用于隧道验收。`quic-loader` 控制层压测前默认跑 authInfo precheck，全失败即整体失败。

## 2. 验收指标硬口径（红线）

- **在线用户** = namespace 健康明细中 `ready` 数；不由计划数/请求数推算。
- **并发连接峰值** = 扫掠 `hold_open_connection_windows` 的交叠区间；不累加非重叠局部峰值；
  全部 Dial 失败 → 峰值 0 且判 `fail`（不是 inconclusive）。
- **新建连接速率** = 稳态成功 Dial 的**一秒桶中位数**；需 ≥5 个稳态桶且秒覆盖率 ≥50%，
  启动尖峰不计入。依据字段 `connection_rate_basis=successful_dials_one_second_bucket`、
  `connection_peak_basis=overlapping_hold_open_windows`，缺失则只能算观测值、不作验收证据。
- **隧道 UDP 吞吐**：offered 按目标线 1.25× 提供（`udpOfferMbps`），判定用接收侧 delivered Mbps，无容差。
- 缺接收侧汇总 → 整体 `inconclusive`（不得只对有数据任务求和）。
- 三态结论 `满足目标/不满足目标/无法判断`；`done` 只表示执行结束 ≠ 容量通过；
  缺证据一律 `inconclusive`，不得回填为通过。
- 综合合规率 = 达标/(达标+未达标)，未测不计失败。
- Agent 必须与被测节点分离；Agent 资源不足（namespace/CPU/内存/FD）不得归因为 SDP 容量不足。
- 瓶颈归因三分域：**Agent 执行端 / WireGuard 网关 / 认证控制层**；单一创建失败不能定性服务端上限。
- 新旧统计口径（流式聚合 vs 旧累计）TPS/P95/失败样本不可横向比较。

## 3. 诊断规则摘要（工具内已实现，AI 分析应与之一致）

- **ready_diag 六阶段归因**：`context / agent / local_client / server_peer / handshake / route_probe`，
  三级可信度 `trusted/review/untrusted`——控制层上下文缺失或 Agent 本地失败 ≥50% → untrusted，
  只有失败集中在握手/peer/路由/业务探测才可作产品瓶颈参考。
- **内核瓶颈阈值**：单核 softirq ≥40%（≥70 critical）；conntrack ≥80%（≥95 表满静默丢包）；
  UDP RcvbufErrors 增长（调 rmem_max）；内存 ≥90% 或 swap>10%+mem≥80%；磁盘 IO ≥85% 且伴随 P95>200ms/错误率>1%。
- **隧道连通三层判定**：L1 配置 → L2 RBAC(AllowedIPs 是否含目标 IP) → L3 端口连通；
  分类 `rbac_unauthorized / network_unreachable / server_not_listening / stream_socket_error / invalid_config`。
- **业务错误码**：`1112B0103`/`1112B0201` = accessPolicy 参数校验失败 → 核对 token、pubkey、
  riskData.devInfo、ipController、userId；业务 URL 禁用占位 `10.0.0.10`。
- **容量探边（autoHunting）护栏**：错误率 1%、P95 1500ms、CPU 85%、内存 88%；
  越界步长减半回退 lastSafeConcurrency，步长 20 仍越界记 `trip_cliff`。
- 三态验收评估的 `inconclusive` 触发条件（规则引擎 internal/assessment）：
  执行未完整结束 / Agent 无效 / 结果数据不完整 / 监控覆盖不足（reporting < expected）。

## 4. 现场基线参考值（历史实测，比较时注明口径）

- 1000 在线：双 Agent 分配 400/600（建议上限 541/756），全部 Ready；
  60s refresh 1847/2521 次失败 0，调度延迟均值 ~138ms、最大 ~299ms。
- 控制链 1000/1000 四步全成功，P95：authInfo 201 / mfa 137 / login 523 / accessPolicy 443 ms。
- 规格 Profile：1000 用户 → 1000 线上/600Mbps/50000 连接/780 每秒；
  5000 用户 → 5000/800Mbps 保证线 +2.2Gbps 压力线/100000/780。
- 基准环境假设：单台 8C16G 被测节点承载 1000 在线用户。
- 大规模观测：创建时全量基线 + 运行期 64 客户端轮转采样并显式报告覆盖率。
- 压测工具自身曾出过资源泄漏（Manager 每 5s 新建 Keep-Alive Transport → goroutine/FD 泄漏，已改短连接）：
  执行端异常先排除工具侧。
