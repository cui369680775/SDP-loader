# license-tool — License 授权管理工具（GUI）

位于 `cmd/license-tool/` 的授权签发与台账管理工具：Go 后端 + 内嵌 Web 前端，编译成**单个 exe**，双击即在本机浏览器打开界面，不依赖 Node/Rust，不访问外网，签名私钥不出本机。

与 `cmd/licensectl` 共用 `internal/license` 的签发与验签逻辑，签出的 `license.dat` 与 CLI 完全一致。

## 快速开始

```powershell
# 编译
go build -o dist\license-tool.exe ./cmd/license-tool

# 运行（默认监听 127.0.0.1:8790 并自动打开浏览器）
.\dist\license-tool.exe

# 常用参数
.\dist\license-tool.exe -addr 127.0.0.1:8790 `
  -key ..\..\license-private.key `
  -public license-public-key.txt `
  -store data\license-ledger.json `
  -out issued `
  -open=false
```

| 参数 | 默认值 | 说明 |
|---|---|---|
| `-addr` | `127.0.0.1:8790` | 监听地址，仅建议本机回环 |
| `-key` | `license-private.key` | 签名私钥；未显式指定时会依次在可执行文件目录、当前目录及其上级查找 |
| `-public` | `license-public-key.txt` | 密钥对生成时写出的公钥文件 |
| `-store` | `data/license-ledger.json` | 授权台账（含客户信息，权限 0600） |
| `-out` | `issued` | 签发的 `license.dat` 存放目录 |
| `-open` | `true` | 启动后自动打开浏览器 |

## 界面功能

- **签发授权**：客户名称（必填）、授权 ID（留空自动生成 `lic-YYYYMMDD-XXXXXX`）、生效日期、有效天数或指定到期日、备注。签发后立即与程序内嵌公钥自校验；不匹配会直接拒绝，除非勾选“针对自定义构建签发”。成功后展示报告并可一键下载 `license.dat`。
- **授权台账**：持久化记录授权 ID、客户、生效/到期日、剩余天数、状态（有效/已过期/未生效/已撤销/密钥不匹配）、签发时间、备注、密钥指纹、签发目录。支持搜索、刷新、导出 CSV（带 BOM，可直接用 Excel 打开）、下载、校验、撤销、移除。
  - **撤销**只记录在本工具台账中，不会回收已发放的文件；Manager/Agent 的实际拦截仍以文件有效期为准。
  - **移除**只删除台账条目，`issued/` 下的授权文件保留。
- **校验报告**：粘贴 `license.dat` 内容（原文或 base64），给出签名是否通过、有效期状态、剩余天数、校验用公钥与时间。
- **密钥状态**：私钥路径、是否存在、公钥、创建时间、是否与程序内嵌公钥一致；可生成密钥对（已存在私钥时需确认强制轮换，并提示必须重建二进制）。

## 目录结构

```
cmd/license-tool/
├── main.go            # 入口：参数解析、监听、启动浏览器
├── server.go          # HTTP API 与静态资源托管（go:embed）
├── store.go           # 授权台账读写（原子写、状态重算）
├── server_test.go     # 单测
└── frontend/          # 内嵌前端（index.html / app.js / style.css）
```

## API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/status` | 密钥状态、台账路径、签发目录、记录数 |
| POST | `/api/keygen` | 生成密钥对，`{"force": true}` 覆盖已有私钥 |
| POST | `/api/issue` | 签发授权并写入台账 |
| GET | `/api/records` | 台账列表（状态与剩余天数按当前时间重算） |
| GET | `/api/records/export` | 导出 CSV |
| GET | `/api/records/{id}` | 下载 `license.dat` |
| DELETE | `/api/records/{id}` | 从台账移除（保留文件） |
| POST | `/api/records/{id}/revoke` | 台账内标记撤销 |
| POST | `/api/verify` | 校验授权内容，返回报告 |

## 与既有工具的关系

- `cmd/licensectl`：CLI，适合脚本化与发布校验；本工具适合人工签发与授权记录管理。
- `gui-modern` 的 **License授权** 页：面向**被授权方**导入与查看状态；本工具面向**签发方**。
- 签发的授权文件与 `licensectl issue` 产物一致，Manager/Agent 无需任何改动。
