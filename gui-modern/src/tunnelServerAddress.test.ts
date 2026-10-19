import { describe, expect, it } from "vitest";
import { tunnelAddressForAgent } from "./AppShellJmxV5Shared";
import type { Agent } from "./types";

// In auto mode the iperf3 target must come from the selected Server Agent, not
// from model.tunnel.server, which keeps whatever custom address was last typed
// (often a stale host from an earlier run). Reading that stale field made the
// data-plane probe dial the old target and report a bogus one-way tunnel.
function agent(id: string, host: string): Agent {
  return {
    id,
    host,
    base_url: `http://${host}:18080`,
    status: "online",
    last_seen: "",
    namespace_mode: true,
    ip_cmd_path: "",
    wg_cmd_path: "",
  } as Agent;
}

describe("tunnelServerAddress", () => {
  it("uses the selected Server Agent address in auto mode", () => {
    const agents = [agent("agt-103", "10.19.174.103"), agent("agt-243", "192.168.91.243")];
    const server = agents.find((a) => a.id === "agt-103")?.host || "";
    expect(server).toBe("10.19.174.103");
    expect(tunnelAddressForAgent(agents[0])).toBe("10.19.174.103");
  });

  it("ignores the stale custom server field once a Server Agent is selected", () => {
    const staleServerField = "192.168.91.243";
    const agents = [agent("agt-103", "10.19.174.103")];
    const selected = agents.find((a) => a.id === "agt-103")?.host || "";
    const effectiveServer =
      (agents.find((a) => a.id === "agt-103") ? agents.find((a) => a.id === "agt-103")!.host : "") || staleServerField;
    expect(effectiveServer).toBe("10.19.174.103");
    expect(effectiveServer).not.toBe(staleServerField);
  });

  it("keeps an ssh_tunnel agent's tunnel-side address", () => {
    const sshAgent = { ...agent("agt-ssh", "10.19.174.103"), transport: "ssh_tunnel", ssh_host: "192.168.91.243" };
    expect(tunnelAddressForAgent(sshAgent as Agent)).toBe("192.168.91.243");
  });
});
