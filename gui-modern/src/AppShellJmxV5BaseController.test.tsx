// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAppShellJmxV5BaseController, type AppShellJmxV5BaseControllerValue } from "./AppShellJmxV5BaseController";
import { deployOfficialCategraf, fetchOfficialCategrafStatus, proxyAgentRequest, stopOfficialCategraf, type CategrafDeployment } from "./managerClient";
import type { MonitoringSnapshot } from "./monitoringTypes";
import { EXPECTED_AGENT_VERSION } from "./releaseVersion.generated";

vi.mock("./licenseBridge", () => ({
  probeLicense: vi.fn(async () => null),
  readLicenseStartupFailure: vi.fn(async () => null)
}));
vi.mock("./managerClient", async (original) => ({
  ...await original<typeof import("./managerClient")>(),
  listAgents: vi.fn(async () => []),
  listManagerHistory: vi.fn(async () => []),
  refreshAgents: vi.fn(async () => []),
  proxyAgentRequest: vi.fn(),
  deployOfficialCategraf: vi.fn(),
  fetchOfficialCategrafStatus: vi.fn(),
  stopOfficialCategraf: vi.fn()
}));

let mountedRoot: Root | undefined;
afterEach(async () => {
  if (mountedRoot) await act(async () => mountedRoot?.unmount());
  mountedRoot = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const verificationSnapshot: MonitoringSnapshot = {
  monitor_run_id: "monitor-verification",
  source: "mixed",
  state: "collecting",
  interval_sec: 10,
  started_at: "2026-10-15T01:46:49Z",
  coverage: { expected: 2, reporting: 1 },
  nodes: [
    { node_id: "249", display_name: "249环境", source: "prometheus", prometheus_url: "http://192.168.91.249:9999" },
    { node_id: "243", display_name: "perftest-243", source: "categraf", categraf_agent_id: "agent-243" }
  ],
  series: [{ node_id: "243", metric: "cpu_usage_pct", unit: "percent", points: [{ at: "2026-10-15T01:46:49Z", value: 20 }] }],
  gaps: [{ node_id: "249", metric: "cpu_usage_pct", at: "2026-10-15T01:46:49Z", reason: "Prometheus query failed: context deadline exceeded" }],
  alerts: []
};

const verificationDeployment: CategrafDeployment = {
  id: "deployment-243",
  monitor_run_id: verificationSnapshot.monitor_run_id,
  coordinator_agent_id: "agent-243",
  target_agent_id: "agent-243",
  node_id: "243",
  cleanup_on_stop: false,
  status: "running"
};

async function mountVerificationController(active = true, deployment = verificationDeployment) {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let controller!: AppShellJmxV5BaseControllerValue;
  const dependencies = { current: {
    patchModel: vi.fn(),
    selectedAgents: [],
    csvVariableNames: [],
    phaseFromAllJobs: () => "idle" as const
  } };
  function Harness() {
    controller = useAppShellJmxV5BaseController(dependencies);
    return null;
  }
  const container = document.createElement("div");
  document.body.append(container);
  mountedRoot = createRoot(container);
  await act(async () => mountedRoot!.render(<Harness />));
  await act(async () => {
    controller.setModel((model) => ({
      ...model,
      run: { ...model.run, remotePullSec: 3600 },
      monitoring: {
        ...model.monitoring,
        enabled: true,
        source: "mixed",
        intervalSec: 10,
        coordinatorAgentId: "agent-243",
        categrafReceiverUrl: "http://192.168.91.243:18080",
        nodes: verificationSnapshot.nodes
      }
    }));
    controller.setAgents([{
      id: "agent-243", name: "perftest-243", host: "192.168.91.243", agent_port: 18080,
      base_url: "http://192.168.91.243:18080", status: "online", last_seen: "", version: EXPECTED_AGENT_VERSION
    }]);
    if (active) {
      controller.setMonitoringRunId(verificationSnapshot.monitor_run_id);
      controller.setMonitoringAgentBaseUrl("http://192.168.91.243:18080");
      controller.updateMonitoringSnapshot(verificationSnapshot);
      controller.setCategrafDeployments([deployment]);
    }
  });
  return () => controller;
}

describe("monitoring configuration verification", () => {
  it("rejects an unknown reverse listener port before starting a run", async () => {
    const current = await mountVerificationController(false);
    await act(async () => {
      current().setModel((model) => ({
        ...model,
        monitoring: { ...model.monitoring, categrafReceiverUrl: "" }
      }));
      current().setAgents([{
        id: "agent-243", name: "perftest-243", host: "192.168.91.243", agent_port: 0,
        base_url: "reverse://agent-243", transport: "reverse", status: "online", last_seen: "", version: EXPECTED_AGENT_VERSION
      }]);
    });
    await act(async () => { await current().verifyMonitoringConfiguration(); });
    expect(current().monitoringVerification.status).toBe("failed");
    expect(current().monitoringVerification.detail).toContain("实际监听端口");
    expect(deployOfficialCategraf).not.toHaveBeenCalled();
    expect(proxyAgentRequest).not.toHaveBeenCalled();
  });

  it("times out missing samples without treating a running collector as an installation", async () => {
    const current = await mountVerificationController();
    vi.mocked(proxyAgentRequest).mockResolvedValue(verificationSnapshot);
    vi.mocked(fetchOfficialCategrafStatus).mockResolvedValue({ deployments: [verificationDeployment] });
    let verification!: Promise<void>;
    await act(async () => { verification = current().verifyMonitoringConfiguration(); });
    expect(current().monitoringVerification.detail).toContain("等待资源样本回传");
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(current().monitoringVerification.status).toBe("failed");
    expect(current().monitoringVerification.detail).toContain("249环境");
    expect(current().monitoringVerification.detail).toContain("context deadline exceeded");
    expect(current().monitoringVerification.detail).not.toContain("协调 Agent 请求超时");
    expect(stopOfficialCategraf).not.toHaveBeenCalled();
    await verification;
  });

  it("polls a newly created deployment and gives it a full sample window after installation", async () => {
    const current = await mountVerificationController(false);
    const startedAt = Date.now();
    vi.mocked(deployOfficialCategraf).mockResolvedValue({ deployments: [{ ...verificationDeployment, status: "deploying" }] });
    vi.mocked(stopOfficialCategraf).mockResolvedValue({ deployments: [{ ...verificationDeployment, status: "stopped" }] });
    vi.mocked(fetchOfficialCategrafStatus).mockImplementation(async () => ({
      deployments: [{ ...verificationDeployment, status: Date.now() - startedAt < 40_000 ? "deploying" : "running" }]
    }));
    vi.mocked(proxyAgentRequest).mockImplementation(async (_manager, _agent, requestPath) => {
      if (requestPath.endsWith("/stop")) return { ...verificationSnapshot, state: "completed" };
      if (Date.now() - startedAt >= 50_000) return { ...verificationSnapshot, coverage: { expected: 2, reporting: 2 }, gaps: [] };
      return verificationSnapshot;
    });
    let verification!: Promise<void>;
    await act(async () => { verification = current().verifyMonitoringConfiguration(); });
    expect(fetchOfficialCategrafStatus).toHaveBeenCalledWith(expect.any(String), [verificationDeployment.id]);
    await act(async () => { await vi.advanceTimersByTimeAsync(35_000); });
    expect(current().monitoringVerification.detail).toContain("正在安装 Categraf");
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    expect(current().monitoringVerification.status).toBe("checking");
    expect(current().monitoringVerification.detail).toContain("等待资源样本回传");
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(current().monitoringVerification.status).toBe("success");
    expect(stopOfficialCategraf).toHaveBeenCalledTimes(1);
    await verification;
  });

  it("does not report a normal collector teardown as a crash after the monitored run ends", async () => {
    const current = await mountVerificationController();
    vi.mocked(fetchOfficialCategrafStatus).mockResolvedValue({ deployments: [{
      ...verificationDeployment, status: "stopped", log_tail: "I! received signal: interrupt\nI! agent stopped\nI! exited"
    }] });
    vi.mocked(proxyAgentRequest).mockResolvedValue({ ...verificationSnapshot, state: "partial" });
    let verification!: Promise<void>;
    await act(async () => { verification = current().verifyMonitoringConfiguration(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(current().monitoringVerification.status).toBe("failed");
    expect(current().monitoringVerification.detail).toContain("监控运行已结束");
    expect(current().monitoringVerification.detail).toContain("249环境");
    expect(current().monitoringVerification.detail).not.toContain("采集进程异常");
    await verification;
  });
});

describe("multi-node Categraf self-coordination", () => {
  it("creates one local run per collector Agent and deploys with a loopback receiver", async () => {
    const current = await mountVerificationController(false);
    const nodes = [
      { node_id: "10.19.174.104", display_name: "node-104", source: "categraf" as const, categraf_agent_id: "agent-104" },
      { node_id: "10.19.214.27", display_name: "node-214", source: "categraf" as const, categraf_agent_id: "agent-214" }
    ];
    await act(async () => {
      current().setModel((model) => ({
        ...model,
        monitoring: {
          ...model.monitoring,
          enabled: true,
          source: "categraf",
          coordinatorAgentId: "agent-104",
          categrafReceiverUrl: "",
          nodes
        }
      }));
      current().setAgents([
        { id: "agent-104", name: "node-104", host: "10.19.174.104", agent_port: 18082, base_url: "reverse://agent-104", transport: "reverse", status: "online", last_seen: "", version: EXPECTED_AGENT_VERSION },
        { id: "agent-214", name: "node-214", host: "10.19.214.27", agent_port: 18082, base_url: "reverse://agent-214", transport: "reverse", status: "online", last_seen: "", version: EXPECTED_AGENT_VERSION }
      ]);
    });
    vi.mocked(proxyAgentRequest).mockImplementation(async (_manager, _agent, requestPath, _method, body: any) => {
      if (requestPath === "/api/monitor/runs/start") {
        const node = body.nodes[0];
        return {
          ...verificationSnapshot,
          monitor_run_id: body.monitor_run_id,
          state: "collecting",
          source: "categraf",
          coverage: { expected: 1, reporting: 0 },
          nodes: [node],
          series: [],
          gaps: []
        } as MonitoringSnapshot;
      }
      return verificationSnapshot;
    });
    vi.mocked(deployOfficialCategraf).mockImplementation(async (_manager, payload) => ({
      deployments: [{
        ...verificationDeployment,
        id: "deployment-" + payload.target_agent_ids[0],
        monitor_run_id: payload.monitor_run_id,
        coordinator_agent_id: payload.coordinator_agent_id,
        target_agent_id: payload.target_agent_ids[0],
        node_id: payload.node_ids[payload.target_agent_ids[0]],
        status: "running"
      }]
    }));

    let started: any;
    await act(async () => { started = await current().startMonitoringRun(); });

    expect(started).not.toBe(false);
    const startCalls = vi.mocked(proxyAgentRequest).mock.calls.filter((call) => call[2] === "/api/monitor/runs/start");
    expect(startCalls).toHaveLength(2);
    expect(new Set(startCalls.map((call) => (call[4] as any).monitor_run_id)).size).toBe(1);
    expect(startCalls.map((call) => call[1]).sort()).toEqual(["reverse://agent-104", "reverse://agent-214"]);

    const deploys = vi.mocked(deployOfficialCategraf).mock.calls.map((call) => call[1]);
    expect(deploys).toHaveLength(2);
    for (const payload of deploys) {
      expect(payload.coordinator_agent_id).toBe(payload.target_agent_ids[0]);
      expect(payload.receiver_url).toBe("http://127.0.0.1:18082");
    }
  });
});

describe("capacity monitoring lifecycle", () => {
  it("settles a cancelled startup delay and permits the next acceptance run", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    let controller!: AppShellJmxV5BaseControllerValue;
    const dependencies = { current: {
      patchModel: vi.fn(),
      selectedAgents: [],
      csvVariableNames: [],
      phaseFromAllJobs: () => "idle" as const
    } };
    function Harness() {
      controller = useAppShellJmxV5BaseController(dependencies);
      return null;
    }
    const container = document.createElement("div");
    document.body.append(container);
    mountedRoot = createRoot(container);
    await act(async () => mountedRoot!.render(<Harness />));
    await act(async () => controller.setModel((model) => ({
      ...model,
      monitoring: { ...model.monitoring, enabled: true, startDelaySec: 5 }
    })));

    for (const historyId of ["first-acceptance", "next-acceptance"]) {
      controller.activeHistoryIdRef.current = historyId;
      const start = controller.ensureMonitoringForWorkload(historyId, ["node-243"]);
      expect(controller.monitoringStartTimerRef.current).not.toBeNull();
      await act(async () => {
        const finish = controller.finalizeMonitoringForWorkload(historyId);
        await expect(start).resolves.toBe(false);
        await expect(finish).resolves.toBeNull();
      });
      expect(controller.monitoringStartTimerRef.current).toBeNull();
    }
  });
});
