# sdp-perf-mcp 使用说明

> 端口说明：Manager 默认端口已从 `18081` 调整为 `60443`，示例中的地址请按实际部署替换。

面向 AI Agent 的性能压测工具层。它只做三件事：**校验契约、驱动 Run、取证据**。

## 1. 启动

```powershell
# 构建
go build -o sdp-perf-mcp.exe ./cmd/sdp-perf-mcp/

# stdio（推荐给 MCP Client，如 Codex / Claude Desktop）
.\sdp-perf-mcp.exe -manager http://127.0.0.1:18081

# streamable-http（推荐给远程或长驻 Agent）
.\sdp-perf-mcp.exe -manager http://127.0.0.1:18081 -listen 127.0.0.1:18089
```

HTTP 模式端点：`POST /mcp`（JSON-RPC 2.0）、`GET /healthz`。

> **前置条件**：Manager 必须是含 `/api/runs/*` 的新二进制。旧实例上这些接口返回 404。

> 想让 DeepSeek / Claude / 自研 harness 也用上这套工具，见 [sdp-perf-mcp接入指南.md](./sdp-perf-mcp接入指南.md)。

```powershell
# DSH 等会把点号替换成下划线的宿主，加这个参数让工具名稳定
.\sdp-perf-mcp.exe -manager http://127.0.0.1:18081 -tool-name-style underscore
```

## 2. 可用工具

| 工具 | 用途 | 关键约束 |
|---|---|---|
| `env.list` | 3 个环境 + 3 个 Agent + 固定端口 + 阶梯 + 红线 | 每次执行前先看 |
| `env.validate` | 校验环境/场景/阶梯/端口 | 返回 `ok` 与逐条 `problems` |
| `agent.list` | Agent 在线情况与可施压能力 | 返回 `agents_missing` |
| `plan.create` | 冻结 spec 并计算加权分片 | 不启动压力；同 spec 重放返回 `duplicate` |
| `run.apply` | 抢租约 → 派发 → running | 环境被占返回 `LEASE_HELD` |
| `run.status` | 单个 Run 或列表 | `dirty=true` 不得进报告 |
| `run.watch` | 游标长轮询事件流 | 超时返回空批次，不是错误 |
| `run.stop` | 停止 | **`reason` 必填**，成为判停证据 |
| `run.finalize` | 清池 + 停 Mock + 释放租约 | 可重复调用；`pools_failed>0` 报错 |
| `evidence.get` | 读证据包 | 无效数据自动降级为 `undetermined` |
| `evidence.upsert` | 写证据包 | 非法端口/verdict 拒写 |
| `diag.collect` | 只读诊断上下文 | 卡住时先看这个 |
| `diag.action` | 受控诊断/修复（白名单） | 写操作必须带 `reason`；容器写还要 `expected_state`；非幂等 |
| `report.build` | 由证据包生成 docx 对比报告 | 只收 finalized + 有 evidence 的 Run |
| `matrix.create` | 登记三环境串行对比 | 顺序强制 103→104→27 |
| `matrix.apply` | 启动串行走查 | 每环境"计划→执行→等终态→finalize" |
| `matrix.status` | 查看当前环境/已完成 Run/报告路径 | - |
| `matrix.stop` | 停止走查 | **`reason` 必填**，先停当前 Run 再返回 |

**刻意不提供**：`shell.exec`、`agent.raw_request`、执行期改 spec。这三项会绕过租约与证据契约。

### 2.1 `diag.action` 的动作白名单

白名单是**单一实现**（`internal/diagaction`），Agent 与 MCP 共用同一份清单，不会出现"工具提供了、Agent 却不认"。

| 类别 | 动作 |
|---|---|
| 只读（无需 reason） | `container_list`、`container_status`、`container_logs`、`container_inspect`、`service_status`、`service_logs`、`port_probe`、`etcd_status`、`http_probe`、`http_probe_in`、`container_read`、`container_spec`、`tcp_probe` |
| 写操作（必须 reason） | `container_start`、`container_restart`、`container_stop`、`service_start`、`service_restart`、`service_stop`、`compose_up`、`etcd_compact`、`etcd_defrag`、`etcd_disarm` |

容器写操作还必须提供 `expected_state=running|exited|paused`。`service_*` 是兼容别名，
内部统一映射到 `container_*`，不会绕过任何安全检查。

安全前提：

1. HTTP `/mcp` 必须携带 `Authorization: Bearer <SDP_MCP_HTTP_TOKEN>`。
2. MCP 调 Manager 的控制路径必须携带 `SDP_MCP_MANAGER_TOKEN`。
3. 容器写能力默认关闭，Manager 需显式启动参数 `-allow-container-writes`。
4. 只允许操作已映射到 103/104/27 的 SDP 宿主容器。

五条硬约束：

1. **动作名先校验**：不认识的动作用 `CONFIG_INVALID` 在本地拒掉，不会发到主机上试。
2. **写操作先校验 reason**：缺 reason 的请求同样在本地拒绝，审计日志里不会出现半成品尝试。
3. **只走反向通道**：按 Agent id 派发到 `reverse://<id>/api/diag/action`，不直连被测网段。
4. **运行中硬拦截**：目标环境存在 `running` Run 时返回 `RUN_ACTIVE`，不执行 Docker 写命令。
5. **状态匹配才执行**：Agent 写前校验 `expected_state`，写后验证目标状态；不匹配分别返回 `STATE_CONFLICT` / `VERIFY_FAILED`。

写操作在真正执行前先落一条 `pending` 审计，执行后用同一个 `audit_id` 落完成/失败记录。
审计不可写时失败关闭，不执行 Docker；执行后审计失败会返回 `audit_error`，不能视为完整成功。

## 3. 一次完整执行

```text
env.list              → 确认 103/104/27、28/29/30 在线、端口 10021/10022
env.validate          → 确认 specialty 与阶梯未被改过
plan.create           → 拿到 run_id 与 shards（27 环境按 300/600/600 加权）
run.apply             → 抢租约并派发
run.watch (循环)      → cursor 递增；settled=true 退出
run.stop              → 仅在需要提前停止时，必须给 reason
evidence.upsert       → 写入本次证据（含 attempts、redline 命中记录）
run.finalize          → 清池；确认 pools_failed=0
evidence.get          → 复核 verdict
```

## 4. 错误码与处置

| `error` | `retryable` | 处置 |
|---|---|---|
| `LEASE_HELD` | true | 等前一个 Run finalize，或用 `run.status` 查持有者 |
| `MANAGER_UNREACHABLE` | true | 检查 Manager 进程与端口 |
| `AGENT_UNAVAILABLE` | true | `agent.list` 看 `agents_missing`，恢复 Agent 后重试 |
| `INVALID_REQUEST` / `INVALID_SPEC` / `INVALID_EVIDENCE` | **false** | 契约问题，重试无用，先修参数 |
| `CLEANUP_INCOMPLETE` | false | 有池未释放，必须查明后再切环境 |
| `UNAUTHORIZED` | false | 检查 HTTP MCP 或 Manager 控制令牌 |
| `WRITE_DISABLED` | false | 当前未开启容器写能力 |
| `TARGET_UNRESOLVED` | false | 目标 Agent 未映射到 SDP 宿主 |
| `RUN_ACTIVE` | true | 先停止/结束运行中 Run，再重试写操作 |
| `STATE_CONFLICT` / `VERIFY_FAILED` | false | 重新读取容器状态，确认变更窗口与容器健康 |
| `AUDIT_FAILED` / `audit_error` | false | 修复 Agent 审计目录权限；没有完整审计不得视为成功 |

每个错误返回除 `error` / `message` / `retryable` 外，还带 `next_actions`（字符串数组），
直接给出下一步该调哪个工具、该看哪个字段。样例：

```json
{
  "error": "LEASE_HELD",
  "message": "103 is held by run-a",
  "retryable": true,
  "next_actions": [
    "run.status --environment <env>: identify the run holding the lease",
    "wait for that run to reach a terminal state and run.finalize it",
    "do NOT start a second run against the same environment"
  ]
}
```

## 5. 三条铁律

1. **先计划后执行**：没有 `plan.create` 的 Run 不允许 `apply`。
2. **执行期不放宽阈值**：`FreezeGuard` 在 `queued/running/stopping` 拒绝改 spec。
3. **终态必须 finalize**：`stopped/failed/completed` 未 finalize 即为 `dirty`，不得进入报告。

## 6. 已知限制

- 本适配器不含压测逻辑，所有数据来自 Manager 与 Agent，不自行计算指标。
- `diag.action` 只覆盖固定白名单，不含任意 shell、任意 Docker 参数或容器重建；动作清单变更需同时改 `internal/diagaction` 与其测试。
- 矩阵负责环境编排；"每档达标才进下一档"的自动阶梯仍由 Agent 侧执行 spec 决定。
- 吞吐类场景强制单 Agent（多 Agent 聚合测的是施压机）。

## 7. 一次三环境矩阵执行

```text
env.list                       → 确认三环境与 28/29/30 在线
matrix.create                  → 传入 spec（environmentRef 会被逐环境覆盖）
matrix.apply                   → 开始串行：103 → 冷却 → 104 → 冷却 → 27
matrix.status                  → 轮询 current 与 runs
（完成后）
report.build                   → 拿 run_ids 生成 docx（矩阵结束时会自动生成一份）
```

矩阵结束会自动在 `<work-dir>/reports` 落一份 docx，路径见 `matrix.status` 的 `report_path`。
