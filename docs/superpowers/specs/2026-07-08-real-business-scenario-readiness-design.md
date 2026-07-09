# 真实业务场景压测与隧道 Ready 可信度设计

## 背景

真实业务场景压测的目标是评估产品在完整业务场景下的承载能力，而不是评估某个内部接口或单个中间节点的极限能力。当前场景中包含控制层接口、Agent 客户端创建、WireGuard 隧道握手、业务访问、refreshToken、登出清理等多个阶段。任何阶段黑盒化都会降低最终压测结论可信度。

本设计将“业务旅程”统一改称为“业务场景”，并将 `客户端/隧道未Ready` 从单一错误拆解为可观测、可归因、可解释的状态机。

## 术语

- 业务场景：用户配置的一组真实业务动作，例如“登录后登出”“登录后访问应用并退出”“登录后保持在线”。
- 场景 TPS：单位时间内完成的完整业务场景次数。
- 接口 RPS：场景内部某个接口在该场景调度约束下产生的请求速率。
- 业务 RPS：授权应用访问产生的业务请求速率。
- Ready 客户端：控制层上下文完整、Agent 本地客户端创建成功、WireGuard peer 配置成功、握手成功并具备访问授权应用路由的客户端。
- 场景可信度：本轮测试结果是否可用于说明产品容量，而不是被 Agent、环境或脚本问题污染。

## 压测模型语义

真实业务场景中的并发数表示虚拟用户线程数。

对于交易型场景，例如“登录 -> 登出”，每个虚拟用户在压测时长内循环执行完整场景：

```text
worker-001: 登录 -> 登出 -> 登录 -> 登出 -> ...
worker-002: 登录 -> 登出 -> 登录 -> 登出 -> ...
...
worker-N:   登录 -> 登出 -> 登录 -> 登出 -> ...
```

主要结论指标是场景级指标：

- 场景 TPS
- 场景完成数
- 场景成功数
- 场景失败数
- 场景成功率
- 场景平均耗时
- 场景 P95/P99
- 活跃虚拟用户数

场景内部节点指标只用于归因，不代表该节点自身最大能力。节点的单点能力应通过控制层专项、业务访问专项、客户端专项或网络链路专项验证。

对于在线保持型场景，例如“登录 -> 建隧道 -> refreshToken 循环 -> 持续访问业务”，完成次数不是唯一主指标，应重点展示：

- 当前在线用户数
- Ready 客户端数
- refreshToken 成功率
- peer 保持状态
- 业务持续 RPS
- 在线保持时长

## tunnel_ready 状态机

`tunnel_ready` 不再作为单一黑盒错误展示，而是拆分为以下阶段。

### 1. 控制层上下文就绪

检查字段：

- token
- client private key
- client public key
- server public key
- vip4
- allowedIps
- endpoint
- mtu

失败原因示例：

- `control_context_missing_token`
- `control_context_missing_vip4`
- `control_context_missing_allowed_ips`
- `control_context_missing_endpoint`
- `control_context_missing_key`

### 2. Agent 本地能力就绪

检查项：

- `ip` 命令可用
- `wg` 命令可用
- namespace 能创建
- route 能配置
- 当前 Agent CPU、内存、文件句柄、namespace 数量无明显异常

失败原因示例：

- `agent_ip_command_missing`
- `agent_wg_command_missing`
- `agent_namespace_unsupported`
- `agent_resource_exhausted`

### 3. 客户端本地创建成功

检查项：

- namespace 创建成功
- wg interface 创建成功
- private key 写入成功
- address 配置成功
- peer 配置成功
- allowedIps route 配置成功
- mtu 配置成功

失败原因示例：

- `namespace_create_failed`
- `wg_interface_create_failed`
- `wg_private_key_set_failed`
- `wg_peer_config_failed`
- `route_config_failed`
- `mtu_config_failed`

### 4. 服务端 peer/网关侧可达

检查项：

- endpoint 可达
- UDP 60002 可达
- server peer 已配置
- 虚拟 IP 未冲突且未耗尽
- peer 未被服务端提前清理

失败原因示例：

- `endpoint_unreachable`
- `server_peer_not_found`
- `virtual_ip_exhausted`
- `server_peer_removed`

### 5. 握手成功

检查项：

- latestHandshake 更新
- RX/TX 有变化
- 多次轮询在超时时间内从未握手变为已握手

失败原因示例：

- `handshake_timeout`
- `handshake_never_seen`
- `wg_transfer_zero`

### 6. 路由/业务探测成功

检查项：

- namespace 内路由表包含 allowedIps
- 访问授权应用走 wg 路由
- HTTP 探测成功

失败原因示例：

- `business_route_probe_failed`
- `authorized_app_unreachable`
- `route_missing_allowed_ips`

## 压测前预检

正式压测前应执行小规模 Ready 预检。建议默认 5 到 10 个用户。

预检内容：

- 控制层能产出完整上下文
- Agent 能创建 namespace
- WireGuard interface 能创建并配置
- 隧道能握手
- 授权应用可访问
- logout/cleanup 能清理客户端和服务端 peer

预检失败时，不应直接进入大规模压测。结果页应明确提示“本轮结果不可作为产品容量结论”。

## 压测中埋点

每个虚拟用户在 Ready 阶段应记录轻量诊断数据：

- virtualUserId
- agent
- namespace
- username
- vip4
- allowedIps
- endpoint
- createNamespaceCostMs
- createInterfaceCostMs
- configurePeerCostMs
- firstHandshakeCostMs
- readyCostMs
- failureReason
- failureStage

大规模压测时不应回传所有明细日志。默认仅回传聚合数据、TopN 错误和少量失败样本。详细日志通过 debug 模式开启。

## 观测开销控制

性能压测工具自身不能成为被测链路的瓶颈。Ready 诊断和场景指标必须按模式分层，默认保持低开销。

### 正式压测模式

正式压测模式是默认模式，面向容量结论。

采集内容：

- 场景级计数器
- 阶段级成功/失败计数
- 阶段耗时聚合
- Ready 失败原因 TopN
- Agent 维度聚合
- 少量失败样本，每个失败原因保留有限数量

不采集内容：

- 每个用户完整日志
- 每个请求完整报文
- 每个 namespace 全量状态
- 高频 `wg show`
- 高频 `ip route`
- 高频 ping 探测

开销约束：

- Agent 额外 CPU 开销目标低于 3%。
- 指标内存占用必须有上限，不能随并发数无限增长。
- GUI 日志回传按周期聚合，不逐用户实时回传。
- 失败样本数量有全局上限和原因维度上限。
- 正式压测结论不得依赖高开销 debug 明细。

### 采样诊断模式

采样诊断模式用于复现和定位问题。

采集策略：

- 按用户比例采样，例如 1%。
- 每个 Agent 每个失败原因保留 N 条样本。
- 只保留前 N 个失败用户或按 reservoir sampling 保留样本。

该模式可用于定位问题，但报告中应标注“诊断模式开启”，避免与正式压测模式混淆。

### Debug 详细模式

Debug 详细模式只用于小规模排查，建议 5 到 20 个用户。

可采集内容：

- 每个用户每个阶段耗时
- namespace 配置细节
- `wg show` 输出
- 路由表
- 请求/响应摘要

该模式不得用于正式容量结论。

### Ready 检查频率

Ready 检查应采用低频轮询或退避策略。

推荐策略：

```text
客户端创建完成后：
1. 记录创建动作耗时。
2. 等待握手，最多 N 秒。
3. 每 1 秒检查一次轻量状态，或使用指数退避。
4. 成功后立即停止检查。
5. 失败时只保留原因码、阶段耗时和有限样本。
```

禁止在正式压测模式下对每个用户进行高频 `wg show`、高频 ping 或全量日志回传。

## 结果页展示

真实业务场景结果页应优先展示场景级结论。

主指标：

- 场景 TPS
- 场景完成数
- 场景成功率
- 场景平均耗时
- 场景 P95/P99
- 活跃虚拟用户
- Ready 客户端数
- 计划时长 / 实际时长

诊断指标：

- 阶段成功率
- 阶段耗时
- 失败阶段分布
- Ready 失败原因 TopN
- Agent 维度失败分布
- 失败样本

节点指标命名为“场景内节点表现”，不得暗示为该节点极限能力。

## 场景可信度判定

结果页和报告应给出本轮可信度。

### 可信

条件示例：

- 控制层上下文缺失为 0
- Agent 创建失败率低于阈值
- Ready 失败主要集中在产品侧握手、peer 或网关阶段
- 各 Agent 失败分布无明显单点异常

结论示例：

```text
本轮可作为产品隧道接入能力参考。
```

### 需复核

条件示例：

- 少量 Agent 创建失败
- 个别 Agent 失败率明显偏高
- Ready 失败原因同时包含环境和产品侧原因

结论示例：

```text
本轮可作为趋势参考，但容量结论需复核 Agent 与环境。
```

### 不可信

条件示例：

- 控制层上下文大量缺失
- Agent namespace 或 wg 能力异常
- 批量创建客户端失败明显
- 测试环境 endpoint 不可达

结论示例：

```text
本轮不建议作为产品容量结论，应先修复 Agent/环境/上下文问题。
```

## 归因边界

真实业务场景压测结论只回答“系统在该业务场景调度模型下的整体承载能力”。

它不能直接回答：

- authInfo 单接口最大 RPS
- accessPolicy 单接口最大 RPS
- 授权应用单接口最大 RPS
- WireGuard 纯转发最大吞吐

这些问题应由对应专项验证。

## 开发目标

后续实现应围绕以下目标展开：

1. UI 中将“旅程”统一改为“场景”。
2. 真实业务场景主结果改为场景级指标。
3. 节点指标改名为“场景内节点表现”。
4. `tunnel_ready` 拆分为状态机和标准失败原因。
5. 增加 Ready 预检。
6. 增加 Ready 阶段轻量埋点。
7. 结果页增加场景可信度判定。
8. 报告导出同步展示可信度和失败归因。
9. 增加正式压测、采样诊断、Debug 详细三种观测模式。
10. 增加观测开销自检，确保工具自身不会明显污染压测结果。

## 非目标

- 不在真实业务场景页展示节点单点极限能力。
- 不用累计场景完成数推导最大在线用户数。
- 不把 Agent 创建失败直接归因给产品。
- 不在正式压测模式回传每个用户的完整详细日志。
- 不在正式容量结论中使用高开销 Debug 模式数据。
