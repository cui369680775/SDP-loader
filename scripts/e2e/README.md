# e2e 脚本

内置助手的五条端到端回归路径。每条都曾经在真实摸底测试中出过问题，靠人工发现；
这里把它们固定成可重复执行的脚本，避免下次改代码时同一个坑再踩一遍。

## 为什么是脚本，不是 Go 单元测试

Go 单测覆盖的是逻辑（`agent_settings_test.go`、`agent_attach_sweep` 等）。
这些脚本覆盖的是**接线**：HTTP 路由是否存在、JSON 字段名是否对得上、磁盘布局是否
还是 `<work-dir>/agent-memory/...`、界面上那个按钮真正发出的请求能不能成功。
历史上四次事故里，有三次是单测全绿但页面点了没反应 —— 就是这些脚本要挡住的。

## 运行

```powershell
# 从仓库根目录
powershell -NoProfile -File scripts/e2e/run-all.ps1

# 指定二进制（先把最新的打进 D:\gotmp\e2e）
go build -o D:\gotmp\e2e\quic-agent-manager.exe ./cmd/quic-agent-manager
powershell -NoProfile -File scripts/e2e/run-all.ps1 -ManagerBin D:\gotmp\e2e\quic-agent-manager.exe

# 保留临时目录以便排查
powershell -NoProfile -File scripts/e2e/run-all.ps1 -Keep
```

也可以单独跑某一条：

```powershell
$env:E2E_MANAGER_BIN = "D:\gotmp\e2e\quic-agent-manager.exe"
node scripts/e2e/e2e-settings.js
```

退出码非 0 表示失败，可以直接接 CI。

## 隔离约束

- **不会碰生产实例**（18081）。每条脚本自己起一个 Manager，端口 182xx，
  work-dir 在 `D:\gotmp\e2e-*` 下，跑完删除。
- 需要 license：默认取 `dist/license.dat`，可用 `E2E_LICENSE` 覆盖。
- 需要 MCP 子进程：默认取仓库 `bin\sdp-perf-mcp.exe`，可用 `E2E_MCP_BIN` 覆盖。
  只有 `e2e-skill-delete.js` 和 `e2e-step-limit.js` 真正用到它。
- 端口可用环境变量覆盖：`E2E_SETTINGS_PORT` / `E2E_SKILL_PORT` /
  `E2E_ATTACH_PORT` / `E2E_STEP_PORT` / `E2E_STUB_PORT`。

## 五条路径

### e2e-settings.js — 助手执行设置
护住的是「保存一个字段把别的字段冲掉」。断言默认值、越界截断（999 → 60）、
合并语义（只传预算时保留期不变）、自主预算不得低于手动预算、以及重启后仍在。

### e2e-skill-delete.js — 自定义技能删除
护住的是「助手生成的技能删不掉」。根因是 `List()` 返回 `source=file`，而界面只认
`custom`。现在模型是二元的：`builtin` 不可删，其余可删。断言自定义技能能建、能列、
能删、文件确实消失；内置技能删除返回 400；GET 走删除路由返回 405。

### e2e-attachments.js — 截图附件清理
护住的是「容量淘汰删掉了最新的」。规则两条，分别断言：
年龄规则（被引用永不删 / 十分钟宽限 / 超期删除）和容量规则（超上限时删最旧，
而不是删最新 —— 第一版 bug 正在这里）。另外断言 dry_run 不落盘、二次清理是空操作、
统计数字与磁盘一致。

### e2e-step-limit.js — ReAct 步数上限
护住的是「步数用尽时丢掉工具结果」和「合成指令写进会话」。用桩 LLM（有工具时反复
要 `env_list`，无工具时给收尾文本）跑到上限，断言 `status=step_limit`、
`steps==limit`、回复里有收尾内容、会话文件里没有合成指令、工具结果还在、
线程能在列表里恢复、以及自主模式用的是自主预算而不是手动预算。

### e2e-stream.js — 流式回复与提示词定制
护住的是「点了发送只有"思考中"，看不到任何过程」和「回复太啰嗦且无法定制」。
根因一是接口同步返回，整个 ReAct 循环跑完才有响应；二是 system prompt 写死。
脚本起一个会说 SSE 的桩 LLM，断言：响应是 `text/event-stream`；首事件是
`session`；至少两个 `delta` 且全部先于 `final`；拼接后的 delta 文本等于 final 的
reply；首个 delta 与 final 的时间差 ≥ 40ms（缓冲实现会把它们挤在同一毫秒）；
不传 `stream` 时仍走 JSON 且**不**向上游要流；回复风格与自定义指令真的进入了
provider 收到的 system prompt；自定义指令可以被清空（字符串字段的空值三态）。

## 加新脚本

在 `lib.js` 里复用 `startManager` / `startStubLLM` / `httpJson` / `run` / `main`，
脚本尾部一行 `main([{ name, run }])` 就够了。`startManager` 已经在退出时用
`taskkill /T` 杀掉整棵进程树，避免 MCP 孙进程占住端口影响下一条。
