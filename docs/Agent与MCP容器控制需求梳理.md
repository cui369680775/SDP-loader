# 内置 Agent 与 MCP 控制 SDP 宿主容器需求梳理

> 状态：首版实现完成，201/202 Agent 联调及 104 Manager/MCP 全链路验收通过  
> 日期：2026-11-02  
> 范围：内置 Agent、`sdp-perf-mcp`、`quic-agent-manager`、`quic-remote-agent`  
> 结论：复用现有 `diag.action` 与反向通道，只增加受控 Docker 容器能力；不开放任意 shell、任意 Docker 参数或容器管理页面。

## 1. 范围与证据边界

### 1.1 需求目标

压测异常时，内置 Agent 或外部 MCP Agent 需要排查被测 SDP 宿主上的 Docker 容器，包括资源限制、网络模式、重启策略、健康状态和日志；在明确授权后，可对指定容器执行启动、停止、重启。操作必须可授权、可拦截、可审计，不能因 MCP 开放而形成未鉴权的远程命令执行能力。

### 1.2 已确认决策

| 事项 | 决策 |
|---|---|
| 控制对象 | 被测 SDP 宿主上的 Docker 容器，不是压测 Agent 自身的 Docker |
| 调用入口 | 内置 Agent 与外部 MCP 共用 `diag.action` |
| 页面范围 | 不新增独立容器管理页面，复用现有 Agent 审批卡片 |
| MCP 写权限 | 允许，但必须经过服务授权、显式写开关和 Manager 二次校验 |
| 运行中 Run | 容器写操作直接拦截并提示，不静默执行 |
| 权限模型 | 不做操作者账号、角色或按动作分配的 RBAC |
| 兼容性 | 保留 `service_start`、`service_stop`、`service_restart` 等别名 |
| 首版配置变更 | 查询配置摘要；不开放任意 Compose 文件编辑、容器重建或宿主文件修改 |

### 1.3 证据边界

- 本文以当前仓库源码静态复核为准。
- 本次未执行 Graphify：仓库无可用图谱文件，环境中 `graphify` 可执行文件不可用。
- 2026-11-02 已在 `192.168.91.201` 验证 Docker 只读查询、同版本 Bundle 热更新、`NOT_FOUND` 和审计路径；在 `192.168.91.202` 验证 Agent 直连的完整容器生命周期；在映射宿主 `10.19.174.104` 验证 Manager/MCP 完整正向链路、兼容别名和运行中 Run 硬拦截。
- 改造前 `sdp-perf-mcp` HTTP 服务没有调用者鉴权；首版已增加服务令牌、Manager 内部凭据和默认关闭的容器写开关。

## 2. 现状与问题

### 2.1 现有调用链

```mermaid
flowchart LR
    A[内置 Agent] --> C[sdp-perf-mcp]
    B[外部 MCP Agent] --> C
    C -->|Manager API| D[quic-agent-manager]
    D -->|reverse://agent-id| E[quic-remote-agent]
    E -->|固定 argv| F[Docker daemon]
    E -->|JSONL| G[Agent 审计]
```

现有 `service_start`、`service_stop`、`service_restart` 实际执行的是 `docker start/stop/restart <容器名>`，不是 systemd 操作。动作白名单定义于 `internal/diagaction/actions.go`，MCP 和 Agent 共用该表。

### 2.2 改造前能力与缺口

| 领域 | 现状 | 缺口 |
|---|---|---|
| 容器查询 | 有 `container_list`、`service_status`、`container_spec`、`service_logs` | 返回偏文本，缺少统一结构化状态；部分能力命名不一致 |
| 生命周期 | 有 `service_start/stop/restart` | 缺少 `expected_state`、写前状态校验和写后目标状态校验 |
| 目标定位 | 按 Agent 注册信息选择目标 | 没有区分压测 Agent 与 SDP 宿主 Agent，不能证明操作落在被测宿主 |
| 运行冲突 | Run 记录按 `Environment` 关联被测环境 | 容器写操作没有检查该环境是否存在 `running` Run |
| MCP 鉴权 | 改造前 HTTP `/mcp` 无调用者鉴权，CORS 为 `*` | 不能直接对外开放写能力 |
| 控制面鉴权 | MCP 调用 Manager 通用代理时无独立内部凭据 | 仅保护 MCP 入口仍可被绕过 |
| 审批 | 内置 Agent 写工具进入 `pending_approval` | 需要把目标宿主、动作、原因和运行冲突提示带入审批 |
| 审计 | Agent 写 JSONL 并返回 `audit_id` | 审计落盘失败仍返回成功标识，需显式报不完整 |
| 敏感信息 | `container_read` 可通过 `env` 读取 `/proc/1/environ` | 可能泄露密码、Key、Token；必须禁止或脱敏 |

### 2.3 首版落地状态

| 控制点 | 首版状态 |
|---|---|
| MCP HTTP 入口 | `/mcp` 强制 Bearer 或 `X-MCP-Token`；对外监听必须显式配置 `SDP_MCP_HTTP_TOKEN` |
| MCP → Manager | `diag.action` 控制路径强制 `SDP_MCP_MANAGER_TOKEN`，不能绕过 MCP 直接伪造代理请求 |
| 路径规范化 | Manager 对目标路径做规范化后再判定 `/api/diag/action`，覆盖尾斜杠、重复斜杠和 `..` 等价路径 |
| 目标映射 | 容器动作必须映射到受控 SDP 宿主 Agent，未映射目标失败关闭 |
| 容器写开关 | MCP 与 Manager 默认关闭，需同时显式开启；关闭时仍可查询，容器启停被拒绝 |
| 运行冲突 | 目标环境存在 `running` Run 时返回 `RUN_ACTIVE`，审批前提示，执行前硬拦截 |
| 状态校验 | 写前校验 `expected_state`，写后校验目标状态，不匹配不执行或返回 `VERIFY_FAILED` |
| 审计 | 写操作先写 `pending`，再写同 `audit_id` 的完成/失败记录；失败关闭 |
| 敏感信息 | 禁止读取 `/proc/1/environ`，工具输出与审计摘要统一脱敏 |
| 凭据响应 | Manager 的 Agent 列表只返回 `auth_configured`，不返回 `auth_token`、SSH 密码或私钥 |
| 兼容别名 | `service_start/stop/restart` 继续可用，并映射到同一 `container_*` 安全检查 |

### 2.4 实施前置条件

每台被测 SDP 宿主必须安装并注册一个 Manager 可达的 Agent，并提供稳定的 `environment_id` 与 `host` 映射。现有压测 Agent 主要部署在施压机，不能假定其本地 Docker 就是 SDP 宿主 Docker。

默认映射来源是 `internal/contract`：

| 环境 ID | SDP 宿主 |
|---|---|
| `103` | `10.19.174.103` |
| `104` | `10.19.174.104` |
| `27` | `10.19.214.27` |

如果目标 Agent 无法唯一映射到 SDP 环境，容器写操作必须失败关闭，不允许按名称、IP 相似度或角色名猜测。

## 3. 角色、输入与输出

| 角色/组件 | 职责 |
|---|---|
| 内置 Agent | 发起查询或写操作；写操作在 GUI 中等待人工批准 |
| 外部 MCP Agent | 通过 stdio 或受保护的 HTTP MCP 调用同一工具 |
| `sdp-perf-mcp` | 校验动作与参数、检查服务令牌和全局写开关、转发 Manager |
| Manager | 校验内部凭据、目标宿主映射、运行中 Run、固定动作，再经反向通道下发 |
| SDP 宿主 Agent | 执行固定 Docker argv，校验状态，写审计并返回结构化结果 |
| GUI 操作者 | 审批内置 Agent 的写操作；不需要新增容器管理页面 |

统一输入包括 `environment`、`agent`、`action`、`target`、`reason`，写操作还要求 `expected_state`，可选 `ticket`。统一输出包含 `before`、`after`、`verified`、`audit_id`；无法确认审计完整时必须返回 `audit_error`，不能把结果标成完全成功。

## 4. 首版能力与动作

### 4.1 工具清单

| 动作 | 类型 | 目标状态 | 说明 |
|---|---|---|---|
| `container_list` | 只读 | 无 | 返回固定列容器摘要（名称、状态、镜像） |
| `container_status` | 只读 | 无 | 返回状态、健康、退出码、重启次数、启动时间字段 |
| `container_logs` | 只读 | 无 | 有 `tail` 上限，输出脱敏 |
| `container_inspect` | 只读 | 无 | 返回资源限制、网络模式、重启策略、健康检查等固定字段摘要 |
| `container_start` | 写 | `running` | 启动已存在容器，并校验最终状态 |
| `container_stop` | 写 | `exited` | 停止已存在容器，并校验最终状态 |
| `container_restart` | 写 | `running` | 重启已存在容器，并校验最终状态 |

兼容别名：

| 旧动作 | 内部映射 |
|---|---|
| `service_status` | `container_status` |
| `service_logs` | `container_logs` |
| `service_start` | `container_start` |
| `service_stop` | `container_stop` |
| `service_restart` | `container_restart` |

别名只改变工具名称，不绕过任何校验。现有调用方无需立即迁移。

### 4.2 明确不开放

- 任意 shell、`docker exec` 任意命令、任意 Docker 参数或 Docker socket。
- 容器创建、删除、重建，镜像、卷、网络删除。
- 任意 Compose 文件编辑、宿主文件修改、SSH 私钥或管理员凭据透传。
- 通过环境变量读取密码、Key、Token 等秘密。
- 用 `force` 或同类参数跳过运行中 Run 拦截。

## 5. 权限与安全控制

### 5.1 授权模型

本阶段只建立一个服务身份，不建立用户角色或按动作划分的 RBAC：

1. HTTP MCP 使用单个高熵服务令牌，支持轮换、撤销和服务停止后立即失效。
2. 增加全局“容器写能力”显式开关；关闭时只允许只读动作。
3. MCP 调用 Manager 使用独立内部凭据，只通过受限配置或子进程环境注入。
4. Manager 是最终闸门，下发前再次校验内部凭据、固定动作、目标宿主、写开关和运行中 Run。
5. Agent 只接受 `reverse://` 通道下发，不直接暴露 Docker 控制接口。

令牌只用于认证调用者，不代表可以执行任意操作。即使 MCP 令牌泄露，Manager 仍须拒绝未映射宿主、写开关关闭、运行中 Run 或未知动作。

### 5.2 权限判定顺序

| 顺序 | 检查 | 失败结果 |
|---|---|---|
| 1 | HTTP MCP 服务令牌有效 | `UNAUTHORIZED`，不读取业务参数 |
| 2 | 服务未停止且令牌未撤销 | `UNAUTHORIZED` |
| 3 | 动作在统一白名单内 | `CONFIG_INVALID` |
| 4 | 写动作要求全局写开关开启 | `WRITE_DISABLED` |
| 5 | Manager 内部凭据有效 | `UNAUTHORIZED`，不进入代理 |
| 6 | 目标 Agent 唯一映射到 SDP 宿主 | `TARGET_UNRESOLVED` |
| 7 | 目标 SDP 环境无 `running` Run | `RUN_ACTIVE` |
| 8 | 容器存在且状态匹配 | `NOT_FOUND` / `STATE_CONFLICT` |
| 9 | 固定 argv 执行成功且最终状态匹配 | `VERIFY_FAILED` |

只读动作不检查 `running` Run，仍须通过调用者身份、动作白名单和目标映射检查。

### 5.3 秘密与输出保护

- 工具参数、审批内容、聊天上下文和审计正文中不得出现服务令牌、密码、API Key、SSH 私钥。
- Manager 的 Agent 列表不得返回 Agent `auth_token`；前端只使用布尔字段 `auth_configured` 展示是否配置。
- `container_inspect` 不返回容器环境变量、挂载凭据或 daemon 认证信息。
- 禁止新增 `env`、`printenv`、`/proc/1/environ` 这类秘密读取能力。
- 日志、命令输出、错误文本在返回模型前做敏感字段脱敏。
- 审计可保存脱敏后的输出摘要，不保存原始秘密。

## 6. 运行中拦截

### 6.1 拦截语义

容器写操作只对 `RunRunning = "running"` 做硬拦截，不把 `queued`、`stopping` 等状态扩展成新的静默策略。其他状态可提示风险，但不替代 Manager 的最终判断。

Manager 使用 `/api/runs/status?environment=<id>` 和 `RunStore.List(environment)` 查询目标 SDP 环境的 Run。不能根据 `Run.Jobs[].AgentID` 判断 SDP 宿主，因为 Jobs 是施压 Agent，而容器运行在被测宿主。

### 6.2 判定规则

| 条件 | 结论 |
|---|---|
| 目标环境唯一，且存在 `running` Run | 拒绝写操作，返回 `RUN_ACTIVE` 和 Run ID |
| 目标环境唯一，无 `running` Run | 允许继续检查容器状态 |
| 无法确定目标环境 | 拒绝写操作，返回 `TARGET_UNRESOLVED` |
| 查询 Run 状态失败 | 失败关闭，返回 `RUN_CHECK_FAILED` |
| 用户手动停止 Run 后 | 重新检查到无 `running` Run，可再次发起写操作 |

内置 Agent 在请求审批前展示“目标环境存在运行中 Run，执行将被拦截”的提示。这只是提前告知，最终执行仍以 Manager 校验为准。

## 7. 主流程与状态

### 7.1 容器写操作流程

```mermaid
sequenceDiagram
    participant AI as 内置 Agent 或外部 MCP Agent
    participant MCP as sdp-perf-mcp
    participant M as Manager
    participant A as SDP 宿主 Agent
    participant D as Docker

    AI->>MCP: container_restart + expected_state + reason
    MCP->>MCP: 校验令牌、动作、写开关、参数
    MCP->>M: 内部凭据 + 固定动作请求
    M->>M: 校验目标环境映射与 running Run
    M->>A: reverse://agent/api/diag/action
    A->>A: 校验容器与前置状态
    A->>D: 固定 docker restart argv
    D-->>A: 执行结果
    A->>D: 查询最终状态
    A-->>M: before / after / verified / audit
    M-->>MCP: 结构化结果
    MCP-->>AI: 结果与下一步提示
```

### 7.2 容器状态校验

`expected_state` 只允许 `running`、`exited`、`paused`。写操作读取当前状态；不匹配时返回 `STATE_CONFLICT`，不调用 Docker 写命令。

执行完成后重新读取状态并验证目标状态：启动和重启要求 `running`，停止要求 `exited`。验证失败返回 `VERIFY_FAILED`，保留 `before` 与 `after`。

### 7.3 审计规则

每次动作至少记录：

```text
audit_id
action
environment_id
agent_id
agent_host
target
source
operator
reason
ticket
before_state
expected_state
after_state
verified
duration_ms
exit_code
audit_status
```

写操作在执行前记录“待执行”，执行后记录“完成/失败”。容器不存在或前置状态读取失败时，也要写入 `not_found` / `state_check_failed` 终止审计并返回同一 `audit_id`。执行前审计不可写时返回 `AUDIT_FAILED` 且不调用 Docker；执行后审计失败时返回 `audit_error`，结果标记为不完整，不能仅返回一个看似成功的 `audit_id`。

## 8. 分层改造

| 层 | 改造 |
|---|---|
| 动作模型 `internal/diagaction` | 增加容器动作、读写属性、目标状态约束和别名，保持 Agent/MCP 单一来源 |
| SDP 宿主 Agent | 增加结构化查询、状态校验、写后验证、敏感信息脱敏和可靠审计 |
| MCP | 增加 HTTP 服务令牌、全局写开关、参数校验和别名映射；不新增第二套动作表 |
| Manager | 增加内部凭据、SDP 宿主映射、运行中 Run 拦截和固定动作二次校验 |
| 内置 Agent | 只读容器工具自动执行，写工具走现有审批；审批卡片展示宿主、动作、原因和冲突提示 |
| GUI | 只增强审批卡片，不新增独立容器管理页面 |
| 文档 | 更新 MCP 使用说明、接入指南和 Agent 可执行化设计文档 |

配置修改能力不纳入首版。后续如开放资源、网络或重启策略修改，必须单独设计变更预览、备份、回滚、审批和结果验证。

## 9. 分期与验收

### 9.1 P0：安全前置与只读能力

- 增加 MCP 服务令牌、Manager 内部凭据和全局写开关。
- 建立 SDP 宿主 Agent 注册与 `environment_id` 映射。
- 禁止环境变量秘密读取，增加日志和工具结果脱敏。
- 增加结构化 `container_status` 与 `container_inspect`。
- 修复审计失败仍返回成功标识的问题。

### 9.2 P1：受控生命周期

- 增加 `container_start/stop/restart`。
- 增加 `expected_state`、写后校验和运行中 Run 拦截。
- 保留 `service_*` 完整别名。
- 内置 Agent 写操作复用现有审批流程。

### 9.3 P2：后续按需评估

- 受控配置变更与重建。
- 多容器批量操作。
- 更细权限模型；本阶段不实施。

## 10. 测试矩阵

| ID | 前置条件 | 动作 | 断言 | 优先级 |
|---|---|---|---|---|
| SEC-01 | HTTP MCP 无令牌 | 调用工具 | 拒绝且不访问 Manager | P0 |
| SEC-02 | HTTP MCP 错误令牌 | 调用工具 | `UNAUTHORIZED`，不泄露正确令牌 | P0 |
| SEC-03 | 服务停止或令牌撤销 | 调用工具 | 立即拒绝 | P0 |
| SEC-04 | 全局写开关关闭 | 调写工具 | `WRITE_DISABLED`，Agent 未执行 Docker | P0 |
| SEC-05 | 绕过 MCP 直接调用 Manager | 伪造代理请求 | Manager 拒绝，Agent 未收到请求 | P0 |
| SEC-06 | 目标 Agent 无法映射 SDP 宿主 | 调写工具 | `TARGET_UNRESOLVED` | P0 |
| SEC-07 | 日志含 Authorization/Key | 查询日志 | 结果与审计不含明文秘密 | P0 |
| RUN-01 | 103 环境存在 `running` Run | 停止 103 容器 | `RUN_ACTIVE`，写命令未执行 | P0 |
| RUN-02 | 手动停止该 Run | 重试写操作 | 可进入后续状态校验 | P0 |
| RUN-03 | Run 查询失败 | 写操作 | `RUN_CHECK_FAILED`，失败关闭 | P0 |
| CMP-01 | 容器状态不匹配 | 写操作 | `STATE_CONFLICT`，不执行写命令 | P0 |
| CMP-02 | 容器不存在 | 写操作 | `NOT_FOUND`，不执行写命令 | P0 |
| CMP-03 | 写入后状态未达目标 | 写操作 | `VERIFY_FAILED`，返回前后状态 | P0 |
| ALI-01 | 旧调用方使用 `service_*` | 查询、启动、停止、重启 | 全部可用且经过同一安全检查 | P0 |
| ALI-02 | 旧调用方缺 `reason` | 写操作 | 拒绝 | P0 |
| AUD-01 | 审计目录不可写 | 写操作 | 返回 `audit_error`，结果不标记完全成功 | P0 |
| AGT-01 | 内置 Agent 调用只读工具 | 查询容器 | 自动执行 | P1 |
| AGT-02 | 内置 Agent 调用写工具 | 重启容器 | 进入 `pending_approval`，模型不能自行批准 | P1 |
| AGT-03 | 运行中 Run | 打开审批卡片 | 明确提示将被拦截 | P1 |

建议验证命令：

```powershell
rtk go test ./...
rtk git diff --check
rtk git status --short
```

### 10.1 2026-11-02 真实 Agent 联调记录

| 项目 | 结果 |
|---|---|
| Agent | `192.168.91.201:18080`，Kylin Linux Advanced Server V10，amd64，reverse |
| 初始状态 | `0.6.11`，Bundle `c2e4b1e05918ad8ef7e7c0aea2539313` |
| 更新后 | `0.6.11`，Bundle `83ca8bac2939367042ef5ef5865874b4` |
| Bundle 校验 | 30 个文件 SHA-256 全部匹配 |
| `container_list` | 成功，Docker 可访问，当前无容器 |
| `container_status` 不存在容器 | `404 NOT_FOUND`，返回动作和目标 |
| `container_restart` 不存在容器 | `404 NOT_FOUND`，`verified=false`，返回 `audit_id`，未执行 Docker 写命令 |
| Manager 凭据响应 | 只返回 `auth_configured=true`，不返回 `auth_token` / SSH 密码 / 私钥 |
| MCP 无令牌 | HTTP 401 |
| MCP 有效令牌 | HTTP 200 |
| MCP 经 Manager 调 201 | `TARGET_UNRESOLVED`，因 201 未映射到 SDP 环境 |

### 10.2 2026-11-02 192.168.91.202 正向联调记录

| 项目 | 结果 |
|---|---|
| Agent | `192.168.91.202`，Kylin Linux Advanced Server V10，amd64，reverse |
| Agent 部署 | 新版 `0.6.11` 以 `xindun` 用户模式运行在隔离目录，不改 systemd 和现有 Agent 安装 |
| 二进制校验 | `quic-remote-agent` SHA-256 与 Bundle `83ca8bac2939367042ef5ef5865874b4` 清单一致 |
| Docker 环境 | Docker 26.1.3；测试前后业务容器均未操作 |
| 隔离测试容器 | `codex-container-control-test`，无网络、无端口、32 MiB 内存、0.10 CPU、PID 限制 32 |
| `container_list` | 成功，能返回真实容器列表和状态 |
| `container_status` | 成功，初始状态为 `running` |
| `container_stop` | 成功，`running -> exited`，`verified=true` |
| 状态冲突 | 再次以 `expected_state=running` 停止，返回 HTTP 409 `STATE_CONFLICT`，未执行写命令 |
| `container_start` | 成功，`exited -> running`，`verified=true` |
| `container_restart` | 成功，保持 `running`，`verified=true` |
| `service_status/stop/start/restart` | 全部成功，与对应 `container_*` 使用同一状态检查和执行路径 |
| 必填参数 | 缺 `reason`、缺 `expected_state` 均返回 HTTP 400，未进入 Docker 执行 |
| 审计 | 成功写操作均产生 pending/final 两条记录且 `audit_id` 相同；状态冲突产生一条 `state_conflict` 终止记录 |
| MCP 鉴权 | 无令牌 HTTP 401，有效令牌 ping HTTP 200；`tools/list` 返回 18 个工具并包含 `diag_action` |
| MCP 写前校验 | 缺 `reason`、缺 `expected_state` 均在 MCP 侧返回 `CONFIG_INVALID` |
| Manager/MCP 映射拦截 | 202 未映射到 SDP 环境，调用返回 `TARGET_UNRESOLVED`，未转发到 Agent |
| 清理 | 通过 Agent 停止测试容器后删除；测试容器残留数为 0 |

本次使用用户模式联调时，Agent 进程没有权限写固定的 `/opt/quic-remote/audit`。验证时仅为该测试账号创建并授权审计目录；正式宿主由 root systemd Agent 运行时不需要这一步。该结果证明 Agent 直连 Docker 的正向生命周期、状态冲突、兼容别名和审计闭环可用；Manager/MCP 的完整正向链路已由 10.3 的 `104` 验收补全。

### 10.3 2026-11-02 104 Manager/MCP 全链路联调记录

| 项目 | 结果 |
|---|---|
| Agent | `10.19.174.104`，Anolis OS 8.8，amd64，reverse |
| Agent 更新 | `c2e4b1e05918ad8ef7e7c0aea2539313 -> 83ca8bac2939367042ef5ef5865874b4`，更新后重新上线，`jobs_running=0` |
| 验收 Manager | 使用隔离复制的数据目录和临时端口 `18081`，不修改生产 `manager-data` |
| MCP 服务 | 仅监听 `127.0.0.1:18089`，18 个工具，HTTP Token 已配置，容器写能力开启 |
| 目标映射 | `10.19.174.104` 正确映射到环境 `104`，写操作通过 Manager 二次校验 |
| 辅助目标 | `sdp-ntp-client`；未操作业务容器 |
| `container_status` | MCP -> Manager -> Agent -> Docker 全链路成功，初始状态 `running` |
| `container_stop` | 成功，`running -> exited`，`verified=true`，`audit_id=act-20261102-160802-6435` |
| `container_start` | 成功，`exited -> running`，`verified=true`，`audit_id=act-20261102-160809-6575` |
| `container_restart` | 成功，保持 `running`，`verified=true`，`audit_id=act-20261102-160816-1276` |
| 最终状态 | `sdp-ntp-client` 为 `running`，`exit=0`，`restarts=0` |
| 兼容别名 | MCP 调用 `service_status` 成功，规范化为 `container_status`，返回真实 Docker 状态 |
| 运行中拦截 | 仅在隔离副本注入 `acceptance-run-active-104`，MCP 写请求返回 `RUN_ACTIVE`，`retryable=false` |
| 拦截效果 | Manager 未向 Agent 下发写命令，未产生 Agent 审计 ID；拦截后再次查询容器仍为 `running` |
| 清理 | MCP 与验收 Manager 已停止，`18081/18089` 无监听；合成 Run 已删除；临时 Token、复制 Agent 凭据和 enrollment token 已清空；生产数据未修改 |

本节完成了此前待补的 Manager/MCP 完整正向链路验收。`104` 上的验证只使用辅助 NTP 容器，生命周期操作已恢复到 `running`；`RUN_ACTIVE` 验证使用隔离 RunStore，未创建或修改任何真实压测 Run。

## 11. 风险与待确认

### 11.1 已识别风险

- 现有压测 Agent 不在 SDP 宿主，若未部署宿主 Agent，功能无法覆盖真实目标。
- 202 已完成 Agent 直连的正向启停、状态冲突、兼容别名和审计验证；104 已完成 Manager/MCP 完整正向链路和运行中 Run 硬拦截验证。103/27 如后续实际部署 Agent，可按同一验收矩阵补做。
- 首版已为 MCP `/mcp` 增加服务令牌并移除 CORS `*`；剩余风险是令牌保管、轮换、来源 IP 限制和暴露面治理。
- Manager 通用代理已增加内部凭据与规范化路径校验；后续新增敏感子路径时必须复用同一授权模式。
- 日志和环境变量可能包含密码、Key、Token；仅做返回截断不等于脱敏。
- 运行中 Run 与 SDP 宿主缺少稳定关联会直接导致误拦截或误放行。

### 11.2 需评审确认但不阻塞首版设计

1. 三台 SDP 宿主由哪套安装流程部署 Agent，环境 ID 与 Agent ID 的映射由谁维护。
2. 外部 MCP 是否只在受控内网开放，服务令牌的保管和轮换责任人是谁。
3. `ticket` 是否首版强制；当前建议可选。
4. 配置变更在 P2 的产品范围和回滚责任人。

## 12. 代码追溯

| 事实 | 源码位置 |
|---|---|
| 动作白名单与读写属性 | `internal/diagaction/actions.go` |
| MCP 工具参数和 Manager 代理调用 | `cmd/sdp-perf-mcp/tools_diag.go` |
| MCP HTTP 服务令牌与 CORS 策略 | `cmd/sdp-perf-mcp/main.go` |
| ManagerClient 内部凭据 | `cmd/sdp-perf-mcp/client.go` |
| Manager 通用代理、路径规范化与容器二次授权 | `cmd/quic-agent-manager/main.go`、`cmd/quic-agent-manager/container_control.go` |
| 内置 Agent 写操作审批 | `cmd/quic-agent-manager/analysis_chat.go` |
| Run 环境过滤 | `cmd/quic-agent-manager/run_store.go` |
| Run 状态查询 | `cmd/quic-agent-manager/run_handlers_actions.go` |
| `service_*` 实际 Docker 动作和固定 argv | `cmd/quic-remote-agent/diag_action.go` |
| 环境与 SDP 宿主映射 | `internal/contract/contract.go` |

## 13. 推荐结论

首版已按“SDP 宿主 Agent + 单服务令牌 + 全局写开关 + Manager 二次校验 + 运行中 Run 硬拦截”完成代码实现。201 完成了 Docker 只读、负向写拦截、审计和 MCP 鉴权联调；202 完成了 Agent 直连的正向启停、状态冲突、兼容别名和审计闭环验证；104 完成了 MCP -> Manager -> Agent -> Docker 的完整正向链路、兼容别名和运行中 Run 硬拦截验收。不建立独立容器页面，不引入操作者 RBAC，不开放任意配置修改。`service_*` 作为兼容别名保留，但所有新工具和安全检查统一围绕 `container_*` 语义实现。
