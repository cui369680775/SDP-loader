# sdp-perf-mcp 接入指南（给其他 Agent Harness 用）

> 端口说明：Manager 默认端口已从 `18081` 调整为 `60443`。本文示例中的
> `127.0.0.1:18081` 请按实际部署替换为 `127.0.0.1:60443`。

本文回答一个问题：**除了 Codex，DeepSeek / Claude / 自研 Agent 怎么用上这套压测能力。**

先记住结论：`sdp-perf-mcp.exe` 是一个标准 MCP Server，暴露 18 个工具。
凡是"能接 MCP"的 harness，配置一条命令即可；不能接 MCP 的，用随附的
`tools/sdp_perf_client.py` 转成 function-calling 或 stdio 桥接。
**不需要改任何业务代码，也不需要让 harness 直连被测机。**

---

## 0. 先选路线：MCP 还是内置助手

两条路能力相同（同一批 18 个工具、同一套审批规则），区别只在"谁来当大脑"：

| 路线 | 适合 | 代价 |
|---|---|---|
| **MCP（本文）** | 已经在用 Codex / DeepSeek Harness / Claude，想让它们直接驱动压测 | 需要在 harness 里配一条命令；对话历史留在 harness 侧 |
| **内置助手** | 不想装外部工具，只想在页面里问「103 现在能承载多少」 | 用页面里那份 LLM 配置；历史会话和实测结论由 Manager 自己存 |

内置助手额外有三样东西，MCP 侧没有：按问题检索的知识库、落盘的会话与实测结论、
技能（限定工具子集 + 输出契约）。如果只是要"把能力交出去"，看本文；
如果要在平台里直接得到带证据的结论，用内置助手。

---

## 0. 先理解两个前提

### 0.1 它是适配器，不是压测引擎

`sdp-perf-mcp` 自己不算指标、不发压测流量。它只是把 Manager 的 REST API
包装成 MCP 工具。真正的数据流是：

```text
Agent Harness (Codex / DeepSeek / ...)
        │  MCP (stdio 或 streamable-http)
        ▼
  sdp-perf-mcp.exe  ──HTTP──▶  Manager 127.0.0.1:18081
                                     │  反向长连接 reverse://
                                     ▼
                          Agent 28 / 29 / 30 (10.19.240.x)
                                     │  WireGuard
                                     ▼
                          SUT 103 / 104 / 27 (端口 60001)
```

所以 **harness 只需要能访问 Manager 所在的这台机器**（本机 18081 或
该机的 18089）。它永远不需要、也不应该能直连 103/104/27 或 28/29/30。

### 0.2 两种传输，选一个

| 传输 | 适用 | 启动方式 |
|---|---|---|
| **stdio** | Harness 与 MCP 同机，harness 支持拉起子进程 | 不传 `-listen` |
| **streamable-http** | Harness 在别的机器/容器，或要被多个客户端共享 | `-listen 0.0.0.0:18089` |

stdio 是最省事的：一个进程一个会话，不用管端口和并发。
HTTP 适合"一台机器上跑一个常驻端点，多个 harness 共用"，代价是要自己管进程存活。

---

### 0.3 页面开关（推荐用这个，不用敲命令）

「AI 智能诊断」页只有一张卡片，控制一件事：**这个端点是否对其他机器开放**。

| 操作 | 结果 |
|---|---|
| 启动服务（默认） | 监听 `127.0.0.1:18089`，本机的 Codex / DSH 可用，局域网连不上 |
| 对外开放给其他 Agent | 改为监听 `0.0.0.0:18089`，其他机器可连 |
| 停止服务 | 结束进程，端口释放 |

端口固定 **18089**，不可改。原因：接入指南和防火墙规则都按它写；做成可配置，
两份文档会同时失效，而报错信息不会提示这一点。

> 对外开放前必须先在页面「服务令牌」中生成并保存令牌，或通过
> `SDP_MCP_HTTP_TOKEN` 环境变量提供；`/mcp` 会校验
> `Authorization: Bearer <token>`。容器写能力还需要 Manager 启动参数
> `-allow-container-writes`，默认关闭。即使令牌泄露，Manager 仍会拦截
> 未映射宿主、运行中 Run 和状态不匹配的写入。

内置 agent（「AI 智能分析」页的对话框）不需要开这个开关：它会自己以仅本机方式
拉起 MCP，用的还是同一份 18 个工具。

### 0.4 令牌配置

| 配置项 | 设置位置 | 用途 |
|---|---|---|
| `SDP_MCP_HTTP_TOKEN` | 「AI 智能诊断 → MCP 服务 → 服务令牌」，或 Manager 环境变量 | 保护 HTTP `/mcp`；对外开放前必填 |
| `SDP_MCP_MANAGER_TOKEN` | Manager 进程与独立 stdio MCP 进程 | 保护 MCP → Manager 的 `diag.action` 控制路径 |

- 页面保存的 HTTP 令牌写入 `<work-dir>/mcp-http-token`（0600），保存后自动重启
  MCP 使新令牌立即生效；状态接口只返回“是否已配置”和来源，不回显明文。
- 环境变量 `SDP_MCP_HTTP_TOKEN` 优先级高于页面保存值；环境变量存在时页面不允许覆盖。
- Manager 托管的 MCP 子进程会自动继承内部令牌，不需要把 token 写进命令参数。
- 独立启动 stdio MCP 时，如需容器诊断/控制，两个进程必须配置同一个 `SDP_MCP_MANAGER_TOKEN`。
- 不要把令牌写进 URL、工具参数、聊天消息或日志。页面保存会自动重启 MCP；
  环境变量变更后需重启 Manager。

```powershell
$env:SDP_MCP_HTTP_TOKEN = '<high-entropy-http-token>'
$env:SDP_MCP_MANAGER_TOKEN = '<high-entropy-control-token>'
.\quic-agent-manager.exe -allow-container-writes
```

上面两个令牌用途不同，不能互相替代：

| 令牌 | 谁发给谁 | 何时需要 |
|---|---|---|
| `SDP_MCP_HTTP_TOKEN` | 外部 MCP Host → `sdp-perf-mcp` HTTP 端点 | 其他机器以 HTTP 方式连接 `/mcp` 时必填 |
| `SDP_MCP_MANAGER_TOKEN` | `sdp-perf-mcp` → Manager | 独立 stdio MCP 进程调用 `diag_action` 等控制接口时必填，并且必须与启动 Manager 时的值完全相同 |

如果使用页面「服务令牌」：

1. 在「AI 智能诊断 → MCP 服务 → 服务令牌」输入框点「生成」。
2. **保存前先点「复制」并留存**；保存后页面只显示“已配置”，不会回显明文。
3. HTTP 客户端填写 `Authorization: Bearer <刚复制的令牌>`，`Bearer` 和令牌之间保留一个空格。
4. 令牌丢失时生成新令牌并保存轮换，不要继续使用旧值。

如果使用环境变量，必须在启动 Manager 前设置；页面保存值会被环境变量覆盖。

不传 `-allow-container-writes` 时，容器查询仍可用，`container_start/stop/restart`
和 `service_start/stop/restart` 都会返回 `WRITE_DISABLED`。

## 1. 接入前自检（30 秒）

```powershell
# 1) Manager 活着
(Invoke-WebRequest -UseBasicParsing http://127.0.0.1:18081/api/agent/list).StatusCode   # 200

# 2) MCP 二进制存在且是新版
Get-Item .\sdp-perf-mcp.exe | Select-Object Length,LastWriteTime

# 3) 起一个临时 HTTP 端点做冒烟（令牌只放环境变量）
$env:SDP_MCP_HTTP_TOKEN = '<high-entropy-token>'
$env:SDP_MCP_MANAGER_TOKEN = '<same-token-as-manager>'
.\sdp-perf-mcp.exe -manager http://127.0.0.1:18081 -listen 127.0.0.1:18089
(Invoke-WebRequest -UseBasicParsing http://127.0.0.1:18089/healthz).Content
# 期望包含："ok":true、"tools":18
```

工具数必须是 **18**。若是 17，说明二进制是加 `diag.action` 之前的版本，重新 `go build`。

---

## 2. 接入方式 A：支持 MCP 的 Harness（推荐）

### 2.1 Codex

`C:\Users\Administrator\.codex\config.toml`：

```toml
[mcp_servers.sdp_perf]
command = 'D:\性能脚本优化\quic-loader\sdp-perf-mcp.exe'
args = ['-manager', 'http://127.0.0.1:18081']
env = { SDP_MCP_MANAGER_TOKEN = '<replace-with-the-same-value-used-to-start-manager>' }
startup_timeout_sec = 30
```

`SDP_MCP_MANAGER_TOKEN` 不是固定字符串。先在启动 Manager 的环境里设置一个值，
再把同一个值填到这里；如果 Manager 没有设置该环境变量，它会生成仅供内部子进程
使用的随机令牌，外部独立启动的 `sdp-perf-mcp` 无法猜测。

改完要**重启 Codex**，工具才会出现在会话里。

### 2.2 Claude Desktop / Claude Code

Claude Desktop 的 `claude_desktop_config.json`（Windows 在
`%APPDATA%\Claude\`）结构与 Codex 基本一致：

```json
{
  "mcpServers": {
    "sdp_perf": {
      "command": "D:\\性能脚本优化\\quic-loader\\sdp-perf-mcp.exe",
      "args": ["-manager", "http://127.0.0.1:18081"],
      "env": {
        "SDP_MCP_MANAGER_TOKEN": "<replace-with-the-same-value-used-to-start-manager>"
      }
    }
  }
}
```

Claude Code 用 CLI 注册：

```bash
claude mcp add sdp_perf \
  -e SDP_MCP_MANAGER_TOKEN=<replace-with-the-same-value-used-to-start-manager> \
  -- "D:/性能脚本优化/quic-loader/sdp-perf-mcp.exe" \
  -manager http://127.0.0.1:18081 \
  -tool-name-style underscore
```

### 2.3 其他 MCP Host

认准三个字段即可，不用管宿主怎么叫它们：

| 字段 | 值 |
|---|---|
| transport | `stdio` |
| command | `D:\性能脚本优化\quic-loader\sdp-perf-mcp.exe` |
| args | `["-manager", "http://127.0.0.1:18081"]` |
| env | `SDP_MCP_MANAGER_TOKEN=<与启动 Manager 时相同的控制令牌>` |

若宿主只支持 HTTP/SSE，用方式 B 起常驻端点，再填 `http://<host>:18089/mcp`。
该方式还需要 HTTP Header：

```text
Authorization: Bearer <页面生成并保存前复制的 SDP_MCP_HTTP_TOKEN>
Content-Type: application/json
```

---

## 2.4 DeepSeek Harness（DSH 桌面版）——逐步操作

DSH 不是靠改配置文件加 MCP，而是在**设置 → 能力（Capabilities）**里登记，
再按 Bot 挂载。界面是中文的，按下面点即可。

### 第 1 步：打开能力页

左下角头像 → **设置** → 左侧 **能力**（对应 `Capabilities`）。

页面标题是「共享能力」，右上角按钮是「**添加能力**」。首次进入显示「还没有保存能力」。

### 第 2 步：填表（推荐 stdio 本地命令）

点「添加能力」，按下表填写：

| 字段 | 填什么 |
|---|---|
| 名称 / Name | `sdp-perf` |
| 类型 / Type | `MCP 服务` |
| 描述 / Description | `SDP 压测与诊断工具` |
| 连接 / Connection | `本地命令`（Local command） |
| 命令 / Command | `D:\性能脚本优化\quic-loader\sdp-perf-mcp.exe` |
| 参数 / Arguments（每行一个） | 见下方三行 |
| 环境变量 / Environment (JSON) | `{"SDP_MCP_MANAGER_TOKEN":"<replace-with-the-same-value-used-to-start-manager>"}` |

参数框**一行一个**，不要写成一整行：

```text
-manager
http://127.0.0.1:18081
-tool-name-style
underscore
```

点「**添加能力**」保存。

### 第 3 步：点「允许」

保存后该条目状态是「**需要批准**」，右侧出现「**允许**」按钮——**必须点它**，
否则 DSH 不会启动这个本地进程。这是 DSH 对 stdio 命令的安全闸门，HTTP 方式没有这一步。

点完状态变成「**就绪**」。

### 第 4 步：挂到 Bot 上

**设置 → Bot** → 选中要用的 Bot（如「小deep」）→ 找到 **能力** 卡片 →
把 `sdp-perf` 的开关打开。

改完**从下一条消息开始生效**，不需要重启 DSH。

### 第 5 步：验证

在对话里直接说：

> 列出当前注册的压测工具，确认有几个

模型会调到工具。或者让它执行：

> 用 103 环境探一下 60001 端口是否在监听

它会调用 `diag_action`，参数 `{"agent":"10.19.174.103","action":"port_probe","port":60001}`。

**DSH 里的实际工具名**（因为 `-tool-name-style underscore`）：

```text
env_list  env_validate  agent_list  plan_create  run_apply  run_status
run_watch  run_stop  run_finalize  evidence_get  evidence_upsert
diag_collect  report_build  matrix_create  matrix_apply  matrix_status
matrix_stop  diag_action
```

前面会自动加命名空间，模型看到的是 `mcp__sdp-perf__diag_action`。

> **为什么必须加 `-tool-name-style underscore`**：不带这个参数时工具名是 `diag.action`，
> DSH 会把点替换成下划线**并追加 12 位哈希**（`mcp__sdp-perf__diag_action_1c768755b6ed`），
> 名字长且每次都要对照。加了之后名字稳定、可预测。

### 备选：HTTP 方式（DSH 与 MCP 不在同一台机器时）

「连接」选 `HTTP 服务`（HTTP server），URL 填：

```text
http://<MCP所在机器IP>:18089/mcp
```

Headers 填：

```json
{"Authorization":"Bearer <replace-with-the-token-copied-before-saving>"}
```

这种方式**不需要点「允许」**，保存即就绪。
前提是 MCP 用 `-listen 0.0.0.0:18089` 启动，且防火墙放行 DSH 所在机器。
`Authorization` 里的值来自「AI 智能诊断 → MCP 服务 → 服务令牌」；点「生成」后、
保存前先复制，保存后页面不会回显明文。若已经丢失，重新生成并轮换。


### 常见配置错误（现场真实踩过）

#### 错误 1：参数写成一整行

**现象**：能力条目显示「就绪」，但一问就报工具不可用；或者 MCP 进程起来后所有调用都失败。

**原因**：参数框是「每行一个」，如果写成一行：

```text
-manager / http://127.0.0.1:18081 / -tool-name-style / underscore
```

DSH 只会得到一个参数（整行），`flag` 解析后 `-manager` 的值是 `/`，
进程照样启动并打印正常横幅，但所有调用都指向无效地址。

**正确写法**：一行一个，共四行：

```text
-manager
http://127.0.0.1:18081
-tool-name-style
underscore
```

> 程序已加启动校验：这种写法现在会**直接退出**并提示
> `-manager "/" must start with http:// or https://`，
> 不再出现"看着正常其实全错"的状态。

#### 错误 2：忘记挂到 Bot 上

能力页保存并点「允许」之后，条目状态是「就绪」，但**这只是登记到共享能力库**。
如果 Bot 的「能力」卡片里开关没打开，对话里模型根本看不到这些工具。

**检查方法**：能力页只是登记；必须去 **设置 → Bot → 选中 Bot → 能力 → 打开开关**。

#### 错误 3：以为对话里能自动发现

DSH 的 Bot 有时候会先去翻工作目录、读 config.toml、跑 shell 命令，
而不是直接调用 MCP 工具——尤其当指令写得模糊（"探一下 60001 端口"）时。

**建议说法**：直接点名机制，例如

```text
用 sdp-perf 的 diag_action 工具，agent=10.19.174.103，action=port_probe，port=60001
```

把工具名和参数写清楚，比"探一下端口"可靠得多。

### DSH 的两个坑

1. **不会自动重连**。MCP 进程崩了或 Manager 重启后，工具还在列表里但调用会报传输已关闭。
   处理：能力页点一次「编辑 → 保存」，或重启 DSH。
2. **错误按异常抛**。`isError: true` 时 DSH 把整段错误文本抛给模型，
   所以 `next_actions` 依然可见、可读，但**不会**出现在结构化字段里——
   提示模型「读报错里的 next_actions」比让它自己猜更有效。


## 3. 接入方式 B：只认 OpenAI function-calling 的 Harness

DeepSeek、Qwen、多数自研 harness 都属于这一类：它们不懂 MCP，只懂
"给我一个 tools 数组，我返回 tool_calls"。

### 3.1 生成 tools 数组

```bash
python tools/sdp_perf_client.py schema --flavor openai > tools.deepseek.json
```

产出是标准 OpenAI 结构，直接塞进请求体：

```python
import json
from sdp_perf_client import SdpPerfClient

client = SdpPerfClient("http://127.0.0.1:18089/mcp")
tools = client.openai_tools("openai")          # 18 条

resp = deepseek.chat.completions.create(
    model="deepseek-chat",
    messages=[{"role": "user", "content": "查一下 103 环境的 60001 端口还在听吗"}],
    tools=tools,
)
for call in resp.choices[0].message.tool_calls or []:
    result = client.call(call.function.name, json.loads(call.function.arguments))
    print(result)
```

三种 flavor 的区别只在函数名：

| flavor | `diag.action` 变成 | 用于 |
|---|---|---|
| `openai` | `diag__action` | OpenAI / DeepSeek / Qwen（名字限 `[A-Za-z0-9_-]{1,64}`，不能带点） |
| `anthropic` | `diag_action` | Claude 系列 |
| `raw` | `diag.action` | 原生 MCP 客户端 |

`client.call()` 内部会自动把 `diag__action` 还原成 `diag.action`，
所以模型回传的名字可以直接透传，不用自己写映射。

### 3.2 关键：把 `isError` 当数据而不是异常

```python
out = client.call(name, args, raise_on_error=False)
if out.get("error"):
    # 三个字段决定了下一步怎么走
    print(out["error"], out["retryable"], out["next_actions"])
```

- `retryable=false` → 改输入，重试同样的调用必定同样失败
- `retryable=true` → 退避后重试，通常是租约被占或 Agent 短暂掉线
- `next_actions` → 已经写好的处置步骤，**直接喂回模型**，比自己编 prompt 可靠

### 3.3 完整可跑示例

`tools/sdp_perf_client.py` 既是库也是命令行：

```bash
python tools/sdp_perf_client.py list                      # 18 个工具名
python tools/sdp_perf_client.py call env.list             # 看三环境三 Agent
python tools/sdp_perf_client.py call diag.action --args-file args.json
```

复杂参数用 `--args-file` 传文件，避免 Windows 下引号被吞。

---

## 4. 接入方式 C：只支持 stdio 的 Host，但 MCP 在远端

场景：MCP 跑在压测机上（因为它必须能访问 18081），harness 跑在另一台机器，
而该 harness 只会拉起本地 stdio 子进程。

用桥接模式：

```json
{
  "mcpServers": {
    "sdp_perf": {
      "command": "python",
      "args": ["D:\\性能脚本优化\\quic-loader\\tools\\sdp_perf_client.py",
               "--stdio",
               "--url", "http://10.19.240.28:18089/mcp"]
    }
  }
}
```

它在 stdout/stdin 上仍是一个标准 MCP Server，只是把消息转发到远端 HTTP。
启动 MCP 端时记得用 `-listen 0.0.0.0:18089`（默认只绑 127.0.0.1）。

**安全提醒**：`/mcp` 端点强制校验 `SDP_MCP_HTTP_TOKEN`。跨机使用时
HTTP 客户端必须发送 `Authorization: Bearer <token>`，并继续用防火墙
只放行 harness 所在 IP。令牌放在安全配置或进程环境中，不要放进 URL。

---

## 5. 用起来之后：一个标准执行序列

不管哪个 harness，跑一次验收都是这 9 步，顺序不能变：

```text
env.list        → 确认 103/104/27 + 28/29/30 都在线，端口 10021/10022
env.validate    → 校验 specialty 与阶梯没被改过
plan.create     → 冻结 spec，拿 run_id 与分片（27 按 300/600/600 加权）
run.apply       → 抢租约并派发
run.watch       → 循环拉事件，直到 settled=true
run.stop        → 只在要提前停时用，必须给 reason
evidence.upsert → 写入证据（含 attempts、红线命中记录）
run.finalize    → 清池，确认 pools_failed=0
report.build    → 由已 finalize 的 run 生成 docx 对比报告
```

三条铁律（写进代码里了，不是建议）：

1. 没有 `plan.create` 的 Run 不允许 `apply`
2. 执行中（queued/running/stopping）不允许改 spec，`FreezeGuard` 会拒
3. 终态必须 `finalize`，否则 run 标记 `dirty`，不能进报告

---

## 6. 诊断与修复：`diag.action`

当压测报错、Agent 异常、容器挂了，用它直接在 Agent 上查/修，不用 SSH。

**13 个只读动作名**（不需要 reason；`service_*` 是兼容别名）：

```text
container_list     container_status  container_logs  container_inspect
container_read     container_spec    service_status  service_logs
port_probe         tcp_probe         etcd_status     http_probe
http_probe_in
```

**10 个写动作名**（强制 `reason`，会写进 Agent 审计日志）：

```text
container_start  container_restart  container_stop
service_start    service_restart    service_stop
compose_up       etcd_compact       etcd_defrag       etcd_disarm
```

容器写操作还必须传 `expected_state`，且只允许 `running`、`exited`、`paused`。
Manager 只允许控制已映射的 SDP 宿主（103/104/27）；目标环境存在 `running`
Run 时返回 `RUN_ACTIVE`，不会执行 Docker 写命令。

示例：

```json
{"agent": "10.19.174.103", "action": "port_probe", "port": 60001}
{"agent": "10.19.174.103", "action": "container_status", "target": "xd-sdp-admin"}
{"agent": "10.19.174.103", "action": "container_inspect", "target": "xd-sdp-admin"}
{"agent": "10.19.174.103", "action": "container_restart", "target": "xd-sdp-admin",
 "reason": "103 控制器无响应，重启恢复后复测", "expected_state": "running",
 "ticket": "PERF-2026-1023"}
```

两条硬约束在 MCP 侧就拦掉了，**不会打到主机**：

- 动作不在白名单 → `CONFIG_INVALID`，报错里带完整白名单
- 写操作缺 `reason` → `CONFIG_INVALID`，提示补哪个字段
- 容器写缺 `expected_state`，或 MCP/Manager 写开关关闭 → 不执行 Docker
- 目标不是已映射 SDP 宿主，或环境有 `running` Run → `TARGET_UNRESOLVED` / `RUN_ACTIVE`

这样 Agent 的审计日志里不会留下半成品尝试。

---

## 7. 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| 工具只列出 17 个 | 二进制是旧版 | 重新 `go build -o sdp-perf-mcp.exe ./cmd/sdp-perf-mcp/` |
| `MANAGER_UNREACHABLE` | 18081 没起 | 起 Manager；`retryable=true`，退避重试 |
| `AGENT_UNAVAILABLE` | Agent 掉线 | `agent.list` 看 `last_seen` 是否冻结；等 30s 再看 |
| `LEASE_HELD` | 同环境有 run 在跑 | `run.status --environment <env>` 查持有者，**不要并发起第二个** |
| `CLEANUP_INCOMPLETE` | 有 WireGuard 池没释放 | 再 `run.finalize`（幂等）；仍失败则 `diag.collect` 查池 |
| 中文乱码 | Windows 控制台编码 | `chcp 65001`，或用 `--args-file` 传参 |
| 引号被吞 | PowerShell 解析 | 参数写文件，用 `--args-file` |

---

## 8. 能力边界（别让 harness 越界）

1. **没有任意命令执行**。`diag.action` 只有 23 个固定动作名，加动作要改
   `internal/diagaction` 并补测试，这是故意的。
2. **不能直连被测机**。所有主机侧操作都经 `/api/agent/proxy` 反向通道，
   没有"直连 URL"参数可填。
3. **不会自己算指标**。TPS/CPS/在线用户全部来自 Manager 与 Agent 的原始数据。
4. **默认绑定 127.0.0.1**。要跨机共享必须配置 `SDP_MCP_HTTP_TOKEN`，
   显式 `-listen 0.0.0.0:18089`，并继续配防火墙白名单。
