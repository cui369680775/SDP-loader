# QUIC 压测工具阶段六验收清单

## 目标

阶段六把阶段五的浏览器本地历史升级为 Manager 端持久化历史。测试组可以通过同一个 Manager 查看历史任务，不再依赖某个浏览器的 localStorage。

## Manager 历史 API

1. 启动 `run-agent-manager.ps1`。
2. 访问：

```text
http://127.0.0.1:18081/api/history/list
```

预期：

- 返回 `records` 数组。
- Manager 数据目录下生成或维护 `run-history.json`。

## 历史写入

1. 打开 GUI。
2. 开始一次压测。
3. 打开历史任务并点击刷新历史。

预期：

- 历史来源显示为 `Manager 持久化`。
- 新任务在列表中可见。
- 任务状态、summary、rows、trend 会随轮询更新。

## Manager 不可用回退

1. 停止 Manager。
2. 打开历史任务。

预期：

- 历史来源显示为 `浏览器本地缓存`。
- 本地历史仍可恢复。
- 不影响压测结果页已有数据。

## 删除历史

1. 在历史任务中删除一条记录。

预期：

- Manager 可用时同步删除 Manager 端历史。
- Manager 不可用时至少删除浏览器本地历史。

## 边界说明

- 阶段六保存的是 GUI 提交的任务历史记录，不扫描所有 Agent 文件系统历史。
- Agent 端离线期间产生、但 GUI 从未记录的任务，暂不自动进入 Manager 历史。
