import { describe, expect, it } from "vitest";
import { bindCategrafNodeToAgent, categrafReceiverEndpoint, categrafReceiverUrlForCoordinator, jobElapsedSeconds, knownAgentForCategrafReceiver, monitoringNodeDisplayName, resolvedCategrafReceiverUrl, resolveCategrafNodeBindings, tunnelTcpReliabilityChartOption } from "./AppShellJmxV5Shared";
import type { Agent } from "./managerClient";
import type { MonitoringNodeConfig } from "./monitoringTypes";
import { EXPECTED_AGENT_VERSION } from "./releaseVersion.generated";

const oldCollector: Agent = {
  id: "agent-243", name: "perftest-243", host: "192.168.91.243", agent_port: 18080,
  base_url: "reverse://agent-243", transport: "reverse", status: "online", last_seen: "", version: EXPECTED_AGENT_VERSION
};
const newCollector: Agent = {
  ...oldCollector, id: "agent-103", name: "gateway-103", display_name: "10.19.174.103",
  host: "10.19.174.103", base_url: "reverse://agent-103"
};
const collectors = [oldCollector, newCollector];

describe("Categraf monitoring node names", () => {
  it("resolves a new node name from its current collector instead of storing a copied name", () => {
    const node: MonitoringNodeConfig = { node_id: "node-2", source: "categraf", display_name: "" };
    const bound = bindCategrafNodeToAgent(node, oldCollector.id, collectors);
    expect(bound.display_name).toBe("");
    expect(monitoringNodeDisplayName(bound, collectors)).toBe("perftest-243");
    expect(node.categraf_agent_id).toBeUndefined();
  });

  it("drops the old automatically copied name when changing collectors", () => {
    const node: MonitoringNodeConfig = {
      node_id: "node-2", source: "categraf", categraf_agent_id: oldCollector.id, display_name: "perftest-243"
    };
    const rebound = bindCategrafNodeToAgent(node, newCollector.id, collectors);
    expect(rebound.categraf_agent_id).toBe(newCollector.id);
    expect(rebound.display_name).toBe("");
    expect(monitoringNodeDisplayName(rebound, collectors)).toBe("10.19.174.103");
    expect(node.display_name).toBe("perftest-243");
  });

  it("preserves a custom service alias when changing collectors", () => {
    const node: MonitoringNodeConfig = {
      node_id: "node-2", source: "categraf", categraf_agent_id: oldCollector.id, display_name: "认证集群入口"
    };
    const rebound = bindCategrafNodeToAgent(node, newCollector.id, collectors);
    expect(monitoringNodeDisplayName(rebound, collectors)).toBe("认证集群入口");
  });

  it("clears an automatic name with a removed binding but retains a custom alias", () => {
    const node: MonitoringNodeConfig = {
      node_id: "node-2", source: "categraf", categraf_agent_id: oldCollector.id, display_name: "perftest-243"
    };
    const cleared = bindCategrafNodeToAgent(node, undefined, collectors);
    expect(cleared.categraf_agent_id).toBe("");
    expect(monitoringNodeDisplayName(cleared, collectors)).toBe("node-2");
    expect(bindCategrafNodeToAgent({ ...node, display_name: "业务集群" }, undefined, collectors).display_name).toBe("业务集群");
  });

  it("reflects collector renaming without rewriting the monitoring configuration", () => {
    const bound = bindCategrafNodeToAgent({ node_id: "node-2", source: "categraf" }, newCollector.id, collectors);
    expect(monitoringNodeDisplayName(bound, [{ ...newCollector, display_name: "新被测服务" }])).toBe("新被测服务");
  });

  it("clears a legacy automatic name during automatic collector rebinding", () => {
    const node: MonitoringNodeConfig = {
      node_id: "node-2", source: "categraf", categraf_agent_id: oldCollector.id, display_name: "perftest-243"
    };
    const result = resolveCategrafNodeBindings([node], "mixed", [{ ...oldCollector, status: "offline" }, newCollector]);
    expect(result.changed).toBe(true);
    expect(monitoringNodeDisplayName(result.nodes[0], collectors)).toBe("10.19.174.103");
  });

  it("keeps a custom alias during automatic collector rebinding", () => {
    const node: MonitoringNodeConfig = {
      node_id: "node-2", source: "categraf", categraf_agent_id: oldCollector.id, display_name: "业务集群"
    };
    const result = resolveCategrafNodeBindings([node], "mixed", [{ ...oldCollector, status: "offline" }, newCollector]);
    expect(result.nodes[0].display_name).toBe("业务集群");
  });

  it("does not discard an unrecognized custom alias when the old collector is unavailable", () => {
    const node: MonitoringNodeConfig = {
      node_id: "node-2", source: "categraf", categraf_agent_id: "removed-agent", display_name: "认证集群入口"
    };
    expect(bindCategrafNodeToAgent(node, newCollector.id, [newCollector]).display_name).toBe("认证集群入口");
  });
});

describe("runtime observation elapsed seconds", () => {
  it("uses the absolute clock for running jobs instead of incremental ticks", () => {
    expect(jobElapsedSeconds({
      status: "running",
      startedAt: "2026-12-17T00:00:00.000Z"
    }, Date.parse("2026-12-17T00:51:08.000Z"))).toBe(3068);
  });

  it("freezes stopped jobs at summary elapsed time when finishedAt is missing", () => {
    expect(jobElapsedSeconds({
      status: "stopped",
      startedAt: "2026-12-17T00:00:00.000Z",
      summary: { elapsed_sec: 3068 }
    }, Date.parse("2026-12-17T04:46:31.000Z"))).toBe(3068);
  });
});

describe("Categraf receiver routing", () => {
  it.each([18080, 18082, 18443])("uses listener port %i without assuming a fixed installation port", (port) => {
    const agent = { ...newCollector, agent_port: port };
    expect(resolvedCategrafReceiverUrl(agent, "", [agent.id])).toBe(`http://127.0.0.1:${port}`);
    expect(categrafReceiverUrlForCoordinator(agent)).toBe(`http://10.19.174.103:${port}`);
    expect(categrafReceiverEndpoint(agent)).toEqual({ host: "10.19.174.103", port });
    expect(knownAgentForCategrafReceiver(`http://10.19.174.103:${port}`, [agent])?.id).toBe(agent.id);
    expect(knownAgentForCategrafReceiver(`http://10.19.174.103:${port + 1}`, [agent])).toBeNull();
  });

  it("keeps different Agents' listener ports independent", () => {
    const agent201 = { ...oldCollector, id: "agent-201", host: "192.168.91.201", base_url: "reverse://agent-201", agent_port: 18080 };
    const agent103 = { ...newCollector, agent_port: 18082 };
    expect(resolvedCategrafReceiverUrl(agent201, "", [agent201.id])).toBe("http://127.0.0.1:18080");
    expect(resolvedCategrafReceiverUrl(agent103, "", [agent103.id])).toBe("http://127.0.0.1:18082");
    expect(resolvedCategrafReceiverUrl(agent201, "", [agent103.id])).toBe("http://192.168.91.201:18080");
    expect(resolvedCategrafReceiverUrl(agent103, "", [agent201.id])).toBe("http://10.19.174.103:18082");
  });

  it("can read the port from a direct URL when a legacy Agent does not report it", () => {
    const agent = { ...newCollector, agent_port: 0, transport: "direct", base_url: "http://10.19.174.103:18082" };
    expect(resolvedCategrafReceiverUrl(agent, "", [agent.id])).toBe("http://127.0.0.1:18082");
    expect(categrafReceiverUrlForCoordinator(agent)).toBe("http://10.19.174.103:18082");
  });

  it.each([0, -1, 65536, 18082.5, NaN])("does not guess a port when a reverse listener port is invalid: %s", (port) => {
    const agent = { ...newCollector, agent_port: port };
    expect(resolvedCategrafReceiverUrl(agent, "", [agent.id])).toBe("");
    expect(categrafReceiverUrlForCoordinator(agent)).toBe("");
    expect(categrafReceiverEndpoint(agent)).toBeNull();
    expect(resolvedCategrafReceiverUrl(agent, "http://10.19.174.103:18082", [agent.id])).toBe("http://10.19.174.103:18082");
  });

  it("uses the remote listener instead of the Manager-side SSH forwarding port", () => {
    const agent = { ...newCollector, transport: "ssh_tunnel", agent_port: 49152, base_url: "http://127.0.0.1:49152", ssh_host: "10.19.174.103", remote_agent_url: "http://127.0.0.1:18082" };
    expect(resolvedCategrafReceiverUrl(agent, "", [agent.id])).toBe("http://127.0.0.1:18082");
    expect(categrafReceiverUrlForCoordinator(agent)).toBe("http://10.19.174.103:18082");
    expect(categrafReceiverEndpoint(agent)).toEqual({ host: "10.19.174.103", port: 18082 });
    expect(resolvedCategrafReceiverUrl({ ...agent, remote_agent_url: "" }, "", [agent.id])).toBe("");
  });

  it("uses the reported listener port for reverse coordinators", () => {
    expect(categrafReceiverUrlForCoordinator({ ...newCollector, agent_port: 18082 })).toBe("http://10.19.174.103:18082");
  });

  it("prefers the local listener when the coordinator collects its own metrics", () => {
    expect(resolvedCategrafReceiverUrl({ ...newCollector, agent_port: 18082 }, "", [newCollector.id])).toBe("http://127.0.0.1:18082");
  });

  it("uses a reachable coordinator address when any collector is on another Agent", () => {
    expect(resolvedCategrafReceiverUrl({ ...newCollector, agent_port: 18082 }, "", [newCollector.id, oldCollector.id])).toBe("http://10.19.174.103:18082");
  });

  it("preserves an explicitly configured receiver", () => {
    expect(resolvedCategrafReceiverUrl(newCollector, "https://receiver.example:18443", [newCollector.id])).toBe("https://receiver.example:18443");
  });
});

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
