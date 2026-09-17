import { describe, expect, it } from "vitest";
import { evaluateTunnelAcceptance, tunnelAcceptanceTarget } from "./acceptanceTask";

describe("tunnel acceptance task", () => {
  it("uses the guarantee line, not the pressure line, as the pass target", () => {
    expect(tunnelAcceptanceTarget("sdp-5000")).toBe(800);
  });

  it("aggregates the latest received summary for each tunnel job", () => {
    const result = evaluateTunnelAcceptance({
      profileId: "sdp-1000",
      phase: "done",
      rows: [
        { jobId: "a", sentMbps: 300, final: false },
        { jobId: "a", sentMbps: 620, receivedMbps: 610, final: true },
        { jobId: "b", sentMbps: 10, final: false },
        { jobId: "b", sentMbps: 15, receivedMbps: 15, final: true }
      ]
    });
    expect(result.state).toBe("pass");
    expect(result.actualMbps).toBe(625);
  });

  it("does not pass when only the sending side reaches the target", () => {
    const result = evaluateTunnelAcceptance({
      profileId: "sdp-1000",
      phase: "done",
      rows: [{ jobId: "a", sentMbps: 600, receivedMbps: 560, final: true }]
    });
    expect(result.state).toBe("fail");
    expect(result.actualMbps).toBe(560);
  });

  it("does not turn a missing terminal summary into a failure", () => {
    const result = evaluateTunnelAcceptance({ profileId: "sdp-1000", phase: "done", rows: [] });
    expect(result.state).toBe("inconclusive");
  });

  it("reports a running task separately from a measured result", () => {
    const result = evaluateTunnelAcceptance({ profileId: "sdp-1000", phase: "running", rows: [{ jobId: "a", sentMbps: 450 }] });
    expect(result.state).toBe("running");
    expect(result.actualMbps).toBe(450);
    expect(result.measurement).toBe("offered");
  });

  it("marks stopped or failed jobs as inconclusive instead of failing the specification", () => {
    const result = evaluateTunnelAcceptance({
      profileId: "sdp-1000",
      phase: "failed",
      rows: [{ jobId: "a", status: "failed", sentMbps: 650, receivedMbps: 630, final: true }]
    });
    expect(result.state).toBe("inconclusive");
  });
});
