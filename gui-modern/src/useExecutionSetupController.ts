// @ts-nocheck
import { message } from "antd";
import { agentLoadPlan, agentLoadPlanDurationSec, splitWireGuardContextLines, summarizeWireGuardContextContent } from "./appShellDataHelpers";
import { defaultUnifiedLoadPlan } from "./loadModel";
import { isTerminalJobStatus } from "./runJob";

type RemoteStartResponse = { job_id: string; command?: string };
type RemoteStatusResponse = { status: string; output_dir?: string; error?: string };
type RemoteJobFileResponse = { path?: string; content?: string; truncated?: boolean };

export function useExecutionSetupController(context: Record<string, any>) {
  const { model, activeEnvironment, getEffectiveCsvInput, csvPathForAgentTarget, businessContextGenerating, setBusinessContextGenerating, activeScenario, ensureManagedLocalAgent, buildScenarioContent, proxyAgent, patchModel, setBusinessLog, wireGuardContextGenerating, wireGuardContextTarget, setWireGuardContextGenerating, sleep, createWireGuardRunFields, defaultPublicKey } = context;
  const DEFAULT_PUBLIC_KEY = defaultPublicKey;

  const createRunPayload = (scenarioContent: string, concurrency: number, overrides: Partial<{ durationSec: number; timeoutSec: number; csvPath: string; targetBaseUrl: string; loadPlan: unknown }> = {}) => {
    const effectiveCsv = getEffectiveCsvInput(overrides.csvPath);
    const loadPlan = agentLoadPlan(overrides.loadPlan ?? model.run.loadPlan, defaultUnifiedLoadPlan(model.run.concurrency, model.run.durationSec));
    const plannedDurationSec = agentLoadPlanDurationSec(loadPlan);
    const durationSec = overrides.durationSec ?? (plannedDurationSec || model.run.durationSec);
    return {
      host: activeEnvironment.controllerHost || model.run.host,
      port: activeEnvironment.controllerPort || model.run.port,
      public_key: model.run.publicKey?.trim() || DEFAULT_PUBLIC_KEY,
      ...createWireGuardRunFields(model),
      username: "",
      duration: `${durationSec}s`,
      concurrency,
      timeout: `${overrides.timeoutSec ?? model.run.timeoutSec}s`,
      mode: model.run.mode,
      scenario: "full",
      insecure: model.run.insecure || activeEnvironment.tlsInsecure,
      precheck: model.run.precheckEnabled,
      precheck_target: model.run.precheckTarget,
      precheck_concurrency: model.run.precheckConcurrency,
      access_policy_rps: model.run.accessPolicyRps,
      pull_interval_sec: model.run.remotePullSec,
      csv_content: effectiveCsv.content,
      csv_name: effectiveCsv.displayName,
      csv_path: csvPathForAgentTarget(effectiveCsv.path, overrides.targetBaseUrl),
      scenario_content: scenarioContent,
      scenario_name: "scenario.generated.json",
      user_context_output: "user_contexts.jsonl",
      load_plan: loadPlan
    };
  };

  const generateBusinessContextOnce = async () => {
    if (businessContextGenerating) return;
    const scenario = activeScenario || model.scenarios[0];
    if (!scenario) {
      message.error("请先创建控制层场景，才能生成业务上下文");
      return;
    }
    if (!getEffectiveCsvInput().content && !(model.run.csvPath.trim() || activeEnvironment.csvPath.trim())) {
      message.error("请先在测试环境中上传 CSV，或填写执行端可读取的 CSV 路径");
      return;
    }
    setBusinessContextGenerating(true);
    try {
      const local = await ensureManagedLocalAgent();
      const localBaseUrl = local.base_url || "http://127.0.0.1:18080";
      const scenarioContent = buildScenarioContent(model, [scenario.id], { [scenario.id]: true }, { includePhases: false });
      const payload = {
        ...createRunPayload(scenarioContent, 1, { targetBaseUrl: localBaseUrl }),
        duration: "1s",
        concurrency: 1,
        precheck: false,
        access_policy_rps: 0
      };
      const started = await proxyAgent(localBaseUrl, "/api/run/start", "POST", payload) as RemoteStartResponse;
      if (!started.job_id) throw new Error("执行端未返回控制层任务ID");
      let status: RemoteStatusResponse | null = null;
      for (let i = 0; i < 45; i += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, i === 0 ? 500 : 1000));
        status = await proxyAgent(localBaseUrl, `/api/run/${started.job_id}/status?log_tail=120`) as RemoteStatusResponse;
        if (isTerminalJobStatus(status.status)) break;
      }
      if (!status) throw new Error("未获取到控制层任务状态");
      if (status.status === "failed") {
        throw new Error(status.error || "控制层上下文生成失败，请查看执行日志");
      }
      const outputDir = status.output_dir || "";
      const sep = outputDir.includes("\\") ? "\\" : "/";
      const contextPath = outputDir ? `${outputDir.replace(/[\\/]+$/, "")}${sep}user_contexts.jsonl` : "user_contexts.jsonl";
      let contextContent = "";
      try {
        const file = await proxyAgent(localBaseUrl, `/api/run/${started.job_id}/file?name=user_contexts.jsonl`) as RemoteJobFileResponse;
        contextContent = String(file.content || "");
      } catch (readError) {
        setBusinessLog((prev) => [...prev, `[WARN] 自动读取上下文内容失败: ${(readError as Error).message}`].slice(-240));
      }
      patchModel({
        ...model,
        business: {
          ...model.business,
          contextContent,
          contextPath
        }
      });
      setBusinessLog((prev) => [
        ...prev,
        `已生成业务上下文: ${contextPath}`,
        `控制层上下文任务ID: ${started.job_id}`
      ].slice(-240));
      message.success("业务上下文已生成，可继续调试或启动业务层压测");
    } catch (error) {
      message.error(`生成业务上下文失败: ${(error as Error).message}`);
    } finally {
      setBusinessContextGenerating(false);
    }
  };

  const generateWireGuardContexts = async () => {
    if (wireGuardContextGenerating) return;
    const scenario = activeScenario || model.scenarios[0];
    if (!scenario) {
      message.error("请先创建控制层登录/策略场景，才能生成客户端上下文");
      return;
    }
    if ((model.run.wireGuardKeyStrategy || "per_user") !== "per_user") {
      message.error("客户端上下文生成需要使用“按用户/devId生成”公钥策略");
      return;
    }
    const effectiveCsv = getEffectiveCsvInput();
    if (!effectiveCsv.content.trim()) {
      message.error("请先上传完整 CSV。客户端上下文生成需要校验每个上下文对应一条 CSV 数据。");
      return;
    }
    const csvRows = Math.max(0, effectiveCsv.content.split(/\r?\n/).filter((line) => line.trim()).length - 1);
    const target = Math.max(1, Math.floor(Number(wireGuardContextTarget) || 1));
    if (csvRows < target) {
      message.error(`CSV 只有 ${csvRows} 条数据，不足以生成 ${target} 个客户端上下文。`);
      return;
    }
    setWireGuardContextGenerating(true);
    try {
      const local = await ensureManagedLocalAgent();
      const localBaseUrl = local.base_url || "http://127.0.0.1:18080";
      const scenarioContent = buildScenarioContent(model, [scenario.id], { [scenario.id]: true }, { includePhases: false });
      const { load_plan: _loadPlan, ...payload } = createRunPayload(scenarioContent, 1, { targetBaseUrl: localBaseUrl });
      const generationConcurrency = Math.min(20, target);
      const started = await proxyAgent(localBaseUrl, "/api/run/start", "POST", {
        ...payload,
        duration: "1s",
        iterations: target,
        concurrency: generationConcurrency,
        precheck: false,
        access_policy_rps: 0
      }) as RemoteStartResponse;
      if (!started.job_id) throw new Error("执行端未返回上下文生成任务ID");

      let status: RemoteStatusResponse | null = null;
      while (!status || !isTerminalJobStatus(status.status)) {
        await sleep(status ? 1000 : 500);
        status = await proxyAgent(localBaseUrl, `/api/run/${started.job_id}/status?log_tail=120`) as RemoteStatusResponse;
      }
      if (status.status !== "done") {
        throw new Error(status.error || "客户端上下文生成失败，请查看执行日志");
      }
      const file = await proxyAgent(localBaseUrl, `/api/run/${started.job_id}/file?name=user_contexts.jsonl`) as RemoteJobFileResponse;
      if (file.truncated) throw new Error("生成的上下文文件超过读取上限，无法安全同步到客户端专项");
      const contextContent = String(file.content || "").trim();
      const contextRows = splitWireGuardContextLines(contextContent).length;
      if (contextRows < target) {
        throw new Error(`仅生成 ${contextRows} 条有效上下文，目标为 ${target}。请检查登录/策略链路和任务日志。`);
      }
      patchModel({
        ...model,
        business: {
          ...model.business,
          contextContent: `${contextContent}\n`,
          contextPath: file.path || "user_contexts.jsonl"
        }
      });
      const stats = summarizeWireGuardContextContent(contextContent);
      setBusinessLog((prev) => [
        ...prev,
        `客户端专项已独立生成 ${contextRows} 条上下文: ${file.path || "user_contexts.jsonl"}`,
        `上下文生成任务ID: ${started.job_id}`,
        `生成并发: ${generationConcurrency}（不使用控制层压测模型）`,
        `上下文摘要: 私钥 ${stats.uniquePrivateKeys} 个，公钥 ${stats.uniquePublicKeys} 个`
      ].slice(-240));
      message.success(`已生成 ${contextRows} 条客户端上下文，可继续创建客户端池`);
    } catch (error) {
      message.error(`生成客户端上下文失败: ${(error as Error).message}`);
    } finally {
      setWireGuardContextGenerating(false);
    }
  };

  const createTunnelPayload = (serverOverride?: string) => ({
    server: (serverOverride || model.tunnel.server).trim(),
    port: model.tunnel.port,
    protocol: model.tunnel.protocol,
    duration_sec: model.tunnel.durationSec,
    parallel: model.tunnel.parallel,
    bandwidth: model.tunnel.protocol === "udp" ? (model.tunnel.bandwidth.trim() || "100M") : "",
    reverse: model.tunnel.reverse
  });

  return {
    createRunPayload,
    generateBusinessContextOnce,
    generateWireGuardContexts,
    createTunnelPayload
  };
}
