import { describe, expect, it } from "vitest";
import { tunnelTcpReliabilityChartOption } from "./AppShellJmxV5Shared";

describe("tunnelTcpReliabilityChartOption", () => {
  it("normalizes only the cumulative final retransmit count onto the per-second axis", () => {
    const option = tunnelTcpReliabilityChartOption([
      { sampledAt: "2026-10-13T12:00:01+08:00", final: false, retransmits: 12, sentMbps: 900, receivedMbps: 895, durationSec: 1 },
      { sampledAt: "2026-10-13T12:01:01+08:00", final: true, retransmits: 1491, sentMbps: 900, receivedMbps: 880, durationSec: 60 }
    ] as any[]);

    const series = option.series as any[];
    expect(series[0].data).toEqual([12, 24.85]);
    expect(series[1].data).toEqual([5, 20]);
    expect(option.legend.data).toEqual(["TCP 重传(次/秒)", "发送/接收差值 Mbps"]);
    expect((option.xAxis as any).data[1]).toBe("最终");
  });
});
