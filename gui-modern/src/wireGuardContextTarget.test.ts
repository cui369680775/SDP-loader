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
const controllerNode = agent({ id: "agt-243", host: "192.168.91.243", allowed_roles: ["load_generator", "network_client", "network_server"] });
const monitorNode = agent({ id: "agt-mon", host: "192.168.91.244", allowed_roles: ["monitor_collector"] });
const otherNode = agent({ id: "agt-24028", host: "10.19.240.28", namespace_mode: true });

describe("wireGuardContextTarget", () => {
  it("excludes monitor-only nodes but keeps the被测服务 controller node eligible", () => {
    expect(isContextGenerationNode(monitorNode)).toBe(false);
    expect(isContextGenerationNode(controllerNode)).toBe(true);
    expect(isContextGenerationNode(loadNode)).toBe(true);
  });

  it("routes the control-plane job to the configured controller address, not an unrelated online node", () => {
    // Regression: an unrelated online node (10.19.240.28) used to win when the
    // controller node was excluded, sending the login to the wrong environment.
    const picked = pickWireGuardContextAgent([otherNode, controllerNode, loadNode], {
      controllerHost: "192.168.91.243"
    });
    expect(picked?.id).toBe("agt-243");
  });

  it("matches the controller host even when that node was filtered out as a Categraf monitor node", () => {
    // Regression: perftest-243 is both the controller and the Categraf monitor node, so
    // upstream filtered it out of the pressure-test pool. The controller-host match must
    // still find it via allAgents, otherwise the job drifts to an unrelated v0.6.7 node.
    const picked = pickWireGuardContextAgent([otherNode, loadNode], {
      controllerHost: "192.168.91.243",
      allAgents: [otherNode, controllerNode, loadNode]
    });
    expect(picked?.id).toBe("agt-243");
  });

  it("falls back to a selected WireGuard client node when no node matches the controller host", () => {
    const picked = pickWireGuardContextAgent([otherNode, loadNode], { wireGuardSelectedIds: ["agt-201"] });
    expect(picked?.id).toBe("agt-201");
  });

  it("never picks an offline or monitor-only node", () => {
    const picked = pickWireGuardContextAgent(
      [monitorNode, agent({ id: "agt-off", status: "offline", host: "192.168.91.243" })],
      { controllerHost: "192.168.91.243" }
    );
    expect(picked).toBeUndefined();
  });

  it("slices the CSV to header + target rows", () => {
    const pool = ["username,password", ...Array.from({ length: 100000 }, (_, i) => `user${i},pass${i}`)].join("\n");
    const sliced = sliceContextCsvContent(pool, 1).split("\n");
    expect(sliced).toHaveLength(2);
    expect(sliced[1]).toBe("user0,pass0");
    expect(sliceContextCsvContent("username,password\nonly,row\n", 1)).toBe("username,password\nonly,row");
  });
});