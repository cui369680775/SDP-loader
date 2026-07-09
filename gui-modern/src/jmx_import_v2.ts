import type { HttpMethod, InterfaceTemplate, ScenarioModel, ScenarioStep } from "./types";

const JSON_HEADERS = { "Content-Type": "application/json" };

export type JmxImportPreview = {
  templates: InterfaceTemplate[];
  autoScenario: ScenarioModel;
};

function sanitizeId(input: string): string {
  const value = input.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return value || `step_${Date.now()}`;
}

function pathToName(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts[parts.length - 1] || path;
}

function extractEnabled(node: Element): boolean {
  const enabled = node.getAttribute("enabled");
  return enabled === null || enabled.toLowerCase() !== "false";
}

function extractScript(node: Element): string {
  return node.querySelector('stringProp[name="script"]')?.textContent ?? "";
}

function extractPath(script: string): string {
  const apiUrlMatch = script.match(/apiurl\s*=\s*["']https?:\/\/[^"']+(\/controller\/[A-Za-z0-9/_-]+)["']/);
  if (apiUrlMatch?.[1]) return apiUrlMatch[1];
  const generic = script.match(/https?:\/\/[^"'\s]+(\/controller\/[A-Za-z0-9/_-]+)/);
  return generic?.[1] ?? "";
}

function extractBody(script: string): string {
  const triple = script.match(/jsonBody\s*=\s*"""\s*([\s\S]*?)\s*"""\.trim\(\)/m);
  if (!triple?.[1]) return "{}";
  return triple[1].replace(/\\"/g, "\"").replace(/\\n/g, "\n").trim();
}

function extractMethod(script: string): HttpMethod {
  if (/\bGET\s*\(/.test(script)) return "GET";
  if (/\bPUT\s*\(/.test(script)) return "PUT";
  if (/\bDELETE\s*\(/.test(script)) return "DELETE";
  return "POST";
}

function extractExtractors(script: string): Array<{ key: string; jsonPath: string }> {
  const out = new Map<string, string>();
  const re = /vars\.put\(\s*"([^"]+)"\s*,\s*([^)]+)\)/g;
  let m: RegExpExecArray | null = re.exec(script);
  while (m) {
    const key = m[1]?.trim();
    const expr = m[2] || "";
    if (!key) {
      m = re.exec(script);
      continue;
    }
    const tail = expr.match(/json\.data\.([A-Za-z0-9_]+)/)?.[1] ?? key;
    out.set(key, `$.data.${tail}`);
    m = re.exec(script);
  }
  return [...out.entries()].map(([key, jsonPath]) => ({ key, jsonPath }));
}

function extractBodyRefs(body: string): string[] {
  const refs = new Set<string>();
  const re = /\$\{([A-Za-z0-9_]+)\}/g;
  let m: RegExpExecArray | null = re.exec(body);
  while (m) {
    if (m[1]) refs.add(m[1]);
    m = re.exec(body);
  }
  return [...refs];
}

export function parseJmxToTemplatesV2(jmxXml: string): InterfaceTemplate[] {
  const doc = new DOMParser().parseFromString(jmxXml, "application/xml");
  if (doc.querySelector("parsererror")) {
    throw new Error("JMX 解析失败，请检查文件格式");
  }

  const samplers = [...doc.querySelectorAll("JSR223Sampler")].filter(extractEnabled);
  const templates: InterfaceTemplate[] = [];
  const idCounter = new Map<string, number>();

  for (const sampler of samplers) {
    const script = extractScript(sampler);
    if (!script) continue;
    const path = extractPath(script);
    if (!path.startsWith("/controller/")) continue;

    const fallbackName = pathToName(path);
    const testName = sampler.getAttribute("testname")?.trim() || fallbackName;
    const baseId = sanitizeId(fallbackName);
    const seq = (idCounter.get(baseId) ?? 0) + 1;
    idCounter.set(baseId, seq);
    const id = seq > 1 ? `${baseId}_${seq}` : baseId;

    templates.push({
      id,
      name: testName,
      method: extractMethod(script),
      path,
      headers: JSON_HEADERS,
      bodyTemplate: extractBody(script),
      extractors: extractExtractors(script)
    });
  }

  return templates;
}

export function buildScenarioFromTemplatesV2(templates: InterfaceTemplate[]): ScenarioModel {
  const providers = new Map<string, string>();
  const steps: ScenarioStep[] = [];

  templates.forEach((tpl, index) => {
    const alias = `${tpl.id}_${index + 1}`;
    const refs = extractBodyRefs(tpl.bodyTemplate);
    const dependsOn: string[] = [];
    const variableBindings: Array<{ from: string; to: string }> = [];

    refs.forEach((key) => {
      const upstream = providers.get(key);
      if (!upstream) return;
      if (!dependsOn.includes(upstream)) dependsOn.push(upstream);
      variableBindings.push({ from: `${upstream}.${key}`, to: key });
    });

    if (tpl.path.includes("/authn/login")) {
      const upstream = providers.get("preTicket");
      if (upstream && !dependsOn.includes(upstream)) {
        dependsOn.push(upstream);
        variableBindings.push({ from: `${upstream}.preTicket`, to: "preTicket" });
      }
    }
    if (refs.includes("token")) {
      const upstream = providers.get("token");
      if (upstream && !dependsOn.includes(upstream)) {
        dependsOn.push(upstream);
        variableBindings.push({ from: `${upstream}.token`, to: "token" });
      }
    }

    steps.push({ templateId: tpl.id, alias, dependsOn, variableBindings });

    tpl.extractors.forEach((ex) => {
      providers.set(ex.key, alias);
    });
  });

  return {
    id: `scenario_${Date.now()}`,
    name: "JMX导入场景",
    steps
  };
}

export function parseJmxPreviewV2(jmxXml: string): JmxImportPreview {
  const templates = parseJmxToTemplatesV2(jmxXml);
  if (templates.length === 0) {
    throw new Error("未识别到可导入接口，请确认 JMX 中包含控制层请求脚本");
  }
  return {
    templates,
    autoScenario: buildScenarioFromTemplatesV2(templates)
  };
}
