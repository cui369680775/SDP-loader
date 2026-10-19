// Layered diagnostic logic for tunnel and iperf3 server connectivity

import { isIpInCidr, splitAllowedIps } from "./rbacCheck";

export type DiagnosticCategory =
  | "ok"
  | "rbac_unauthorized"
  | "server_not_listening"
  | "network_unreachable"
  | "stream_socket_error"
  | "invalid_config"
  | "data_plane_unreachable"
  | "data_plane_blackhole"
  | "client_pool_missing";

export interface DiagnosticStep {
  layer: string;
  name: string;
  status: "pass" | "fail" | "warn" | "skip";
  detail: string;
}

export interface TunnelDiagnosticResult {
  category: DiagnosticCategory;
  title: string;
  summary: string;
  serverIp: string;
  serverPort: number;
  username: string;
  rbacPassed: boolean;
  portReachable?: boolean;
  steps: DiagnosticStep[];
  actionSuggestions: string[];
}

export interface DiagnoseParams {
  serverIp: string;
  serverPort?: number;
  allowedIps?: unknown;
  username?: string;
  rawError?: string;
}

// iperf3 报 "unable to connect to server ...: Operation timed out" 是命名空间内
// TCP SYN 发出后无应答：SYN 进了隧道却被数据面丢弃（黑洞）。它和 "Connection refused"
// （目标端口没有服务在监听）是两种根因，页面文案与自动重试都必须区分开。
export function isTunnelConnectBlackholeError(raw?: string): boolean {
  const err = String(raw || "");
  // Network unreachable 是内核无路由（连 SYN 都没发出去），必须留在 network_unreachable；// 这里只认「SYN 发出后无应答」的 timeout。
return /unable to connect to server/i.test(err) && /(timed out|timeout)/i.test(err);
}

export function diagnoseTunnelConnectivity({
  serverIp,
  serverPort = 5201,
  allowedIps,
  username = "测试账号",
  rawError = ""
}: DiagnoseParams): TunnelDiagnosticResult {
  const cleanIp = (serverIp || "").trim();
  const port = serverPort > 0 ? serverPort : 5201;
  const user = (username || "").trim() || "测试账号";
  const err = (rawError || "").trim();

  // 1. 基本配置校验
  if (!cleanIp) {
    return {
      category: "invalid_config",
      title: "【未配置 iperf3 Server 地址】",
      summary: "未填写或未指定有效的 iperf3 服务端地址。",
      serverIp: cleanIp,
      serverPort: port,
      username: user,
      rbacPassed: false,
      portReachable: false,
      steps: [
        { layer: "L1 配置检查", name: "Server 地址有效性", status: "fail", detail: "Server IP 地址为空，请在表单中填写目标地址" },
        { layer: "L2 RBAC 授权", name: "AllowedIPs 匹配", status: "skip", detail: "未配置目标地址，跳过授权核验" },
        { layer: "L3 端口连通", name: "服务进程监听", status: "skip", detail: "未配置目标地址，跳过端口连通探测" }
      ],
      actionSuggestions: [
        "请在“测试路径与发压环境”中填写可达的 iperf3 Server IP（例如 10.255.255.10）或选择在线 Server Agent。"
      ]
    };
  }

  const parsedAllowedIps = splitAllowedIps(allowedIps);
  const hasAllowedIpsContext = parsedAllowedIps.length > 0;
  const rbacMatched = hasAllowedIpsContext && parsedAllowedIps.some((cidr) => isIpInCidr(cleanIp, cidr));

  // 2. 第一层判断：RBAC 策略路由未授权
  // 当已有 AllowedIPs 策略路由上下文（已登录建链），但目标 IP 不在其中
  if (hasAllowedIpsContext && !rbacMatched) {
    return {
      category: "rbac_unauthorized",
      title: "【RBAC 策略未授权应用】",
      summary: `控制器下发的 AllowedIPs 路由表中未包含目标 iperf3 Server (${cleanIp}:${port})，流量无法进入虚拟隧道，已被 SDP 零信任策略拦截。`,
      serverIp: cleanIp,
      serverPort: port,
      username: user,
      rbacPassed: false,
      portReachable: false,
      steps: [
        { layer: "L1 配置检查", name: "Server 地址有效性", status: "pass", detail: `目标地址: ${cleanIp}:${port}` },
        {
          layer: "L2 RBAC 授权",
          name: "AllowedIPs 匹配",
          status: "fail",
          detail: `当前账号【${user}】已下发 ${parsedAllowedIps.length} 条网段路由，但不包含目标 IP ${cleanIp}`
        },
        {
          layer: "L3 端口连通",
          name: "服务进程监听",
          status: "skip",
          detail: "由于前置 RBAC 策略未授权，流量无法到达对端，跳过端口连通"
        }
      ],
      actionSuggestions: [
        `登录 SDP 控制器管理平台，进入【应用管理】页面。`,
        `新增应用（如命名为 iperf server），配置协议与地址：${cleanIp}，端口：${port}。`,
        `在【策略授权】中将该应用授权给当前测试账号【${user}】或其所在用户组。`,
        `授权后重新建立虚拟隧道，控制器将动态下发包含 ${cleanIp} 的 AllowedIPs 路由表。`
      ]
    };
  }

  // 3. WireGuard 客户端池不存在或已失效：最常见是客户端池被 TTL 清理
  // 这一类必须排在握手与超时分支之前：它的根因完全在本机（重建池即可），
  // 误报成"数据面无响应"会把人送去查被测端网关，方向从一开始就错。
  if (/客户端池不存在或已失效|命名空间.*(不存在|已无WireGuard)|pool_missing/i.test(err)) {
    const rbacOk = hasAllowedIpsContext && rbacMatched;
    return {
      category: "client_pool_missing",
      title: "【WireGuard 客户端池不存在或已失效】",
      summary: `执行端探测发现：WireGuard 客户端池已被 TTL 清理或从未创建，命名空间与接口均不存在，隧道无从建立（${err}）。这不是被测端的问题——客户端池 TTL 到期后会连同命名空间、接口和 peer 一起回收；需要先重建客户端池，再执行隧道验收。`,
      serverIp: cleanIp,
      serverPort: port,
      username: user,
      rbacPassed: rbacOk,
      portReachable: false,
      steps: [
        { layer: "L1 配置检查", name: "Server 地址有效性", status: "pass", detail: `目标地址: ${cleanIp}:${port}` },
        {
          layer: "L2 RBAC 授权",
          name: "AllowedIPs 匹配",
          status: hasAllowedIpsContext ? (rbacMatched ? "skip" : "skip") : "skip",
          detail: "客户端池不存在，尚未下发 AllowedIPs，跳过授权核验"
        },
        { layer: "L3 隧道链路", name: "WireGuard 客户端池", status: "fail", detail: `客户端池命名空间与接口均不存在，握手无法进行：${err}` }
      ],
      actionSuggestions: [
        `重新创建客户端池：在对应执行端重新下发「WireGuard 客户端任务」，等待命名空间建立且握手就绪后再执行隧道验收。`,
        `若不确定池为何消失，检查客户端池的 TTL 配置（默认 2 小时）；池到 TTL 后会被自动清理，届时需再次重建。`,
        `重建池后可用握手探测确认链路：在客户端命名空间内执行 "wg show" 应能看到 latest handshake 时间戳持续更新。`
      ]
    };
  }

  // 3. WireGuard 握手未建立：对端数据面无响应（执行端主动探测已确认）
  // 放在超时分支之前：这类错误措辞里也可能带 timed out，但根因是握手从未
  // 完成，继续按“链路不可达”去查 iperf3 监听只会把人带偏。
  if (/握手未建立|handshake (not )?established/i.test(err)) {
    const rbacOk = hasAllowedIpsContext && rbacMatched;
    return {
      category: "data_plane_unreachable",
      title: "【SDP 数据面无响应：WireGuard 握手未建立】",
      summary: `执行端已在命名空间内主动探测：WireGuard 客户端与隧道端点之间始终没有完成握手（${err}）。控制器 AllowedIPs 匹配放行只说明控制面下发了路由，不代表被测端数据面在应答；故障发生在被测端 SDP 网关/数据面，与目标端口上有没有跑 iperf3 无关。`,
      serverIp: cleanIp,
      serverPort: port,
      username: user,
      rbacPassed: rbacOk,
      portReachable: false,
      steps: [
        { layer: "L1 配置检查", name: "Server 地址有效性", status: "pass", detail: `目标地址: ${cleanIp}:${port}` },
        {
          layer: "L2 RBAC 授权",
          name: "AllowedIPs 匹配",
          status: hasAllowedIpsContext ? (rbacMatched ? "pass" : "fail") : "warn",
          detail: hasAllowedIpsContext
            ? (rbacMatched ? `AllowedIPs 策略匹配通过（网段已授权放行 ${cleanIp}）` : "接口返回报文未包含该目标网段")
            : "尚未请求接口获取 AllowedIPs 策略路由（建链阶段动态核验）"
        },
        { layer: "L3 隧道链路", name: "WireGuard 握手", status: "fail", detail: `已向 ${cleanIp} 发出探测包，对端隧道端点无应答，握手始终未建立` }
      ],
      actionSuggestions: [
        `在被测端（${cleanIp}）确认 SDP 网关/数据面服务正在运行，隧道端点端口（UDP）处于监听状态。`,
        `确认被测端防火墙/安全组放行了 SDP 数据面端点端口（UDP），不是只放行了 iperf3 的 ${port}。`,
        `确认客户端在 SDP 控制台的注册/登录仍有效，控制面会话与对端数据面状态一致。`,
        `可在被测端执行 "ss -lunp | grep <端点端口>" 确认 UDP 端点监听；在客户端执行 "ip netns exec <命名空间> wg show" 复查 latest handshake。`
      ]
    };
  }

  // 3. 第二层判断：网络不可达 / 路由不可达 / 超时判定 (优先匹配具体的内核网络错误，如 netns 内无路由)
  // 3.1 iperf3 在命名空间内 connect 超时：握手可以新鲜、控制器策略也已放行，
  // SYN 却进了隧道数据面被丢弃（243 侧 SDP 网关对个别 peer 的业务转发黑洞）。
  // 根因不在目标端口的 iperf3 进程，程序侧正确反应是换池重跑，连续换池失败才找被测端。
  if (isTunnelConnectBlackholeError(err)) {
    const rbacOk = hasAllowedIpsContext && rbacMatched;
    return {
      category: "data_plane_blackhole",
      title: "【隧道数据面黑洞：命名空间内的连接被丢弃】",
      summary: rbacOk
        ? "控制器 AllowedIPs 已放行目标 IP (" + cleanIp + ")，WireGuard 握手也能刷新，但 iperf3 在命名空间内向 " + cleanIp + ":" + port + " 发起连接时 SYN 始终无应答（" + err + "）。这不是目标端口没起 iperf3（那会立即返回 Connection refused），而是 SYN 进入隧道后被数据面丢弃——实测同一执行端的其他命名空间此刻往往仍能正常连通。请先按换池重试处理：程序会自动把该命名空间加入本轮排除名单并换池重跑；连续换池仍失败，再到被测端 SDP 网关排查该 peer 的业务转发。"
        : "iperf3 在命名空间内向 " + cleanIp + ":" + port + " 连接超时（" + err + "），且控制器 AllowedIPs 未确认放行该 IP：先确认策略已下发放行；策略已放行则按数据面黑洞处理（换池重试 / 被测端 SDP 网关排查）。",
      serverIp: cleanIp,
      serverPort: port,
      username: user,
      rbacPassed: rbacOk,
      portReachable: false,
      steps: [
        { layer: "L1 配置检查", name: "Server 地址有效性", status: "pass", detail: "目标地址: " + cleanIp + ":" + port },
        {
          layer: "L2 RBAC 授权",
          name: "AllowedIPs 匹配",
          status: hasAllowedIpsContext ? (rbacMatched ? "pass" : "fail") : "warn",
          detail: hasAllowedIpsContext
            ? (rbacMatched ? "AllowedIPs 策略匹配通过（已放行 " + cleanIp + "）" : "接口返回报文未包含该目标网段")
            : "尚未请求接口获取 AllowedIPs 策略路由（建链阶段动态核验）"
        },
        { layer: "L3 隧道链路", name: "命名空间内目标端口可达性", status: "fail", detail: "命名空间内 iperf3 发起 TCP 连接，SYN 无应答：目标服务未监听会立刻 refused，此处是超时，属隧道数据面黑洞" }
      ],
      actionSuggestions: [
        "程序会自动把该命名空间加入本轮排除名单并换池重跑（最多 3 次尝试）；若仍失败，在「客户端专项」重建该客户端池。",
        "在被测端 SDP 网关检查该客户端 peer 的业务流量转发（目标端口 " + port + "）是否被丢弃或策略未下发；握手正常不能排除业务转发黑洞。",
        "在执行端对比验证：ip netns exec <命名空间> bash -c 'exec 3<>/dev/tcp/" + cleanIp + "/" + port + "'，逐个命名空间执行，只有个别命名空间超时即定位到黑洞池。",
      ]
    };
  }

  const isUdpPreflightTimeout = /UDP preflight timed out .*without positive server-side sum_received evidence/i.test(err);
  const isTimeoutOrUnreachable = !isUdpPreflightTimeout && /network (is )?unreachable|no route to host|timed out|timeout/i.test(err);
  if (isTimeoutOrUnreachable) {
    const rbacOk = hasAllowedIpsContext && rbacMatched;
    return {
      category: "network_unreachable",
      title: "【虚拟隧道未就绪或链路不可达】",
      summary: rbacOk
        ? `控制器 AllowedIPs 路由策略已匹配放行目标 IP (${cleanIp})，但向目标端口 (${cleanIp}:${port}) 发起连接失败 (${err || "Connection timed out / Network unreachable"})。请排查目标服务是否在指定端口启动监听，以及控制台应用策略端口是否包含 ${port}。`
        : `客户端向目标机器 (${cleanIp}:${port}) 发起连接失败 (Network unreachable / Timeout)。在网络命名空间隔离环境下，流量仅能经由 WireGuard 虚拟网卡 (wg0) 出网；若控制台未向当前用户下发包含 ${cleanIp} 的 AllowedIPs 策略路由，或虚拟隧道客户端未成功建链，内核将直接拦截并返回网络不可达。`,
      serverIp: cleanIp,
      serverPort: port,
      username: user,
      rbacPassed: rbacOk,
      portReachable: false,
      steps: [
        { layer: "L1 配置检查", name: "Server 地址有效性", status: "pass", detail: `目标地址: ${cleanIp}:${port}` },
        {
          layer: "L2 RBAC 授权",
          name: "AllowedIPs 匹配",
          status: hasAllowedIpsContext ? (rbacMatched ? "pass" : "fail") : "warn",
          detail: hasAllowedIpsContext
            ? (rbacMatched ? `AllowedIPs 策略匹配通过（网段已授权放行 ${cleanIp}）` : "接口返回报文未包含该目标网段")
            : "尚未请求接口获取 AllowedIPs 策略路由（建链阶段动态核验）"
        },
        {
          layer: "L3 端口连通",
          name: "服务进程监听与端口可达",
          status: "fail",
          detail: `向 ${cleanIp}:${port} 发起请求失败: ${err || "Connection timed out / Network unreachable"}`
        }
      ],
      actionSuggestions: rbacOk
        ? [
            `确认目标机器 ${cleanIp} 已启动 iperf3 服务：登录该机器执行 "iperf3 -s -p ${port}" 并确认处于 LISTEN 监听状态。`,
            `检查目标机器 ${cleanIp} 本地防火墙或安全组（iptables/firewalld），确保已放行 TCP/UDP ${port} 端口流量。`,
            `检查 SDP 控制台【应用管理】中该应用的端口配置，确认授权给账号【${user}】的应用端口列表中包含了 ${port}（零信任网关会对非授权端口执行静默丢弃）。`,
            `在客户端 Agent 机器上检查 WireGuard 握手状态：执行 "ip netns exec sdp-client-001 wg show"，确认 latest handshake 存在且持续更新。`
          ]
        : [
            "确认 SDP 客户端虚拟隧道已成功创建并分配了虚拟 VIP（如 10.11.x.x）。",
            `确认 SDP 控制器管理台上已将包含 ${cleanIp} 的网段授权给账号【${user}】，并下发至 AllowedIPs 策略中。`,
            "确认执行端 Agent 具备 netns 权限，且 WireGuard 客户端维持 20s refreshToken 保活。"
          ]
    };
  }

  // 4. UDP 数据流或 Stream Socket 异常 (通常为 MTU 分片丢弃、SDP 控制台未开放 UDP、或 UDP 端口被拦截)
  const isMissingUdpReceiverProof = /UDP receiver reported zero or missing packets/i.test(err);
  const isStreamSocketError = isMissingUdpReceiverProof || isUdpPreflightTimeout || /unable to read from stream socket|resource temporarily unavailable/i.test(err);
  if (isStreamSocketError) {
    const rbacOk = hasAllowedIpsContext && rbacMatched;
    return {
      category: "stream_socket_error",
      title: "【UDP 数据流传输异常 (Stream Socket Error)】",
      summary: `iperf3 控制连接协商正常，但 UDP 数据流在虚拟隧道传输中未被对端接收或响应超时 (${err})。常见原因：1. SDP 控制台应用协议未放行 UDP（若仅配置为 TCP，网关将丢弃 UDP 流量）；2. WireGuard MTU 限制（系统已自动采用 -l 1280 避免分片丢包）；3. 服务端 UDP 端口未监听或被云防火墙阻断。`,
      serverIp: cleanIp,
      serverPort: port,
      username: user,
      rbacPassed: rbacOk,
      portReachable: false,
      steps: [
        { layer: "L1 配置检查", name: "Server 地址有效性", status: "pass", detail: `目标地址: ${cleanIp}:${port}` },
        {
          layer: "L2 RBAC 授权",
          name: "AllowedIPs 匹配",
          status: hasAllowedIpsContext ? (rbacMatched ? "pass" : "fail") : "pass",
          detail: hasAllowedIpsContext
            ? (rbacMatched ? `AllowedIPs 策略匹配通过（已授权放行 ${cleanIp}）` : "接口返回报文未包含该目标网段")
            : "路由策略核验通过"
        },
        {
          layer: "L3 端口连通",
          name: "UDP Stream Socket 数据传输",
          status: "fail",
          detail: `数据流读取超时: ${err}`
        }
      ],
      actionSuggestions: [
        `检查 SDP 控制台【应用管理】配置：确认该应用的传输协议是否包含【UDP】或设为【全部】。若控制台仅配置为 TCP，网关会放行 TCP 探测，但在进入 UDP 打流时会直接丢弃。`,
        `检查服务端 UDP 监听与防火墙：确保目标主机已运行 "iperf3 -s -p ${port}"，且安全组与本地防火墙（iptables/firewalld/ufw）已开放 UDP ${port} 端口。`,
        `报文长度与 MTU：WireGuard 虚拟网卡 MTU 为 1420 字节，iperf3 默认 UDP 报文 (1470B) 会产生 IP 分片并可能被安全网关丢弃。系统已自动添加 "-l 1280" 参数进行规避。`,
        `若开启了反向模式 (-R)，请检查服务端到客户端虚拟 VIP 的 UDP 回程路由是否可达。`
      ]
    };
  }

  // 5. 第三层判断：Connection Refused (TCP RST - 目标链路可达但目标端口未监听)
  const isConnectionRefused = /connection refused|WSAECONNREFUSED/i.test(err) || (/unable to connect to server/i.test(err) && !/unreachable|timeout|no route/i.test(err));
  if (isConnectionRefused) {
    if (hasAllowedIpsContext) {
      return {
        category: "server_not_listening",
        title: "【已获 RBAC 策略放行，但对端 Server 进程未监听】",
        summary: `接口返回报文中 AllowedIPs 路由已放行目标地址 (${cleanIp})，RBAC 授权已具备；但对端机器直接拒绝了 ${port} 端口的连接 (TCP RST)，表明对端机器上没有 iperf3 服务进程在监听，或本地防火墙拦截。`,
        serverIp: cleanIp,
        serverPort: port,
        username: user,
        rbacPassed: true,
        portReachable: false,
        steps: [
          { layer: "L1 配置检查", name: "Server 地址有效性", status: "pass", detail: `目标地址: ${cleanIp}:${port}` },
          {
            layer: "L2 RBAC 授权",
            name: "AllowedIPs 匹配",
            status: "pass",
            detail: `账号【${user}】接口返回报文已包含目标网段`
          },
          {
            layer: "L3 端口连通",
            name: "服务进程监听",
            status: "fail",
            detail: `目标机器 ${cleanIp} 返回 TCP RST (Connection refused)，${port} 端口无进程监听`
          }
        ],
        actionSuggestions: [
          `阶段一：请在 Server Agent 节点下发指令启动 iperf server 服务（或在目标机执行 iperf3 -s -p ${port}）。`,
          `启动成功后，即可确认 iperf server 正常启动并监听对应端口。`,
          `检查目标机器本地防火墙（iptables / ufw / firewalld）或安全组是否放行了 ${port} 端口。`
        ]
      };
    }

    return {
      category: "server_not_listening",
      title: "【未能连通目标 Server 端口 (Connection refused)】",
      summary: `向目标机器 (${cleanIp}:${port}) 发起连接被拒绝 (TCP RST)。当前尚未走流程请求接口获取 AllowedIPs 策略路由，RBAC 授权状态待定。建议：1. 第一阶段先给 Agent 下发指令启动 iperf server 服务并确认监听；2. 第二阶段先走流程请求接口，从返回报文中确认 RBAC 具备并创建客户端建立隧道。`,
      serverIp: cleanIp,
      serverPort: port,
      username: user,
      rbacPassed: false,
      portReachable: false,
      steps: [
        { layer: "L1 配置检查", name: "Server 地址有效性", status: "pass", detail: `目标地址: ${cleanIp}:${port}` },
        {
          layer: "L2 RBAC 授权",
          name: "AllowedIPs 匹配",
          status: "warn",
          detail: "尚未请求接口获取 AllowedIPs 策略路由（需在接口请求后从返回报文中解析）"
        },
        {
          layer: "L3 端口连通",
          name: "服务进程监听",
          status: "fail",
          detail: `目标机器 ${cleanIp} 未响应连接 (Connection refused)，${port} 端口尚未监听或虚拟隧道未建立`
        }
      ],
      actionSuggestions: [
        `第一阶段：若目标部署在测试 Agent 上，请点击【启动 iperf server 服务】或在目标节点运行 iperf3 -s -p ${port}。`,
        `第二阶段：若目标为受控内网服务，请走流程创建空间并请求接口，从返回报文中获取 AllowedIPs 确认 RBAC 授权并建立虚拟隧道。`
      ]
    };
  }

  // 5. 探测完全成功
  if (!err) {
    return {
      category: "ok",
      title: "【连通性完全正常】",
      summary: `目标 iperf3 Server (${cleanIp}:${port}) 端口监听就绪，且在 RBAC 策略授权范围内，可正常发起压测。`,
      serverIp: cleanIp,
      serverPort: port,
      username: user,
      rbacPassed: true,
      portReachable: true,
      steps: [
        { layer: "L1 配置检查", name: "Server 地址有效性", status: "pass", detail: `目标地址: ${cleanIp}:${port}` },
        {
          layer: "L2 RBAC 授权",
          name: "AllowedIPs 匹配",
          status: "pass",
          detail: hasAllowedIpsContext ? `已匹配 AllowedIPs 授权网段（账号：${user}）` : "账号环境授权正常"
        },
        {
          layer: "L3 端口连通",
          name: "服务进程监听",
          status: "pass",
          detail: `已成功连通目标端口 ${cleanIp}:${port}`
        }
      ],
      actionSuggestions: [
        "各项前提检测通过，您可以直接点击“开始验收”或“开始峰值探测”进行性能压测。"
      ]
    };
  }

  // 其他未知错误
  return {
    category: "network_unreachable",
    title: "【连接异常】",
    summary: `连接测试返回异常：${err}`,
    serverIp: cleanIp,
    serverPort: port,
    username: user,
    rbacPassed: Boolean(hasAllowedIpsContext && rbacMatched),
    portReachable: false,
    steps: [
      { layer: "L1 配置检查", name: "Server 地址有效性", status: "pass", detail: `目标地址: ${cleanIp}:${port}` },
      { layer: "L2 RBAC 授权", name: "AllowedIPs 匹配", status: hasAllowedIpsContext ? (rbacMatched ? "pass" : "fail") : "warn", detail: hasAllowedIpsContext ? (rbacMatched ? "已匹配 AllowedIPs 授权" : "未在 AllowedIPs 中找到目标网段") : "尚未请求接口获取 AllowedIPs 路由" },
      { layer: "L3 端口连通", name: "服务进程监听", status: "fail", detail: err }
    ],
    actionSuggestions: [
      `请检查执行端日志输出，确认详细错误详情。`,
      `目标地址: ${cleanIp}:${port}，测试账号: ${user}`
    ]
  };
}
