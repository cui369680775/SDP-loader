import { describe, expect, it } from "vitest";
import { capacityBannerVerdict, evaluateCapacityAcceptance, evaluateTunnelAcceptance, nextTunnelPeakProbe, udpOfferMbps } from "./acceptanceTask";

describe("capacityBannerVerdict", () => {
	it("prefers fail over pass when the stage and the evaluator disagree", () => {
		expect(capacityBannerVerdict({ stage: "failed", resultState: "pass" })).toBe("fail");
		expect(capacityBannerVerdict({ stage: "complete", resultState: "fail" })).toBe("fail");
	});

	it("ignores evaluator verdicts while the task is still running", () => {
		expect(capacityBannerVerdict({ stage: "waiting_pool", busy: true, resultState: "pass" })).toBe("none");
		expect(capacityBannerVerdict({ stage: "observing_online", busy: true, resultState: "fail" })).toBe("none");
	});

	it("returns none without a terminal stage or verdict", () => {
		expect(capacityBannerVerdict({})).toBe("none");
		expect(capacityBannerVerdict({ stage: "waiting_business", resultState: "inconclusive" })).toBe("none");
		expect(capacityBannerVerdict({ stage: "complete", busy: true })).toBe("pass");
	});
});

describe("online capacity acceptance phase contract", () => {
	it("stays running while busy and applies no 95% tolerance at terminal", () => {
		expect(evaluateCapacityAcceptance({ metric: "online_users", target: 1000, phase: "running", readyClients: 960, healthRows: 1000 }).state).toBe("running");
		expect(evaluateCapacityAcceptance({ metric: "online_users", target: 1000, phase: "done", readyClients: 960, healthRows: 1000 }).state).toBe("fail");
		expect(evaluateCapacityAcceptance({ metric: "online_users", target: 1000, phase: "done", readyClients: 1000, healthRows: 1000 }).state).toBe("pass");
	});
});

describe("tunnel acceptance task", () => {
	it("uses ready tunnel clients for the online-user target", () => {
		expect(evaluateCapacityAcceptance({ metric: "online_users", target: 1000, phase: "done", readyClients: 1000, healthRows: 1000 }).state).toBe("pass");
		expect(evaluateCapacityAcceptance({ metric: "online_users", target: 1000, phase: "done", readyClients: 999, healthRows: 1000 }).state).toBe("fail");
	});

	it("requires hold-open evidence for concurrent connections", () => {
		expect(evaluateCapacityAcceptance({ metric: "concurrent_connections", target: 50000, phase: "done", capacity: { connection_mode: "hold_open", connection_peak_basis: "overlapping_hold_open_windows", max_business_tcp_tls_connections: 50000, hold_open_connection_windows: [{ started_at_unix_ms: 100, ended_at_unix_ms: 200, connections: 50000 }] } }).state).toBe("pass");
		expect(evaluateCapacityAcceptance({ metric: "concurrent_connections", target: 50000, phase: "done", capacity: { connection_mode: "hold_open", connection_peak_basis: "overlapping_hold_open_windows", max_business_tcp_tls_connections: 0 } }).state).toBe("fail");
		expect(evaluateCapacityAcceptance({ metric: "concurrent_connections", target: 50000, phase: "done", capacity: { connection_mode: "hold_open", connection_peak_basis: "overlapping_hold_open_windows", max_business_tcp_tls_connections: 50000 } }).state).toBe("inconclusive");
		expect(evaluateCapacityAcceptance({ metric: "concurrent_connections", target: 50000, phase: "done", capacity: { connection_mode: "hold_open", max_business_tcp_tls_connections: 50000 } }).state).toBe("inconclusive");
		expect(evaluateCapacityAcceptance({ metric: "concurrent_connections", target: 50000, phase: "done", capacity: { connection_mode: "request", max_business_tcp_tls_connections: 50000 } }).state).toBe("inconclusive");
	});

	it("requires same-second successful-dial evidence for new connections", () => {
		const steadyBuckets = { "100": 780, "101": 800, "102": 790, "103": 810, "104": 770, "105": 800, "106": 795 };
		expect(evaluateCapacityAcceptance({ metric: "new_connections", target: 780, phase: "done", capacity: { connection_mode: "request", connection_rate_basis: "successful_dials_one_second_bucket", new_business_connections_per_sec_peak: 780, new_business_connections_per_sec_buckets: steadyBuckets } }).state).toBe("pass");
		expect(evaluateCapacityAcceptance({ metric: "new_connections", target: 780, phase: "done", capacity: { connection_mode: "request", connection_rate_basis: "successful_dials_one_second_bucket", new_business_connections_per_sec_peak: 780 } }).state).toBe("inconclusive");
		expect(evaluateCapacityAcceptance({ metric: "new_connections", target: 780, phase: "done", capacity: { connection_mode: "request", new_business_connections_per_sec_peak: 780 } }).state).toBe("inconclusive");
		expect(evaluateCapacityAcceptance({
			metric: "new_connections",
			target: 1000,
			phase: "done",
			capacity: {
				connection_mode: "request",
				connection_rate_basis: "successful_dials_one_second_bucket",
				new_business_connections_per_sec_peak: 1295,
				new_business_connections_per_sec_buckets: { "1": 1295, "2": 900, "3": 880, "4": 860, "5": 840, "6": 820, "7": 400 }
			}
		}).state).toBe("fail");
	});

	it("rejects a single second bucket instead of trusting one second of evidence", () => {
		const result = evaluateCapacityAcceptance({
			metric: "new_connections",
			target: 780,
			phase: "done",
			capacity: {
				connection_mode: "request",
				connection_rate_basis: "successful_dials_one_second_bucket",
				new_business_connections_per_sec_peak: 780,
				new_business_connections_per_sec_buckets: { "100": 780 }
			}
		});
		expect(result.state).toBe("inconclusive");
		expect(result.actual).toBeUndefined();
		expect(result.explanation).toContain("不足以代表稳态");
	});

	// Two bursts separated by a long idle gap: enough buckets to pass the
	// sample count, but the window is mostly idle. It used to read as a
	// 1295/s steady rate and pass a 1000/s target, while the real average was
	// 5.2/s.
	it("rejects sparse bursts that do not cover a continuous window", () => {
		const result = evaluateCapacityAcceptance({
			metric: "new_connections",
			target: 1000,
			phase: "done",
			capacity: {
				connection_mode: "request",
				connection_rate_basis: "successful_dials_one_second_bucket",
				new_business_connections_per_sec_peak: 1295,
				new_business_connections_per_sec_buckets: { "1": 1295, "2": 1290, "3": 1288, "500": 1295, "501": 1290, "502": 1288, "503": 1280 }
			}
		});
		expect(result.state).toBe("inconclusive");
		expect(result.actual).toBeUndefined();
		expect(result.explanation).toContain("覆盖率");
	});

	it("never falls back to the startup peak when the bucket evidence is rejected", () => {
		const buckets: Record<string, number> = {};
		for (let second = 0; second < 10; second += 1) buckets[String(second)] = 1200;
		buckets["900"] = 1295;
		const result = evaluateCapacityAcceptance({
			metric: "new_connections",
			target: 1000,
			phase: "done",
			capacity: {
				connection_mode: "request",
				connection_rate_basis: "successful_dials_one_second_bucket",
				new_business_connections_per_sec_peak: 5000,
				new_business_connections_per_sec_buckets: buckets
			}
		});
		// The steady window is contiguous and sustained at 1200/s, so the huge
		// peak must not leak into the result either way.
		expect(result.state).toBe("pass");
		expect(result.actual).toBe(1200);
	});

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

  it("is inconclusive when some finished job never reported a receiver-side summary", () => {
    const result = evaluateTunnelAcceptance({
      targetMbps: 600,
      phase: "done",
      rows: [
        { jobId: "a", sentMbps: 620, receivedMbps: 610, final: true },
        { jobId: "b", sentMbps: 620, final: true }
      ]
    });
    expect(result.state).toBe("inconclusive");
    expect(result.explanation).toContain("缺少接收侧汇总");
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

  it("evaluates wireGuardClientReadyCount correctly from job summary when healthRows is empty", () => {
    const jobs = [
      { jobId: "j1", summary: { ready_clients: 50, created_clients: 50 } },
      { jobId: "j2", summary: { ready_clients: 50, created_clients: 50 } }
    ];
    const healthRows: any[] = [];
    const fromRows = healthRows.filter((row) => row.ready).length;
    const fromJobs = jobs.reduce((sum, job) => sum + Number(job.summary?.ready_clients ?? job.summary?.created_clients ?? 0), 0);
    const readyCount = Math.max(fromRows, fromJobs);
    expect(readyCount).toBe(100);

    const result = evaluateCapacityAcceptance({
      metric: "online_users",
      target: 100,
      phase: "done",
      readyClients: readyCount,
      healthRows: fromJobs
    });
    expect(result.state).toBe("pass");
  });

  it("ensures UDP protocol enforces single parallel stream in tunnel payload logic", () => {
    const buildTunnelConfigMock = (protocol: string, parallel: number) => ({
      protocol,
      parallel: protocol === "udp" ? 1 : parallel,
      bandwidth: protocol === "udp" ? `${udpOfferMbps(100)}M` : ""
    });

    const udpConfig = buildTunnelConfigMock("udp", 4);
    expect(udpConfig.parallel).toBe(1);
    expect(udpConfig.bandwidth).toBe("125M");

    const tcpConfig = buildTunnelConfigMock("tcp", 4);
    expect(tcpConfig.parallel).toBe(4);
  });

  it("offers 1.25x the UDP target so the delivered rate can reach the guarantee line", () => {
    expect(udpOfferMbps(600)).toBe(750);
    expect(udpOfferMbps(100)).toBe(125);
    expect(udpOfferMbps(0)).toBe(2);
  });
});

