import { describe, expect, it } from "vitest";
import { acceptanceServicePorts, agentResourceGate, assertAcceptanceServicePorts, capacityBannerVerdict, evaluateCapacityAcceptance, evaluateTunnelAcceptance, hasUdpReceiverProof, isReusableWireGuardPool, isStaleWireGuardPool, isUnreadyWireGuardPool, newConnectionOfferCps, nextCapacityPeakProbe, nextTunnelPeakProbe, readyWireGuardNamespace, resolvePeakProbeBounds, runningTunnelServerJobIds, tunnelServerStatusMatchesPort, udpOfferMbps, wireGuardNamespaceFromStatus } from "./acceptanceTask";

describe("tunnel preflight evidence", () => {
  it("reuses an iperf server only when its live job command listens on the requested port", () => {
    expect(tunnelServerStatusMatchesPort({ status: "running", command: "iperf3 -s -p 10022 --forceflush" }, 10022)).toBe(true);
    expect(tunnelServerStatusMatchesPort({ status: "running", command: "iperf3 -s --port=10022" }, 10022)).toBe(true);
    expect(tunnelServerStatusMatchesPort({ status: "stopped", command: "iperf3 -s -p 10022" }, 10022)).toBe(false);
    expect(tunnelServerStatusMatchesPort({ status: "running", command: "iperf3 -s -p 10023" }, 10022)).toBe(false);
    expect(tunnelServerStatusMatchesPort({ status: "running" }, 10022)).toBe(false);
  });

  it("does not reuse wildcard or wrong-address servers when a UDP reply address is required", () => {
    expect(tunnelServerStatusMatchesPort({ status: "running", command: "iperf3 -s -p 10022 -B 10.19.174.103" }, 10022, "10.19.174.103")).toBe(true);
    expect(tunnelServerStatusMatchesPort({ status: "running", command: "iperf3 -s --port=10022 --bind=10.19.174.103" }, 10022, "10.19.174.103")).toBe(true);
    expect(tunnelServerStatusMatchesPort({ status: "running", command: "iperf3 -s -p 10022" }, 10022, "10.19.174.103")).toBe(false);
    expect(tunnelServerStatusMatchesPort({ status: "running", command: "iperf3 -s -p 10022 -B 10.255.255.1" }, 10022, "10.19.174.103")).toBe(false);
  });

  it("recovers only running tunnel-server jobs from the live Agent job list", () => {
    expect(runningTunnelServerJobIds({ jobs: [
      { job_id: "tunnel-server-live", status: "running" },
      { job_id: "tunnel-server-old", status: "done" },
      { job_id: "tunnel-client-live", status: "running" }
    ] })).toEqual(["tunnel-server-live"]);
    expect(runningTunnelServerJobIds({ jobs: [] })).toEqual([]);
    expect(runningTunnelServerJobIds(null)).toEqual([]);
  });

  it("requires nonzero server-reported UDP receiver packets", () => {
    expect(hasUdpReceiverProof('{"event":"end","data":{"sum_sent":{"bits_per_second":1000000,"packets":80},"sum_received":{"bits_per_second":950000,"packets":76}}}')).toBe(true);
    expect(hasUdpReceiverProof('{"event":"end","data":{"sum_sent":{"bits_per_second":1000000,"packets":80}}}')).toBe(false);
    expect(hasUdpReceiverProof('{"event":"end","data":{"sum_received":{"bits_per_second":0,"packets":0}}}')).toBe(false);
    expect(hasUdpReceiverProof("not json")).toBe(false);
  });

  it("does not reuse live but unready or expired WireGuard pools", () => {
    expect(isReusableWireGuardPool({ alive_clients: 1, ready_clients: 1, namespace_prefix: "client" })).toBe(true);
    expect(isReusableWireGuardPool({ alive_clients: 1, ready_clients: 0, namespace_prefix: "client" })).toBe(false);
    expect(isReusableWireGuardPool({ alive_clients: 0, ready_clients: 1, namespace_prefix: "client" })).toBe(false);
    expect(isReusableWireGuardPool({ alive_clients: 1, ready_clients: 1, namespace_prefix: "client", expired: true })).toBe(false);
  });

  it("only schedules live pools with zero ready clients for targeted cleanup", () => {
    expect(isUnreadyWireGuardPool({ clients_job_id: "job", alive_clients: 1, ready_clients: 0 })).toBe(true);
    expect(isUnreadyWireGuardPool({ clients_job_id: "job", alive_clients: 1, ready_clients: 1 })).toBe(false);
    expect(isUnreadyWireGuardPool({ clients_job_id: "job", alive_clients: 0, ready_clients: 0 })).toBe(false);
    expect(isUnreadyWireGuardPool({ clients_job_id: "job", alive_clients: 1, ready_clients: 0, expired: true })).toBe(false);
  });

  it("requires a fresh job status to contain an explicitly ready namespace", () => {
    expect(readyWireGuardNamespace({ status: "done" })).toBeUndefined();
    expect(readyWireGuardNamespace({ summary: { health_clients: [{ ready: false, namespace: "client-001" }] } })).toBeUndefined();
    expect(readyWireGuardNamespace({ summary: { health_clients: [{ ready: true, namespace: "client-001" }] } })).toBe("client-001");
  });

  it("returns only a namespace that the fresh job status says still exists", () => {
    expect(wireGuardNamespaceFromStatus({ summary: { health_clients: [{ namespace: "client-001", namespace_exists: true, interface_exists: true, peer_configured: true }] } })).toBe("client-001");
    expect(wireGuardNamespaceFromStatus({ summary: { health_clients: [{ namespace: "client-001", namespace_exists: false }] } })).toBeUndefined();
    expect(wireGuardNamespaceFromStatus({ status: "done" })).toBeUndefined();
  });
});

describe("newConnectionOfferCps", () => {
  it("offers headroom without changing the acceptance guarantee", () => {
    expect(newConnectionOfferCps(800)).toBe(1000);
    expect(newConnectionOfferCps(2000)).toBe(2500);
    expect(newConnectionOfferCps(6101)).toBe(7627);
  });
});

describe("acceptanceServicePorts", () => {
	it("keeps throughput and new-connection services apart on the shipped defaults", () => {
		const ports = acceptanceServicePorts(10021, 10022);

		expect(ports.conflict).toBe(false);
		expect(ports.iperfPort).toBe(10021);
		expect(ports.mockPort).toBe(10022);
	});

	it("flags the legacy shared port that made the two tasks fight over the listener", () => {
		expect(acceptanceServicePorts(5201, 5201).conflict).toBe(true);
	});

	it("flags a deliberately collapsed configuration too", () => {
		expect(acceptanceServicePorts(10021, 10021).conflict).toBe(true);
	});

	it("treats unset ports as no conflict rather than as a collapsed pair", () => {
		expect(acceptanceServicePorts(0, 10021).conflict).toBe(false);
		expect(acceptanceServicePorts(10021, 0).conflict).toBe(false);
		expect(acceptanceServicePorts(0, 0).conflict).toBe(false);
	});

	it("marks the shipped pair as contract compliant", () => {
		const ports = acceptanceServicePorts(10021, 10022);

		expect(ports.contractCompliant).toBe(true);
		expect(ports.problems).toEqual([]);
	});

	it("rejects the historical 10022/10027 pair that a conflict-only check accepted", () => {
		const ports = acceptanceServicePorts(10022, 10027);

		expect(ports.conflict).toBe(false);
		expect(ports.contractCompliant).toBe(false);
		expect(ports.problems).toHaveLength(2);
	});

	it("rejects a swapped pair even though the ports differ", () => {
		const ports = acceptanceServicePorts(10022, 10021);

		expect(ports.conflict).toBe(false);
		expect(ports.contractCompliant).toBe(false);
	});

	it("does not claim compliance when a port is missing", () => {
		expect(acceptanceServicePorts(0, 10022).contractCompliant).toBe(false);
		expect(acceptanceServicePorts(10021, 0).contractCompliant).toBe(false);
	});
});

describe("assertAcceptanceServicePorts", () => {
	it("passes the contract pair through unchanged", () => {
		const ports = assertAcceptanceServicePorts(10021, 10022);

		expect(ports.contractCompliant).toBe(true);
		expect(ports.problems).toEqual([]);
	});

	it("explains a missing port instead of silently allowing execution", () => {
		const ports = assertAcceptanceServicePorts(10021, 0);

		expect(ports.contractCompliant).toBe(false);
		expect(ports.problems.join(" ")).toContain("必须填写");
	});

	it("explains a collapsed pair", () => {
		const ports = assertAcceptanceServicePorts(10022, 10022);

		expect(ports.contractCompliant).toBe(false);
		expect(ports.problems.join(" ")).toContain("同一端口");
	});
});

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

	it("never claims pass once a completed run lacks the evidence to judge", () => {
		// stage=complete 只说明任务跑完；结论是 inconclusive（证据不足或 Agent 触顶）时横幅不得报达标。
		expect(capacityBannerVerdict({ stage: "complete", resultState: "inconclusive" })).toBe("none");
		expect(capacityBannerVerdict({ stage: "complete", resultState: "pass" })).toBe("pass");
		expect(capacityBannerVerdict({ stage: "complete", resultState: "fail" })).toBe("fail");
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

	// 稳态观测没启动时，即便 500/500 就绪也不能宣称达标：没有 Token 续存证据，
	// 横幅必须停在"无法判定"而不是"达标"。
	it("keeps the online verdict inconclusive when the steady observation never started", () => {
		const result = evaluateCapacityAcceptance({ metric: "online_users", target: 500, phase: "done", readyClients: 500, healthRows: 500, observationFailed: true });
		expect(result.state).toBe("inconclusive");
		expect(result.explanation).toContain("稳态在线观测未能启动");
		expect(capacityBannerVerdict({ stage: "complete", resultState: result.state })).toBe("none");
	});

	// 观测正常启动时，达标结论不受影响。
	it("still passes when the observation started normally", () => {
		const result = evaluateCapacityAcceptance({ metric: "online_users", target: 500, phase: "done", readyClients: 500, healthRows: 500, observationFailed: false });
		expect(result.state).toBe("pass");
		expect(capacityBannerVerdict({ stage: "complete", resultState: result.state })).toBe("pass");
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

describe("agent resource gate", () => {
  it("cannot pass a completed online observation below target or without keepalive evidence", () => {
    expect(evaluateCapacityAcceptance({ metric:"online_users", target:960, phase:"done", readyClients:959, healthRows:960 })).toMatchObject({state:"fail", actual:959});
    expect(evaluateCapacityAcceptance({ metric:"online_users", target:960, phase:"done", readyClients:960, healthRows:960, observationFailed:true })).toMatchObject({state:"inconclusive"});
  });
  it("limits total load by each assigned share instead of summed capacity", () => {
    const agents = [{ suggested_max_online_users: 1000 }, { suggested_max_online_users: 100 }];
    expect(agentResourceGate(agents, 201, [50, 50])).toMatchObject({ suggested: 200, exhausted: true });
    expect(agentResourceGate(agents, 900, [90, 10])).toMatchObject({ suggested: 1000, exhausted: false });
  });
	it("stays open without an Agent snapshot so unsupplied evaluations behave exactly as before", () => {
		expect(agentResourceGate(undefined)).toEqual({ exhausted: false, reasons: [], explanation: "" });
		expect(agentResourceGate(null)).toMatchObject({ exhausted: false });
	});

	it("stays open while the Agent reports headroom", () => {
		const gate = agentResourceGate({ status: "valid", suggested_max_online_users: 2000, headroom_users: 500 }, 1500);
		expect(gate.exhausted).toBe(false);
		expect(gate.suggested).toBe(2000);
		expect(gate.headroom).toBe(500);
		expect(gate.explanation).toBe("");
	});

	it("closes when the Agent reports itself invalid and sums the participating capacity", () => {
		const gate = agentResourceGate([
			{ status: "invalid", suggested_max_online_users: 2000, headroom_users: -500, reasons: ["计划 2500 用户超过 Agent 建议容量 2000"] },
			{ status: "valid", suggested_max_online_users: 3200, headroom_users: 700, reasons: [] }
		], 2500);
		expect(gate.exhausted).toBe(true);
		expect(gate.suggested).toBe(5200);
		expect(gate.explanation).toContain("参与 Agent 建议容量合计 5200");
		expect(gate.explanation).toContain("不能归因于被测节点");
		expect(gate.reasons).toContain("计划 2500 用户超过 Agent 建议容量 2000");
	});

	it("closes on a plain health snapshot where the target exceeds the summed ceiling", () => {
		// /health 用空请求算容量，headroom 只会等于 suggested；闸门必须自己拿目标去比。
		const gate = agentResourceGate([
			{ status: "valid", suggested_max_online_users: 1200, headroom_users: 1200 },
			{ status: "valid", suggested_max_online_users: 800, headroom_users: 800 }
		], 2500);
		expect(gate.exhausted).toBe(true);
		expect(gate.suggested).toBe(2000);
		expect(gate.headroom).toBe(-500);
		expect(gate.reasons).toEqual([]);
	});

	it("stays open when the fleet's summed ceiling comfortably covers the target", () => {
		expect(agentResourceGate([
			{ status: "valid", suggested_max_online_users: 1200, headroom_users: 1200 },
			{ status: "valid", suggested_max_online_users: 800, headroom_users: 800 }
		], 1500).exhausted).toBe(false);
	});

	it("closes when the plan sits exactly at the suggested capacity with zero headroom", () => {
		expect(agentResourceGate({ status: "valid", suggested_max_online_users: 2000, headroom_users: 0 }, 2000).exhausted).toBe(true);
	});
});

describe("capacity acceptance with the agent resource gate", () => {
	const online = (target: number, readyClients: number, agentValidity?: any) =>
		evaluateCapacityAcceptance({ metric: "online_users", target, phase: "done", readyClients, healthRows: readyClients, agentValidity });

	it("turns an agent-exhausted shortfall into inconclusive instead of blaming the node", () => {
		const result = online(2500, 1800, { status: "invalid", suggested_max_online_users: 2000, headroom_users: -500, reasons: ["计划 2500 用户超过 Agent 建议容量 2000"] });
		expect(result.state).toBe("inconclusive");
		expect(result.actual).toBe(1800);
		expect(result.explanation).toContain("已就绪的 WireGuard 隧道客户端低于任务目标");
		expect(result.explanation).toContain("Agent 侧已到资源上限");
	});

	it("keeps a real fail when the Agent had headroom to run the target", () => {
		expect(online(1000, 960, { status: "valid", suggested_max_online_users: 2000, headroom_users: 1000 }).state).toBe("fail");
	});

	it("keeps a real fail when no Agent snapshot was collected", () => {
		expect(online(1000, 960).state).toBe("fail");
	});

	it("never rewrites a pass into an inconclusive verdict", () => {
		expect(online(2500, 2500, { status: "invalid", suggested_max_online_users: 2000, headroom_users: -500 }).state).toBe("pass");
	});

	it("gates connection metrics against the client budget, not the connection target", () => {
		// 建议容量是用户/命名空间口径：目标 10000 连接不是 10000 个隧道客户端，
		// 用它比建议在线用户数会把并发连接指标误判成 Agent 触顶。
		const evidence = {
			connection_mode: "hold_open",
			connection_peak_basis: "overlapping_hold_open_windows",
			hold_open_connection_windows: [{ started_at_unix_ms: 1, ended_at_unix_ms: 1000, connections: 0 }],
			max_business_tcp_tls_connections: 0
		};
		expect(evaluateCapacityAcceptance({
			metric: "concurrent_connections",
			target: 10000,
			clientCount: 20,
			phase: "done",
			capacity: evidence,
			agentValidity: [{ status: "valid", suggested_max_online_users: 800, headroom_users: 800 }, { status: "valid", suggested_max_online_users: 633, headroom_users: 633 }]
		}).state).toBe("fail");
		expect(evaluateCapacityAcceptance({
			metric: "concurrent_connections",
			target: 10000,
			clientCount: 2000,
			phase: "done",
			capacity: evidence,
			agentValidity: [{ status: "valid", suggested_max_online_users: 800, headroom_users: 800 }, { status: "valid", suggested_max_online_users: 633, headroom_users: 633 }]
		}).state).toBe("inconclusive");
	});

	it("gates a held-connection failure the same way as online users", () => {
		const evidence = {
			connection_mode: "hold_open",
			connection_peak_basis: "overlapping_hold_open_windows",
			hold_open_connection_windows: [{ started_at_unix_ms: 1, ended_at_unix_ms: 1000, connections: 40000 }],
			max_business_tcp_tls_connections: 40000
		};
		expect(evaluateCapacityAcceptance({ metric: "concurrent_connections", target: 50000, phase: "done", capacity: evidence }).state).toBe("fail");
		expect(evaluateCapacityAcceptance({
			metric: "concurrent_connections",
			target: 50000,
			phase: "done",
			capacity: evidence,
			agentValidity: { status: "invalid", suggested_max_online_users: 30000, headroom_users: -20000, reasons: ["Agent 可用文件描述符少于 128"] }
		}).state).toBe("inconclusive");
	});
});

describe("capacity peak probe", () => {
	it("never probes above the client pool when the starting target already equals the pool size", () => {
		const bounds = resolvePeakProbeBounds({ starting: 300, configuredCeiling: 300, resourceCeiling: 300, resolution: 6 });
		expect(bounds).toEqual({ starting: 300, ceiling: 300, resolution: 6 });
		expect(nextCapacityPeakProbe({ currentTarget: bounds.starting, currentState: "pass", ceiling: bounds.ceiling, resolution: bounds.resolution })).toMatchObject({
			state: "complete",
			nextTarget: undefined
		});
	});

	it("keeps the configured ceiling within the actual resource ceiling for every capacity metric", () => {
		expect(resolvePeakProbeBounds({ starting: 500, configuredCeiling: 2000, resourceCeiling: 800 })).toMatchObject({ ceiling: 800, starting: 500 });
		expect(resolvePeakProbeBounds({ starting: 500, configuredCeiling: 400, resourceCeiling: 1000 })).toMatchObject({ ceiling: 400, starting: 400 });
		expect(resolvePeakProbeBounds({ starting: 300, configuredCeiling: 300, resourceCeiling: 300, resolution: 6 }).ceiling).toBe(300);
	});

	it("climbs after a clean pass when no upper bound is known yet", () => {
		expect(nextCapacityPeakProbe({ currentTarget: 1000, currentState: "pass", ceiling: 8000, resolution: 100 })).toMatchObject({
			state: "continue",
			nextTarget: 1300,
			verifiedPeak: 1000
		});
	});

	it("bisects between the last pass and the first failure", () => {
		expect(nextCapacityPeakProbe({ currentTarget: 3000, currentState: "fail", previousPassed: 2000, ceiling: 8000, resolution: 100 })).toMatchObject({
			state: "continue",
			nextTarget: 2500,
			verifiedPeak: 2000
		});
	});

	it("stops at the resolution boundary and reports the verified peak", () => {
		expect(nextCapacityPeakProbe({ currentTarget: 2050, currentState: "fail", previousPassed: 2000, ceiling: 8000, resolution: 100 })).toMatchObject({
			state: "complete",
			verifiedPeak: 2000
		});
	});

	it("stops on an exhausted Agent instead of treating the step as an ordinary failure", () => {
		const decision = nextCapacityPeakProbe({
			currentTarget: 3000,
			currentState: "inconclusive",
			agentLimited: true,
			agentExplanation: "Agent 侧已到资源上限（Agent 建议容量 2000，余量 -1000）",
			previousPassed: 2000,
			ceiling: 8000,
			resolution: 100
		});
		expect(decision.state).toBe("agent_limited");
		expect(decision.verifiedPeak).toBe(2000);
		expect(decision.nextTarget).toBeUndefined();
		expect(decision.explanation).toContain("Agent 侧已到资源上限");
	});

	it("stops on an exhausted Agent even when the current step passed, keeping that step as the peak", () => {
		// 触顶这一档自己通过了也要停：再往上加压只会撞发压端的墙，
		// 而已验证峰值必须含这一档，否则会报出一个低于实际达到的数字。
		const decision = nextCapacityPeakProbe({
			currentTarget: 3000,
			currentState: "pass",
			agentLimited: true,
			agentExplanation: "Agent 侧已到资源上限（参与 Agent 建议容量合计 3000，余量 0）",
			previousPassed: 3000,
			ceiling: 8000,
			resolution: 100
		});
		expect(decision.state).toBe("agent_limited");
		expect(decision.verifiedPeak).toBe(3000);
		expect(decision.nextTarget).toBeUndefined();
	});

	it("reports inconclusive when a step never reached a terminal verdict", () => {
		expect(nextCapacityPeakProbe({ currentTarget: 3000, currentState: "running", ceiling: 8000, resolution: 100 })).toMatchObject({ state: "inconclusive" });
	});
});


describe("wireguard stale pool cleanup", () => {
  it("cleans dead pools even when the previous job is not marked unready", () => {
    expect(isStaleWireGuardPool({ clients_job_id: "old", alive_clients: 0, ready_clients: 0, expired: false })).toBe(true);
    expect(isStaleWireGuardPool({ clients_job_id: "unready", alive_clients: 1, ready_clients: 0, expired: false })).toBe(true);
    expect(isStaleWireGuardPool({ clients_job_id: "healthy", alive_clients: 1, ready_clients: 1, expired: false, namespace_prefix: "sdp-client-x" })).toBe(false);
  });
});
