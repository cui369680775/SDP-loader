import { describe, expect, it } from "vitest";
import { evaluateTunnelAcceptance, nextTunnelPeakProbe } from "./acceptanceTask";

describe("tunnel acceptance task", () => {
  it("uses the task's supplied target as the pass threshold", () => {
    expect(evaluateTunnelAcceptance({ targetMbps: 950, phase: "done", rows: [{ jobId: "a", receivedMbps: 950, final: true }] }).state).toBe("pass");
    expect(evaluateTunnelAcceptance({ targetMbps: 950, phase: "done", rows: [{ jobId: "a", receivedMbps: 949, final: true }] }).state).toBe("fail");
  });

  it("aggregates the latest received summary for each tunnel job", () => {
    const result = evaluateTunnelAcceptance({
      targetMbps: 600,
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
      targetMbps: 600,
      phase: "done",
      rows: [{ jobId: "a", sentMbps: 600, receivedMbps: 560, final: true }]
    });
    expect(result.state).toBe("fail");
    expect(result.actualMbps).toBe(560);
  });

  it("does not turn a missing terminal summary into a failure", () => {
    const result = evaluateTunnelAcceptance({ targetMbps: 600, phase: "done", rows: [] });
    expect(result.state).toBe("inconclusive");
  });

  it("reports a running task separately from a measured result", () => {
    const result = evaluateTunnelAcceptance({ targetMbps: 600, phase: "running", rows: [{ jobId: "a", sentMbps: 450 }] });
    expect(result.state).toBe("running");
    expect(result.actualMbps).toBe(450);
    expect(result.measurement).toBe("offered");
  });

  it("marks stopped or failed jobs as inconclusive instead of failing the specification", () => {
    const result = evaluateTunnelAcceptance({
      targetMbps: 600,
      phase: "failed",
      rows: [{ jobId: "a", status: "failed", sentMbps: 650, receivedMbps: 630, final: true }]
    });
    expect(result.state).toBe("inconclusive");
  });

  it("raises the next peak-probe target after a clean pass", () => {
    expect(nextTunnelPeakProbe({ currentTargetMbps: 800, currentState: "pass", ceilingMbps: 2200, resolutionMbps: 50 })).toMatchObject({
      state: "continue",
      nextTargetMbps: 1000,
      verifiedMbps: 800
    });
  });

  it("bisects after a failed peak-probe step and completes at resolution", () => {
    expect(nextTunnelPeakProbe({ currentTargetMbps: 1400, currentState: "fail", previousPassedMbps: 1000, ceilingMbps: 2200, resolutionMbps: 50 })).toMatchObject({
      state: "continue",
      nextTargetMbps: 1200,
      verifiedMbps: 1000
    });
    expect(nextTunnelPeakProbe({ currentTargetMbps: 1050, currentState: "fail", previousPassedMbps: 1000, ceilingMbps: 2200, resolutionMbps: 50 })).toMatchObject({
      state: "complete",
      verifiedMbps: 1000
    });
  });

  it("keeps bisecting after a later passing step instead of returning to growth", () => {
    expect(nextTunnelPeakProbe({ currentTargetMbps: 1200, currentState: "pass", previousPassedMbps: 1200, upperFailedMbps: 1400, ceilingMbps: 2200, resolutionMbps: 50 })).toMatchObject({
      state: "continue",
      nextTargetMbps: 1300,
      verifiedMbps: 1200
    });
  });
});
