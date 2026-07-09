# 真实业务仿真压测成熟度执行计划

> 关联基线：`docs/REAL_BUSINESS_SIMULATION_ENGINE_ROADMAP.md`
> 关联迁移：`docs/REAL_BUSINESS_SIMULATION_MIGRATION_NOTES.md`
> 状态：开发执行基线
> 原则：真实业务仿真必须以 `Action / Journey / VirtualUser / LoadPlan / MetricModel` 为核心；控制层、客户端、业务层和网络链路只作为执行引擎与可复用资产。

## 1. 当前缺口

### 1.1 产品信息架构

当前真实业务仿真配置仍集中在一个页面内，业务旅程库、仿真压测计划、运行观测和结果结论的边界还不够清晰。

目标：

- 业务旅程库只负责 Journey/Action 配置。
- 仿真压测计划只负责旅程组合、负载模型、Agent/CSV 分片和阈值。
- 运行观测只展示执行中状态，不混入配置项。
- 结果结论只展示容量、瓶颈、指标口径和证据。

验收：

- 用户能先配置旅程，再选择旅程进入压测计划。
- 真实业务仿真配置中不再暴露控制层专项、业务专项、客户端专项的细节配置。
- 页面文案围绕业务旅程和压测模型，不再围绕专项组合。

### 1.2 Agent VirtualUser 状态机

当前 Agent 已有兼容版 worker/step-chain runner，但还没有独立 `VirtualUser` 状态模型。

目标：

- 每个并发线程是一个 VirtualUser。
- VirtualUser 有独立上下文、状态、当前动作、失败原因、开始时间、更新时间。
- VirtualUser 状态进入 `pending / initializing / ready / online / business_running / cleanup / done / failed`。
- long_lived/hybrid 用户保持在线到计划窗口结束；transactional 用户完成后按压测模型补位。

验收：

- summary/live_summary/journey_snapshot 能输出用户状态分布。
- journey_snapshot 能输出采样 VirtualUser 状态，支持定位用户卡在哪个动作。
- 单元测试覆盖状态转换和长在线用户不提前 cleanup。

### 1.3 通用动作调度

当前 refresh/app_list 有周期 stage，业务持续访问依赖业务执行器，动作调度还不是完全通用。

目标：

- Action 支持统一执行策略：
  - `once`
  - `wait_until`
  - `interval`
  - `continuous`
  - `delay`
  - `on_exit`
- interval/continuous 能根据 `schedule.intervalSec / durationSec / maxTimes / stopWhen` 执行。
- wait_until 用于 handshake ready、变量可用、业务可达等条件。
- 动作失败策略统一执行 `continue / stop_user / mark_failed_continue / retry_then_stop / retry_then_continue`。

验收：

- refreshToken 每 15 秒只是 interval action 的实例。
- 业务持续访问只是 continuous action 的实例。
- 等待隧道握手 Ready 只是 wait_until action 的实例。
- 新增动作不需要在主调度流程写一套专用循环。

### 1.4 旅程级调试

当前接口/场景调试已有基础能力，但真实业务旅程级调试还不完整。

目标：

- 支持单用户旅程调试。
- 调试输出每个 action 的请求、响应、变量输入、变量输出、缺失变量、失败原因。
- 调试不进入容量统计，不污染压测结果。
- 调试可复用真实业务旅程定义和 CSV 第一条用户数据。

验收：

- 能针对一个 Journey 运行单用户调试。
- 失败时能看到是哪一个动作、哪个变量、哪个请求或哪个服务端响应导致失败。
- GUI 能展示调试摘要，Agent 能输出 `journey_debug.json`。

### 1.5 MetricModel 统一容量判定

当前结果页面已有容量结论和指标解释，但部分逻辑仍混用旧 `stages`、业务 summary 和阶段 rows。

目标：

- 容量判定统一从 `MetricModel` 派生。
- 明确区分：
  - 最大在线用户数
  - 最大并发用户数
  - 容量用户数
  - 最大业务访问用户数
  - 新建连接数
  - 最大加密/隧道流量
  - 访问应用延时
- 每个指标包含口径、公式、数据来源、限制和是否可作为结论。

验收：

- 结果页容量结论不再由累计旅程数推导在线用户数。
- 阶梯压测取最高通过阶段作为容量候选。
- 固定并发取稳定窗口是否通过作为容量候选。
- 未满足阈值时不输出稳定容量，只输出失败原因和下一步建议。

### 1.6 万级压测准备

当前已有日志分级和聚合级轻量快照，但还没有完成逐用户采样和工具自身资源评估。

目标：

- Agent compact 日志模式默认开启。
- Debug 模式按需开启。
- journey_snapshot 输出采样用户，不输出全量大报文。
- CSV 分片可验证无重复。
- 多 Agent 分配可解释。
- 工具自身 CPU/内存/日志大小可观测。

验收：

- 1000 并发下 GUI 不因日志回传卡顿。
- 5000/10000 级测试前能给出自检项。
- 结果能按 Agent、Journey、Action、VirtualUser 状态拆解。

## 2. 开发阶段

### 阶段进展

- 阶段 A：已完成。本文档已落地，迁移清单已同步。
- 阶段 B：已完成 v1。Agent 已输出 VirtualUser 采样状态，`journey_snapshot.json` 已包含 `virtual_users`。
- 阶段 C：已完成 v1。Agent 已具备统一 schedule plan，refreshToken、app_list 和 business_access 已接入核心调度语义。
- 阶段 D：已完成 v1。Agent 已输出 `journey_debug.json`，GUI 结果页已展示旅程调试样本，并标记 `capacity_counted=false`。
- 阶段 E：已完成 v1。Agent 输出 `capacity_model`，GUI 容量表和报告导出优先读取 `metric_model.capacity_model`。
- 阶段 F：已完成代码侧成熟度检查。GUI 已把 Agent 能力、CSV 行数、CSV 分片、日志模式和变量依赖纳入执行前检查；真实 1000/5000/10000 并发环境验证待按 `docs/REAL_BUSINESS_SIMULATION_SCALE_PREFLIGHT.md` 执行。

### 阶段 A：执行基线文件

交付：

- 本文件。
- 更新迁移清单，把当前缺口和下一阶段目标对齐。

验证：

- 文档中每个目标都有验收标准。

### 阶段 B：Agent VirtualUser v1

交付：

- 新增 VirtualUser 状态结构。
- 运行中维护 VirtualUser 采样状态。
- `journey_snapshot.json` 输出聚合状态和采样用户。
- summary/live_summary 保持兼容。

验证：

- Go 单元测试覆盖 VirtualUser 状态转换。
- Go 单元测试覆盖 journey_snapshot 采样用户字段。

### 阶段 C：Action Scheduler v1

交付：

- 抽出通用 action 调度 helper。
- refresh/app_list/wait_ready/business_access 迁移到统一调度语义。
- retry/failure policy 统一落点。

验证：

- Go 单元测试覆盖 interval maxTimes、wait_until timeout、failure policy。
- 现有真实业务测试保持通过。

### 阶段 D：Journey Debug v1

交付：

- Agent 输出 `journey_debug.json`。
- GUI 增加旅程级调试入口或摘要消费。
- 调试输出不污染容量 summary。

验证：

- 单用户调试能展示 action 输入输出和失败原因。
- 压测结果页能展示 Agent、VirtualUser、动作、输入变量、输出变量、缺失变量和失败原因。
- 构建通过。

### 阶段 E：MetricModel 容量判定 v1

交付：

- Agent/GUI 统一输出 MetricModel。
- GUI 容量结论从 MetricModel 派生。
- 报告导出使用同一口径。

验证：

- 阶梯、固定、三阶段容量判断单元测试或纯函数测试。
- 前端构建通过。

### 阶段 F：成熟度验证

交付：

- 更新迁移文档。
- 更新验证记录。
- 保留万级压测前置自检清单。
- GUI 执行前检查覆盖 Agent、CSV、日志模式、变量依赖和动作资产。

验证：

- `go test ./cmd/quic-remote-agent ./cmd/quic-agent-manager ./cmd/quic-loader ./cmd/business-loader`
- `npm run build`
- 至少一次本地 summary/journey_snapshot 结构验证。

## 3. 不做的事

- 不为“最大在线用户”写死专项。
- 不把 refreshToken 写成特殊压测模型。
- 不把业务访问成功等同于 SDP 产品整体容量。
- 不用累计旅程数推导在线用户数。
- 不在 compact 日志模式回传全量用户流水。
