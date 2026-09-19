// IP and CIDR matching utilities for SDP RBAC AllowedIPs verification

function ipToInt(ip: string): number | null {
  const parts = ip.trim().split(".");
  if (parts.length !== 4) return null;
  let res = 0;
  for (let i = 0; i < 4; i += 1) {
    const n = Number(parts[i]);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    res = (res << 8) + n;
  }
  // Convert to unsigned 32-bit integer
  return res >>> 0;
}

export function isIpInCidr(ip: string, cidr: string): boolean {
  const cleanIp = ip.trim();
  const cleanCidr = cidr.trim();
  if (!cleanIp || !cleanCidr) return false;

  // Wildcard match
  if (cleanCidr === "0.0.0.0/0" || cleanCidr === "::/0") return true;

  const targetInt = ipToInt(cleanIp);
  if (targetInt === null) return false;

  const [networkStr, maskBitsStr] = cleanCidr.split("/");
  const networkInt = ipToInt(networkStr);
  if (networkInt === null) return false;

  const maskBits = maskBitsStr !== undefined ? Number(maskBitsStr) : 32;
  if (!Number.isInteger(maskBits) || maskBits < 0 || maskBits > 32) return false;

  if (maskBits === 0) return true;

  const mask = (0xffffffff << (32 - maskBits)) >>> 0;
  return (targetInt & mask) === (networkInt & mask);
}

export function splitAllowedIps(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.flatMap((item) => splitAllowedIps(item));
  }
  const str = String(raw || "").trim();
  if (!str) return [];
  return str
    .split(/[\s,;\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function parseTargetHostPort(rawTarget: string, defaultPort = 80): { host: string; port: number } {
  const trimmed = (rawTarget || "").trim();
  if (!trimmed) return { host: "", port: defaultPort };

  try {
    if (trimmed.includes("://")) {
      const parsed = new URL(trimmed);
      const port = parsed.port
        ? Number(parsed.port)
        : parsed.protocol === "https:"
          ? 443
          : 80;
      return { host: parsed.hostname, port: Number.isInteger(port) && port > 0 ? port : defaultPort };
    }
  } catch {
    // Fall back to host:port parsing
  }

  // Handle host:port
  if (trimmed.includes(":")) {
    const lastColon = trimmed.lastIndexOf(":");
    const host = trimmed.slice(0, lastColon).replace(/^\[|\]$/g, "").trim();
    const portNum = Number(trimmed.slice(lastColon + 1).trim());
    if (Number.isInteger(portNum) && portNum > 0 && portNum <= 65535) {
      return { host, port: portNum };
    }
  }

  return { host: trimmed, port: defaultPort };
}

export interface RbacCheckParams {
  serverIp?: string;
  serverPort?: number;
  target?: string;
  targetName?: string;
  allowedIps: unknown;
  username?: string;
}

export interface RbacCheckResult {
  ok: boolean;
  reason?: string;
  serverIp: string;
  serverPort: number;
  username: string;
  targetName: string;
  parsedAllowedIps: string[];
}

export function checkTargetRbac({
  serverIp,
  serverPort,
  target,
  targetName = "业务服务",
  allowedIps,
  username = "测试账号"
}: RbacCheckParams): RbacCheckResult {
  let effectiveIp = (serverIp || "").trim();
  let effectivePort = serverPort || 0;

  if (target) {
    const parsed = parseTargetHostPort(target, effectivePort || 80);
    if (!effectiveIp) effectiveIp = parsed.host;
    if (!effectivePort) effectivePort = parsed.port;
  }

  const parsedAllowedIps = splitAllowedIps(allowedIps);

  if (!effectiveIp) {
    return {
      ok: false,
      reason: `未配置${targetName}地址`,
      serverIp: effectiveIp,
      serverPort: effectivePort,
      username,
      targetName,
      parsedAllowedIps
    };
  }

  if (!parsedAllowedIps.length) {
    return {
      ok: false,
      reason: `当前账号【${username}】未获取到任何 AllowedIPs 业务路由，控制器策略未下发授权应用。`,
      serverIp: effectiveIp,
      serverPort: effectivePort,
      username,
      targetName,
      parsedAllowedIps
    };
  }

  const matched = parsedAllowedIps.some((cidr) => isIpInCidr(effectiveIp, cidr));
  if (!matched) {
    return {
      ok: false,
      reason: `当前账号【${username}】未被授权访问${targetName}（${effectiveIp}:${effectivePort}）。控制器下发的 AllowedIPs 路由表中未包含该地址。`,
      serverIp: effectiveIp,
      serverPort: effectivePort,
      username,
      targetName,
      parsedAllowedIps
    };
  }

  return {
    ok: true,
    serverIp: effectiveIp,
    serverPort: effectivePort,
    username,
    targetName,
    parsedAllowedIps
  };
}

export function checkIperfServerRbac(params: RbacCheckParams): RbacCheckResult {
  return checkTargetRbac({
    ...params,
    targetName: params.targetName || "iperf server"
  });
}
