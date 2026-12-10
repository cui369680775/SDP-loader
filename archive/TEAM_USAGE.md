# 测试组使用说明（MVP）

## 1. 运行方式

```powershell
cd D:\性能脚本优化\quic-loader
.\run_quic_team.ps1
```

## 1.1 GUI 模式（Windows）

```powershell
cd D:\性能脚本优化\quic-loader
powershell -ExecutionPolicy Bypass -File .\archive\quic-loader-gui-v6.ps1
```

GUI 支持配置：

- Host / Port
- CSV / Scenario JSON 文件
- 并发数、时长、超时
- 模式（`reuse_connection` / `new_connection`）
- 场景（`full` / `auth_chain`）
- Precheck 参数
- AccessPolicy RPS
- 用户名定向压测

## 2. 可配置能力

在 `quic-scenario.sample.json` 中可直接改：

- 服务地址：`host` / `port`
- 压测强度：`duration` / `concurrency` / `timeout`
- 分阶段压测：`phases`（每阶段可单独配置 `duration` / `concurrency` / `accessPolicyRps`）
- 用户数据：`csv`
- 场景步骤：`steps`（顺序执行）
- 每个步骤可配置：
  - `builtin`: `authInfo` / `mfa` / `login` / `accessPolicy`
  - `method`: 请求方法（默认 `POST`）
  - `path`: 覆盖内置路径，实现自定义接口
  - `body`: 自定义请求体（支持变量：`${token}` `${preTicket}` `${sessionId}` `${riskData}` `${username}` 等）
  - `rateLimited`: 是否应用 `accessPolicyRps` 全局限速
  - `headers`: 自定义请求头
  - `successCodes`: 业务成功码数组（默认 `["0"]`）
  - `extract`: 从响应提取变量到上下文（例：`"token": "data.token"`）
  - `continueOnFailure`: 当前步骤失败后是否继续后续步骤
  - `skipBusinessCodeCheck`: 跳过业务码校验（仅看接口可达性时可用）

## 3. 直接命令（不走脚本）

```powershell
& 'D:\Program Files\Go\bin\go.exe' run .\cmd\quic-loader\main.go `
  -scenario-file .\quic-scenario.sample.json `
  -output ..\results\quic-team-manual
```

## 4. 输出文件

- `summary.json`: 总体成功率、RPS、分步骤统计
- `timeline.csv`: 每一步明细时序
