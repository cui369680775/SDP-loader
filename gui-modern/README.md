# QUIC Loader Modern GUI (Tauri + React)

## 目标

替换旧版 PowerShell 界面，提供现代化工作流：

1. 目标
2. 配置接口
3. 配置场景和参数
4. 开始执行
5. 结果展示
6. 导出报告

## 当前版本（MVP）

- 已完成现代化 UI 框架与主流程页面
- 已实现接口模板管理（模板勾选主模式 + 手工新增）
- 已实现场景依赖自动推断（可继续手动修改）
- 已实现执行参数页、命令预览、停止规则说明
- 已实现结果页总览 + 接口明细趋势图骨架
- 已实现导出页能力模型（Excel/HTML 可选，支持时间范围汇总）

## 启动（前端）

```powershell
cd D:\性能脚本优化\quic-loader\gui-modern
npm install
npm run dev
```

默认地址：

`http://127.0.0.1:5178`

## 启动（Tauri 桌面）

```powershell
cd D:\性能脚本优化\quic-loader\gui-modern
npm install
npm run tauri dev
```

## 下一步

- 对接现有 `cmd/quic-loader/main.go` 的本地执行生命周期（启动/停止/状态轮询）
- 对接 `cmd/quic-remote-agent/main.go` 的远程任务执行与实时拉取
- 报告导出落地为真实文件（Excel + HTML）
