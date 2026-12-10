# Web 模式部署（Linux）

同一份前端代码有两种运行方式：

- **桌面模式（Windows）**：Tauri 壳启动 Manager + Agent，界面是原生窗口。
- **Web 模式（Linux）**：Manager 监听端口、托管前端静态资源、自带登录，操作者用浏览器访问。

浏览器运行在操作者的机器上，Manager 和压测 Agent 运行在 Linux 压测机上。前端所有
Agent 调用都经由 Manager 的 `/api/agent/proxy`，所以浏览器只需要能访问 Manager 的
一个端口。

## 构建

```powershell
.\scripts\build_desktop.ps1
```

一次构建产出**一个一体化发布包** `dist\desktop-windows-amd64\`，同时包含：

- Windows 桌面模式：`sdp_perfload.exe`
- Linux Web 模式：`dist\sdp-agent-v<版本>-amd64\`（含 `web\`、`install-manager.sh`、`install.sh`）
- 根目录 `install-linux.sh`：Linux 侧一键入口

构建结束还会生成单文件分发件：
`dist\sdp-perf-v<GUI版本>-agent<Agent版本>-windows-linux.zip`。
分发只发这个 zip；Windows 解压后运行 `sdp_perfload.exe`，Linux 解压后运行
`sudo bash install-linux.sh`。

只做 Linux 包（或 Agent 包）时仍可单独执行 `.\scripts\build-linux-bundle.ps1`；
只要 Agent 包用 `-SkipWeb`。

## 安装

如果拿到的是整个一体化发布包（Windows 目录），把它复制到 Linux 压测机后，在包根目录执行：

```bash
sudo bash install-linux.sh
```

脚本会直接在 `dist/sdp-agent-v*-amd64/` 上调用 `install-manager.sh`
（目录里如果另有同名 tar.gz 则先解压），参数会原样透传（例如 `--port`、`--secret`）。

也可以只把 `dist/sdp-agent-v*-amd64/` 目录复制到 Linux，进入该目录执行：

```bash
cd sdp-agent-v<版本>-amd64
sudo bash ./install-manager.sh
```

脚本会完成：

1. 复制运行时到 `/opt/sdp-perf`
2. 生成 Web 登录账号/密码（可用 `--user` / `--secret` 指定）
3. 生成 `/etc/systemd/system/sdp-perf-manager.service` 并开机自启
4. 检测 firewalld/ufw 并放行端口（`--no-firewall` 可跳过）
5. 启动服务并打印访问地址与登录账号密码

许可证不再要求命令行提供：服务先启动，登录后在「License授权」页面导入。

常用参数：

```bash
sudo bash ./install-manager.sh \
  --port 60443 \
  --bind 0.0.0.0 \
  --dir /opt/sdp-perf \
  --user admin \
  --secret 'your-own-secret'
```

其他参数：`--no-auth`（关闭登录，仅限隔离网络）、`--no-firewall`（不自动放行端口）。

## 卸载

在发布包根目录执行：

```bash
sudo bash uninstall-linux.sh
```

默认同时清理 Linux Web Manager、包内本机 Agent、systemd 服务、Web 登录环境文件、
安装目录、内核调优文件和 Manager 防火墙端口。常用选项：

- `--manager`：只清理 Manager
- `--agent`：只清理 Agent
- `--keep-data`：保留 Manager 的 `manager-data`（许可证、历史、登录配置和证书）
- `--keep-config`：保留 Agent 配置目录
- `--keep-tuning`：保留内核调优文件

`dist/sdp-agent-v*-amd64/uninstall.sh` 仍可直接使用；不带参数时保持旧的 Agent-only
行为，传 `--all` 才同时清理 Manager。

## 安装后的目录

安装包只作为安装源使用，不应把包目录 `/root/SDP-perf-*` 当作长期运行目录。
安装后的业务文件尽量集中在一个产品目录：

| 位置 | 内容 |
| --- | --- |
| `/opt/sdp-perf/` | Manager、本机 Agent、Web、Categraf 资产、样本和运行脚本 |
| `/opt/sdp-perf/config/manager.env` | Manager 监听参数和 Web 登录初始配置，0600 |
| `/opt/sdp-perf/manager-data/` | 许可证、登录哈希、TLS 证书、终端清单、历史与 Web 配置 |
| `/opt/sdp-perf/remote-jobs/` | 本机 Agent 运行任务和监控输出 |
| `/etc/systemd/system/sdp-perf-manager.service` | systemd 必需的托管入口 |
| `/etc/sysctl.d/`、`/etc/security/limits.d/` | Agent 使用的高并发内核调优；由卸载器回收 |

远程 Agent 使用单独目录 `/opt/quic-remote` 和 `/etc/sdp-perf-agent`，用于有独立
systemd 服务生命周期的节点；不要再手工混放 Manager 与远程 Agent 的二进制。

## 登录

Manager 默认启用登录：账号 + 密码 + HMAC 签名 Cookie（12 小时，HttpOnly，
SameSite=Strict，TLS 下带 Secure）。

- 默认账号 `admin`，默认密码 `Sdp@123456`；首次登录后请立即在右上角
  帮助菜单的「修改密码」里更换。
- 安装时可用 `--user` / `--secret` 指定初始账号密码，写入
  `/opt/sdp-perf/config/manager.env`（0600），首次启动时转存为
  `<work-dir>/web-auth.json`（只存密码哈希，0600）。
- 之后以 `web-auth.json` 为准；页面改密码只更新这个文件，不再依赖环境变量。
- 重装默认沿用 `web-auth.json` 里的密码；要用 `--secret` 强制重置时，安装脚本会
  删除旧凭证并按新密码重建。
- 右上角帮助菜单还提供「退出登录」；会话 12 小时过期或被服务端判定失效时，
  页面会自动回到登录页。
- 安装时加 `--no-auth` 可关闭登录（仅限受控隔离网络），此时账号菜单里的
  「修改密码 / 退出登录」不会出现。

忘记密码：删除 `/opt/sdp-perf/manager-data/web-auth.json` 后重启服务，会按
环境变量或内置默认值重建。

**License 授权**：登录后从右上角帮助菜单或左侧导航进入「License授权」，上传
`license.dat` 即可。浏览器读取文件，服务端验签通过后才写入
`manager-data/license.dat`；导入后立即生效，不需要重启服务。

以下调用不需要 Cookie（它们是机器/脚本接口，用各自的凭证）：

- `/api/health`
- `/api/bundle/*`（curl 一键安装）
- `/api/agent/register`、`/api/agent/session/poll`、`/api/agent/session/result`
- 本机 loopback 调用（`sdp-perf` CLI、MCP 子进程、服务器上的 curl）

其余 `/api/*` 都需要登录会话。如需完全关闭登录（仅限隔离网络）：

```bash
sudo systemctl edit sdp-perf-manager
# [Service]
# ExecStart=
# ExecStart=/opt/sdp-perf/quic-agent-manager ... -web-no-auth
sudo systemctl daemon-reload && sudo systemctl restart sdp-perf-manager
```

## 端口与防火墙

| 端口 | 用途 | 是否需要对外开放 |
| --- | --- | --- |
| 60443 | Manager API + Web UI | 是（操作者浏览器） |
| 60442 | 本机 Agent | 否（只走 Manager 代理） |
| 18089 | MCP HTTP（可选） | 否 |

安装脚本已处理 firewalld/ufw。手工放行：

```bash
sudo firewall-cmd --permanent --add-port=60443/tcp && sudo firewall-cmd --reload
# 或
sudo ufw allow 60443/tcp
```

## 本机同时作为压测节点

单机部署时，Manager 会自动拉起本机 Agent（`127.0.0.1:60442`），并在
`/api/agent/list` 里以“<主机名>（本机）”出现。因此在“压测 / 专项”的 Agent
选择里可以直接勾选它，不需要额外装一台压测机。

- 本机节点标记为 `local`，终端管理里只提供“诊断”，不提供部署/更新/卸载。
- 节点名称可在终端管理里直接重命名，保存在 `<work-dir>/local-agent.json`。
- 需要更多压测机时，把同一个安装包复制过去执行 `sudo ./install.sh <本管理器地址>`。
- 本机 Agent 需要 root 或 `CAP_NET_ADMIN`（WireGuard 命名空间），服务默认以 root 运行。

## Agent 接入（HTTPS / 自签名）

Web 模式默认用自签名证书提供 HTTPS，因此：

- Manager 生成的安装命令是 `curl -fsSLk https://...`，`-k` 是跳过自签名校验所必需。
- `install-agent.sh` 在 `--manager-url` 为 `https://` 时会写入
  `manager.insecure_skip_verify: true`，否则反向会话会一直 TLS 握手失败、节点不会出现在终端管理里。
- 老版本安装的 Agent 配的是 `http://<ip>:60443`，升级 Manager 后需要重新执行一次安装命令
  （或手工改 `agent.yaml`：URL 改 https、加 `insecure_skip_verify: true`，再重启服务）。
- 如果 Manager 用 `-web-insecure` 启动（HTTP），安装命令里的 `-k` 无害，但 URL 必须写成 `http://`。

## 证书

不传 `-tls-cert/-tls-key` 时，首次启动会在 `<work-dir>/tls/` 生成自签名证书
（ECDSA P-256，SAN 含主机名和全部网卡 IP），机器 IP 变化后自动重新生成。浏览器
首次访问会提示证书不受信任，确认继续即可。

正式证书或统一由 nginx/Caddy 终止 TLS：

```bash
./quic-agent-manager -bind 0.0.0.0 -port 60443 -web -web-dir ./web \
  -tls-cert /etc/sdp/manager.crt -tls-key /etc/sdp/manager.key

# 或关闭内置 TLS，由前置代理转发到 127.0.0.1:60443
./quic-agent-manager -bind 127.0.0.1 -port 60443 -web -web-dir ./web -web-insecure
```

## 配置存储

Web 模式下测试配置会同时写：

- 浏览器的 `localStorage`（离线兜底）
- 服务端 `manager-data/web-model.json`（0600）

登录成功后先用服务端版本覆盖浏览器缓存，所以换一台机器打开还是同一套配置。
单用户部署，后写覆盖先写，不做冲突合并。

## 与桌面模式的差异

| 能力 | 桌面模式 | Web 模式 |
| --- | --- | --- |
| Manager/Agent 启停按钮 | 由 Tauri 壳负责 | 由 systemd 负责，页面不提供 |
| 导出 .docx/.csv | 原生保存对话框 | 浏览器下载 |
| 打开结果目录 | 打开本机目录 | 无意义，打开的是服务器目录 |
| 许可证 | 壳读取 license.dat 并提示 | Manager 启动时校验，页面不提示 |

## 当前限制与后续

- `/api/agent/proxy` 对**远程 Web 用户**只允许已注册 Agent 和本机 Agent；只有
  loopback 调用（桌面壳、CLI、MCP）保留“手工地址”兜底，不能拿它当通用内网请求转发器。
- `/api/bundle/*` 为兼容 `curl | bash` 一键安装保持免登录，响应中含 enrollment token；
  不要把该端口暴露到不可信网络。
- 登录是单用户共享密码，没有多用户与权限分级。
- 反向代理若与 Manager 同机部署，所有请求都会表现为 loopback，登录会被绕过；
  此时请让代理直接终止 TLS 并显式保留来源地址，或关闭 loopback 信任策略。
