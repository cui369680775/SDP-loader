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

export interface RbacCheckParams {
  serverIp: string;
  serverPort: number;
  allowedIps: unknown;
  username?: string;
}

export interface RbacCheckResult {
  ok: boolean;
  reason?: string;
  serverIp: string;
  serverPort: number;
  username: string;
  parsedAllowedIps: string[];
}

export function checkIperfServerRbac({
  serverIp,
  serverPort,
  allowedIps,
  username = "测试账号"
}: RbacCheckParams): RbacCheckResult {
  const cleanIp = serverIp.trim();
  const parsedAllowedIps = splitAllowedIps(allowedIps);

  if (!cleanIp) {
    return {
      ok: false,
      reason: "未配置 iperf3 Server 地址",
      serverIp: cleanIp,
      serverPort,
      username,
      parsedAllowedIps
    };
  }

  if (!parsedAllowedIps.length) {
    return {
      ok: false,
      reason: `当前账号【${username}】未获取到任何 AllowedIPs 业务路由，控制器策略未下发授权应用。`,
      serverIp: cleanIp,
      serverPort,
      username,
      parsedAllowedIps
    };
  }

  const matched = parsedAllowedIps.some((cidr) => isIpInCidr(cleanIp, cidr));
  if (!matched) {
    return {
      ok: false,
      reason: `当前账号【${username}】未被授权访问 iperf server（${cleanIp}:${serverPort}）。控制器下发的 AllowedIPs 路由表中未包含该地址。`,
      serverIp: cleanIp,
      serverPort,
      username,
      parsedAllowedIps
    };
  }

  return {
    ok: true,
    serverIp: cleanIp,
    serverPort,
    username,
    parsedAllowedIps
  };
}
