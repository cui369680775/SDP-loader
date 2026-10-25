# Agent 可执行化设计与实施方案

更新时间：2026-10-21（18:40 复核：资产表按代码现状修订，新增 §11.1 存量脚本收敛、§11.2 端到端执行时序）
状态：设计基线（待评审后进入 P0）
代码核对基线：`internal/testspec`（已存在，校验偏松）、`cmd/sdp-perf`（已存在，仅覆盖 mixed）、`cmd/quic-agent-manager`（无 `/api/runs/*`、无租约、无 Evidence 契约）
关联文档：`Agent平台化架构与开发计划.md`（A0–A9 为基础设施主线，本文是其上的"Agent 执行层"）

---

## 1. 结论先行

后续程序不应该"给 AI 一个 shell 让它在页面上点"，也不应该让 Agent 直接拼 `iperf3` / `wg-loader` 参数。正确形态是：

> **Manager 是唯一控制面；把现有专项能力收敛成一组"幂等、可审计、带证据"的工具；Agent（人或 AI）只通过工具编排，不直接碰底层命令。**

具体三层：

| 层 | 角色 | 职责 | 不做什么 |
|---|---|---|---|
| 控制面 | Manager (`:18081`) | 环境、Agent 注册、任务下发（direct/reverse）、结果与历史、评估 | 不执行压测流量 |
| 工具层 | 新增 `sdp-perf-mcp` | 把 Manager API 包装成 MCP 工具：`plan → run → watch → collect → report` | 不自己算分片、不自己判阈值 |
| 执行面 | `quic-remote-agent` × N | 建池、iperf3、Mock、资源采集 | 不做业务决策 |

Agent 的产物不是"一段脚本日志"，而是三件套：**TestSpec（意图）+ Run（执行）+ Evidence Bundle（证据）**。报告只能从 Evidence Bundle 生成。

一句话概括形态：**页面变成"计划确认 + 状态看板"，Agent 变成"工具调用者"，两者共用 Manager 里的同一套 Run。** 不新增第二套执行逻辑，也不给 Agent 开 shell 后门。

---

## 2. 现状盘点：已经具备什么

### 2.1 可直接复用的资产

| 资产 | 位置 | 对 Agent 化的价值 |
|---|---|---|
| 反向代理通道 | `POST /api/agent/proxy` | GUI 与 Agent 不同网段时的唯一通路，Agent 化后原样复用 |
| 幂等键透传 | `managerClient.ts` 的 `X-Request-Id` | 重试不会重复起压，是"Agent 可重试"的前提 |
| 统一专项接口 | `/api/tunnel/iperf3/*`、`/api/wireguard/clients/*`、`/api/mock/*`、`/api/run/*`、`/api/business/*` | 每个专项都已是"start / status / stop"三件套 |
| 池生命周期 | `/api/wireguard/pools`、`.../release` | 切环境清池可以做成硬约束 |
| 诊断白名单 | `/api/diag/collect`、`/api/diag/action` | 已有固定 argv 白名单，天然适合给 Agent 当"只读探针 + 受控修复" |
| 评估与历史 | `/api/assessment/evaluate`、`/api/history/*` | 结论口径统一，Agent 不自己编判定 |
| TestSpec 设计 | `Agent平台化架构与开发计划.md` §10.5 | 已有版本化计划格式，直接作为 Agent 的输入契约 |
| 性能契约 | `tools/perf_contract.js` | 端口、阶梯、单位、停止口径的唯一来源 |
| 无 GUI CLI 设计 | 同上 §10 | `sdp-perf` 的命令语义可被 MCP 工具直接映射 |

### 2.2 本轮实测暴露的 Agent 化风险（已验证）

在 103/104/27 的实测中，脚本化执行暴露了三类问题，它们不是"脚本写得不好"，而是 Agent 化必须先解决的结构性问题：

| 现象 | 本质 | 设计回应 |
|---|---|---|
| 104 的 1,000 档前两次只到 122/83 人，第三次到 984 人 | 判停阈值（90%/2 次）与环境高基线不匹配，同一目标档产生三个互相矛盾的结果 | 判停线进 TestSpec（§7），每次尝试独立成 Run 并标 `valid/superseded`，禁止无效覆盖有效 |
| 27 均分 3×370 只到 1,110，改 300/600/600 后到 1,500 | 分片算法不知道各 Agent 的内存基线，均分会被最弱节点截断 | Agent 能力/负载进入 RuntimePlan 输入（`AGENT_WEIGHTS`），分片结果必须落盘可复核 |
| 103 的 414 与 651 都能"建立"，但错误率 0.83% vs 3.14% | "能建出来"不等于"有效容量"，缺少结论口径 | Evidence 必须区分 `valid_max` 与 `pressure_max`（§6.2） |

这三条的共性：**Agent 需要的是"可判定的状态"，而不是"能跑完的脚本"。**

另有一类问题更隐蔽：**代码已修、但运行的不是新代码**。本轮端口脏值（10022/10027）在 `storage.ts` 里早已修好、单测 72 项全过，页面却仍显示 10022——因为 GUI 跑的是 10/19 的旧 `dist`。重新 `npm run build` 并刷新后，iperf3 端口显示 10021、命令行预览为 `-p 10021`，修复才真正生效。这说明 Agent 化必须自带"构建/配置生效校验"，不能假设"改了源码就等于生效"。

### 2.3 当前缺口（Agent 化的真实障碍）

| # | 缺口 | 影响 | 优先级 |
|---|---|---|---|
| G1 | 浏览器本地缓存里存在历史脏值：`tunnel.port=10022`、`seedData.iperfAppPort=10020`、`mockServerPort=10027`，而契约是 iperf=10021 / mock=10022 | Agent 照页面配置执行会直接打错端口，且"看起来正常"（iperf 报 cookie 失败才暴露） | **P0** |
| G2 | 迁移代码已修（`storage.ts` 的 `normalizeContractPorts` / `migrateLegacySeedPorts`），但**修复长期不生效**：GUI 启动指向 10/19 的 `dist` 旧构建，页面持续显示 10022 | 代码正确 ≠ 运行正确；Agent 会误判"已修复"而实际执行旧逻辑 | **P0（已闭环 + 已加检测：`vite.config.ts` 注入构建/源码时间，`BuildFreshnessBanner` 在页头提示过期）** |
| G8 | ~~验收页只校验"iperf 与 Mock 同端口冲突"，不校验"是否等于契约端口"~~ **已修复**：`acceptanceServicePorts` 增加 `contractCompliant` / `problems`，并新增 `assertAcceptanceServicePorts` 严格闸门；页面在 Mock 端口下方直接列出契约问题 | 10022/10027 这类"不冲突但错端口"的组合会被放行 | **P0 已完成（2026-10-22）** |
| G3 | ~~没有"运行租约"~~ **已实现**：`lease.go` + `/api/runs/lease{,/renew,/release,/list}`，按环境加锁、30 分钟 TTL、冲突返回 `409 LEASE_HELD` 并带持有者 | 同一环境可能被两个 Run 同时压，数据互相污染（本轮就出现过 104 被重复起压） | **P0 已完成（2026-10-22）** |
| G4 | ~~结果分散在脚本 JSON，无统一 Evidence 契约~~ **已实现**：`evidence.go` + `/api/runs/evidence{,/upsert}`，落 `runs/<run_id>/evidence.json`；非法端口、无效数据、非法 verdict 一律拒写 | Agent 无法判断"这份数据能不能下结论" | **P0 已完成（2026-10-22）** |
| G5 | 停止/判停靠脚本环境变量 | Agent 无法解释"为什么停"，也无法保证三环境一致 | **P1 部分完成（2026-10-22）**：`run.stop` 强制 `reason` 并写入 `stop_reason`，判停原因随 Run 落盘；判停阈值仍由脚本侧传入，尚未由契约统一裁决 |
| G6 | ~~无 Tool 层，Agent 只能读代码或调私有脚本~~ **已完成（2026-10-22）**：`cmd/sdp-perf-mcp` 提供 12 个工具（env/agent/plan/run/evidence/diag），stdio + HTTP 双传输，全部转发 Manager | 换个人/换个模型就复现不了 | **P1 已完成** |
| G7 | 失败处理靠人 | 出错后 Agent 不知道该"重试 / 换参数 / 报阻塞" | **P1 部分完成（2026-10-22）**：错误统一为 `{error, message, retryable}`，`LEASE_HELD`/`MANAGER_UNREACHABLE` 可重试、契约违规不可重试；完整 playbook 化仍属 P3 |
| G9 | 能力沉淀在 1,061 个一次性 JS 里（`_` 开头 687 个），入口不可枚举 | 换个模型/换个人就找不到该调哪个；同一能力有多份实现且口径不一致 | P0（详见 §11.1） |
| G10 | ~~契约有 JS / Go / 前端三份~~ **已收敛**：新增 `internal/contract` 作为唯一实现，并通过 `GET /api/contract` 对外暴露；`internal/testspec` 的 `strictContract` 与 CLI 的 `--strict-contract` 直接引用；`tools/perf_contract.js` 增加 `assertMatchesGoContract()`，前端常量保留但已由页面提示与执行闸门约束 | 改一处漏两处（本轮端口问题即此类） | **P0 已完成（2026-10-22）** |

> G1/G2 是必须最先修的：**Agent 化的第一步不是写 Agent，而是让"正确配置"成为默认值。** 否则工具再漂亮，Agent 也会稳定地执行错配置。

---

## 3. 目标形态

### 3.1 总体形态

```text
┌────────────────────────────────────────────────────────────┐
│ 调用方                                                      │
│  · 人：GUI / CLI (sdp-perf)                                 │
│  · AI Agent：MCP Client（Claude/Codex/自研）                │
│  · CI：sdp-perf run --detach + 退出码                       │
└───────────────┬────────────────────────────────────────────┘
                │ MCP (stdio / streamable-http) 或 HTTPS
┌───────────────▼────────────────────────────────────────────┐
│ sdp-perf-mcp（工具层，薄适配器）                             │
│  · 参数校验（JSON Schema）                                   │
│  · 幂等键生成 / 重试分类                                     │
│  · 证据引用回填                                              │
│  · 不实现任何压测逻辑                                        │
└───────────────┬────────────────────────────────────────────┘
                │ 现有 HTTP API（不新增私有协议）
┌───────────────▼────────────────────────────────────────────┐
│ Manager :18081                                              │
│  · Agent 注册/能力/用途/租约                                 │
│  · RuntimePlan 与确定性分片                                  │
│  · 任务下发：direct / ssh_tunnel / reverse                   │
│  · 历史、评估、报告导出                                      │
└───────────────┬────────────────────────────────────────────┘
                │ /api/agent/proxy（跨网段唯一通路）
┌───────────────▼────────────────────────────────────────────┐
│ quic-remote-agent × N（28/29/30 与三台被测端）               │
│  · iperf3 server/client、Mock、WireGuard 池、Categraf/Prom   │
└────────────────────────────────────────────────────────────┘
```

关键约束：**MCP 层不直连 Agent**。所有跨网段访问仍然经 Manager 的 `/api/agent/proxy`，这样反向通道、鉴权、审计只有一处实现。

### 3.2 为什么是 MCP，而不是"再写一套 SDK"

- MCP 是模型侧的标准调用协议，工具描述即文档，换模型不用改代码；
- 同一套工具可以同时被 GUI、CLI、CI 调用（GUI 的按钮本质上也是这几个动作）；
- 工具签名强制结构化，避免 Agent 自由拼命令行；
- 后续要接自研 Agent 框架时，MCP 也可退化为普通 HTTP Tool API，不锁死。

---

### 3.3 GUI 与 Agent 共用同一执行内核（页面怎么变）

Agent 化不是"另开一套系统"。页面现有按钮和 Agent 的工具调用，必须打到同一个内核，否则两套逻辑很快又会分叉（本轮"页面跑旧 dist、脚本跑新逻辑"就是这个分叉的雏形）。

| 页面位置 | 现在 | Agent 化后 |
|---|---|---|
| 顶部环境切换 | 直接改本地 store | 调 `env.activate`，写 Manager 的"生效环境"；页面只显示，不再自己存 |
| 各专项"开始"按钮 | 前端拼参数调专项接口 | 调 `plan.create` → 弹"执行计划确认"（分片/端口/阶梯/判停线）→ 确认后 `run.apply` |
| 运行中面板 | 轮询 status | 订阅 `run.watch` 事件流，展示 stage / alive / alerts |
| 结束 | 手动点"销毁池" | `run.finalize` 自动清池；未 finalize 的 Run 在列表里标红 `dirty` |
| 报告 | 导出按钮各写一套 | 统一走 `report.build`，输入是 Evidence |
| 验收页 | 只校验端口冲突 | 增加"构建过期"横幅 + 契约端口硬校验，不通过禁止执行 |

页面新增两个最必要的视图：

1. **Run 列表**：`run_id / 环境 / 场景 / 状态 / 是否 dirty / verdict`。dirty 的必须显式标红，防止被当证据引用。
2. **计划确认弹窗**：把人最该看的东西前置——用哪几台 Agent、各分多少、端口是多少、什么条件停、预计多久。这一步就是本轮 104 三次尝试想补上的"先看计划再起压"。

> 判断标准：**页面上的每个压测动作，都能在 MCP 工具清单里找到唯一对应项**。找不到，说明还有逻辑写死在前端。

---

## 4. 领域模型

### 4.1 三个核心对象

```text
TestSpec   一次测试的"意图"（版本化、可 diff、可评审）
Run        一次"执行"（有 run_id、状态机、租约、事件流）
Evidence   一次执行的"证据包"（原始数据 + 质量标记 + 结论）
```

三者关系：`TestSpec --instantiate--> Run --finalize--> Evidence`。

### 4.2 Run 状态机（Agent 必须遵守）

```text
created ──plan──> planned ──apply──> queued ──dispatch──> running
   │                  │                 │                  │
   │                  └──reject──> rejected                ├──> stopping ──> stopped
   │                                                       ├──> failed
   └──cancel──> cancelled                                  └──> completed ──> finalized
                                                                              │
                                                                        evidence_ready
```

规则：

1. **只有 `planned` 才能 `apply`**：强制 Agent 先出计划（含分片、端口、阶梯、预算），人/策略确认后再执行。
2. **`running` 期间禁止修改 TestSpec**：判停线是契约，不允许 Agent 中途"放宽阈值"来凑通过。
3. **任何终态必须先 `finalize`**：`finalize` 负责清池、停 Mock、停 iperf3 server、落 Evidence；未 finalize 的 Run 会被 Manager 标记 `dirty`。
4. **`dirty` 的 Run 不允许进入报告**。

### 4.3 运行租约（解决 G3）

- 租约粒度：`environment_id`（可选加 `specialty`）。
- `apply` 时申请，`finalize` 时释放；TTL 默认 30 分钟，心跳续租。
- 申请失败返回 `409 LEASE_HELD`，附带持有者 `run_id` 与开始时间。
- **强制串行**：同一环境同一时刻只允许一个压测 Run；监控采集可并行。
- 这正是本轮"切环境前必须清池"的机械化版本——不靠人记，靠租约和 finalize。

---

## 5. 工具设计（MCP Tool Surface）

### 5.1 工具清单

| 工具 | 作用 | 幂等 | 只读 |
|---|---|---|---|
| `env.list` | 列出环境、生效环境、端口契约 | 是 | 是 |
| `env.validate` | 校验环境配置（端口/CSV/证书/Agent 归属） | 是 | 是 |
| `agent.list` | 列出 Agent、能力、用途、在线状态、负载 | 是 | 是 |
| `plan.create` | TestSpec → RuntimePlan（分片、端口、阶梯、预算、判停线） | 是（按 spec hash） | 是 |
| `run.apply` | 提交计划，申请租约 | 是（`run_id` 由 spec+env+slot 派生） | 否 |
| `run.status` | 查询状态、阶段、关键指标、当前告警 | 是 | 是 |
| `run.watch` | 长轮询/流式获取事件（cursor） | 是 | 是 |
| `run.stop` | 受控停止（必须带 reason） | 是 | 否 |
| `run.finalize` | 清池、停服务、生成 Evidence | 是 | 否 |
| `evidence.get` | 取 Evidence 摘要与数据质量 | 是 | 是 |
| `evidence.export` | 导出 docx/xlsx/原始 JSON | 是 | 否 |
| `diag.collect` | 只读诊断（system/process/sockets/dmesg/log_grep） | 是 | 是 |
| `diag.action` | 受控修复（service_restart / etcd_compact 等白名单） | 否（需 reason） | 否 |
| `report.build` | 由多个 Run 的 Evidence 生成对比报告 | 是 | 否 |

**刻意不提供**：`shell.exec`、`agent.raw_request`、`spec.patch_while_running`。Agent 需要"任意命令"时，说明工具面还缺能力，应该补工具，而不是开后门。

### 5.2 关键工具的参数契约

```jsonc
// plan.create
{
  "spec": { "apiVersion": "sdp-perf/v1", "kind": "TestRun", "metadata": {...}, "spec": {...} },
  "environment_id": "env-103",
  "overrides": { "workload.targetOnlineUsers": 450 }   // 仅允许白名单字段
}
// → { "plan_id": "...", "runtime_plan": {...}, "warnings": [...], "estimated": {...} }

// run.apply
{ "plan_id": "...", "idempotency_key": "sha256:...", "confirm": true }
// → { "run_id": "...", "lease_id": "...", "state": "queued" }

// run.status
{ "run_id": "...", "include": ["stage", "metrics", "agents", "alerts"] }
// → { "state": "running", "stage": "ramp", "alive": 312, "target": 450,
//     "alerts": [{ "code": "ENV_CPU", "value": 91, "sustained": 2 }], "cursor": "..." }

// run.stop
{ "run_id": "...", "reason": "ENV_CPU>=90 连续 2 次" }

// run.finalize
{ "run_id": "...", "release_pools": true, "stop_services": true }
// → { "evidence_id": "...", "data_quality": {...}, "verdict": "pass|fail|undetermined" }
```

### 5.3 幂等与重试

| 场景 | 机制 |
|---|---|
| Agent 网络抖动后重发 `run.apply` | `idempotency_key` = `sha256(spec_canonical + env + slot)`，Manager 命中则返回原 `run_id` |
| `run.status` 超时 | 可无限重试（只读） |
| `run.stop` 重发 | 幂等，返回同一终态 |
| `diag.action` 重发 | **不幂等**，必须带 `reason` + `expected_state`，执行前二次校验当前状态 |

Agent 侧的重试策略必须由工具返回的 `retryable` 字段决定，不允许"一律重试三次"。

---

## 6. 证据契约（解决 G4/G5）

### 6.1 Evidence Bundle 结构

```text
runs/<run_id>/
  spec.yaml               # 冻结的 TestSpec（含 override 后最终值）
  runtime_plan.json       # 分片、端口、阶梯、判停线
  events.jsonl            # 状态迁移、告警、人工操作，带时间戳
  raw/                    # 各 Agent 原始输出（iperf3 json、pool status、监控采样）
  metrics.parquet         # 归一化时序（env/agent/资源）
  evidence.json           # 摘要 + 质量 + 结论
  report.docx             # 可选，由 evidence.json 渲染
```

### 6.2 `evidence.json` 必填字段

```jsonc
{
  "run_id": "...",
  "spec_hash": "...",
  "environment": { "id": "env-103", "host": "10.19.174.103", "cpu": "16C", "mem": "31.1GB" },
  "agents": [{ "host": "10.19.240.28", "job_ids": ["..."], "role": "load" }],
  "ports": { "iperf": 10021, "mock": 10022 },          // 必须与契约一致
  "window": { "start": "...", "end": "...", "duration_sec": 409 },
  "metrics": { "alive": 414, "control_error_pct": 0.83, "cpu_avg": 37.7, "cpu_max": 60 },
  "data_quality": {
    "sample_count": 82, "expected_samples": 82, "gap_sec": 0,
    "clock_skew_ms": 0, "agent_missing": [], "valid": true
  },
  "stop": { "reason": "TARGET_REACHED|CONTROL_ERROR|ENV_CPU|AGENT_MEM|TIMEOUT|USER", "detail": "..." },
  "verdict": "pass",           // pass | fail | undetermined
  "verdict_reason": "...",
  "attempts": [ { "target": 450, "alive": 414, "valid": true, "superseded": false } ]
}
```

硬规则：

1. `data_quality.valid=false` → `verdict` 只能是 `undetermined`，**不允许出 pass**。
2. `ports` 与契约不一致 → 直接 `undetermined` 并在 `verdict_reason` 标注，防止再次出现 iperf/mock 端口写反。
3. `metrics` 里的每个数字必须能追溯到 `raw/` 或 `metrics.parquet`；报告生成器只读 `evidence.json`，不读脚本内存。
4. `attempts` 保留全部尝试，`valid=false` 的不得覆盖有效档（本轮已修复的 `superseded` 逻辑要固化进契约）。

### 6.3 结论口径

| verdict | 含义 | 典型原因 |
|---|---|---|
| `pass` | 达成目标且数据有效 | 目标档达成、错误率≤1%、未触资源红线 |
| `fail` | 数据有效但未达成 | 错误率>1%、资源红线、吞吐不再增长 |
| `undetermined` | 数据无效/不足 | Agent 掉线、采样缺口、端口错、租约冲突 |

Agent 的职责是"把不确定变成确定"：`undetermined` 时按第 8 节 playbook 处理，而不是编一个数。

---

## 7. 判停线与"禁止自我放宽"

判停线来自 TestSpec，执行期只读：

```yaml
acceptance:
  stopWhen:
    - metric: control_error_pct
      op: ">"
      value: 1
    - metric: env_cpu_pct
      op: ">="
      value: 90
      sustainedSec: 10
    - metric: env_mem_pct
      op: ">="
      value: 85
      sustainedSec: 10
    - metric: chain_avg_ms
      op: ">"
      value: 3000
  allowOverride: false
```

- `run.status` 返回的 `alerts` 是**事实**，不是建议；Agent 不能"忽略告警继续加压"。
- 若确需更换阈值（例如 104 高基线需要 95%），必须新建 TestSpec 并记录 `override_reason`，旧 Run 结果保留、不覆盖。
- 这正是本轮 104 的处理方式：90%/2 次误停 → 新建 95%/3 次的 Run → 两个 Run 都在 Evidence 里，`valid` 分别标注。

---

## 8. 失败处理 Playbook（解决 G7）

### 8.1 错误分类

| 类别 | 例子 | retryable | Agent 动作 |
|---|---|---|---|
| `TRANSIENT_NET` | 反向通道超时、poll 超时 | 是 | 指数退避重试，最多 3 次 |
| `LEASE_HELD` | 同环境已有 Run | 否（等） | 查询持有者，等待或换环境 |
| `AGENT_OFFLINE` | Agent 不在线 | 是（短） | 等 30s 重查；仍离线则降级分片或报阻塞 |
| `AGENT_RESOURCE` | Agent CPU/内存触顶 | 否 | 降低该 Agent 权重或增加节点后重跑 |
| `ENV_RESOURCE` | 被测端 CPU/内存红线 | 否 | 记录停止点，作为容量结论，不重试 |
| `CONFIG_INVALID` | 端口/CSV/证书/环境不符 | 否 | 修配置后重新 `plan.create` |
| `DEVICE_FAULT` | etcd NOSPACE、服务崩溃 | 视情况 | `diag.collect` → `diag.action`（白名单）→ 复测 |
| `DATA_INVALID` | 采样缺口、时钟偏差 | 是 | 重跑该档，不沿用旧数据 |

### 8.2 标准处置链

```text
失败
 ├─ 读 run.status.alerts + evidence.data_quality
 ├─ 分类（上表）
 ├─ TRANSIENT / AGENT_OFFLINE
 │    └─ 退避重试 → 仍失败则 run.stop + 报"基础设施故障"(blocked)
 ├─ CONFIG_INVALID
 │    └─ env.validate 定位 → 修正（改配置/换 CSV）→ 重新 plan
 ├─ DEVICE_FAULT
 │    ├─ diag.collect（只读，先取证）
 │    ├─ diag.action（service_restart / etcd_compact，需 reason）
 │    └─ 复测同一档；复测结果与故障前分开记录
 ├─ ENV_RESOURCE / AGENT_RESOURCE
 │    └─ 不重试；记录为容量边界；换更低档或换节点
 └─ 任何人不能做的（如需要改被测端内核参数）
      └─ 输出"阻塞 + 需要的操作 + 影响范围"，等人处理
```

原则：**先取证，再动手；能自愈的自愈，不能自愈的说清楚卡在哪。**

---

## 9. 多环境矩阵执行

三环境横向对比是核心需求，工具层直接提供"矩阵"语义，避免 Agent 自己写循环：

```jsonc
// plan.create 的 spec 支持 matrix
{
  "matrix": {
    "environments": ["env-103", "env-104", "env-214-27"],
    "concurrency": 1,                   // 强制串行，避免互相干扰
    "between": ["run.finalize", "pool.release", "cooldown:120s"]
  }
}
```

规则：

1. **串行**是默认且唯一允许的模式（同一 Manager、同一网络出口时并行的数据不可比）。
2. 每个环境结束必须 `finalize`（清池 + 停 Mock + 停 iperf3 server），再做 120s 冷却。
3. 某环境 `undetermined` 不阻断后续环境，但最终矩阵结论为 `undetermined`，并在报告里点名。
4. 矩阵产出一个 `matrix_id`，`report.build` 按它聚合三环境对比表。

---

## 10. 安全与权限

| 风险 | 措施 |
|---|---|
| Agent 乱调接口 | MCP 工具白名单；不暴露 `proxy` 原始转发 |
| 越权修复 | `diag.action` 沿用现有固定 argv 白名单 + `reason` 必填 + 审计 JSONL |
| 凭据泄漏 | Token 只从环境变量/凭据文件读取；工具入参不允许明文密码；日志脱敏 |
| 误压生产 | TestSpec 必须带 `environment_id`，且环境有 `allow_load=true` 标记；否则 `apply` 拒绝 |
| 并发污染 | 环境级租约（§4.3） |
| 不可追溯 | 每个写操作落 `events.jsonl`，含 operator、reason、前后状态 |

审计事件最小字段：`ts, run_id, tool, actor, args_hash, result, reason, prev_state, next_state`。

---

## 11. 与现有代码的落点

| 新增/修改 | 位置 | 说明 |
|---|---|---|
| 修端口迁移（已完成，待发布） | `quic-loader/gui-modern/src/storage.ts` 的 `normalizeContractPorts` / `migrateLegacySeedPorts` | 已覆盖 5201、10020/10021、10022/10027 三代脏值，自定义端口（如 10023/10024）保持不动；单测已通过 |
| 端口契约校验（待补） | `quic-loader/gui-modern/src/acceptanceTask.ts` 的 `acceptanceServicePorts` | 增加 `contractCompliant` 字段；默认仍允许自定义端口，但 `strictContract=true`（MCP/CI/验收模式）时非 10021/10022 直接拒绝 |
| 构建产物生效校验（待补） | `gui-modern/package.json`（`dev: vite --port 5178` / `build: tsc -b && vite build`）与页面启动 | 在 `/api/health` 或前端启动时注入 `bundle_built_at`；页面比对 `bundle_built_at` 与本地源码 mtime，落后即显示"构建过期"横幅并禁止执行验收。CI/发布脚本强制 `npm run build` 后再打 bundle |
| Run/Lease/Evidence | `quic-loader/cmd/quic-agent-manager/`（新增 `run_store.go`、`lease.go`、`evidence.go`） | 复用现有 `/api/history/*` 存储，新增 `/api/runs/*` |
| MCP Server | 新增 `cmd/sdp-perf-mcp/` | 薄适配器，只依赖 Manager HTTP API |
| TestSpec 解析（已存在，需加严） | `quic-loader/internal/testspec/testspec.go` | 已有 `Parse` / `Validate` / `WorkloadPlan`；需补 `strictContract` 校验（端口、阶梯、判停线、单位）并把 `EnvironmentRef` 解析为真实环境 |
| CLI（已存在，需扩场景） | `quic-loader/cmd/sdp-perf/`（`main.go` + `client.go`） | `run` 目前只走 `/api/mixed/start`；需补 `specialty` 路由到 iperf3 / 池并发 / CPS / 控制层两个场景 |
| 契约单一实现 | 新增 `quic-loader/internal/contract/contract.go` | 把 `tools/perf_contract.js` 的 ENVS/AGENTS/CONTRACT 下沉为 Go 常量，前端通过 `/api/contract` 读取，消除三份口径 |
| 报告渲染 | 复用 `report_export.go` + `tools/gen_v5_docx.py` 的表格/图表能力 | 输入改为 `evidence.json` |

---

## 11.1 存量脚本怎么办（1061 个一次性 JS 的收敛路径）

这是 Agent 化最容易做错的一步：**不是把 1061 个脚本翻译成 1061 个工具**，而是按"能力"归并，让脚本退化成证据。

实测现状（`D:\性能脚本优化\tools`）：

| 项 | 数量 | 说明 |
|---|---:|---|
| `.js` 文件总数 | 1,061 | 约 1.04 MB |
| `_` 开头临时脚本 | 687 | 探针/调试用，生命周期以分钟计 |
| 单一职责的稳定脚本 | 约 30 | `perf_contract.js`、`write_evidence.js`、`gen_v5_docx.py`、`online_ladder.js` 等 |

归并规则：

1. **按专项归并，不按脚本归并**。6 个专项（吞吐 / 并发连接 / CPS / 控制层登录 / 控制层在线 / 最大在线）各对应一组固定工具，脚本里的"操作步骤"变成工具的固定实现。
2. **一次性脚本只作为证据，不作为入口**。`_` 开头的 687 个文件归档到 `tools/archive/<date>/`，只读保留；报告引用它们时按"原始取证"标注，Agent 不再调用。
3. **判定逻辑上收**。脚本里散落的阈值（`cpu>90`、`error>1%`、`ready 两档不增长`）全部从 `internal/contract` 读取，脚本内不再出现字面量。
4. **可复现的三件套替换脚本**：同样的能力，用 `TestSpec + 工具调用 + Evidence` 表达。一个专项一个 TestSpec 模板，放在 `specs/` 下受版本管理。

判定归属：

| 逻辑 | 归属 | 理由 |
|---|---|---|
| 怎么起压、分几片、用哪个 Agent | RuntimePlan（Manager 计算） | 需要 Agent 实时负载，脚本算不准（本轮 27 均分被最弱节点截断即为此） |
| 什么时候停 | TestSpec `acceptance.stopWhen`（执行期只读） | 防止 Agent 中途放宽 |
| 这份数据算不算数 | `evidence.data_quality` | 与脚本解耦，报告只认这个 |
| 数字怎么排版 | `report.build` | 报告不参与判定 |

**验收标准**：把 `tools` 目录整个移走，Agent 仍能用 MCP 工具跑完三环境全部六个场景。做不到，说明还有逻辑留在脚本里。

---

## 11.2 一次完整 Agent 执行的时序（以"103 最大在线 450 档"为例）

```text
[Agent]  env.list                → 拿到 env-103 / 端口契约 10021+10022 / allow_load=true
[Agent]  env.validate            → 校验通过（CSV 20k 有效、证书有效、Agent 28/29/30 归属正确）
[Agent]  agent.list              → 28/29/30 online，内存基线 31G/31G/31G，当前 pools=0
[Agent]  plan.create(spec, 450)  → runtime_plan：3 Agent 分片、阶梯 [200,400,450]、
                                    判停线 CPU>=90%/err>1%/ready 两档不增长、预算 20min
[人/策略] 确认 runtime_plan       ← 关键卡点：先看计划再执行
[Agent]  run.apply(plan_id)      → 申请 env-103 租约成功，state=queued → running
[Agent]  run.watch(cursor)       → 持续收事件：stage=ramp alive=312 → 414，target=450
                                    450 档稳定后 ready 停在 414，未再增长（本轮实测值）
[Manager] 判停                   → stop.reason=TARGET_UNREACHED
                                    （若期间出现 ENV_CPU>=90 连续 2 次，则 reason=ENV_CPU）
[Agent]  run.finalize            → 清池 pools=0、停 iperf3/mock、写 evidence.json
[Agent]  evidence.get            → data_quality.valid=true
                                    verdict=fail（450 档只到 414，错误率 0.83% 但未达目标）
[Agent]  report.build(matrix_id) → 三环境对比 docx
```

时序里三个"不能省"的点：

1. `plan.create` 与 `run.apply` 之间必须有一次人工/策略确认——本轮 104 的三次 1000 档尝试，本质就是跳过这一步导致阈值不合适却已起压。
2. `run.watch` 而不是轮询 `run.status`：事件流带 `cursor`，断线可续，不会漏掉"红线触发的那一秒"。
3. `run.finalize` 必须在 `evidence.get` 之前——证据包里要包含清理结果（`pools=0`），否则下一环境可能被残留污染。

---

## 12. 分阶段实施

### P0：让"正确"成为默认（1–2 天）

> 排序不能颠倒：**先让"正确配置"成为默认值，再谈工具层**。否则 MCP 工具会把错配置执行得又快又稳。

1. 修 G1/G2 端口脏值迁移与硬校验，补单测；
2. `acceptanceTask.ts` 补 `contractCompliant` / `strictContract`（G8），端口不符直接拒绝；
3. 构建产物过期检测（`bundle_built_at` 注入 + 页面横幅 + 阻止执行）；
4. 新增 `internal/contract`，把 `tools/perf_contract.js` 下沉为 Go 单一实现，前端经 `/api/contract` 读取；
5. `internal/testspec` 加 `strictContract` 校验（端口/阶梯/判停线/单位）；
6. 固化 `evidence.json` schema（先用于现有脚本产物）；
7. 环境级租约（可先文件锁实现）。

验收：

1. 页面新开、旧缓存、导入旧项目 JSON 三种情况下，iperf 都显示 10021、Mock 都显示 10022；
2. `dist` 过期时页面直接阻止执行，不再"静默跑旧逻辑"；
3. `strictContract` 模式下端口不符时 `plan.create` 失败并指明契约；
4. 自定义端口（非验收模式）仍可保存，不被反复改写。

### P0 实施记录（2026-10-22）

本轮只做零影响改动（Manager 与 GUI 进程未重启，压测现场未中断），已完成：

| 项 | 落点 | 验证 |
|---|---|---|
| 契约单一实现（Go） | 新增 `internal/contract/contract.go`：环境、施压 Agent、端口、阶梯、红线、版本号 | `go test ./internal/contract/` 7 项通过 |
| TestSpec 严格校验 | `internal/testspec`：新增 `execution.strictContract`，校验环境、场景、阶梯、端口 | `go test ./internal/testspec/` 9 项通过 |
| 前端契约端口校验 | `gui-modern/src/acceptanceTask.ts`：`contractCompliant` / `problems` / `assertAcceptanceServicePorts` | `vitest` 79 项通过（acceptanceTask 69 + storage 10） |
| 页面契约提示 | `AcceptanceTaskView.tsx`：Mock 端口下方直接列出"应为 10021/10022" | `tsc -b` 通过 |
| 构建过期检测 | `vite.config.ts` 注入构建时间与源码 mtime；`BuildFreshnessBanner` 在页头提示 | `vitest` 5 项 + `tsc -b` 通过 |

第二批（同日，仍为零影响）：

| 项 | 落点 | 验证 |
|---|---|---|
| 契约对外暴露 | `GET /api/contract` 返回 `internal/contract.Snapshot()` | 独立实例实测返回 3 环境 / 3 Agent / 端口 10021+10022 |
| 环境租约 | `lease.go`：`/api/runs/lease`、`/renew`、`/release`、`/list`；按环境加锁、TTL 30 分钟、冲突 `409 LEASE_HELD` | 13 项单测 + 真实进程实测"第二个 Run 拿到 409 并带持有者" |
| Evidence 契约 | `evidence.go`：`/api/runs/evidence`、`/upsert`，落 `runs/<run_id>/evidence.json` | 9 项单测；实测非法端口（10022/10027）返回 400 且不落盘 |
| CLI 严格模式 | `sdp-perf validate/run --strict-contract` | 编译通过，复用 testspec 校验 |
| 脚本侧防漂移 | `tools/perf_contract.js` 增加 `assertMatchesGoContract()` | 比对端口/阶梯/Agent/版本，不一致即报出差异 |
| 页面执行闸门 | 并发连接/新建连接启动前调 `assertAcceptanceServicePorts`，不合规直接拦截；吞吐入口对非契约端口给出明确告警 | `vitest` 631 项通过 |

尚未落地 / 已知问题：

1. **运行中的 Manager 仍是旧二进制**。新接口（`/api/contract`、`/api/runs/*`）已通过独立实例 `18091` 验证，但要生效需重启 `quic-agent-manager`（当前 PID 33712，13:03 启动）。
2. **存量测试失败（与本次无关）**：`TestOnlineInstallTransfersOnlyChangedComponents` 期望每个组件只下载 1 次，而 10/21 的 `bundle_install.go` 给 curl 加了 `--retry 6`，失败场景下请求数变成 7。属于既有改动与既有断言的冲突，未修改。
3. GUI 仍是 `vite dev`；构建过期横幅只在 `dist` 运行时才有比对基准，dev 下不误报。
4. Run 状态机（created→planned→queued→running→finalized）与 MCP 工具层尚未实现，属于 P1。

### P1：工具层最小闭环（3–5 天）

1. `cmd/sdp-perf-mcp` 实现 `env.*`、`agent.list`、`plan.create`、`run.apply/status/stop/finalize`、`evidence.get`；
2. Manager 新增 `/api/runs/*`（状态机 + 租约 + 事件）；
3. `run.finalize` 强制清池/停服务，产出 Evidence。

验收：一个 MCP Client 用 6 个工具完成"103 最大在线 450 档"全流程，且 `run.stop` 后 `pools=0`。

### P1 实施记录（2026-10-22，第一批：Run 状态机 + 生命周期）

本批仍是零影响改动：Manager 进程（PID 33712）与 GUI 压测现场未重启、未中断。

| 项 | 落点 | 关键设计 | 验证 |
|---|---|---|---|
| 执行计划（加权分片） | 新增 `internal/runplan/runplan.go`：`Build(document, agents, runID)` → `Plan` + `workload.Plan` | 分片按节点权重而非平均；余数给最重节点；吞吐类场景**强制单 Agent**（多 Agent 聚合测的是施压机）；`DocumentHash` 作为计划身份 | `go test ./internal/runplan/` 9 项 |
| Run 状态机 | 新增 `run_state.go` | 闭环状态集 `created→planned→queued→running→stopping→stopped/failed/completed→finalized`；终态只能进 `finalized`，禁止 `planned→completed` 跳步（会跳过清池） | `run_state_test.go` 8 项 |
| Run 持久化 | 新增 `run_store.go` | 一个 Run 一个 `runs/<run_id>/run_state.json`；`IdempotencyKey(specHash, environment, slot)`；`FreezeGuard` 禁止执行期改阈值 | `run_store_test.go` 10 项 |
| 生命周期编排 | 新增 `run_lifecycle.go` | `applyRun` 顺序固定：先抢环境租约 → `queued` → 逐 Agent 派发 → `running`；派发失败释放租约并置 `failed`，不留"看起来还在跑"的状态 | `run_handlers_test.go` 16 项 |
| 派发复用 GUI 同一路径 | `dispatchRun` / `buildRunShardRequest` / `callAgent` | 派发走 `/api/mixed/start`，帧结构与页面一致，避免出现第二套执行路径 | 同上 |
| 停止与终态 | `stopRun` / `stopRunJobs` | `stop` **必须带 reason**，写入 `stop_reason` 作为判停证据 | 同上 |
| 终态清理 | `finalizeRun` | 先校验已处于终态 → 逐 Agent 读池列表并 release → 停 Mock → 释放租约 → `finalized`；可重复调用，每步容忍"已清理" | 同上 |
| HTTP 接口 | 新增 `/api/runs`（创建+计划）、`/api/runs/apply`、`/status`、`/stop`、`/finalize`；`main.go` 注册 | 创建幂等：同 `IdempotencyKey` 重放返回 `duplicate:true`；仅 `planned` 可 apply | `run_handlers_test.go` 16 项 |
| Spec 哈希去空白 | `HashSpec` 增加 `canonicalJSON` 回退 | 修复：原先 `testspec.Parse` 失败即哈希原始字节，导致仅换行不同就产生新 Run 身份（幂等失效） | `TestHashSpecIgnoresWhitespace` 通过 |

本批验证基线：

```
rtk go build ./...                                            → Success
rtk go test ./internal/... ./cmd/sdp-perf/ ./cmd/quic-agent-manager/ → 461 passed / 3 failed / 2 skipped
```

其中 3 项失败 = 1 个真实缺陷（上述 `HashSpec`，已修）+ 2 项存量 `TestOnlineInstallTransfersOnlyChangedComponents`（`--retry 6` 与"每组件只下载 1 次"断言冲突，与本届无关）。

仍未落地：

1. **运行中的 Manager 仍是旧二进制**，`/api/runs/*` 需重启后生效（重启会中断压测现场，故未做）。
2. ~~`events.jsonl` 事件流与 `run.watch` 长轮询未实现~~ **已完成，见下一节**。
3. ~~`cmd/sdp-perf-mcp` 工具层未实现~~ **已完成，见下一节**。

### P1 实施记录（2026-10-22，第二批：事件流 + MCP 工具层）

仍为零影响改动：压测现场（Manager 18081 / GUI 5178）未重启、未中断；全部真实链路验证跑在独立实例 `:18092` + 独立数据目录，验证后已清理。

| 项 | 落点 | 关键设计 | 验证 |
|---|---|---|---|
| 事件流 | 新增 `run_events.go`：`runs/<run_id>/events.jsonl` | 每次状态迁移追加一行；`seq` 单调且**进程重启后从文件续号**（否则游标会跳事件）；写失败不回滚状态（状态已落盘，丢事件可恢复，丢状态不可） | 6 项单测 |
| 事件发射挂点 | `RunStore.emitLocked`：在 `Create`/`Update` 内、持久化之后发射 | 只发射本次新增的 `history` 片段，避免同一迁移重复发事件 | `TestRunStoreEmitsEventPerTransition` |
| `run.watch` 长轮询 | 新增 `run_watch.go`：`GET /api/runs/watch?run_id&cursor&timeout_ms` | 有事件 / 已 settled / 超时三者任一即返回；超时返回**空批次**而非错误，调用方直接续看；`timeout_ms` 上限 60s | 4 项 handler 测试 |
| MCP 传输 | 新增 `cmd/sdp-perf-mcp`：stdio（每行一条 JSON-RPC）+ HTTP `/mcp` | 零新增依赖，手写 JSON-RPC 2.0；**stdout 只走协议，日志一律 stderr**（否则污染流） | stdio 多请求 + HTTP 实测 |
| 工具面 | 12 个工具：`env.list`、`env.validate`、`agent.list`、`plan.create`、`run.apply`、`run.status`、`run.watch`、`run.stop`、`run.finalize`、`evidence.get`、`evidence.upsert`、`diag.collect` | 全部转发 Manager，**不直连 Agent**；刻意不提供 `shell.exec` / `agent.raw_request` / 执行期改 spec | `TestToolsListIsClosedAndExcludesShell` |
| 参数严格性 | `validateArguments` | 未知参数直接拒绝：把 `environment` 拼错成 `enviroment` 会静默落到默认值，是这类工具最典型的静默错误 | `TestUnknownArgumentIsRejected` |
| 错误口径 | `errorResult` + `retryable(code)` | `LEASE_HELD` / `MANAGER_UNREACHABLE` 可重试；契约违规**永不可重试**；`run.finalize` 若 `pools_failed>0` 返回 `CLEANUP_INCOMPLETE` 而非成功 | 3 项错误映射测试 |
| 判停证据 | `run.stop` 强制 `reason`（MCP 侧 schema 与 Manager 侧双重校验） | 停止原因写入 `stop_reason` 并随 Run 落盘，报告可直接引用 | `TestRunStopRequiresReason` |

本批验证基线：

```
rtk go build ./...                              → Success
rtk go test ./cmd/sdp-perf-mcp/                 → 18 passed
rtk go test ./cmd/quic-agent-manager/ -run 'TestEventLog|TestRunWatch|TestHashSpec|TestRun|TestEvidence|TestLease' → 37 passed
rtk go test ./internal/runplan/ ./internal/contract/ ./internal/testspec/ → 43 passed（4 包合计）
```

真实链路实测（独立实例 `:18092`，验证后已清理）：

1. `GET /api/contract` 返回 `v5-2026-10-21`、3 环境、3 Agent、端口 10021/10022；
2. MCP stdio 完成 `initialize` → `notifications/initialized` → `env.list` → `env.validate`，`ok=true`、`problems=[]`；
3. 无注册 Agent 时 `POST /api/runs` 返回 **503 `no online Agent can generate load for this run`**，不生成假计划。

尚未落地：

1. **Manager 仍需重启**才能让 `/api/runs/*` 与 `/api/runs/watch` 在生产实例生效（PID 33712）。
2. `report.build`（Evidence → docx）、`matrix` 串行编排属 P2。
3. `diag.action`（受控自愈）属 P3；当前只提供只读的 `diag.collect`。

### P2：矩阵与报告（3–5 天）

1. `matrix` 串行编排 + 冷却；
2. `report.build` 从多份 Evidence 生成三环境对比 docx；
3. 结论只允许 `pass/fail/undetermined`，`undetermined` 必须给原因。

验收：一条矩阵 Run 产出三环境对比报告，数字与 `evidence.json` 完全一致。

### P2 实施记录（2026-10-22，零影响）

| 项 | 落点 | 关键设计 | 验证 |
|---|---|---|---|
| 无模板 docx 写出 | 新增 `internal/docxbuild`（约 400 行，零新依赖，`archive/zip`） | 证据驱动报告没有"人写的模板"可回填，因此从零生成 OOXML；只产出 Word 必需部件；`xmlEscape` 额外剥离 XML 非法控制字符（日志片段里的一个 `0x00` 会让整份文档打不开） | 11 项 |
| `report.build` | 新增 `report_build.go`：`POST /api/reports/build` | **只接受 `run_ids`，不接受调用方传入的任何数字**；逐个校验 `IsDirty()` 与 evidence 是否存在；落盘到 `<work-dir>/reports` 并返回路径 | 10 项 |
| 结论口径 | 同上 | 只允许 `pass/fail/undetermined`；`data_quality.valid=false` 强制降级为 `undetermined`；缺指标输出 `undetermined` 而不是 `0`（0 是测量值，缺失不是） | `TestMissingMetricReadsUndeterminedNotZero` |
| 表格列宽 | `docxbuild.TableWidths` | 两列明细表若等宽，"CPU 均值 (%)" 会换行导致标签与数值错位；改为显式 `tblGrid + tcW + tblLayout=fixed` | `TestTableWidthsEmitMatchingGridAndCells` |
| 中文呈现 | `metricLabel` / `stopReasonLabel` | 交付文档不能出现 `max_online_users`、`CONTROL_ERROR` 这类内部标识；原始代码在 `evidence.json` 中保持不变，仅做展示层映射 | `TestMetricLabelsAreHumanReadable`、`TestStopReasonCodesGainChineseLabels` |
| 数值精度 | `trimFloat` | 同一列必须同精度：`51.50` 与 `87` 并列会被读成不同精度来源；统一去掉无意义尾零 | `TestNumberFormattingIsConsistent` |
| 矩阵串行编排 | 新增 `matrix.go` / `matrix_api.go`：`/api/matrices{,/apply,/status,/stop}` | 环境顺序强制按契约（103→104→27），不可由调用方打乱；重复环境直接拒绝；每步"计划→执行→等终态→finalize"；环境间冷却默认 120s、下限 30s（TIME_WAIT 与池释放需要时间） | 14 项 |
| 断点续跑 | `matrixRunID(matrixID, environment)` | 每环境 Run ID 由矩阵 ID 派生且稳定：重跑不会在同一被测端起第二份压力；已完成环境直接复用 | `TestMatrixRunIDIsStableAndDistinct` |
| 卡死保护 | `awaitRun` | 等待上限 = 计划时长×2 且不低于 20 分钟；超时先 `stop` 再报失败，不带着上一环境的压力切下一个 | `TestAwaitRunStopsOnCancellation` |
| 报告收尾 | `buildMatrixReport` | 三环境跑完才生成报告；只收 finalized + 有 evidence 的 Run | 见真实链路验证 |
| MCP 扩面 | 新增 `tools_report.go`：`report.build`、`matrix.create/apply/status/stop` | 工具数 12 → 17；`matrix.stop` 同样强制 `reason` | 23 项 |

本批验证基线：

```
rtk go build ./...                                   → Success
rtk go test ./internal/docxbuild/                    → 11 passed
rtk go test ./cmd/sdp-perf-mcp/                      → 23 passed
rtk go test ./cmd/quic-agent-manager/ -run '<本批>'  → 83 passed
```

真实链路验证（独立实例 `:18093`，用 10/21 的三环境真实实测值灌入 Evidence，验证后清理）：

1. 3 份 Evidence（103=414 / 104=984 / 27=1500 最大在线）→ `POST /api/reports/build` 返回 200，落盘 5,803 字节 docx；
2. Word 打开正常：4 页、18 段落、10 张表，标题层级被识别为 Title/Heading 1/Heading 2/Caption；
3. 逐页目视核对后发现并修掉 3 个真实缺陷（未翻译指标名、精度不一致、两列等宽导致换行错位），修复后重新出图确认。

样例产物（供后续对比格式基线）：`results/摸底报告/agent化验证/SDP三环境摸底_证据驱动报告样例.docx`。

仍未落地：

1. Manager 仍需重启才生效（PID 33712）。
2. 矩阵的"分级加压"目前仍由各 Agent 侧按 spec 执行，矩阵只负责环境编排；若要"每档达标才进下一档"的自动阶梯，需在 Agent 侧上报 attempt 后再回到矩阵决策，属 P3。

### P2 上线与联调（2026-10-22 19:00）

**Manager 已重启并上线新接口**（旧 PID 33712 → 新 PID 59288）。

| 项 | 内容 |
|---|---|
| 备份 | `quic-agent-manager.exe.bak-20261022-1900` |
| 启动参数 | 与原进程完全一致，额外补 `-license D:\性能脚本优化\quic-loader\dist\license.dat` |
| 重启前置检查 | 三台 Agent 的 `wireguard/pools` 均为空（`{"pools":[]}`），确认无残留客户端池 |
| 上线后验证 | `/api/contract`、`/api/runs/status`、`/api/matrices/status` 均 200；MCP 17 个工具可用；28/29/30/103/27 在线 |

**重启过程中踩到的坑（已记录，避免复发）：**

1. **`-license` 不能省**。原进程命令行里没有该参数，是因为它的工作目录是 `quic-loader`，`license.dat` 按相对路径解析；一旦换了工作目录就会报 `license file not found: license.dat`。以后重启一律显式传 `-license`。
2. **`Start-Process` 起的进程会被父 shell 回收**。用 `-PassThru` 启动后 `HasExited=True`；改用 `[System.Diagnostics.Process]::Start` + 重定向日志才稳定常驻。启动失败时一定要读 `RedirectStandardError` 的内容，否则只能看到"进程没了"。
3. **启动瞬间 `agents.json` 可能被占用**。日志出现一次 `persist agent store ... Access is denied`（杀毒/索引扫描导致），随后自行恢复且无 tmp 残留。若持续复现，需排查文件占用而非改代码。

**联调中发现并修复的真实缺陷（严重）：**

`resolveRunAgents` 自动选 Agent 时把**被测端自己**（103/104/27）也当成了施压机。联调时 600 目标的计划被切成 5 片：28/29/30 + 103 + 27。

- 影响：被测端用自己的 CPU 压自己，测出来的是"剩余算力"而不是"承载能力"；且三环境核数不同（16C/8C/32C），这个偏差会直接污染对比结论。
- 修复：新增 `isSystemUnderTest(host)`，自动选 Agent 时排除契约内的三个被测端（显式指定仍允许，便于特殊场景）。
- 验证：同一份 600 目标 spec，修复后分片为 `10.19.240.28 / .29 / .30` 三片，每片 200。
- 单测：`TestResolveRunAgentsExcludesSystemUnderTest`、`TestIsSystemUnderTestMatchesContractHosts`。

> 教训：Agent 列表里同时存在"施压机"和"被测机"，仅凭 `capabilities` 判断可施压是不够的——被测机也装了 Agent、也上报 `client_runtime`。**必须用契约里的环境清单做排除。**

已知环境问题：104（`10.19.174.104`）自 18:12 起离线，报 `reverse Agent session heartbeat timed out`，重启 Manager 后仍未恢复，需单独排查该机 Agent 进程。

### P3：自愈与长稳（5–7 天）

1. 错误分类 + playbook 固化到工具返回值（`retryable`、`next_actions`）；
2. `diag.action` 接入自动处置（仅限白名单，且需策略开启）；
3. 断线重连、离线队列、审计回放。

验收：注入 Agent 掉线/端口占用/etcd 告警三类故障，Agent 能自愈或在 1 次交互内说明阻塞点。

### P3 实施记录（2026-10-23，第一、二项已落地）

| 项 | 落点 | 关键设计 | 验证 |
|---|---|---|---|
| 错误码 + playbook | `cmd/sdp-perf-mcp/server.go` `nextActions(code)` | 每个错误码除 `retryable` 外返回 `next_actions`，直接指名下一步该调哪个工具；避免"失败后无限重试"或"自己发明绕过路径" | `TestErrorsCarryNextActions`、`TestErrorPayloadIncludesNextActions` |
| 受控自愈工具 | `cmd/sdp-perf-mcp/tools_diag.go` `diag.action` | 按 Agent id 派发到 `reverse://<id>/api/diag/action`，只走反向通道；写操作缺 `reason` 在本地即拒，不产生半成品审计 | 5 项工具级测试 + 真实 Manager 端到端 |
| 动作白名单单一实现 | 新增 `internal/diagaction` | Agent 的 `diagActionKinds` 由该包派生，MCP 用同一包做前置校验；两处清单不可能漂移 | `internal/diagaction` 4 项测试 |
| MCP 注册 | `C:UsersAdministrator.codexconfig.toml` | 以 stdio 方式注册 `sdp_perf` | `initialize` 返回 18 tools，`tools/list` 含 `diag.action` |

真实链路验证（Manager `127.0.0.1:18081` 在线）：

1. `diag.action` 写操作缺 reason → 本地 `CONFIG_INVALID`，Manager 未收到请求；
2. `port_probe` @ `10.19.240.28` → `listening=true`，`audit_id=act-20261023-181207-9713`；
3. `container_list` @ `10.19.174.103` → 返回 11 个容器；
4. `service_status` @ `10.19.174.103 / xd-sdp-admin` → `status=running exit=0 restarts=0 health=healthy`；
5. 对不存在的容器 → `isError=true` 且 message 明确，未误判为工具故障。

仍未落地：断线重连、离线队列、审计回放（P3 第 3 项）。

---

## 13. 验收清单

| # | 要求 | 证据 |
|---|---|---|
| 1 | Agent 不接触 shell，仅用工具完成全流程 | MCP 调用日志（无 `shell.exec`） |
| 2 | 重发 `run.apply` 不产生第二个 Run | 同 `idempotency_key` 返回同 `run_id` |
| 3 | 同环境不能并发压测 | 第二次 `apply` 返回 `409 LEASE_HELD` |
| 4 | 任何终态都清池 | `finalize` 后 `pools=0`、`running=0` |
| 5 | 端口错误无法进入执行 | 脏配置下 `plan.create` 失败并指明契约 |
| 6 | 数据不足不出 pass | 人为制造采样缺口 → `undetermined` |
| 7 | 报告数字可追溯 | 抽查 3 个数字，均能在 `raw/` 或 `metrics.parquet` 找到 |
| 8 | 失败可解释 | 每类错误都有 `code + retryable + next_actions` |
| 9 | 修复可审计 | `diag.action` 有 `reason` 与审计记录 |
| 10 | 三环境方法一致 | 同一 TestSpec 矩阵执行，阶梯/端口/判停线相同 |
| 11 | 能力不依赖脚本目录 | 把 `tools/` 移走后，MCP 工具仍能跑完六个场景 |

---

## 14. 明确不做

- 不做"自然语言直接生成压测脚本"：TestSpec 仍是结构化契约，自然语言只用于填参。
- 不做 Agent 自主改判停线：阈值变更必须新 Spec + 留痕。
- 不做 MCP 直连被测端：跨网段只走 Manager 反向通道。
- 不做通用插件市场：先把手头 6 个专项做扎实。
- 不用 Agent 替代人工验收签字：Agent 出证据与建议，结论责任仍在人。

---

## 15. 一句话总结

**把"我这次怎么跑的"变成"任何人都能重跑的计划 + 任何人都能核对的证据"。**
Agent 化不是让 AI 更自由，而是把自由度收敛到工具契约里，让每一次压测都可计划、可中断、可清理、可追溯、可对比。




