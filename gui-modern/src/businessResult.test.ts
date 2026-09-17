import { describe, expect, it } from "vitest";
import { appendBusinessTrendPoint, buildBusinessTrendPoint, businessOverview, mergeBusinessSummaries } from "./businessResult";

describe("business result trends", () => {
  it("uses the delta between polling snapshots for RPS and throughput", () => {
    const first = buildBusinessTrendPoint({
      elapsed_sec: 5, total_requests: 500, successful_count: 500,
      business_interfaces: { api: { count: 500, success: 500, sent_bytes: 5000, received_bytes: 10000 } }
    }, "2026-07-30T14:40:00.000Z");
    const second = buildBusinessTrendPoint({
      elapsed_sec: 10, total_requests: 1000, successful_count: 1000,
      business_interfaces: { api: { count: 1000, success: 1000, sent_bytes: 10000, received_bytes: 20000 } }
    }, "2026-07-30T14:40:05.000Z");
    const points = appendBusinessTrendPoint(appendBusinessTrendPoint([], first), second);

    expect(points).toHaveLength(2);
    expect(points[1].rps).toBe(100);
    expect(points[1].uploadMbps).toBeCloseTo(0.008);
    expect(points[1].downloadMbps).toBeCloseTo(0.016);
  });

  it("uses top-level latency when interface-level averages are unavailable", () => {
    expect(businessOverview({ total_requests: 1, successful_count: 1, latency_success: { avg_ms: 12.5 } }).avgMs).toBe(12.5);
  });

  it("falls back to configured concurrency until runtime online counts arrive", () => {
    const point = buildBusinessTrendPoint(mergeBusinessSummaries([
      { total_requests: 1, online_effective_current: 0, active_workers: 0, configured_concurrency: 15 },
      { total_requests: 1, online_effective_current: 0, active_workers: 0, configured_concurrency: 15 }
    ]));
    expect(point?.concurrency).toBe(30);
  });

  it("reads active concurrency from the latest scheduler runtime snapshot", () => {
    const point = buildBusinessTrendPoint({
      total_requests: 1,
      runtime_timeline: [{ Target: 30, Started: 30, Online: 27 }]
    });
    expect(point?.concurrency).toBe(27);
  });

  it("merges same-second connection-rate buckets across parallel agents", () => {
    const summaries = [
		{ elapsed_sec: 10, capacity: { new_business_connections_per_sec_peak: 300, new_business_connections_per_sec_buckets: { "100": 300, "101": 10 } } },
		{ elapsed_sec: 10, capacity: { new_business_connections_per_sec_peak: 480, new_business_connections_per_sec_buckets: { "100": 480, "102": 600 } } }
    ];
		expect(mergeBusinessSummaries(summaries, "parallel").capacity.new_business_connections_per_sec_peak).toBe(780);
		expect(mergeBusinessSummaries(summaries, "sequential").capacity.new_business_connections_per_sec_peak).toBe(780);
  });

	it("calculates concurrent-connection peak from overlapping hold windows", () => {
		const merged = mergeBusinessSummaries([
			{ capacity: { connection_mode: "hold_open", max_business_tcp_tls_connections: 60, hold_open_connection_windows: [{ started_at_unix_ms: 100, ended_at_unix_ms: 300, connections: 60 }] } },
			{ capacity: { connection_mode: "hold_open", max_business_tcp_tls_connections: 60, hold_open_connection_windows: [{ started_at_unix_ms: 200, ended_at_unix_ms: 400, connections: 60 }] } },
			{ capacity: { connection_mode: "hold_open", max_business_tcp_tls_connections: 20, hold_open_connection_windows: [{ started_at_unix_ms: 400, ended_at_unix_ms: 500, connections: 20 }] } }
		]);
		expect(merged.capacity.max_business_tcp_tls_connections).toBe(120);
	});
});
