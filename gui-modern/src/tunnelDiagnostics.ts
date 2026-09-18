// Layered diagnostic logic for tunnel and iperf3 server connectivity

import { isIpInCidr, splitAllowedIps } from "./rbacCheck";

export type DiagnosticCategory =
  | "ok"
  | "rbac_unauthorized"
  | "server_not_listening"
  | "network_unreachable"
  | "invalid_config";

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

  // 3. 第二层判断：Connection Refused (TCP RST)
  const isConnectionRefused = /connection refused|unable to connect to server|WSAECONNREFUSED/i.test(err);
  if (isConnectionRefused) {
    return {
      category: "server_not_listening",
      title: "【RBAC 授权正常，但对端 Server 进程未监听】",
      summary: `AllowedIPs 路由已放行该目标地址，网络流量成功进入隧道；但目标机器 (${cleanIp}) 直接拒绝了 ${port} 端口的连接 (TCP RST)，表明目标机器上没有 iperf3 服务进程在监听，或本地防火墙拒绝连接。`,
      serverIp: cleanIp,
      serverPort: port,
      username: user,
      rbacPassed: hasAllowedIpsContext ? rbacMatched : true,
      portReachable: false,
      steps: [
        { layer: "L1 配置检查", name: "Server 地址有效性", status: "pass", detail: `目标地址: ${cleanIp}:${port}` },
        {
          layer: "L2 RBAC 授权",
          name: "AllowedIPs 匹配",
          status: hasAllowedIpsContext ? "pass" : "warn",
          detail: hasAllowedIpsContext
            ? `账号【${user}】已成功授权并包含目标网段`
            : "尚未拉取静态 AllowedIPs 上下文（建链动态下发）"
        },
        {
          layer: "L3 端口连通",
          name: "服务进程监听",
          status: "fail",
          detail: `目标机器 ${cleanIp} 返回 TCP RST (Connection refused)，${port} 端口无进程监听`
        }
      ],
      actionSuggestions: [
        `登录目标机器 (${cleanIp})，检查 iperf3 进程是否存活：执行 ps aux | grep iperf3。`,
        `若未启动，请在目标机器上执行命令开启服务端监听：iperf3 -s -p ${port}`,
        `若需要后台常驻运行，可执行：nohup iperf3 -s -p ${port} > /dev/null 2>&1 &`,
        `检查目标机器本地防火墙（iptables / ufw / firewalld）或安全组是否放行了 ${port} 端口。`
      ]
    };
  }

  // 4. 第三层判断：网络超时 / 无响应 / 路由不可达
  const isTimeoutOrUnreachable = /timed out|timeout|no route to host|network is unreachable/i.test(err);
  if (isTimeoutOrUnreachable) {
    return {
      category: "network_unreachable",
      title: "【虚拟隧道未就绪或链路超时】",
      summary: `客户端向目标机器 (${cleanIp}:${port}) 发起请求超时，未收到任何网络响应。可能是 WireGuard 虚拟隧道未成功建立或中间链路丢包。`,
      serverIp: cleanIp,
      serverPort: port,
      username: user,
      rbacPassed: hasAllowedIpsContext ? rbacMatched : true,
      portReachable: false,
      steps: [
        { layer: "L1 配置检查", name: "Server 地址有效性", status: "pass", detail: `目标地址: ${cleanIp}:${port}` },
        {
          layer: "L2 RBAC 授权",
          name: "AllowedIPs 匹配",
          status: hasAllowedIpsContext ? "pass" : "warn",
          detail: hasAllowedIpsContext ? "AllowedIPs 策略匹配通过" : "建链阶段动态核验"
        },
        {
          layer: "L3 端口连通",
          name: "服务进程监听",
          status: "fail",
          detail: `向 ${cleanIp}:${port} 发起请求超时，未收到 ACK 或 RST 报文`
        }
      ],
      actionSuggestions: [
        "确认 SDP 客户端虚拟隧道处于已就绪连通状态（可在客户端专项中核验心跳）。",
        `确认目标 Server IP (${cleanIp}) 在内网中处于存活状态，尝试从执行端 ping 该 IP。`,
        "检查 SDP 网关到内网目标 Server 之间的路由与安全组规则是否通畅。"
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
    rbacPassed: hasAllowedIpsContext ? rbacMatched : true,
    portReachable: false,
    steps: [
      { layer: "L1 配置检查", name: "Server 地址有效性", status: "pass", detail: `目标地址: ${cleanIp}:${port}` },
      { layer: "L2 RBAC 授权", name: "AllowedIPs 匹配", status: "warn", detail: "已通过基础检查" },
      { layer: "L3 端口连通", name: "服务进程监听", status: "fail", detail: err }
    ],
    actionSuggestions: [
      `请检查执行端日志输出，确认详细错误详情。`,
      `目标地址: ${cleanIp}:${port}，测试账号: ${user}`
    ]
  };
}
