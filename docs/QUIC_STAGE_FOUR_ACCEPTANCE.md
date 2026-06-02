# QUIC 压测工具阶段四验收清单

## 目标

阶段四聚焦可交付和可运维：桌面启动不再被生产构建阻断，Agent bundle 有版本清单，Manager 明确使用当前 bundle 目录，测试组可以用统一脚本完成发布前自检。

## 桌面启动

1. 双击或执行 `start_desktop.bat`。

预期：
- 脚本使用 UTF-8 输出。
- 先执行 `npm run typecheck`。
- 不再在启动前强制执行 `vite build`。
- TypeScript 检查通过后启动 Tauri dev。

## Agent Bundle

1. 执行：

```powershell
powershell -ExecutionPolicy Bypass -File .\build-linux-bundle.ps1
```

预期：
- 生成 `dist\quic-remote-bundle-linux-amd64`。
- 包含 `quic-loader`、`quic-remote-agent`、`quic-agent-manager`。
- 包含 `manifest.json` 和 `VERSION.txt`。
- `manifest.json` 中有构建时间、目标平台、文件大小、SHA256。

## Manager Bundle 服务

1. 执行 `run-agent-manager.ps1`。
2. 访问 `http://127.0.0.1:18081/api/bundle/info`。

预期：
- 返回 `curl_command`。
- 返回 `bundle_dir`。
- 返回 `bundle_manifest`。
- 下载接口使用当前 `bundle_dir` 中的二进制。

## 发布前验证

1. 执行：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-release.ps1
```

预期：
- 前端 `typecheck` 通过。
- Windows 三个 Go 二进制构建通过。
- Linux Agent bundle 构建通过。
- 输出 manifest。

