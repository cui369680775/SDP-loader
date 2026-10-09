import { describe, expect, it } from "vitest";
import type { Agent } from "./managerClient";
import { isContextGenerationNode, pickWireGuardContextAgent, sliceContextCsvContent } from "./wireGuardContextTarget";

const agent = (patch: Partial<Agent>): Agent => ({
  id: "agt-x",
  base_url: "reverse://x",
  status: "online",
  agent_port: 18080,
  last_seen: "",
  ...patch
});

const loadNode = agent({ id: "agt-201", host: "192.168.91.201", namespace_mode: true });
const serverNode = agent({ id: "agt-243", host: "192.168.91.243", allowed_roles: ["load_generator", "network_client", "network_server"] });
const monitorNode = agent({ id: "agt-mon", host: "192.168.91.244", allowed_roles: ["monitor_collector"] });

describe("wireGuardContextTarget", () => {
  it("excludes the tunnel server host and monitor-only nodes", () => {
    expect(isContextGenerationNode(serverNode, { serverAgentId: "agt-243" })).toBe(false);
    expect(isContextGenerationNode(serverNode, { serverHost: "192.168.91.243" })).toBe(false);
    expect(isContextGenerationNode(monitorNode, {})).toBe(false);
    expect(isContextGenerationNode(loadNode, { serverHost: "192.168.91.243" })).toBe(true);
  });

  it("never routes the control-plane job to the被测服务端 even when it is online", () => {
    const picked = pickWireGuardContextAgent([serverNode, loadNode], { serverAgentId: "agt-243", serverHost: "192.168.91.243" });
    expect(picked?.id).toBe("agt-201");
  });

  it("returns undefined when only the被测服务端 and monitor nodes are online", () => {
    const picked = pickWireGuardContextAgent(
      [serverNode, monitorNode, agent({ id: "agt-off", status: "offline", host: "192.168.91.202" })],
      { serverAgentId: "agt-243" }
    );
    expect(picked).toBeUndefined();
  });

  it("prefers a selected WireGuard client node over other load nodes", () => {
    const other = agent({ id: "agt-202", host: "192.168.91.202" });
    const picked = pickWireGuardContextAgent([other, loadNode], { wireGuardSelectedIds: ["agt-201"] });
    expect(picked?.id).toBe("agt-201");
  });

  it("slices the CSV to header + target rows", () => {
    const pool = ["username,password", ...Array.from({ length: 100000 }, (_, i) => `user${i},pass${i}`)].join("\n");
    const sliced = sliceContextCsvContent(pool, 1).split("\n");
    expect(sliced).toHaveLength(2);
    expect(sliced[1]).toBe("user0,pass0");
    expect(sliceContextCsvContent("username,password\nonly,row\n", 1)).toBe("username,password\nonly,row");
  });
});