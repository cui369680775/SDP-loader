# SDP 产品架构与组件矩阵

> 来源：sdp-troubleshoot 技能库 + 2026-09 服务器扫描 + 本仓库设计文档。仅记录结构事实，不含任何凭据。

## 1. 产品分层与数据路径

SDP（软件定义边界，零信任接入产品）三层数据路径：

1. **控制层（QUIC/HTTPS）**：登录、MFA、Token、策略下发、在线维护。接口固定链路
   `authInfo → mfa → login(preTicket 换 token) → accessPolicy(token 取 VIP/公钥/allowIps)`。
   accessPolicy 是 WireGuard 上下文的唯一来源，缺该步无法建隧道。
2. **WireGuard 数据面**：加密隧道（namespace/interface/address/peer）、握手、路由、TX/RX。
3. **业务层（TCP/TLS/HTTP）**：业务请求必须在目标 namespace 网络栈内发出，
   链路为 经隧道 → 网关(AGW) → 授权应用。根网络栈请求不能验证隧道源地址，不可用于验收。

控制层 QUIC 新会话与业务层 TCP/TLS 新连接是**两种口径，禁止合并统计**。

## 2. 微服务组件矩阵（host 网络模式，容器直占宿主机端口）

所有 SDP 业务容器均为 `network_mode: host`，容器间调用形如
`http://<容器名>:<端口>`（compose `extra_hosts` 将容器名解析到 127.0.0.1）。
服务发现依赖 CoreDNS(53) + ETCD。

| 容器 | 端口 | 运行时 | 职责 |
|---|---|---|---|
| `zts-sdp-zmoc-gw` | 65443 (HTTPS) | OpenResty | 对外总接入网关（控制台 + API 前端） |
| `xd-sdp-controller` | 60001/60030(xd-sdp-proxy)/60031/2019(caddy admin) | Go | 控制面核心：策略编译、路由调度、网关控制下发；内嵌 xd-sdp-proxy |
| `xd-sdp-identity` | 60044 | Java 17 | 统一身份鉴权（authInfo/mfa/login） |
| `xd-sdp-admin` | 60045(ipam Go)/60040(Java，推断) | Java+Go | 管理后台 + IPAM 地址池 |
| `zts-sdp-ace` | 60041/50002 | Go | 访问控制引擎（实时动态权限决策） |
| `zts-sdp-risk` | 8008 | Java | 风险感知计算 |
| `zts-sdp-risk-admin` | 60042 | Java | 风险策略管理 |
| `zts-sdp-risk-perception` | 60046 | Go | 终端/网络态势探针汇总 |
| `zts-sdp-integration` | 60043 | Java | 第三方联动（短信/4A/LDAP） |
| `xd-sdp-invisiguard` | 60032 | Go (XDP/eBPF) | 网络隐身、SPA 单包敲门防探测 |
| `zts-sdp-agw` | 12345（主隧道接入）+ 62000-65000 段大量监听 | OpenResty/C | 业务数据隧道接入网关；每客户端会话分配独立监听端口（单节点数百个 62xxx 监听属正常设计） |
| `zeg-mgw-go` | 60002(xd-sdp-gwl4) | Go | 四层管理网关 |
| `xd-sdp-helper` | 60003 | Go | 辅助进程 |
| `xd-sdp-steward` | 内部自愈 | Go | 节点运维守护（access.log 达 100MB+，持续写入） |
| `autoheal` | — | Go | **自动重启 unhealthy 容器**（归因时注意：容器"刚启动"可能是 autoheal 所为） |

`xd-sdp-agw` 目录结构（宿主机 `/home/xindun/agw/`：conf/html/logs/sbin/temp/utils），
`conf/running/` 为 nginx 风格配置：`agw.conf`、`stream/`、`http/`、`pbac_auth.lua`、
`stream_2fa.lua`、`identity_subrequest.conf`、`xd_sub_request.conf`、`watermark.js` 等，
即 AGW 内嵌 PBAC 授权 Lua、2FA 流、水印与身份子请求逻辑。

## 3. 中间件与基础设施

| 组件 | 端口 | 宿主机数据路径 | 说明 |
|---|---|---|---|
| MySQL (`tfmysql` 8.0.31) | 3306/33060 | `/home/xindun/sdp/mysql_data` | 库：`sdp`、`xdzts_sdp_{admin,identity,ace,integration,risk,risk_admin}` |
| Redis (`sdp-redis` 7.0.8) | 6379 | Docker 匿名卷 | 缓存/会话 |
| ETCD 3.5.9 | 2379/2380 | `/home/xindun/middleware/etcd/data` | 配置与服务发现；三节点集群命名 `etcd1/2/3` |
| EMQX 5.7.1 | 1883/8883(MQTT/SSL)/18083(Dashboard)/8083/8084/437x(集群) | `/home/xindun/middleware/emqx/data` | MQTT 长连接（客户端在线维持、策略推送）；集群命名 `emqx1/2/3`，节点名 `emqx01@<ip>` |
| ClickHouse 23.11 | 9000(TCP)/8123(HTTP)/9004/9005/9009 | `/home/xindun/middleware/data/clickhouse` | 日志/行为分析存储（Signoz 亦使用） |
| CoreDNS 1.11 | 53/UDP | `/home/xindun/common/dns/Corefile` | 解析 `xd-sdp-identity`、`sdp-mqtt` 等容器名 |
| Zookeeper 3.7 | 2181/3888(peer)/8080(admin) | — | Signoz 依赖 |
| SigNoz APM 0.38 | 3301(Web)/4317(OTLP gRPC)/4318(OTLP HTTP) | `/home/xindun/middleware/signoz` | 可观测平台；bridge 网络 + 端口发布 |
| Prometheus | **9999**（`tf-prometheus-cluster`，`--web.listen-address=:9999`，retention 30d） | — | **压测监控数据源**；scrape：自 + `tf-node-exporter-{1,2,3}:9100` |
| Grafana | 3000 (`tf-grafana`) | — | 看板 |
| node-exporter | 9100 (`tf-node-exporter`) | — | 主机指标 |
| NTP | — (`sdp-ntp-client`) | — | 时间同步（时间戳对齐依赖） |

## 4. 关键调用关系（性能分析视角）

- 控制层重接口：`accessPolicy`（策略+密钥材料下发）是控制面最重的一步，
  压测侧有独立限流 `accessPolicyRPS`；`login` 次之（P95 基线见压测验收知识）。
- 客户端在线维持走 **EMQX MQTT 长连接**（心跳/推送）+ **refreshToken 轮询**（HTTP 到 identity）。
  MQTT 集群异常会表现为客户端在线维护/推送类失败，而非控制面 5xx。
- 业务流量路径：客户端 namespace → WireGuard 隧道 → AGW(12345/62xxx) → 授权应用；
  AGW 与 RBAC（AllowedIPs）决定业务是否放行。
- 控制器 ↔ 身份/策略/风险等服务均为本机回环调用（host 网络 + extra_hosts），
  **单机上任一 Java 服务 GC/过载都会直接抬升控制链 P95**。
- 风险链路：`zts-sdp-risk`(8008)/`risk-admin`(60042)/`risk-perception`(60046) 参与
  riskData 计算，accessPolicy 参数校验失败（业务码 1112B0103/1112B0201）需核对
  token、pubkey、riskData.devInfo、ipController、userId。
- 遥测：Java 服务经 OTLP gRPC(4317) 上报 Signoz；Go 服务日志落宿主机文件。
  **OTEL 上报超时（grpc code 2 timeout）是已观测到的常态告警**，只影响观测面，不影响业务链路。
