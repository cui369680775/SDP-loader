import type { HttpMethod, InterfaceTemplate, ScenarioModel, ScenarioStep } from "./types";

const JSON_HEADERS = { "Content-Type": "application/json" };

function sanitizeId(input: string): string {
  const v = input.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return v || `step_${Date.now()}`;
}

function pathToName(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts[parts.length - 1] || path;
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

function extractVars(script: string): string[] {
  const out = new Set<string>();
  const re = /vars\.put\(\s*"([^"]+)"/g;
  let m: RegExpExecArray | null = re.exec(script);
  while (m) {
    if (m[1]) out.add(m[1]);
    m = re.exec(script);
  }
  if (/\bpreTicket\b/.test(script)) out.add("preTicket");
  if (/\btoken\b/.test(script)) out.add("token");
  return [...out];
}

function extractEnabled(node: Element): boolean {
  const enabled = node.getAttribute("enabled");
  return enabled === null || enabled.toLowerCase() !== "false";
}

function extractScript(node: Element): string {
  const prop = node.querySelector('stringProp[name="script"]');
  return prop?.textContent ?? "";
}

export function parseJmxToTemplates(jmxXml: string): InterfaceTemplate[] {
  const doc = new DOMParser().parseFromString(jmxXml, "application/xml");
  if (doc.querySelector("parsererror")) {
    throw new Error("JMX 解析失败，请检查文件格式");
  }

  const samplers = [...doc.querySelectorAll("JSR223Sampler")].filter(extractEnabled);
  const result: InterfaceTemplate[] = [];
  const idCounter = new Map<string, number>();

  for (const sampler of samplers) {
    const script = extractScript(sampler);
    if (!script) continue;

    const path = extractPath(script);
    if (!path.startsWith("/controller/")) continue;

    const fallbackName = pathToName(path);
    const testName = sampler.getAttribute("testname")?.trim() || fallbackName;
    const method = extractMethod(script);
    const bodyTemplate = extractBody(script);
    const extractorKeys = extractVars(script);
    const extractors = extractorKeys.map((key) => ({ key, jsonPath: `$.data.${key}` }));

    const baseId = sanitizeId(fallbackName);
    const seq = (idCounter.get(baseId) ?? 0) + 1;
    idCounter.set(baseId, seq);
    const id = seq > 1 ? `${baseId}_${seq}` : baseId;

    result.push({
      id,
      name: testName,
      method,
      path,
      headers: JSON_HEADERS,
      bodyTemplate,
      extractors
    });
  }

  return result;
}

export function buildScenarioFromTemplates(templates: InterfaceTemplate[]): ScenarioModel {
  const providers = new Map<string, string>();
  const steps: ScenarioStep[] = [];

  templates.forEach((tpl, index) => {
    const alias = `${tpl.id}_${index + 1}`;
    const refs = new Set<string>();
    const re = /\$\{([a-zA-Z0-9_]+)\}/g;
    let m: RegExpExecArray | null = re.exec(tpl.bodyTemplate);
    while (m) {
      if (m[1]) refs.add(m[1]);
      m = re.exec(tpl.bodyTemplate);
    }

    const dependsOn: string[] = [];
    const variableBindings: Array<{ from: string; to: string }> = [];

    for (const key of refs) {
      const upstreamAlias = providers.get(key);
      if (!upstreamAlias) continue;
      if (!dependsOn.includes(upstreamAlias)) dependsOn.push(upstreamAlias);
      variableBindings.push({ from: `${upstreamAlias}.${key}`, to: key });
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
