import { DEFAULT_MODEL } from "./defaults_jmx";
import type { AppModel } from "./types";

const TEMPLATE_VERSION = 3;

export type ProjectTemplateFile = {
  kind: "sdp-perfload-project";
  version: number;
  exportedAt: string;
  model: AppModel;
};

export function buildProjectTemplate(model: AppModel): ProjectTemplateFile {
  return {
    kind: "sdp-perfload-project",
    version: TEMPLATE_VERSION,
    exportedAt: new Date().toISOString(),
    model
  };
}

export function parseProjectTemplate(raw: unknown): AppModel {
  const candidate = raw as Partial<ProjectTemplateFile> & Partial<AppModel>;
  const model = candidate.kind === "sdp-perfload-project" ? candidate.model : candidate;
  if (!model || !Array.isArray(model.templates) || !Array.isArray(model.scenarios) || !model.run || !model.tunnel) {
    throw new Error("项目模板缺少 templates、scenarios、run 或 tunnel 配置");
  }
  if (!model.scenarios.length) {
    throw new Error("项目模板至少需要包含一个场景");
  }
  const appModel = model as AppModel;
  return {
    ...DEFAULT_MODEL,
    ...appModel,
    environment: { ...DEFAULT_MODEL.environment, ...(appModel.environment || {}) },
    run: { ...DEFAULT_MODEL.run, ...(appModel.run || {}) },
    tunnel: { ...DEFAULT_MODEL.tunnel, ...(appModel.tunnel || {}) },
    business: { ...DEFAULT_MODEL.business, ...(appModel.business || {}) },
    composite: { ...DEFAULT_MODEL.composite, ...(appModel.composite || {}) },
	monitoring: { ...DEFAULT_MODEL.monitoring, ...(appModel.monitoring || {}) },
	wireguardClientSim: {
		...DEFAULT_MODEL.wireguardClientSim,
		...(appModel.wireguardClientSim || {}),
		clientBusiness: appModel.wireguardClientSim?.clientBusiness || {
			...appModel.business,
			interfaces: [...(appModel.business?.interfaces || DEFAULT_MODEL.business.interfaces)],
			scenarios: [...(appModel.business?.scenarios || DEFAULT_MODEL.business.scenarios)],
			selectedScenarioIds: [...(appModel.business?.selectedScenarioIds || DEFAULT_MODEL.business.selectedScenarioIds || [])],
			scenarioOrder: [...(appModel.business?.scenarioOrder || DEFAULT_MODEL.business.scenarioOrder || [])]
		}
	}
  };
}
