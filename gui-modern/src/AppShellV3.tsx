import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Col,
  Divider,
  Form,
  Input,
  InputNumber,
  Layout,
  Menu,
  Modal,
  Row,
  Select,
  Space,
  Steps,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  message
} from "antd";
import type { MenuProps } from "antd";
import ReactECharts from "echarts-for-react";
import { loadModel, saveModel } from "./storage";
import type { AppModel, InterfaceTemplate, ResultRow, ScenarioModel, ScenarioStep } from "./types";

const { Title, Text } = Typography;
const { Sider, Content } = Layout;

type ViewKey = "goal" | "interfaces" | "scenario" | "run" | "result" | "report";

type TrendPoint = {
  key: string;
  time: string;
  tps: number;
  p95: number;
  p99: number;
  avgMs: number;
  successRate: number;
};

type SummaryStep = {
  count: number;
  success: number;
  fail: number;
  rps: number;
  success_rate: number;
  p50_ms: number;
  p95_ms: number;
  p99_ms: number;
};

type SummaryFile = {
  total_steps: number;
  successful_steps: number;
  failed_steps: number;
  success_rate: number;
  overall_rps: number;
  overall_p50_ms: number;
  overall_p95_ms: number;
  overall_p99_ms: number;
  steps: Record<string, SummaryStep>;
};

type TimelineAgg = {
  count: number;
  success: number;
  latencies: number[];
};

type TreeRow = ResultRow & {
  type: "total" | "scenario" | "interface";
  scenarioId?: string;
  interfaceId?: string;
  children?: TreeRow[];
};

const JMX_DEFAULT_TEMPLATES: InterfaceTemplate[] = [
  {
    id: "authInfo",
    name: "authInfo",
    method: "POST",
    path: "/auth/v1/info",
    headers: { "Content-Type": "application/json" },
    bodyTemplate: "{\"username\":\"${username}\"}",
    extractors: [{ key: "preTicket", jsonPath: "$.data.preTicket" }]
  },
  {
    id: "mfa",
    name: "mfa",
    method: "POST",
    path: "/auth/v1/mfa",
    headers: { "Content-Type": "application/json" },
    bodyTemplate: "{\"username\":\"${username}\",\"code\":\"${code}\"}",
    extractors: []
  },
  {
    id: "login",
    name: "login",
    method: "POST",
    path: "/auth/v1/login",
    headers: { "Content-Type": "application/json" },
    bodyTemplate: "{\"username\":\"${username}\",\"preTicket\":\"${preTicket}\"}",
    extractors: [{ key: "token", jsonPath: "$.data.token" }]
  },
  {
    id: "accessPolicy",
    name: "accessPolicy",
    method: "POST",
    path: "/auth/v1/access-policy",
    headers: { "Content-Type": "application/json", Authorization: "Bearer ${token}" },
    bodyTemplate: "{\"username\":\"${username}\"}",
    extractors: []
  }
];

function reorder<T>(arr: T[], from: number, to: number): T[] {
  const next = [...arr];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

function percentile(latencies: number[], p: number): number {
  if (!latencies.length) return 0;
  const copy = [...latencies].sort((a, b) => a - b);
  const idx = Math.min(copy.length - 1, Math.max(0, Math.ceil((p / 100) * copy.length) - 1));
  return copy[idx];
}

function buildCommand(model: AppModel): string {
  const run = model.run;
  const scenario = model.scenarios.find((x) => x.id === model.activeScenarioId);
  const scenarioFile = `scenario-${scenario?.id || "default"}.json`;
  return [
    "./quic-loader",
    `-host=${run.host}`,
    `-port=${run.port}`,
    `-csv=${run.csvPath}`,
    `-public-key=${run.publicKey}`,
    `-duration=${run.durationSec}s`,
    `-concurrency=${run.concurrency}`,
    `-timeout=${run.timeoutSec}s`,
    `-mode=${run.mode}`,
    "-scenario=full",
    `-insecure=${run.insecure}`,
    `-precheck=${run.precheckEnabled}`,
    `-precheck-target=${run.precheckTarget}`,
    `-precheck-concurrency=${run.precheckConcurrency}`,
    `-access-policy-rps=${run.accessPolicyRps}`,
    `-scenario-file=${scenarioFile}`
  ].join(" ");
}

function inferBindings(template: InterfaceTemplate, priorVars: string[]): Array<{ from: string; to: string }> {
  const vars = Array.from(template.bodyTemplate.matchAll(/\$\{([a-zA-Z0-9_.-]+)\}/g)).map((m) => m[1]);
  return vars
    .filter((v) => !v.includes("."))
    .map((v) => {
      const src = [...priorVars].reverse().find((p) => p.endsWith(`.${v}`));
      return src ? { from: src, to: v } : null;
    })
    .filter((v): v is { from: string; to: string } => v !== null);
}

function parseSummaryRows(summary: SummaryFile): ResultRow[] {
  const rows: ResultRow[] = [
    {
      key: "overall",
      label: "overall",
      samples: summary.total_steps || 0,
      success: summary.successful_steps || 0,
      fail: summary.failed_steps || 0,
      avgMs: summary.overall_p50_ms || 0,
      minMs: 0,
      maxMs: 0,
      stddev: 0,
      errorRate: Number((((1 - (summary.success_rate || 0)) * 100) || 0).toFixed(2)),
      tps: Number((summary.overall_rps || 0).toFixed(2)),
      p95: summary.overall_p95_ms || 0,
      p99: summary.overall_p99_ms || 0
    }
  ];
  for (const [name, s] of Object.entries(summary.steps || {})) {
    rows.push({
      key: name,
      label: name,
      samples: s.count || 0,
      success: s.success || 0,
      fail: s.fail || 0,
      avgMs: s.p50_ms || 0,
      minMs: 0,
      maxMs: 0,
      stddev: 0,
      errorRate: Number((((1 - (s.success_rate || 0)) * 100) || 0).toFixed(2)),
      tps: Number((s.rps || 0).toFixed(2)),
      p95: s.p95_ms || 0,
      p99: s.p99_ms || 0
    });
  }
  return rows;
}

function parseTimelineToTrendMap(csvText: string, bucketSec = 5): Record<string, TrendPoint[]> {
  const lines = csvText.split(/\r?\n/).filter((x) => x.trim().length > 0);
  if (lines.length <= 1) return {};
  const header = lines[0].split(",");
  const idxAt = header.indexOf("at");
  const idxStep = header.indexOf("step");
  const idxSuccess = header.indexOf("success");
  const idxLatency = header.indexOf("latency_ms");
  if (idxAt < 0 || idxStep < 0 || idxSuccess < 0 || idxLatency < 0) {
    throw new Error("timeline.csv 缂哄皯蹇呰鍒楋細at,step,success,latency_ms");
  }

  let startTs = 0;
  const map: Record<string, Record<number, TimelineAgg>> = {};
  const overall: Record<number, TimelineAgg> = {};

  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split(",");
    if (cols.length <= idxLatency) continue;
    const at = new Date(cols[idxAt]).getTime();
    const step = cols[idxStep] || "unknown";
    const success = (cols[idxSuccess] || "").toLowerCase() === "true";
    const latency = Number(cols[idxLatency] || 0);
    if (!Number.isFinite(at) || !Number.isFinite(latency)) continue;
    if (!startTs) startTs = at;
    const bucket = Math.floor((at - startTs) / (bucketSec * 1000));

    if (!map[step]) map[step] = {};
    if (!map[step][bucket]) map[step][bucket] = { count: 0, success: 0, latencies: [] };
    if (!overall[bucket]) overall[bucket] = { count: 0, success: 0, latencies: [] };

    map[step][bucket].count += 1;
    map[step][bucket].success += success ? 1 : 0;
    map[step][bucket].latencies.push(latency);

    overall[bucket].count += 1;
    overall[bucket].success += success ? 1 : 0;
    overall[bucket].latencies.push(latency);
  }

  const trendMap: Record<string, TrendPoint[]> = {};
  const pushSeries = (name: string, aggByBucket: Record<number, TimelineAgg>) => {
    const buckets = Object.keys(aggByBucket).map((x) => Number(x)).sort((a, b) => a - b);
    trendMap[name] = buckets.map((b) => {
      const agg = aggByBucket[b];
      const count = agg.count || 0;
      const sec = bucketSec > 0 ? bucketSec : 1;
      const avg = count ? agg.latencies.reduce((a, c) => a + c, 0) / count : 0;
      const p95 = percentile(agg.latencies, 95);
      const p99 = percentile(agg.latencies, 99);
      const successRate = count ? (agg.success / count) * 100 : 0;
      return {
        key: `${name}-${b}`,
        time: `T+${(b + 1) * bucketSec}s`,
        tps: Number((count / sec).toFixed(2)),
        p95: Number(p95.toFixed(0)),
        p99: Number(p99.toFixed(0)),
        avgMs: Number(avg.toFixed(1)),
        successRate: Number(successRate.toFixed(2))
      };
    });
  };

  pushSeries("overall", overall);
  for (const [step, agg] of Object.entries(map)) pushSeries(step, agg);
  return trendMap;
}

function aggregateRows(items: ResultRow[]): ResultRow {
  const samples = items.reduce((a, c) => a + c.samples, 0);
  const success = items.reduce((a, c) => a + c.success, 0);
  const fail = items.reduce((a, c) => a + c.fail, 0);
  const tps = items.reduce((a, c) => a + c.tps, 0);
  const avgMs = samples ? items.reduce((a, c) => a + c.avgMs * c.samples, 0) / samples : 0;
  return {
    key: "",
    label: "",
    samples,
    success,
    fail,
    avgMs: Number(avgMs.toFixed(2)),
    minMs: 0,
    maxMs: 0,
    stddev: 0,
    errorRate: Number((samples ? (fail / samples) * 100 : 0).toFixed(2)),
    tps: Number(tps.toFixed(2)),
    p95: items.reduce((a, c) => Math.max(a, c.p95), 0),
    p99: items.reduce((a, c) => Math.max(a, c.p99), 0)
  };
}

function aggregateScenarioTrend(interfaceKeys: string[], trendMap: Record<string, TrendPoint[]>): TrendPoint[] {
  const series = interfaceKeys.map((k) => trendMap[k] || []).filter((x) => x.length > 0);
  if (!series.length) return [];
  const maxLen = Math.max(...series.map((x) => x.length));
  const out: TrendPoint[] = [];
  for (let i = 0; i < maxLen; i += 1) {
    const points = series.map((s) => s[i]).filter(Boolean);
    if (!points.length) continue;
    out.push({
      key: `scenario-${i}`,
      time: points[0].time,
      tps: Number(points.reduce((a, c) => a + c.tps, 0).toFixed(2)),
      p95: Math.max(...points.map((p) => p.p95)),
      p99: Math.max(...points.map((p) => p.p99)),
      avgMs: Number((points.reduce((a, c) => a + c.avgMs, 0) / points.length).toFixed(2)),
      successRate: Number((points.reduce((a, c) => a + c.successRate, 0) / points.length).toFixed(2))
    });
  }
  return out;
}

export default function AppShellV3() {
  const [model, setModel] = useState<AppModel>(() => loadModel());
  const [rows, setRows] = useState<ResultRow[]>([]);
  const [trendMap, setTrendMap] = useState<Record<string, TrendPoint[]>>({});
  const [selectedResultKey, setSelectedResultKey] = useState<string>("total");
  const [running, setRunning] = useState(false);
  const [view, setView] = useState<ViewKey>("run");
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<InterfaceTemplate | null>(null);
  const [dragTemplateId, setDragTemplateId] = useState<string>("");
  const [dragStepAlias, setDragStepAlias] = useState<string>("");
  const [newScenarioName, setNewScenarioName] = useState("");
  const [newStepTemplateId, setNewStepTemplateId] = useState("");
  const [runScenarioOrder, setRunScenarioOrder] = useState<string[]>(() => model.scenarios.map((s) => s.id));
  const [runScenarioEnabled, setRunScenarioEnabled] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(model.scenarios.map((s) => [s.id, true]))
  );
  const [importSummaryName, setImportSummaryName] = useState("");
  const [importTimelineName, setImportTimelineName] = useState("");
  const summaryInputRef = useRef<HTMLInputElement>(null);
  const timelineInputRef = useRef<HTMLInputElement>(null);
  const resultDirInputRef = useRef<HTMLInputElement>(null);

  const cmdLine = useMemo(() => {
    const selected = runScenarioOrder.filter((id) => runScenarioEnabled[id]);
    return `${buildCommand(model)} # run-scenarios=${selected.join(",") || "none"}`;
  }, [model, runScenarioOrder, runScenarioEnabled]);
  const activeScenario = model.scenarios.find((s) => s.id === model.activeScenarioId);

  useEffect(() => {
    const ids = model.scenarios.map((s) => s.id);
    setRunScenarioOrder((prev) => {
      const kept = prev.filter((id) => ids.includes(id));
      const add = ids.filter((id) => !kept.includes(id));
      return [...kept, ...add];
    });
    setRunScenarioEnabled((prev) => {
      const next: Record<string, boolean> = {};
      for (const id of ids) next[id] = prev[id] ?? true;
      return next;
    });
  }, [model.scenarios]);

  const interfaceRows = rows.filter((r) => r.key !== "overall");
  const totalRowFromData = rows.find((r) => r.key === "overall");
  const treeData: TreeRow[] = useMemo(() => {
    const byLabel = new Map(interfaceRows.map((r) => [r.label, r]));
    const scenarioChildren: TreeRow[] = model.scenarios.map((sc) => {
      const children = sc.steps
        .map((step) => byLabel.get(step.alias) || byLabel.get(step.templateId))
        .filter(Boolean)
        .map((r) => ({
          ...r!,
          key: `if:${sc.id}:${r!.label}`,
          type: "interface" as const,
          interfaceId: r!.label
        }));
      const agg = aggregateRows(children.length ? children : []);
      return {
        ...agg,
        key: `sc:${sc.id}`,
        label: sc.name,
        type: "scenario" as const,
        scenarioId: sc.id,
        children
      };
    });
    const total = totalRowFromData || aggregateRows(scenarioChildren);
    return [{ ...total, key: "total", label: "鎬讳綋", type: "total" as const, children: scenarioChildren }];
  }, [interfaceRows, model.scenarios, totalRowFromData]);

  const currentTrend = useMemo(() => {
    if (selectedResultKey === "total") return trendMap.overall || [];
    if (selectedResultKey.startsWith("sc:")) {
      const sid = selectedResultKey.replace("sc:", "");
      const sc = model.scenarios.find((x) => x.id === sid);
      if (!sc) return [];
      return aggregateScenarioTrend(sc.steps.map((s) => s.alias), trendMap);
    }
    if (selectedResultKey.startsWith("if:")) {
      const parts = selectedResultKey.split(":");
      return trendMap[parts[2]] || [];
    }
    return trendMap[selectedResultKey] || [];
  }, [selectedResultKey, trendMap, model.scenarios]);

  const stepIndex: Record<ViewKey, number> = {
    goal: 0,
    interfaces: 1,
    scenario: 2,
    run: 3,
    result: 4,
    report: 5
  };

  const menuItems: MenuProps["items"] = [
    { key: "goal", label: "鐩爣" },
    { key: "design", label: "閰嶇疆璁捐", children: [{ key: "interfaces", label: "鎺ュ彛搴? }, { key: "scenario", label: "鍦烘櫙涓庡弬鏁? }] },
    { key: "execute", label: "鎵ц涓庣粨鏋?, children: [{ key: "run", label: "寮€濮嬫墽琛? }, { key: "result", label: "缁撴灉灞曠ず" }, { key: "report", label: "瀵煎嚭鎶ュ憡" }] }
  ];

  function patch(next: AppModel) {
    setModel(next);
    saveModel(next);
  }

  function importJmxDefaultTemplates() {
    const merged = [...model.templates];
    for (const tpl of JMX_DEFAULT_TEMPLATES) {
      const idx = merged.findIndex((x) => x.id === tpl.id || x.name === tpl.name);
      if (idx >= 0) merged[idx] = tpl;
      else merged.push(tpl);
    }
    patch({ ...model, templates: merged });
    message.success("宸插鍏?JMX 榛樿鎺ュ彛妯℃澘");
  }

  function addTemplate() {
    setEditingTemplate({
      id: `api_${Date.now()}`,
      name: "new_api",
      method: "POST",
      path: "/",
      headers: { "Content-Type": "application/json" },
      bodyTemplate: "{}",
      extractors: []
    });
    setTemplateModalOpen(true);
  }

  function createScenario() {
    const name = newScenarioName.trim();
    if (!name) return;
    const id = `scenario_${Date.now()}`;
    const scenario: ScenarioModel = { id, name, steps: [] };
    patch({ ...model, scenarios: [...model.scenarios, scenario], activeScenarioId: id });
    setNewScenarioName("");
    message.success("鍦烘櫙宸插垱寤?);
  }

  function deleteActiveScenario() {
    if (!activeScenario) return;
    if (model.scenarios.length <= 1) {
      message.warning("鑷冲皯淇濈暀涓€涓満鏅?);
      return;
    }
    const rest = model.scenarios.filter((x) => x.id !== activeScenario.id);
    patch({ ...model, scenarios: rest, activeScenarioId: rest[0].id });
    message.success("鍦烘櫙宸插垹闄?);
  }

  function addTemplateToScenario() {
    if (!activeScenario || !newStepTemplateId) return;
    const tpl = model.templates.find((x) => x.id === newStepTemplateId);
    if (!tpl) return;
    const aliasBase = tpl.name;
    let alias = aliasBase;
    let n = 2;
    while (activeScenario.steps.some((s) => s.alias === alias)) {
      alias = `${aliasBase}_${n}`;
      n += 1;
    }
    const priorVars = activeScenario.steps.flatMap((s) => {
      const t = model.templates.find((x) => x.id === s.templateId);
      return (t?.extractors || []).map((e) => `${s.alias}.${e.key}`);
    });
    const step: ScenarioStep = {
      templateId: tpl.id,
      alias,
      dependsOn: activeScenario.steps.length ? [activeScenario.steps[activeScenario.steps.length - 1].alias] : [],
      variableBindings: inferBindings(tpl, priorVars)
    };
    const updated = { ...activeScenario, steps: [...activeScenario.steps, step] };
    patch({ ...model, scenarios: model.scenarios.map((s) => (s.id === updated.id ? updated : s)) });
    message.success("鎺ュ彛宸叉坊鍔犲埌鍦烘櫙");
  }

  function saveTemplate(template: InterfaceTemplate) {
    const idx = model.templates.findIndex((x) => x.id === template.id);
    const existsByName = model.templates.some((x) => x.name === template.name && x.id !== template.id);
    if (existsByName) {
      Modal.confirm({ title: "妯℃澘閲嶅悕", content: "妫€娴嬪埌鍚屽悕妯℃澘銆傚彲瑕嗙洊鍘熸ā鏉匡紝涔熷彲鍙栨秷鍚庢敼鍚嶅彟瀛樸€?, okText: "瑕嗙洊", cancelText: "鍙栨秷" });
      return;
    }
    const templates = [...model.templates];
    if (idx >= 0) templates[idx] = template;
    else templates.push(template);
    patch({ ...model, templates });
    setTemplateModalOpen(false);
  }

  function applyAutoInference() {
    if (!activeScenario) return;
    const scenario = { ...activeScenario };
    const priorVars: string[] = [];
    scenario.steps = scenario.steps.map((step) => {
      const tpl = model.templates.find((t) => t.id === step.templateId);
      if (!tpl) return step;
      const inferred = inferBindings(tpl, priorVars);
      tpl.extractors.forEach((e) => priorVars.push(`${step.alias}.${e.key}`));
      return { ...step, variableBindings: inferred.length ? inferred : step.variableBindings };
    });
    patch({ ...model, scenarios: model.scenarios.map((s) => (s.id === scenario.id ? scenario : s)) });
    message.success("鑷姩鎺ㄦ柇瀹屾垚锛屽彲缁х画鎵嬪伐淇敼銆?);
  }

  function startRun() {
    setRunning(true);
    message.info("宸茶繘鍏ユ墽琛屾€侊紙褰撳墠 MVP 鍏堟彁渚涘懡浠ら瑙堜笌缁撴灉瀵煎叆锛夈€?);
  }

  function stopRun() {
    setRunning(false);
    message.warning("宸茶Е鍙戝仠姝細鏈湴涓庤繙绋嬩换鍔″潎鍋滄銆?);
  }

  function moveTemplateByDrag(fromId: string, toId: string) {
    const fromIndex = model.templates.findIndex((x) => x.id === fromId);
    const toIndex = model.templates.findIndex((x) => x.id === toId);
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return;
    patch({ ...model, templates: reorder(model.templates, fromIndex, toIndex) });
  }

  function moveScenarioStepByDrag(fromAlias: string, toAlias: string) {
    if (!activeScenario) return;
    const fromIndex = activeScenario.steps.findIndex((x) => x.alias === fromAlias);
    const toIndex = activeScenario.steps.findIndex((x) => x.alias === toAlias);
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return;
    const updated = { ...activeScenario, steps: reorder(activeScenario.steps, fromIndex, toIndex) };
    patch({ ...model, scenarios: model.scenarios.map((s) => (s.id === updated.id ? updated : s)) });
  }

  function moveRunScenario(id: string, dir: -1 | 1) {
    const idx = runScenarioOrder.findIndex((x) => x === id);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= runScenarioOrder.length) return;
    setRunScenarioOrder(reorder(runScenarioOrder, idx, target));
  }

  function onSummaryFileChange(file?: File) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = String(reader.result || "");
        const json = JSON.parse(text) as SummaryFile;
        const parsed = parseSummaryRows(json);
        setRows(parsed);
        setSelectedResultKey("total");
        setImportSummaryName(file.name);
        message.success("summary.json 瀵煎叆鎴愬姛");
      } catch (err) {
        message.error(`summary.json 瑙ｆ瀽澶辫触: ${(err as Error).message}`);
      }
    };
    reader.readAsText(file, "utf-8");
  }

  function onTimelineFileChange(file?: File) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = String(reader.result || "");
        const parsed = parseTimelineToTrendMap(text, model.run.remotePullSec || 5);
        setTrendMap(parsed);
        if (!selectedResultKey) setSelectedResultKey("total");
        setImportTimelineName(file.name);
        message.success("timeline.csv 瀵煎叆鎴愬姛");
      } catch (err) {
        message.error(`timeline.csv 瑙ｆ瀽澶辫触: ${(err as Error).message}`);
      }
    };
    reader.readAsText(file, "utf-8");
  }

  async function readFileText(file: File): Promise<string> {
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("read file failed"));
      reader.readAsText(file, "utf-8");
    });
  }

  async function onResultDirChange(fileList?: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    try {
      const files = Array.from(fileList);
      const summaryFile = files.find((f) => f.name.toLowerCase() === "summary.json");
      const timelineFile = files.find((f) => f.name.toLowerCase() === "timeline.csv");
      if (!summaryFile || !timelineFile) {
        message.error("鐩綍涓湭鎵惧埌 summary.json 鎴?timeline.csv");
        return;
      }

      const summaryText = await readFileText(summaryFile);
      const timelineText = await readFileText(timelineFile);

      const summary = JSON.parse(summaryText) as SummaryFile;
      const parsedRows = parseSummaryRows(summary);
      const parsedTrend = parseTimelineToTrendMap(timelineText, model.run.remotePullSec || 5);

      setRows(parsedRows);
      setTrendMap(parsedTrend);

      const defaultKey = parsedRows[0]?.key || "";
      const existingKey = selectedResultKey && parsedRows.some((r) => r.key === selectedResultKey)
        ? selectedResultKey
        : defaultKey;
      setSelectedResultKey(existingKey);

      setImportSummaryName((summaryFile as any).webkitRelativePath || summaryFile.name);
      setImportTimelineName((timelineFile as any).webkitRelativePath || timelineFile.name);
      message.success("缁撴灉鐩綍瀵煎叆鎴愬姛");
    } catch (err) {
      message.error(`鐩綍瀵煎叆澶辫触: ${(err as Error).message}`);
    } finally {
      if (resultDirInputRef.current) resultDirInputRef.current.value = "";
    }
  }

  function renderContent() {
    if (view === "goal") {
      return <Card bordered={false}><Input.TextArea rows={5} value={model.goal} onChange={(e) => patch({ ...model, goal: e.target.value })} /></Card>;
    }

    if (view === "interfaces") {
      return (
        <Card bordered={false}>
          <Space style={{ marginBottom: 12 }}>
            <Button type="primary" onClick={addTemplate}>鏂板鎺ュ彛妯℃澘</Button>
            <Button onClick={importJmxDefaultTemplates}>瀵煎叆 JMX 榛樿妯℃澘</Button>
            <Text type="secondary">鎷栨嫿鈥溾槹鈥濆彲璋冩暣椤哄簭</Text>
          </Space>
          <Table
            rowKey="id"
            pagination={false}
            dataSource={model.templates}
            onRow={(record: InterfaceTemplate) => ({
              draggable: true,
              className: "drag-row",
              onDragStart: () => setDragTemplateId(record.id),
              onDragOver: (ev) => ev.preventDefault(),
              onDrop: () => { moveTemplateByDrag(dragTemplateId, record.id); setDragTemplateId(""); }
            })}
            columns={[
              { title: "", width: 46, render: () => <span className="drag-handle">鈽?/span> },
              { title: "鍚嶇О", dataIndex: "name" },
              { title: "鏂规硶", dataIndex: "method", width: 100 },
              { title: "璺緞", dataIndex: "path" },
              { title: "鎻愬彇鍙橀噺", render: (_, r: InterfaceTemplate) => r.extractors.map((x) => <Tag key={x.key}>{x.key}</Tag>) },
              {
                title: "鎿嶄綔",
                width: 160,
                render: (_, r: InterfaceTemplate) => (
                  <Space>
                    <Button size="small" onClick={() => { setEditingTemplate(r); setTemplateModalOpen(true); }}>缂栬緫</Button>
                    <Button size="small" danger onClick={() => patch({ ...model, templates: model.templates.filter((x) => x.id !== r.id) })}>鍒犻櫎</Button>
                  </Space>
                )
              }
            ]}
          />
        </Card>
      );
    }

    if (view === "scenario") {
      return (
        <Card bordered={false}>
          <Space style={{ marginBottom: 12 }}>
            <Select
              style={{ width: 220 }}
              value={model.activeScenarioId}
              options={model.scenarios.map((s) => ({ label: s.name, value: s.id }))}
              onChange={(v) => patch({ ...model, activeScenarioId: v })}
            />
            <Input
              placeholder="鏂板満鏅悕绉?
              style={{ width: 220 }}
              value={newScenarioName}
              onChange={(e) => setNewScenarioName(e.target.value)}
            />
            <Button onClick={createScenario}>鍒涘缓鍦烘櫙</Button>
            <Button danger onClick={deleteActiveScenario}>鍒犻櫎鍦烘櫙</Button>
          </Space>
          <Space style={{ marginBottom: 12 }}>
            <Select
              style={{ width: 320 }}
              placeholder="浠庢帴鍙ｅ簱閫夋嫨鎺ュ彛"
              value={newStepTemplateId || undefined}
              options={model.templates.map((t) => ({ label: `${t.name} ${t.method} ${t.path}`, value: t.id }))}
              onChange={setNewStepTemplateId}
            />
            <Button type="primary" onClick={addTemplateToScenario}>娣诲姞鍒板綋鍓嶅満鏅?/Button>
            <Button onClick={applyAutoInference}>鑷姩鎺ㄦ柇渚濊禆</Button>
            <Tooltip title="鍐茬獊鏃堕粯璁ゆ渶杩戜笂娓镐紭鍏堬紝骞舵樉绀洪粍鑹插憡璀﹀彲涓€閿慨姝ｃ€?><Button>鍐茬獊绛栫暐璇存槑</Button></Tooltip>
            <Text type="secondary">姝ラ鏀寔鎷栨嫿鎺掑簭</Text>
          </Space>
          <Divider />
          <Table
            rowKey="alias"
            pagination={false}
            dataSource={activeScenario?.steps || []}
            onRow={(record: ScenarioStep) => ({
              draggable: true,
              className: "drag-row",
              onDragStart: () => setDragStepAlias(record.alias),
              onDragOver: (ev) => ev.preventDefault(),
              onDrop: () => { moveScenarioStepByDrag(dragStepAlias, record.alias); setDragStepAlias(""); }
            })}
            columns={[
              { title: "", width: 46, render: () => <span className="drag-handle">鈽?/span> },
              { title: "鎺ュ彛鍒悕", dataIndex: "alias" },
              { title: "妯℃澘 ID", dataIndex: "templateId" },
              { title: "渚濊禆", render: (_, r: ScenarioStep) => (r.dependsOn.length ? r.dependsOn.join(", ") : "-") },
              { title: "鍙橀噺缁戝畾", render: (_, r: ScenarioStep) => (r.variableBindings.length ? r.variableBindings.map((b) => `${b.to} <= ${b.from}`).join(", ") : "-") }
            ]}
          />
        </Card>
      );
    }

    if (view === "run") {
      return (
        <Card bordered={false}>
          <Form layout="vertical">
            <Row gutter={12}>
              <Col span={6}><Form.Item label="鏈嶅姟 IP"><Input value={model.run.host} onChange={(e) => patch({ ...model, run: { ...model.run, host: e.target.value } })} /></Form.Item></Col>
              <Col span={4}><Form.Item label="绔彛"><InputNumber style={{ width: "100%" }} value={model.run.port} onChange={(v) => patch({ ...model, run: { ...model.run, port: Number(v) || 0 } })} /></Form.Item></Col>
              <Col span={6}><Form.Item label="骞跺彂"><InputNumber style={{ width: "100%" }} value={model.run.concurrency} onChange={(v) => patch({ ...model, run: { ...model.run, concurrency: Number(v) || 1 } })} /></Form.Item></Col>
              <Col span={8}><Form.Item label="CSV 鏂囦欢"><Input value={model.run.csvPath} onChange={(e) => patch({ ...model, run: { ...model.run, csvPath: e.target.value } })} /></Form.Item></Col>
            </Row>
            <Row gutter={12}>
              <Col span={6}><Form.Item label="鏃堕暱(绉?"><InputNumber style={{ width: "100%" }} value={model.run.durationSec} onChange={(v) => patch({ ...model, run: { ...model.run, durationSec: Number(v) || 1 } })} /></Form.Item></Col>
              <Col span={6}><Form.Item label="瓒呮椂(绉?"><InputNumber style={{ width: "100%" }} value={model.run.timeoutSec} onChange={(v) => patch({ ...model, run: { ...model.run, timeoutSec: Number(v) || 1 } })} /></Form.Item></Col>
              <Col span={6}><Form.Item label="妯″紡"><Select value={model.run.mode} options={[{ label: "杩炴帴澶嶇敤", value: "reuse_connection" }, { label: "鏂板缓杩炴帴", value: "new_connection" }]} onChange={(v) => patch({ ...model, run: { ...model.run, mode: v } })} /></Form.Item></Col>
              <Col span={6}><Form.Item label="AccessPolicy RPS"><InputNumber style={{ width: "100%" }} value={model.run.accessPolicyRps} onChange={(v) => patch({ ...model, run: { ...model.run, accessPolicyRps: Number(v) || 0 } })} /></Form.Item></Col>
            </Row>
            <Row gutter={12}>
              <Col span={6}><Form.Item label="鍚敤杩滅▼"><Switch checked={model.run.remoteEnabled} onChange={(v) => patch({ ...model, run: { ...model.run, remoteEnabled: v } })} /></Form.Item></Col>
              <Col span={10}><Form.Item label="杩滅▼鍦板潃"><Input value={model.run.remoteUrl} onChange={(e) => patch({ ...model, run: { ...model.run, remoteUrl: e.target.value } })} disabled={!model.run.remoteEnabled} /></Form.Item></Col>
              <Col span={4}><Form.Item label="鎷夊彇棰戠巼(绉?"><InputNumber style={{ width: "100%" }} value={model.run.remotePullSec} onChange={(v) => patch({ ...model, run: { ...model.run, remotePullSec: Number(v) || 5 } })} disabled={!model.run.remoteEnabled} /></Form.Item></Col>
              <Col span={4}><Form.Item label="璺宠繃 TLS 鏍￠獙"><Switch checked={model.run.insecure} onChange={(v) => patch({ ...model, run: { ...model.run, insecure: v } })} /></Form.Item></Col>
            </Row>
            <Divider />
            <Title level={5}>鎵ц鍦烘櫙璁″垝锛堝嬀閫?+ 鎺掑簭锛?/Title>
            <Table
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={runScenarioOrder.map((id) => model.scenarios.find((s) => s.id === id)).filter(Boolean)}
              columns={[
                {
                  title: "鍚敤",
                  width: 80,
                  render: (_, s: ScenarioModel) => (
                    <Checkbox
                      checked={!!runScenarioEnabled[s.id]}
                      onChange={(e) => setRunScenarioEnabled({ ...runScenarioEnabled, [s.id]: e.target.checked })}
                    />
                  )
                },
                { title: "鍦烘櫙", dataIndex: "name" },
                {
                  title: "椤哄簭",
                  width: 140,
                  render: (_, s: ScenarioModel) => (
                    <Space>
                      <Button size="small" onClick={() => moveRunScenario(s.id, -1)}>涓婄Щ</Button>
                      <Button size="small" onClick={() => moveRunScenario(s.id, 1)}>涓嬬Щ</Button>
                    </Space>
                  )
                }
              ]}
            />
            <Alert type="info" showIcon message="榛樿浠呮寮忓帇娴嬨€侾recheck 鎵嬪姩瑙﹀彂銆傚仠姝㈠帇娴嬩細鍚屾椂鍋滄鏈湴涓庤繙绋嬩换鍔°€? />
            <Divider />
            <Space>
              <Button type="primary" onClick={startRun} loading={running}>寮€濮嬪帇娴?/Button>
              <Button danger onClick={stopRun} disabled={!running}>鍋滄鍘嬫祴</Button>
              <Button onClick={() => navigator.clipboard.writeText(cmdLine)}>澶嶅埗鎵ц鍛戒护</Button>
            </Space>
            <Divider />
            <Text strong>鎵ц鍛戒护锛圠inux 鍘嬫祴鏈猴級</Text>
            <Input.TextArea rows={3} value={cmdLine} readOnly />
          </Form>
        </Card>
      );
    }

    if (view === "result") {
      return (
        <Card bordered={false}>
          <Space style={{ marginBottom: 12 }}>
            <Button type="primary" onClick={() => resultDirInputRef.current?.click()}>涓€閿鍏ョ粨鏋滅洰褰?/Button>
            <Button onClick={() => summaryInputRef.current?.click()}>瀵煎叆 summary.json</Button>
            <Button onClick={() => timelineInputRef.current?.click()}>瀵煎叆 timeline.csv</Button>
            <Text type="secondary">{importSummaryName ? `summary: ${importSummaryName}` : "summary: 鏈鍏?}</Text>
            <Text type="secondary">{importTimelineName ? `timeline: ${importTimelineName}` : "timeline: 鏈鍏?}</Text>
          </Space>
          <input
            ref={resultDirInputRef}
            type="file"
            multiple
            style={{ display: "none" }}
            onChange={(e) => onResultDirChange(e.target.files)}
            {...({ webkitdirectory: "", directory: "" } as any)}
          />
          <input
            ref={summaryInputRef}
            type="file"
            accept=".json,application/json"
            style={{ display: "none" }}
            onChange={(e) => onSummaryFileChange(e.target.files?.[0])}
          />
          <input
            ref={timelineInputRef}
            type="file"
            accept=".csv,text/csv"
            style={{ display: "none" }}
            onChange={(e) => onTimelineFileChange(e.target.files?.[0])}
          />
          <Row gutter={12}>
            <Col span={10}>
              <Title level={5}>鍒嗗眰缁熻锛堟€讳綋 → 鍦烘櫙 → 鎺ュ彛锛?/Title>
              <Table
                rowKey="key"
                size="small"
                pagination={false}
                dataSource={treeData}
                defaultExpandAllRows
                onRow={(record: TreeRow) => ({ onClick: () => setSelectedResultKey(String(record.key)) })}
                rowClassName={(record: TreeRow) => (selectedResultKey === record.key ? "selected-row" : "")}
                columns={[
                  { title: "Label", dataIndex: "label" },
                  { title: "鏍锋湰", dataIndex: "samples", width: 80 },
                  { title: "鎴愬姛", dataIndex: "success", width: 80 },
                  { title: "澶辫触", dataIndex: "fail", width: 80 },
                  { title: "TPS", dataIndex: "tps", width: 90 },
                  { title: "P95", dataIndex: "p95", width: 80 },
                  { title: "P99", dataIndex: "p99", width: 80 }
                ]}
              />
            </Col>
            <Col span={14}>
              <Title level={5}>瓒嬪娍鑱斿姩</Title>
              <Table
                rowKey="key"
                size="small"
                pagination={false}
                dataSource={currentTrend}
                columns={[
                  { title: "鏃堕棿鐐?, dataIndex: "time", width: 90 },
                  { title: "TPS", dataIndex: "tps", width: 80 },
                  { title: "骞冲潎(ms)", dataIndex: "avgMs", width: 100 },
                  { title: "P95(ms)", dataIndex: "p95", width: 90 },
                  { title: "P99(ms)", dataIndex: "p99", width: 90 },
                  { title: "鎴愬姛鐜?%)", dataIndex: "successRate", width: 110 }
                ]}
              />
              <Divider />
              <ReactECharts
                style={{ height: 260 }}
                option={{
                  tooltip: { trigger: "axis" },
                  legend: { data: ["TPS", "P95(ms)", "骞冲潎(ms)"] },
                  xAxis: { type: "category", data: currentTrend.map((x) => x.time) },
                  yAxis: [{ type: "value", name: "TPS" }, { type: "value", name: "ms" }],
                  series: [
                    { type: "line", name: "TPS", data: currentTrend.map((x) => x.tps), smooth: true },
                    { type: "line", name: "P95(ms)", yAxisIndex: 1, data: currentTrend.map((x) => x.p95), smooth: true },
                    { type: "line", name: "骞冲潎(ms)", yAxisIndex: 1, data: currentTrend.map((x) => x.avgMs), smooth: true }
                  ]
                }}
              />
            </Col>
          </Row>
        </Card>
      );
    }

    return (
      <Card bordered={false}>
        <Space direction="vertical">
          <Text>鎶ュ憡鍒嗗眰锛氭€讳綋 → 鍦烘櫙 → 鎺ュ彛</Text>
          <Text>瀵煎嚭绫诲瀷锛欵xcel / HTML锛堝彲閫夛級</Text>
          <Text>瀵煎嚭鑼冨洿锛氭渶杩?7 澶?/ 鑷畾涔夋椂闂磋寖鍥达紝鏀寔澶氭缁撴灉姹囨€诲鍑?/Text>
          <Space>
            <Button>瀵煎嚭 Excel</Button>
            <Button>瀵煎嚭 HTML</Button>
            <Button type="primary">瀵煎嚭姹囨€诲寘</Button>
          </Space>
        </Space>
      </Card>
    );
  }

  return (
    <div className="page">
      <Card className="top-card" bordered={false}>
        <Row justify="space-between" align="middle">
          <Col>
            <Title level={3} style={{ margin: 0 }}>QUIC 鍘嬫祴宸ュ叿锛堢幇浠ｇ増 MVP锛?/Title>
            <Text type="secondary">鐩爣 鈫?閰嶇疆鎺ュ彛 鈫?閰嶇疆鍦烘櫙鍜屽弬鏁?鈫?寮€濮嬫墽琛?鈫?缁撴灉灞曠ず 鈫?瀵煎嚭鎶ュ憡</Text>
          </Col>
          <Col>
            <Space>
              <Text>璇█</Text>
              <Select style={{ width: 130 }} value={model.language} options={[{ label: "涓枃", value: "zh" }, { label: "English", value: "en" }]} onChange={(v) => patch({ ...model, language: v })} />
            </Space>
          </Col>
        </Row>
      </Card>

      <Card className="steps-card" bordered={false}>
        <Steps
          current={stepIndex[view]}
          items={[
            { title: "鐩爣" },
            { title: "閰嶇疆鎺ュ彛" },
            { title: "閰嶇疆鍦烘櫙鍜屽弬鏁? },
            { title: "寮€濮嬫墽琛? },
            { title: "缁撴灉灞曠ず" },
            { title: "瀵煎嚭鎶ュ憡" }
          ]}
        />
      </Card>

      <Layout className="tree-layout">
        <Sider width={250} className="tree-sider">
          <Menu mode="inline" selectedKeys={[view]} defaultOpenKeys={["design", "execute"]} items={menuItems} onClick={(e) => setView(e.key as ViewKey)} />
        </Sider>
        <Content className="tree-content">{renderContent()}</Content>
      </Layout>

      <Modal
        title={editingTemplate ? "缂栬緫鎺ュ彛妯℃澘" : "鏂板鎺ュ彛妯℃澘"}
        open={templateModalOpen}
        onCancel={() => setTemplateModalOpen(false)}
        onOk={() => editingTemplate && saveTemplate(editingTemplate)}
      >
        {editingTemplate && (
          <Space direction="vertical" style={{ width: "100%" }}>
            <Input addonBefore="鍚嶇О" value={editingTemplate.name} onChange={(e) => setEditingTemplate({ ...editingTemplate, name: e.target.value })} />
            <Select value={editingTemplate.method} options={["GET", "POST", "PUT", "DELETE"].map((x) => ({ label: x, value: x }))} onChange={(v) => setEditingTemplate({ ...editingTemplate, method: v })} />
            <Input addonBefore="璺緞" value={editingTemplate.path} onChange={(e) => setEditingTemplate({ ...editingTemplate, path: e.target.value })} />
            <Input.TextArea rows={4} value={editingTemplate.bodyTemplate} onChange={(e) => setEditingTemplate({ ...editingTemplate, bodyTemplate: e.target.value })} />
          </Space>
        )}
      </Modal>
    </div>
  );
}

