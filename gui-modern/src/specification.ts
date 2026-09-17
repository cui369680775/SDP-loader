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
    name: "规格一 · 1000 最大在线用户",
	maxOnlineUsers: 1000,
	maxConcurrentConnections: 50000,
	newConnectionsPerSec: 780,
    encryptedTrafficMinMbps: 600
  },
  "sdp-5000": {
    id: "sdp-5000",
    name: "规格二 · 5000 最大在线用户",
	maxOnlineUsers: 5000,
	maxConcurrentConnections: 100000,
	newConnectionsPerSec: 780,
    encryptedTrafficMinMbps: 800,
    encryptedTrafficPressureMbps: 2200
  }
};

export const DEFAULT_SPECIFICATION_CONFIG: SpecificationConfig = {
  enabled: true,
  profileId: "sdp-1000"
};

export function specificationProfile(id: SpecificationProfileId | string | undefined): SpecificationProfile {
  return SPECIFICATION_PROFILES[id === "sdp-5000" ? "sdp-5000" : "sdp-1000"];
}
