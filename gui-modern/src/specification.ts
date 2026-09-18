export type SpecificationProfileId = "sdp-1000" | "sdp-5000";

export type SpecificationProfile = {
  id: SpecificationProfileId;
  name: string;
	maxOnlineUsers: number;
	maxConcurrentConnections: number;
	newConnectionsPerSec: number;
  encryptedTrafficMinMbps: number;
  encryptedTrafficPressureMbps?: number;
};

export type SpecificationConfig = {
  enabled: boolean;
  profileId: SpecificationProfileId;
	onlineUsersTarget?: number;
	concurrentConnectionsTarget?: number;
	newConnectionsPerSecTarget?: number;
  tunnelTargetMbps?: number;
};

export const SPECIFICATION_PROFILES: Record<SpecificationProfileId, SpecificationProfile> = {
  "sdp-1000": {
    id: "sdp-1000",
    name: "标准规格 (SDP-1000)",
	maxOnlineUsers: 1000,
	maxConcurrentConnections: 50000,
	newConnectionsPerSec: 780,
    encryptedTrafficMinMbps: 600
  },
  "sdp-5000": {
    id: "sdp-5000",
    name: "高配规格 (SDP-5000)",
	maxOnlineUsers: 5000,
	maxConcurrentConnections: 100000,
	newConnectionsPerSec: 780,
    encryptedTrafficMinMbps: 800,
    encryptedTrafficPressureMbps: 2200
  }
};

export function getSpecificationProfileLabel(
  profile: SpecificationProfile,
  metric?: "tunnel" | "online_users" | "concurrent_connections" | "new_connections"
): string {
  if (metric === "tunnel") {
    const peakText = profile.encryptedTrafficPressureMbps ? ` / 峰值 ${profile.encryptedTrafficPressureMbps}M` : "";
    return `${profile.name} · 保证线 ${profile.encryptedTrafficMinMbps} Mbps${peakText}`;
  }
  if (metric === "online_users") {
    return `${profile.name} · ${profile.maxOnlineUsers.toLocaleString()} 在线用户`;
  }
  if (metric === "concurrent_connections") {
    return `${profile.name} · ${profile.maxConcurrentConnections.toLocaleString()} 并发连接`;
  }
  if (metric === "new_connections") {
    return `${profile.name} · ${profile.newConnectionsPerSec.toLocaleString()} 新建连接/秒`;
  }
  return profile.name;
}

export const DEFAULT_SPECIFICATION_CONFIG: SpecificationConfig = {
  enabled: true,
  profileId: "sdp-1000"
};

export function specificationProfile(id: SpecificationProfileId | string | undefined): SpecificationProfile {
  return SPECIFICATION_PROFILES[id === "sdp-5000" ? "sdp-5000" : "sdp-1000"];
}
