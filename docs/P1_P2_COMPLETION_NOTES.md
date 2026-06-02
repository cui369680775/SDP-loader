# P1/P2 功能收尾说明

本文记录 P1/P2 本轮已经落地的能力和验收方式，便于后续规划下一轮需求时确认边界。

## P1：报告质量、长稳压测、发布升级

已完成：

- HTML 报告中文乱码修复，标题统一为 `SDP 压测报告`。
- HTML 报告加入基础趋势图：
  - 控制层 TPS 对比/趋势
  - 控制层 P95 响应时间
  - 隧道链路接收吞吐采样
- CSV/JSON/HTML 报告均包含：
  - 控制层分层结果
  - 失败明细
  - 隧道链路采样行
  - 任务元信息
- 隧道长稳压测读取优化：
  - Agent 读取 iperf3 JSON 时只读取尾部窗口，避免长时间压测导致大文件反复全量读取。
- 发布升级增强：
  - Agent 安装脚本支持临时目录替换，避免 Linux `Text file busy`。
  - Agent 启动后主动回连 manager 注册，并触发刷新。
  - 发布验证脚本检查桌面入口、Agent 版本、Linux bundle、便携包结构和一键验收脚本。

验收命令：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-release.ps1
powershell -ExecutionPolicy Bypass -File .\scripts\verify-desktop-portable.ps1
```

## P2：权限安全、项目模板、自动化验收

已完成：

- Agent 访问控制：
  - `quic-remote-agent` 新增 `-auth-token`。
  - `/api/run/*` 与 `/api/tunnel/iperf3/*` 需要 `X-Agent-Token`，`/health` 保持开放用于探活。
  - manager 保存 Agent token 后，代理请求自动补充 `X-Agent-Token`。
  - Agent 手册新增带 token 的安装命令模板。
- 项目模板：
  - 导出完整项目时生成带 `kind/version/exportedAt/model` 的项目模板 JSON。
  - 导入项目模板时校验 `templates/scenarios/run/tunnel`，避免导入错误 JSON 后破坏页面状态。
- 自动化验收：
  - 新增 `scripts/acceptance-smoke.ps1`。
  - 便携包内也包含 `acceptance-smoke.ps1` 和 `verify-desktop-portable.ps1`。
  - 可在复制后的目录中直接执行验收。

验收命令：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\acceptance-smoke.ps1 -SkipLoginSmoke
```

便携包内验收：

```powershell
cd D:\性能脚本优化\quic-loader\dist\desktop-windows-amd64
powershell -ExecutionPolicy Bypass -File .\scripts\acceptance-smoke.ps1 -SkipLoginSmoke
```

Token 验收已覆盖：

- 直连带 token Agent 的 `/api/run/list`，不带 token 返回 401。
- Agent 注册到 manager 并保存 token 后，通过 manager 代理访问 `/api/run/list` 返回 200。

## 仍建议放到下一轮的内容

- Agent token 的 UI 批量轮换和过期策略。
- 报告图表更精细的时间序列聚合，例如按固定时间桶展示 TPS、P95、错误率。
- 多 Agent 隧道测试拓扑自动编排，例如一个 Agent 做 iperf3 server，其他 Agent 做 client。
- 真实业务链路 `wg-loader` 与 iperf3 链路层测试的组合编排。
