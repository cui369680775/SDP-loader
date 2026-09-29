# SDP 服务端环境拓扑与现状

> 扫描日期：2026-09-28。环境信息随变更失效，引用"扫描现状"一节时注意时效。
> 凭据一律不入库：243 管理员与三节点集群账号见运维侧记录。

## 1. 环境 A：单机全套（192.168.91.243）

- OS：Kylin Linux Advanced Server V10（8C，内存 13Gi，扫描时已用 11Gi——**内存水位高**）
- 角色：测试/运行环境，全部 SDP 服务 + 中间件单机部署，约 30 个容器
- 安装目录：`/home/xindun/sdp/`
  - `docker-compose.yml`（11.5KB，全 host 网络）+ `.env`（**凭据在此，不入库**；键名：
    SDP_ETCD_ENDPOINTS、SDP_MQTT_*、SDP_CLICKHOUSE_*、SDP_SIGNOZ_*、SDP_HOST_MARK、
    SDP_ETCD_NODENUM、SDP_LOGS_LEVEL、SPRING_PROFILES_ACTIVE、SDP_SYSTEM_DB_TYPE 等）
  - `start.sh` / `stop.sh`；每服务一个子目录（logs 挂载）：`xd-sdp-controller`、
    `xd-sdp-identity`、`zts-sdp-ace`、`zts-sdp-risk-perception`、`xd-sdp-steward`、
    `xd-sdp-invisiguard`、`zts-sdp-integration`、`zmoc`、`portal`、`db`、`tfredis`、`licenses`
  - MySQL 数据：`mysql_data/`；本机还部署 quic-remote-agent（:18080）与 iperf3（:10022）
- 中间件宿主路径：`/home/xindun/middleware/{etcd,emqx,data/clickhouse,signoz}`、
  `/home/xindun/common/dns/Corefile`

## 2. 环境 B：三节点集群（192.168.91.204 / 205 / 206）

- OS 同为 Kylin V10，8C/14Gi 每节点；账号统一（不入库）
- **部署方式：Ansible**（204 上有 `~/inventory` 与 `~/.ansible`）
- 每节点运行同一套 compose（与 243 的 `docker-compose.yml` 同大小/结构）+ 节点差异化 `.env`
  （`SDP_HOST_MARK`（204=host33）、`SDP_ETCD_ENDPOINTS` 指三节点、`SDP_ETCD_NODENUM`）
- 集群化中间件按节点编号命名：
  - ETCD：`etcd1`(204)/`etcd2`(205)/`etcd3`(206)，三成员集群，扫描时全部 started、
    `etcdctl endpoint health` 正常
  - EMQX：`emqx1`(204)/`emqx2`(205)/`emqx3`(206)，节点名 `emqx01@...` 等
  - node-exporter：Prometheus 抓取目标 `tf-node-exporter-{1,2,3}:9100`
- 每节点均有自己的 MySQL/Redis/Prometheus/Grafana/Signoz/AGW/全部业务容器（约 28-30 个）
- 节点特有目录（204 观察）：`~/agw`（AGW 安装，非 sdp 目录）、`~/mgw`、`~/lbagent`、
  `~/middleware`、`~/common`
- 客户定制镜像差异：204 的 `xd-sdp-invisiguard` 镜像 tag 为 `prj_bjrcb_03_test`（其余节点 `test`）
- 生产环境节点数更多，但组件、作用与日志形态与本三节点集群一致

## 3. 扫描现状与已知异常（2026-09-28，压测归因前必读）

1. **`zts-sdp-ace` 在 204 反复重启**：扫描期间多次观察到 "Up x seconds (health: starting)"，
   `State.Health.FailingStreak=1`，`RestartCount=0`（外部触发，疑似 autoheal 拉起）。
   → 压测期间若 accessPolicy/权限决策类错误率尖峰，先核对 ACE 容器状态与
   `/home/xindun/sdp/zts-sdp-ace/logs/`。
2. **EMQX 集群状态不一致**：204 视角 `running=emqx01, stopped=emqx03`；206 视角
   `running=emqx03, stopped=[]`；205 的 `emqx2` 扫描时已退出（"not running"）且
   `emqx1` 视角根本没有 emqx02 → **MQTT 集群可能未正常组网或已脑裂**。
   → 影响面：客户端在线维持/消息推送类失败，不影响控制面 HTTP/QUIC 接口本身。
3. **Signoz OTLP 上报超时**：`xd-sdp-admin` 日志常态出现
   `Failed to export metrics ...4317... timeout`（WARN，间歇）。仅观测面，不作为业务故障。
4. **内存水位**：243 已用 11Gi/13Gi（available 1.9Gi）；压测期 Linux 层内存压力
   （swap/直接回收）可能先于 SDP 服务本身成为瓶颈，需与监控快照交叉验证。
5. 243 未发现容器异常重启（全部 RestartCount=0，Up 4 weeks/7 weeks）。
6. 243 的 `zts-sdp-ace/logs/zts-sdp-ace-error.log` 存在历史启动 panic 残留（76MB，6 月），
   `xd-sdp-identity/logs/error.log` 有当前 `GlobalBizExceptionHandler NullPointerException`，
   读取日志时注意区分历史与当前窗口。
7. 243 上已部署 quic-remote-agent(:18080) 与 iperf3 server(:10022)，可直接作为压测执行端；
   三节点集群未发现这两者。

## 4. 端口速查（host 网络，`ss -tlpn` 直接可见）

- 业务：65443(网关) 60031/60001/60030/2019(控制器) 60044(身份) 60040/60045(管理)
  60041/50002(ACE) 8008/60042/60046(风险) 60043(集成) 60032(隐身) 60002(四层网关)
  60003(helper) 12345+62000-65000 段(AGW)
- 中间件：3306/33060 6379 2379/2380 1883/8883/18083 9000/8123 53 2181 3000 9999 9100
- 观测：3301 4317 4318 9090(bridge 发布端口，非 Prometheus) 9999(**Prometheus**)
- 压测：18080(quic-remote-agent) 10022(iperf3) —— 仅 243 观察到
