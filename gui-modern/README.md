# SDP Loader Desktop GUI

`gui-modern` 是 SDP Loader 的 Tauri + React 桌面 GUI。

## 技术栈

- React 18
- TypeScript
- Vite
- Ant Design
- ECharts
- Tauri 2

## 开发运行

```powershell
npm install
npm run dev
```

默认开发地址：

```text
http://127.0.0.1:5178
```

Tauri 桌面开发模式：

```powershell
npm run tauri dev
```

## 构建

前端构建：

```powershell
npm run build
```

桌面 release 包构建由项目根目录脚本统一负责：

```powershell
cd ..
.\build_desktop.bat
```

输出目录：

```text
..\dist\desktop-windows-amd64
```

## 运行依赖

GUI 不是单独运行的前端页面。完整桌面包需要携带：

- `sdp_perfload.exe`
- `tools/quic-agent-manager.exe`
- `tools/quic-remote-agent.exe`
- `tools/quic-loader.exe`
- `tools/business-loader.exe`
- `tools/seed-loader.exe`
- `tools/wg-loader.exe`
- `samples/users_base_info.csv`

## 说明

项目级说明、构建、验证和版本管理流程见根目录 [README.md](../README.md)。
