# SDP 日志与监控体系（性能分析用）

## 1. 日志落盘布局

**业务日志（宿主机文件，容器挂载）**：`/home/xindun/sdp/<服务名>/logs/`

| 日志文件 | 服务 | 说明（扫描时体积） |
|---|---|---|
| `xd-sdp-steward/logs/access.log` | steward | 100MB，持续写入的访问流水 |
| `xd-sdp-controller/logs/slow.log` | controller | 78MB，**慢请求专项日志——定位 P95 劣化首选** |
| `xd-sdp-controller/logs/{access,proxy-access,stat,error}.log` | controller | access 22MB / proxy-access 21MB / stat 27MB / error 5MB |
| `zts-sdp-ace/logs/zts-sdp-ace-error.log` | ace | 76MB（**含 6 月历史启动 panic，勿与当前窗口混淆**） |
| `zts-sdp-ace/logs/zts-sdp-ace.log` | ace | 51MB |
| `zts-sdp-risk-perception/logs/*.log` | perception | 主日志 58MB + error 20MB |
| `xd-sdp-identity/logs/error.log` | identity | 13MB，当前仍在增长（NullPointerException 样例） |
| `zmoc/logs/error.log` | 接入网关 | 5MB |
| `xd-sdp-invisiguard/logs/{access,error}.log` | invisiguard | 小 |

**接入层/网关**：
- ZMOC（OpenResty）：`docker exec zts-sdp-zmoc-gw tail -n 50 /usr/local/openresty/nginx/logs/error.log`
- AGW：宿主机 `/home/xindun/agw/logs/`

**容器 stdout**：`docker logs <name>`（json-file 驱动）；Java 容器应用日志以宿主机文件为准。

## 2. 日志格式（三类，按此解析时间戳与级别）

1. **Go 服务（controller/steward/ace 等）— JSON 行**：
   ```json
   {"@timestamp":"2026-09-27T14:58:51.777+08:00","caller":"apihold/apiclient.go:143","content":"http://xd-sdp-identity:60044/identity/govern/userInfo, headers:map[Authorization:[REDACTED] Sdp-Agent:mac ...]"}
   ```
   时间戳 RFC3339 带毫秒与时区（+08:00）；调用对端以容器名:端口呈现，可直接还原调用链。
   **注意：access.log 会明文记录 Authorization 头与设备指纹（devFp）、userId——
   该日志进入任何外部系统前必须脱敏（AI 智能评估默认已开启出站脱敏）。**
   另有 `error.log`（错误）/`slow.log`（慢请求）/`stat.log`（统计）/`proxy-access.log`（代理流水）分文件。
2. **Go 服务另一种（ace）— TAB 分隔**：
   `2026-06-11 18:39:09\tERROR\truntime/panic.go:792\t[com.trusfort/zts/zts-sdp-ace]...`
3. **Java 服务（identity/admin/risk/integration）— logback 行**：
   ```
   2026-09-28 12:26:34,147 [XNIO-1 task-14] ERROR [c.t.s.c.core.exception.GlobalBizExceptionHandler] GlobalBizExceptionHandler.java:61 - 全局异常信息：
   java.lang.NullPointerException: null
   ```
   即 `yyyy-MM-dd HH:mm:ss,SSS [线程] LEVEL [类] 文件:行 - 消息`，紧随异常堆栈。

已知典型错误样例（供模式匹配）：
- identity：`GlobalBizExceptionHandler ... NullPointerException`
- controller→identity 调用失败：`request http://xd-sdp-identity:60044/...` + errdata 上下文
- ace 历史：`project run failed, stack: goroutine ... panic`

## 3. 监控数据源（压测监控接入点）

| 数据源 | 端点 | 内容 |
|---|---|---|
| Prometheus | `http://<节点>:9999`（retention 30d，`--web.enable-lifecycle`） | scrape job：`prometheus`（自身 tf-prometheus:9999）、`node-exporter`（`tf-node-exporter-{1,2,3}:9100`）×15s |
| node-exporter | `:9100` | 主机 CPU/内存/网络/磁盘/DIsk 等 `node_*` 指标 |
| Grafana | `:3000` | 现成看板 |
| Signoz (OTEL) | 3301 Web / 4317 gRPC / 4318 HTTP | Java 服务指标与链路；**上报超时为已知常态告警，仅观测面** |
| Categraf | 未在两套环境发现 | 压测工具的 Categraf 部署能力可按需下发 |

压测工具接入建议：资源监控选 Prometheus 源填 `http://<被测节点>:9999`；
CPU/内存/网络等归一化指标由压测工具侧映射，85% 阈值告警在工具内生效。

## 4. 排查命令速查（SSH 到被测节点执行）

```bash
# 容器异常/重启
docker ps -a --filter status=restarting --filter status=exited
docker inspect -f '{{.RestartCount}} {{.State.Health.Status}} {{.State.Health.FailingStreak}}' <容器>
# 端口离线定位（host 网络直接看宿主机）
ss -tlpn | grep -E ':(65443|60044|60045|60041|60042|60043|60046|60032|12345|60031)'
# 当前窗口错误（注意日志分文件）
tail -n 200 /home/xindun/sdp/xd-sdp-controller/logs/error.log
tail -n 200 /home/xindun/sdp/xd-sdp-controller/logs/slow.log      # 慢请求
grep -c ERROR $(ls -t /home/xindun/sdp/*/logs/error.log)          # 各服务错误计数
# 集群中间件
docker exec etcd1 etcdctl endpoint health
docker exec emqx1 emqx ctl cluster status
# 指标快照
curl -s 'http://127.0.0.1:9999/api/v1/query?query=up' | head -c 400
```

## 5. 归因注意事项

- **时间对齐**：宿主机走 sdp-ntp-client；日志时间均带 +08:00，与监控快照时间轴可直接比对。
- **autoheal**：容器"刚启动"可能是 autoheal 拉起的 unhealthy 容器，`RestartCount` 仍为 0，
  需结合 `State.Health` 与 autoheal 日志判断，勿直接归因业务。
- **host 网络互扰**：全部服务共享宿主机端口/CPU，压测期 Java GC、ClickHouse 查询、
  Signoz 采集都会与被测服务抢资源，CPU 尖峰归因要先分清进程（`pidstat`/`top -H`）。
- 大日志文件（100MB 级）禁止整读，按时间窗 `sed -n '/2026-09-28T14:0/,/2026-09-28T14:1/p'` 截取。
