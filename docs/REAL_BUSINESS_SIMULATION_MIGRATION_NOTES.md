# 真实业务仿真迁移点清单

> 关联基线：`docs/REAL_BUSINESS_SIMULATION_ENGINE_ROADMAP.md`
> 用途：记录现有实现到通用业务仿真压测引擎的迁移点，后续设计、开发、测试按此清单推进。

## 1. 已完成基线

- 新增方案文档：`docs/REAL_BUSINESS_SIMULATION_ENGINE_ROADMAP.md`
- 前端类型已补充：
  - `RealBusinessActionType`
  - `RealBusinessLifecyclePhase`
  - `RealBusinessRunMode`
  - `RealBusinessJourneyMode`
  - `RealBusinessFailurePolicy`
  - `RealBusinessActionSchedule`
  - `RealBusinessRetryPolicy`
  - `RealBusinessLoadPlan`
  - `RealBusinessMetricThresholds`
  - `RealBusinessMetricModel`
- 默认配置已补充三类基线旅程：
  - `real-online-idle`：在线不操作。
  - `real-online-business`：在线持续访问业务。
  - `real-login-business-logout`：登录访问后退出。
- 默认配置已补充：
  - 动作生命周期 `phase`
  - 执行策略 `runMode`
  - 调度配置 `schedule`
  - 重试策略 `retryPolicy`
  - `loadPlan`
  - `thresholds`
  - `metricModel`
- 存储迁移已补充旧配置默认值，避免历史 localStorage 中的旧步骤缺少新字段。
- 真实业务仿真页面已补充业务旅程字段：
  - 旅程模式：长在线旅程、短事务旅程、混合旅程。
  - 动作生命周期：初始化、在线保持、业务访问、退出清理。
  - 动作执行策略：执行一次、等待达成、周期执行、持续执行、退出执行、延迟执行。
  - 调度配置：interval、duration、waitTimeout、delay、maxTimes。
  - 失败与重试策略：继续、停止、标记失败继续、重试后停止、重试后继续。
- 仿真压测计划已同步写入 `loadPlan`：
  - 负载曲线：fixed/step。
  - 旅程组合：fixed_concurrency/weighted。
  - assignments/stages 与旧字段保持兼容同步。
- Agent `/api/mixed/start` 已贯通新字段：
  - scenario.mode
  - step.phase
  - step.run_mode
  - step.schedule
  - step.retry_policy
  - real_business.load_plan
- Agent 已补充兼容版 Journey Runner 语义：
  - transactional 旅程继续按压测模型补位循环。
  - long_lived/hybrid 旅程按虚拟用户生命周期执行，初始化完成后进入在线窗口，结束时再执行 cleanup。
  - 持续业务动作使用计划剩余时间运行，业务执行器内置 token keepalive。
  - 在线不操作场景可使用 refresh/app_list 周期动作维持在线。
- 运行观测与结果展示已改为业务旅程动作视角：
  - 运行时观测表展示动作节点、生命周期、执行策略、底层阶段、成功/失败/跳过、定位信息。
  - 结果页“业务场景归因”已收敛为“业务旅程归因”，展开后按动作节点展示 phase/runMode。
- Agent summary/live_summary 已输出真实业务指标模型字段：
  - `user_states`：pending、initializing、ready、online、business_running、cleanup、done、failed。
  - `action_metrics`：动作样本、成功、失败、RPS、Average、P95、P99。
  - `metric_model`：包含 user_states、journey_metrics、action_metrics。
- Agent 已支持业务结果汇总的双口径指标读取：
  - 业务执行器分组指标：`business_scenarios`、`business_interfaces`。
  - 任务合并汇总指标：`business_rps`、`avg_ms`、`p95_ms` 等顶层字段。
- GUI 运行观测已消费 `metric_model`：
  - 展示用户状态分布、状态口径说明。
  - 展示动作级指标表，补齐 Average/P95/P99 观察入口。
- 真实业务运行观测已补齐大并发保护底座：
  - GUI 日志模式开关会随 `/api/mixed/start` 请求下发为 `log_mode`。
  - Agent `compact` 模式过滤普通单用户流水，仅保留错误、警告、阶段、调度和计划时长等关键日志。
  - Agent `debug` 模式保留详细日志，用于问题定位。
  - Agent 输出轻量 `journey_snapshot.json`，保留用户状态、旅程指标、动作指标、失败 Top 和失败归因。
- 新增成熟度执行计划：`docs/REAL_BUSINESS_SIMULATION_MATURITY_PLAN.md`。
- Agent 已补齐 VirtualUser v1：
  - 每个 worker/iteration 注入 `__virtual_user_id`、`__worker_index`、`__iteration`。
  - 单用户执行链维护 VirtualUser 状态、phase、action、失败原因。
  - summary、metric_model 和 `journey_snapshot.json` 输出 `virtual_users` 采样。
- Agent 已补齐 Action Schedule v1：
  - 统一解析 `run_mode`、`schedule.intervalSec`、`durationSec`、`waitTimeoutSec`、`maxTimes`、`delaySec`。
  - refreshToken 周期执行切换到统一 schedule plan。
  - app_list 周期执行切换到统一 schedule plan。
  - business_access 持续时长从统一 schedule plan 写入业务执行请求。
- Agent 已补齐 Journey Debug v1：
  - 单用户旅程执行输出 `journey_debug.json`。
  - 调试摘要包含虚拟用户、动作结果、可用变量、上下文路径、失败原因和 `capacity_counted=false`。
  - GUI 结果页消费 `journey_debug.json`，展示 Agent、VirtualUser、动作输入/输出变量、缺失变量和失败原因。
- Agent/GUI 已补齐 MetricModel 容量判定 v1：
  - Agent 输出 `capacity_model`，并挂载到 `metric_model.capacity_model`。
  - GUI 容量表优先读取 `metric_model.capacity_model`，旧前端推导作为兜底。
  - 报告导出容量结论优先读取 `metric_model.capacity_model`，不再用累计旅程数推导在线用户数。
  - 容量模型明确累计旅程数不用于推导在线用户数。

## 2. 前端迁移点

### 2.1 当前文件

- `gui-modern/src/types.ts`
- `gui-modern/src/defaults_jmx.ts`
- `gui-modern/src/storage.ts`
- `gui-modern/src/AppShellJmxV5.tsx`
- `gui-modern/src/scenarioBuilder.ts`
- `gui-modern/src/reportExport.ts`

### 2.2 业务旅程库

现状：

- 当前真实业务场景配置在 `AppShellJmxV5.tsx` 的真实业务场景页中。
- 页面仍以“动作表 + 压测模型 + 执行状态”混合方式展示。

目标：

- 拆成业务旅程库和仿真压测计划。
- 业务旅程库只负责 Journey 和 Action 配置。
- Journey 列表支持新增、复制、删除、启用、模式选择。
- Action 表支持：
  - phase
  - runMode
  - schedule
  - assetRef
  - inputVars/outputVars
  - variableBindings
  - failurePolicy
  - retryPolicy

当前状态：

- 字段已在真实业务仿真页配置和提交请求中贯通。
- 后续 UI 信息架构仍可继续拆分为独立“业务旅程库”和“仿真压测计划”页面，但执行语义已经按 Journey/Action 对齐。

### 2.3 仿真压测计划

现状：

- `realBusiness.loadMode`
- `scenarioAllocationMode`
- `assignments`
- `stages`
- 部分逻辑仍使用旧命名，例如 fixed/staged。

目标：

- 迁移到 `realBusiness.loadPlan`。
- GUI 可继续兼容旧字段，但展示和提交请求以 `loadPlan` 为主。
- 支持：
  - fixed
  - step
  - three_stage
  - fixed_concurrency
  - weighted
  - mixed
  - keepLongLivedUsers
  - refillTransactionalUsers

当前状态：

- UI 仍保留旧字段兼容，但模型选择、旅程组合、阶段配置会同步写入 `realBusiness.loadPlan`。
- 请求体已携带 `real_business.load_plan`，Agent 可逐步迁移到结构化读取。

### 2.4 运行观测

现状：

- 已有 `realBusinessLiveObservation`，但更偏汇总指标。

目标：

- 显示模型层、旅程层、动作层、用户层、Agent 层。
- 增加用户状态：
  - pending
  - initializing
  - ready
  - online
  - business_running
  - cleanup
  - done
  - failed

当前状态：

- 运行观测已优先读取 `step_results`，按动作节点显示 lifecycle phase 和 run mode。
- 已消费 Agent `metric_model.user_states` 和 `metric_model.action_metrics`，可在运行中看到用户状态分布和动作级指标。
- 独立逐用户 `journey_snapshot.json` 仍可作为下一阶段增强，用于万级压测时按采样方式定位单用户状态。

### 2.5 结果展示

现状：

- 已有真实业务容量结论、Agent 贡献、阶段趋势、失败归因。

目标：

- 与 `MetricModel` 对齐。
- 所有结论标明指标口径。
- 区分最大在线用户数、最大并发用户数、最大业务访问用户数。
- 增加动作级瓶颈解释。

当前状态：

- 业务旅程归因已按动作节点展示。
- 指标解释与映射已有入口，运行观测已接入 `MetricModel` 的用户状态与动作指标。
- 后续需要继续把容量判定规则与 `MetricModel` 完全统一，减少旧 `stages` 口径残留。

## 3. Agent 迁移点

### 3.1 当前文件

- `cmd/quic-remote-agent/main.go`
- `cmd/quic-remote-agent/mixed_real_business_test.go`

### 3.2 当前执行结构

现状：

- `/api/mixed/start` 接收 `MixedStartRequest`。
- `RealBusiness` 是 `map[string]any`。
- 现有执行函数包括：
  - `buildMixedScenarioParts`
  - `buildMixedScenarioStages`
  - `runMixedScenarioParts`
  - `runMixedScenarioWorkerIteration`
  - `enabledRealBusinessSteps`
  - `runMixedJourneyStep`
- 当前模型更接近“每个 worker 循环执行一次完整旅程”。

目标：

- 新增通用 Journey Runner。
- 每个虚拟用户为一个状态机。
- 支持 `phase/runMode/schedule/retryPolicy`。
- 周期动作和持续动作可以与用户生命周期并行。
- 长生命周期用户不应因单轮动作完成而退出。
- 短事务用户完成后可按压测模型补位。

当前状态：

- 已完成兼容版 Runner：
  - `mixedScenarioPart.Mode` 记录 `long_lived/transactional/hybrid`。
  - Worker 会为 long_lived/hybrid 只启动一次生命周期旅程。
  - 单用户旅程内部延迟 cleanup 到在线窗口结束。
  - Step result 会输出 `phase/run_mode/schedule/retry_policy`。
  - Summary/live_summary 会输出 `user_states/action_metrics/metric_model`。
  - Summary/live_summary 同步生成轻量 `journey_snapshot.json`，供 GUI 或后续报告按采样/轻量方式读取运行状态。
  - refreshToken 已按动作 `schedule.intervalSec`、step config 或 journey 默认 interval 进行周期调度。
  - 业务动作指标已能从业务执行器分组和合并汇总中归一到动作级指标。
  - VirtualUser v1 已输出采样用户状态。
  - Journey Debug v1 已输出 `journey_debug.json`，GUI 已展示旅程调试样本。
  - CapacityModel v1 已统一容量候选、峰值并发、在线有效、业务能力和阻断原因。
- 仍需继续演进：
  - VirtualUser v1 当前仍挂在兼容 runner 上，后续可继续演进为独立 `JourneyScheduler`/`ActionRunner`。
  - 周期动作与持续动作已有统一 schedule plan，未来 custom action 仍需继续迁移到完全通用调度器。
  - 逐用户快照当前为采样输出，万级压测需要继续验证采样比例和 GUI 读取策略。

### 3.3 Agent 第一阶段兼容策略

- 继续保留 `/api/mixed/start`。
- 请求体中继续接受旧 `real_business` 字段。
- 逐步识别新字段：
  - `mode`
  - `phase`
  - `runMode`
  - `schedule`
  - `retryPolicy`
  - `loadPlan`
- 当新字段不存在时，按旧逻辑执行。

### 3.4 Agent 后续目标

- 引入内部结构：
  - `JourneyDefinition`
  - `ActionDefinition`
  - `VirtualUser`
  - `ActionRunner`
  - `JourneyScheduler`
  - `JourneySnapshot`
- 状态快照输出到 summary 或独立 `journey_snapshot.json`。
- GUI 定期拉取轻量快照。
- Debug 日志与正式日志分级。

## 4. 测试迁移点

### 4.1 前端

- `npm run build` 必须通过。
- 后续需要增加模型构建单元测试或纯函数测试。

### 4.2 Agent

已有测试：

- `cmd/quic-remote-agent/mixed_real_business_test.go`

需要新增/调整：

- 长生命周期用户不会短事务式反复退出。
- 周期 refreshToken 按 interval 调度。
- 持续业务动作与 refresh 并行。
- stop 后执行 cleanup。
- fixed/step/three_stage 下用户数和旅程分配正确。
- 多 Agent/CSV 分片不重复。

当前新增：

- `TestRealBusinessScenarioPartKeepsJourneyMode`
- `TestRealBusinessStepResultCarriesLifecycleFields`
- `TestRealBusinessMetricModelSummarizesUserStatesAndActions`
- `TestCompactLogModeFiltersVerboseRealBusinessLines`
- `TestMixedJourneySnapshotCarriesLightweightMetricModel`
- `TestRealBusinessVirtualUserStateTransitions`
- `TestRealBusinessActionSchedulePlanNormalizesIntervalAndRounds`
- `TestRealBusinessActionSchedulePlanReadsBusinessDuration`
- `TestMixedJourneyDebugWritesStepAndVariableSnapshot`
- `TestRealBusinessCapacityModelPassesOnlyStableMetricModel`

最近验证：

- `rtk go test ./cmd/quic-remote-agent`：68 个测试通过。
- `rtk go test ./cmd/quic-remote-agent ./cmd/quic-agent-manager ./cmd/quic-loader ./cmd/business-loader`：4 个包 103 个测试通过。
- `rtk npm run build`：前端生产构建通过。

最近一次验证时间：2026-07-01。

## 5. 开发顺序

1. 阶段 1：模型与文档基线。
2. 阶段 2：业务旅程库 UI。
3. 阶段 3：仿真压测计划 UI 与请求体。
4. 阶段 4：Agent Journey Runner。
5. 阶段 5：运行观测与结果重构。
6. 阶段 6：成熟度验证与万级压测准备。

## 6. 注意事项

- 不为“最大在线用户”做硬编码专项。
- refreshToken 每 15 秒只是 interval 动作的一个实例。
- 业务持续访问只是 continuous 动作的一个实例。
- 登录访问后退出只是 transactional journey 的一个实例。
- 所有特殊需求都应回到 Action/Journey/LoadPlan/Metric 模型扩展。

## 2026-07-08 Ready 可信度设计

- 真实业务场景结果以场景 TPS、场景成功率和场景耗时为主。
- 场景内节点指标只用于瓶颈归因。
- tunnel_ready 拆分为 Ready 诊断状态机。
- 正式压测模式默认低开销，详细诊断必须显式开启。
