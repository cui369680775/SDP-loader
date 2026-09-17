import { describe, expect, it } from "vitest";
import { DEFAULT_SPECIFICATION_CONFIG, evaluateSpecification, SPECIFICATION_STATE_LABELS } from "./specification";

describe("specification acceptance", () => {
  it("does not turn missing evidence into zero compliance", () => {
    const result = evaluateSpecification(DEFAULT_SPECIFICATION_CONFIG, {});
    expect(result.complianceRate).toBeNull();
    expect(result.state).toBe("not_measured");
    expect(result.notMeasuredCount).toBe(4);
    expect(result.inconclusiveCount).toBe(0);
  });

  it("counts only pass and fail rows in compliance rate", () => {
    const result = evaluateSpecification(DEFAULT_SPECIFICATION_CONFIG, {
      onlineUsers: 1000,
      onlineStableSec: 60,
      encryptedTxMbps: 700,
      maxBusinessConnections: 50000,
      connectionMode: "hold_open",
      newConnectionsPerSecPeak: 780,
      source: "test"
    });
    expect(result.state).toBe("pass");
    expect(result.complianceRate).toBe(100);
    expect(result.passedCount).toBe(4);
    expect(result.inconclusiveCount).toBe(0);
  });

  it("requires hold_open for concurrent connection acceptance", () => {
    const result = evaluateSpecification(DEFAULT_SPECIFICATION_CONFIG, {
      maxBusinessConnections: 50000,
      connectionMode: "request"
    });
    const row = result.rows.find((item) => item.id === "concurrent_connections");
    expect(row?.state).toBe("inconclusive");
    expect(result.complianceRate).toBeNull();
  });

  it("keeps average connection rate inconclusive without a strict peak", () => {
    const result = evaluateSpecification(DEFAULT_SPECIFICATION_CONFIG, {
      newConnectionsPerSecAverage: 780
    });
    const row = result.rows.find((item) => item.id === "new_connections_per_sec");
    expect(row?.state).toBe("inconclusive");
    expect(SPECIFICATION_STATE_LABELS[row?.state || "not_measured"]).toBe("无法判断");
  });

  it("uses the 800 Mbps guarantee line for profile two", () => {
    const result = evaluateSpecification({ ...DEFAULT_SPECIFICATION_CONFIG, profileId: "sdp-5000" }, { encryptedRxMbps: 900 });
    const row = result.rows.find((item) => item.id === "encrypted_traffic");
    expect(row?.state).toBe("pass");
    expect(row?.pressureState).toBe("fail");
    expect(result.profile.encryptedTrafficPressureMbps).toBe(2200);
  });
});
