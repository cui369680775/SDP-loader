import { describe, expect, it } from "vitest";
import { categrafCollectorAgentIds, resolvePressureTestAgents } from "./pressureTestAgents";
import type { Agent } from "./managerClient";
import type { MonitoringNodeConfig } from "./monitoringTypes";

const agent = (id: string, host: string): Agent => ({ id, host, status: "online", base_url: `reverse://${id}` } as Agent);
const node = (nodeId: string, boundAgentId: string): MonitoringNodeConfig => ({
  node_id: nodeId,
  display_name: nodeId,
  source: "categraf",
  categraf_agent_id: boundAgentId,
} as MonitoringNodeConfig);

const nodeSource = (item: MonitoringNodeConfig, globalSource: string) => item.source || globalSource;

describe("resolvePressureTestAgents", () => {
  it("默认把采集端排除在发压候选池之外", () => {
    const agents = [agent("agt-28", "10.19.240.28"), agent("agt-103", "10.19.174.103")];
    const collectors = categrafCollectorAgentIds([node("10.19.174.103", "agt-103")], "categraf", nodeSource);
    const result = resolvePressureTestAgents(agents, collectors, false);
    expect(result.map((item) => item.id)).toEqual(["agt-28"]);
  });

  it("显式开启后采集端也参与发压", () => {
    const agents = [agent("agt-28", "10.19.240.28"), agent("agt-103", "10.19.174.103")];
    const collectors = categrafCollectorAgentIds([node("10.19.174.103", "agt-103")], "categraf", nodeSource);
    const result = resolvePressureTestAgents(agents, collectors, true);
    expect(result.map((item) => item.id)).toEqual(["agt-28", "agt-103"]);
  });

  it("只统计 categraf 节点的绑定，Prometheus 节点不影响发压池", () => {
    const nodes = [
      node("10.19.174.103", "agt-103"),
      { ...node("prom-1", "agt-28"), source: "prometheus" } as MonitoringNodeConfig
    ];
    const collectors = categrafCollectorAgentIds(nodes, "categraf", nodeSource);
    expect([...collectors]).toEqual(["agt-103"]);
  });

  it("未绑定采集端的节点不会产生空 id", () => {
    const collectors = categrafCollectorAgentIds([node("node-1", "")], "categraf", nodeSource);
    expect(collectors.size).toBe(0);
  });
});
