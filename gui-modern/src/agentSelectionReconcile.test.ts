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
});
