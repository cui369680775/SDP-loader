# QUIC Control Loader

独立 QUIC 控制层发压器（Go 版），参考现有 `登录场景-quic-梯度加压.jmx` 实现了登录主链路：

1. `/controller/authn/authInfo`
2. `/controller/authn/mfa`
3. `/controller/authn/login`
4. `/controller/strategy/accessPolicy`

## 特性

- 支持 HTTP/3 over QUIC（`quic-go/http3`）。
- 支持两种模式：
  - `reuse_connection`：尽量复用连接（默认）。
  - `new_connection`：每轮场景新建连接。
- 支持 CSV 数据驱动（账号、设备信息等）。
- 输出 `summary.json` + `timeline.csv`。

## 目录

- `cmd/quic-loader/main.go`：主程序
- `go.mod`：模块和依赖

## CSV 列要求

以下列名需要和 JMX 一致（首行表头）：

```text
username,ipPrivate,ipPublic,agentVersion,devId,osVersion,osName,os,devType,devName,brand,isRoot,mac,authType,isSecondAuth,code,cpuArchitecture,brandName,brandModel,osTypeDetails
```

## 运行

先安装 Go（建议 1.22+），然后执行：

```powershell
cd D:\性能脚本优化\quic-loader
go mod tidy
go run .\cmd\quic-loader\main.go `
  -host 10.64.68.95 `
  -port 60001 `
  -csv ..\基础信息获取0304.csv `
  -public-key "4WS0nBKgaVhXraEXPTb1TqIbI/fZvLeS4TuQyMcENVM=" `
  -duration 5m `
  -concurrency 100 `
  -timeout 10s `
  -mode reuse_connection `
  -insecure true `
  -output ..\results\quic-loader-smoke
```

## 参数说明

- `-host` 控制层 IP/域名
- `-port` 控制层端口
- `-csv` 用户数据 CSV 路径
- `-public-key` `accessPolicy` 用到的公钥
- `-duration` 压测持续时间
- `-concurrency` 并发虚拟用户数
- `-timeout` 单请求超时
- `-mode` `reuse_connection` 或 `new_connection`
- `-insecure` 是否跳过 TLS 证书校验
- `-output` 输出目录

## 输出文件

- `summary.json`：
  - 总成功/失败
  - 全局 P50/P95/P99
  - 分接口 P50/P95/P99
  - 错误类型统计
- `timeline.csv`：
  - 每个步骤的时间点、成功状态、耗时、状态码、错误信息

## 已知说明

- 当前版本聚焦“登录主链路”最小可用，不包含 JMX 里的所有后续接口。
- 当前机器若 `go` 未安装或未加入 PATH，命令会失败。安装后即可运行。
- 若服务端是自签名证书，先使用 `-insecure true`，后续再切换到正式证书校验。
