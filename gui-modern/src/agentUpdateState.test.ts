import { describe, expect, it } from "vitest";
import { agentUpdateState } from "./AppShellJmxV5Shared";
import { agentUpdateState as agentUpdateStateHelpers } from "./appShellDataHelpers";
import { EXPECTED_AGENT_VERSION } from "./releaseVersion.generated";

// 状态徽标判定曾在版本号之后才看 bundle_mismatch，导致同版本旧构建 Agent
// 恒显"已最新"、更新按钮被禁用。两份实现必须同步且修订优先。
describe("agentUpdateState revision gate", () => {
  it("flags a same-version stale build before the version check", () => {
    const state = agentUpdateState({ version: EXPECTED_AGENT_VERSION, update_available: false, bundle_mismatch: true });
    expect(state.status).toBe("stale_build");
    expect(state.label).toBe("构建过旧");
    expect(state.color).toBe("gold");
  });

  it("keeps latest only for matching builds", () => {
    const state = agentUpdateState({ version: EXPECTED_AGENT_VERSION, update_available: false, bundle_mismatch: false });
    expect(state.status).toBe("latest");
    expect(state.label).toBe("已最新");
  });

  it("still prompts a version update for older agents", () => {
    const state = agentUpdateState({ version: "0.6.6", update_available: true, bundle_mismatch: false });
    expect(state.status).toBe("updatable");
    expect(state.status).not.toBe("latest");
  });

  it("keeps the helper copy in sync with the shared copy", () => {
    const fixtures = [
      { version: EXPECTED_AGENT_VERSION, update_available: false, bundle_mismatch: true },
      { version: EXPECTED_AGENT_VERSION, update_available: false, bundle_mismatch: false },
      { version: "0.6.6", update_available: true, bundle_mismatch: false },
      { version: "0.6.6", update_available: false, bundle_mismatch: false },
      { version: "", update_available: false, bundle_mismatch: false }
    ];
    for (const fixture of fixtures) {
      expect(agentUpdateStateHelpers(fixture)).toEqual(agentUpdateState(fixture));
    }
  });
});
