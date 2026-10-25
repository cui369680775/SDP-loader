import { describe, expect, it } from "vitest";
import { describeClearedAgentSelections, reconcileAgentSelection } from "./agentSelectionReconcile";
import { DEFAULT_MODEL } from "./defaults_jmx";
import type { Agent } from "./managerClient";

const agent = (id: string): Agent => ({ id } as Agent);

describe("reconcileAgentSelection", () => {
  it("清掉已不存在的单个 agent id", () => {
    const model = structuredClone(DEFAULT_MODEL);
    model.tunnel.serverAgentId = "agt-gone";
    const next = reconcileAgentSelection(model, [agent("agt-live")]);
    expect(next.tunnel.serverAgentId).toBe("");
  });

  it("保留仍然存在的 agent id", () => {
    const model = structuredClone(DEFAULT_MODEL);
    model.tunnel.serverAgentId = "agt-live";
    const next = reconcileAgentSelection(model, [agent("agt-live")]);
    expect(next.tunnel.serverAgentId).toBe("agt-live");
  });

  it("过滤数组里的失效 id 并保留有效项", () => {
    const model = structuredClone(DEFAULT_MODEL);
    model.run.selectedAgentIds = ["agt-live", "agt-gone"];
    const next = reconcileAgentSelection(model, [agent("agt-live")]);
    expect(next.run.selectedAgentIds).toEqual(["agt-live"]);
  });

  it("列表为空时不动配置，避免拉取失败误清", () => {
    const model = structuredClone(DEFAULT_MODEL);
    model.tunnel.serverAgentId = "agt-gone";
    const next = reconcileAgentSelection(model, []);
    expect(next.tunnel.serverAgentId).toBe("agt-gone");
  });

  it("清理监控协调 Agent 的失效 id", () => {
    const model = structuredClone(DEFAULT_MODEL);
    model.monitoring.coordinatorAgentId = "agt-gone";
    const next = reconcileAgentSelection(model, [agent("agt-live")]);
    expect(next.monitoring.coordinatorAgentId).toBe("");
  });

  it("节点地址与绑定 Agent 不一致时解绑，避免采集端挤掉发压端", () => {
    const model = structuredClone(DEFAULT_MODEL);
    model.monitoring.nodes = [
      { node_id: "10.19.174.103", display_name: "103被测端", source: "categraf", categraf_agent_id: "agt-28" } as any
    ];
    const next = reconcileAgentSelection(model, [
      { id: "agt-28", host: "10.19.240.28" } as Agent
    ]);
    expect(next.monitoring.nodes[0].categraf_agent_id).toBe("");
  });

  it("节点地址与绑定 Agent 一致时保留绑定", () => {
    const model = structuredClone(DEFAULT_MODEL);
    model.monitoring.nodes = [
      { node_id: "10.19.174.103", display_name: "103被测端", source: "categraf", categraf_agent_id: "agt-103" } as any
    ];
    const next = reconcileAgentSelection(model, [
      { id: "agt-103", host: "10.19.174.103" } as Agent
    ]);
    expect(next.monitoring.nodes[0].categraf_agent_id).toBe("agt-103");
  });

  it("短标签节点名不当作地址，避免手工节点被误解绑", () => {
    const model = structuredClone(DEFAULT_MODEL);
    model.monitoring.nodes = [
      { node_id: "103", display_name: "103被测端", source: "categraf", categraf_agent_id: "agt-103" } as any
    ];
    const next = reconcileAgentSelection(model, [
      { id: "agt-103", host: "10.19.174.103" } as Agent
    ]);
    expect(next.monitoring.nodes[0].categraf_agent_id).toBe("agt-103");
  });
});
