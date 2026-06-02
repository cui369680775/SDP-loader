import { DEFAULT_MODEL } from "./defaults_jmx";
import type { AppModel } from "./types";

const KEY = "quic-loader-modern-model-v1";

export function loadModel(): AppModel {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULT_MODEL;
    const parsed = JSON.parse(raw) as AppModel;
    const run = {
      ...DEFAULT_MODEL.run,
      ...(parsed.run || {}),
      remoteUrl: (parsed.run?.remoteUrl || DEFAULT_MODEL.run.remoteUrl).replace(":18080", ":18081"),
      selectedAgentIds: parsed.run?.selectedAgentIds || [],
      agentWeights: parsed.run?.agentWeights || {},
      agentTokens: parsed.run?.agentTokens || {}
    };
    return {
      ...DEFAULT_MODEL,
      ...parsed,
      environment: { ...DEFAULT_MODEL.environment, ...(parsed.environment || {}) },
      run,
      tunnel: { ...DEFAULT_MODEL.tunnel, ...(parsed.tunnel || {}) },
      business: { ...DEFAULT_MODEL.business, ...(parsed.business || {}) },
      composite: { ...DEFAULT_MODEL.composite, ...(parsed.composite || {}) },
      wireguardClientSim: { ...DEFAULT_MODEL.wireguardClientSim, ...(parsed.wireguardClientSim || {}) }
    };
  } catch {
    return DEFAULT_MODEL;
  }
}

export function saveModel(model: AppModel): void {
  localStorage.setItem(KEY, JSON.stringify(model));
}
