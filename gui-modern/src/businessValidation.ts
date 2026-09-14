export interface BusinessValidationInterface {
  id: string;
  name?: string;
  url?: string;
}

export interface BusinessValidationScenario {
  id: string;
  name?: string;
  steps?: Array<{ interface_id: string; enabled?: boolean }>;
}

export function validateBusinessInterfaceUrl(target: BusinessValidationInterface): string | null {
  const url = String(target.url || "").trim();
  if (!/^https?:\/\/[^\s]+$/i.test(url)) return `业务接口「${target.name || target.id}」的 URL 无效，请填写完整的 HTTP/HTTPS 地址`;
  if (/^https?:\/\/10\.0\.0\.10\/?$/i.test(url)) return `业务接口「${target.name || target.id}」仍使用示例地址，请先替换为真实业务地址`;
  return null;
}

export function validateBusinessConfiguration(input: {
  interfaces: BusinessValidationInterface[];
  scenarios: BusinessValidationScenario[];
  selectedScenarioIds: string[];
}): string | null {
  if (!input.interfaces.length || !input.scenarios.length) return "请先配置业务接口和业务场景";
  const selected = input.scenarios.filter((scenario) => input.selectedScenarioIds.includes(scenario.id));
  if (!selected.length) return "请至少选择一个业务场景";
  const interfaces = new Map(input.interfaces.map((item) => [item.id, item]));
  for (const scenario of selected) {
    const steps = (scenario.steps || []).filter((step) => step.enabled !== false);
    if (!steps.length) return `业务场景「${scenario.name || scenario.id}」没有可执行接口`;
    for (const step of steps) {
      const target = interfaces.get(step.interface_id);
      if (!target) return `业务场景「${scenario.name || scenario.id}」引用了不存在的接口「${step.interface_id}」`;
      const urlError = validateBusinessInterfaceUrl(target);
      if (urlError) return urlError;
    }
  }
  return null;
}
