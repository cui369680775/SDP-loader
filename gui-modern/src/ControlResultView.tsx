import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Button, Select, Table, Tabs, Tag, Tooltip, Typography } from "antd";
import type { ResultRow } from "./types";
import type { LayeredResultRow } from "./resultGrouper";
import type { TrendPoint, TrendStepBucket } from "./runHistory";
import { AutoGrid, Section, Stack } from "./ui/Layout";
import { dataTable, numCol } from "./ui/table";
import { controlLatencyChartOption, controlThroughputChartOption } from "./appShellChartOptions";
import { PersistentHoverChart as ReactECharts } from "./ui/PersistentHoverChart";

const { Text } = Typography;

/**
 * 口径说明的入口：默认收起成标题栏上的一个「口径」按钮，悬停/聚焦才展开。
 * 两栏底部的图注各占三行、合计约 100px，首屏高度是这一页最稀缺的资源，
 * 而口径属于「第一次看需要、看熟之后不需要」的信息，不该常驻。
 */
function CaptionHint({ children }: { children: ReactNode }) {
  return (
    <Tooltip
      placement="topRight"
      overlayStyle={{ maxWidth: 380 }}
      title={<div className="cr-caption-tip">{children}</div>}
    >
      <span className="cr-caption-hint" role="button" tabIndex={0}>
        口径
      </span>
    </Tooltip>
  );
}

/**
 * 控制层结果页（结论优先）。
 *
 * 版式是「结论带 → 核心指标 → 链路逐跳 / 失败归因 → 明细页签」四段：先回答
 * 「这次跑成什么样、卡在哪一步」，再给证据。原先把 7 个指标卡、两张趋势图、
 * 阶段表、场景树、失败统计平铺成一长条，第一屏看不出结论。
 *
 * 三条数据纪律：
 * 1) 没配置目标值就不写「未达标」，只描述事实（失败率、失败最集中的步骤）。
 * 2) 分位数不可用（成功样本不足）显示「—」，不显示 0。
 * 3) 采样点 < 3 不画折线——一个点连不成趋势，改用文字说明 + 明细表。
 */

export type ControlStageRow = {
  key: string;
  name: string;
  concurrency: number;
  actualConcurrency: number;
  durationSec: number;
  samples: number;
  success: number;
  fail: number;
  rps: number;
  avgMs: number;
  p95: number;
  p99: number;
};

export type ControlFailureDetail = {
  key: string;
  label: string;
  errorType: string;
  errorMsg: string;
  count: number;
};

export type ControlFailureSample = {
  key: string;
  at: string;
  user: string;
  step: string;
  statusCode: number;
  errorType: string;
  errorMsg: string;
  request: string;
  response: string;
  sampleCount: number;
};

type Props = {
  overallRow?: ResultRow;
  summaryRaw: any;
  layeredRows: LayeredResultRow[];
  stageRows: ControlStageRow[];
  trendPoints: TrendPoint[];
  trendDisplayRows: TrendPoint[];
  failureDetails: ControlFailureDetail[];
  failureSamples: ControlFailureSample[];
  failureTotal: number;
  scenarioLabel?: string;
  resultSource?: string;
  remoteJobId?: string | null;
  /** 资源监控面板放页面末尾，空态告警不压住结论 */
  resourcePanel?: ReactNode;
};

const int = (value: unknown): string => {
  const n = Number(value || 0);
  return Number.isFinite(n) ? Math.round(n).toLocaleString("en-US") : "-";
};

const dec = (value: unknown, digits = 2): string => {
  const n = Number(value || 0);
  return Number.isFinite(n) ? n.toFixed(digits) : "-";
};

/** 失败率（0~100）。分母为 0 时返回 null，调用方显示「—」 */
const failPercent = (fail: number, samples: number): number | null =>
  samples > 0 ? (Number(fail || 0) / samples) * 100 : null;

const toneClass = (percent: number | null): string =>
  percent === null ? "" : percent >= 50 ? "is-bad" : percent >= 10 ? "is-mid" : "is-good";

/** 分位数：成功样本不足时 parser 已把值归零并置 latencyPercentilesHidden */
const msCell = (hidden: boolean | undefined, value: unknown, label: string): ReactNode => {
  const n = Number(value || 0);
  if (n > 0) return int(n);
  return (
    <Tooltip title={hidden ? "成功样本不足，该步骤分位数不可用" : `${label} 无有效样本`}>
      <span>—</span>
    </Tooltip>
  );
};

const errorName = (type: string): string => {
  const value = String(type || "other").trim();
  if (value === "timeout") return "timeout";
  if (value === "other") return "未分类";
  if (value.startsWith("biz_")) return value.slice(4).toUpperCase();
  return value;
};

/** 把 Agent 的原始错误串压成一句人能读的说明 */
const errorDesc = (type: string, msg: string): string => {
  const value = String(type || "");
  if (value === "timeout") return "请求在超时阈值内未完成";
  if (value === "other") return "未映射到已知业务错误码";
  const matched = String(msg || "").match(/msg=(.*)$/);
  if (matched && matched[1].trim()) return matched[1].trim();
  return String(msg || "").trim() || "业务错误码";
};

/**
 * 控制层内建步骤的中文名。只映射产品里固定的这几个接口，
 * 其余步骤原样显示原始 key——自造名字会让页面和 Agent 日志对不上。
 */
const KNOWN_STEP_LABELS: Record<string, string> = {
  authinfo: "取认证信息",
  getspakey: "取 SPA 密钥",
  mfa: "MFA 校验",
  login: "登录",
  accesspolicy: "拉取访问策略",
  getdistributeserver: "取分布式服务"
};

const stepDisplayName = (label: string, stepId: string): string => {
  const hit = KNOWN_STEP_LABELS[stepId.toLowerCase()] || KNOWN_STEP_LABELS[String(label || "").toLowerCase()];
  return hit || label;
};

/**
 * 失败样本的 step 字段是 Agent 原始 key，多条采样同码时会用「、」拼起来。
 * 逐跳行持有的 stepId 来自分组 key 的末段，两边大小写不一定一致，统一按小写比值。
 */
const STEP_SEP = "、";
const stepMatches = (joined: unknown, stepId: string): boolean => {
  const target = String(stepId || "").trim().toLowerCase();
  if (!target) return false;
  return String(joined || "")
    .split(STEP_SEP)
    .some((part) => part.trim().toLowerCase() === target);
};

type HopRow = {
  key: string;
  label: string;
  displayName: string;
  stepId: string;
  scenarioName: string;
  samples: number;
  success: number;
  fail: number;
  failPercent: number | null;
  tps: number;
  avgMs: number;
  p95: number;
  p99: number;
  latencyPercentilesHidden?: boolean;
  topErrors: string;
};

type ErrorGroup = {
  key: string;
  name: string;
  desc: string;
  count: number;
  share: number;
  cumulative: number;
  step: string;
};

/** 失败样本页签的筛选：按步骤或按错误类型，两者互斥 */
type SampleFilter =
  | { kind: "step"; stepId: string; label: string }
  | { kind: "error"; errorType: string; label: string };

/** 趋势页签步骤筛选的「全部步骤」哨兵值 */
const ALL_TREND_STEPS = "__all__";

export function ControlResultView(props: Props) {
  const {
    overallRow,
    summaryRaw,
    layeredRows,
    stageRows,
    trendPoints,
    trendDisplayRows,
    failureDetails,
    failureSamples,
    failureTotal,
    scenarioLabel,
    resultSource,
    remoteJobId,
    resourcePanel
  } = props;

  const [activeHop, setActiveHop] = useState<string | null>(null);
  const [onlyHighFailure, setOnlyHighFailure] = useState(false);
  /**
   * 明细页签受控：点链路逐跳/失败归因的行要能把人送到「失败样本」，
   * 否则最刺眼的 100% 失败步骤只能靠用户自己翻页签才找得到报文。
   */
  const [activeTab, setActiveTab] = useState("trend");
  /** 从图表跳过来的样本筛选；null 表示没筛 */
  const [sampleFilter, setSampleFilter] = useState<SampleFilter | null>(null);
  /** 趋势页签的步骤筛选：ALL_TREND_STEPS 表示全部步骤混合口径 */
  const [trendStep, setTrendStep] = useState<string>(ALL_TREND_STEPS);
  /** 明细区锚点：跳转后滚到这里，而不是留在半屏之上 */
  const DETAIL_ANCHOR_ID = "control-result-detail";

  /** 跳到失败样本页签；下一次渲染后再滚动，避免锚点还没展开 */
  const jumpToSamples = (filter: SampleFilter) => {
    setSampleFilter(filter);
    setActiveTab("samples");
    window.requestAnimationFrame(() => {
      const target = document.getElementById(DETAIL_ANCHOR_ID);
      // 单测跑在 jsdom 里，没有 scrollIntoView；跳转本身不应该因为滚动失败而中断
      if (target && typeof target.scrollIntoView === "function") {
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
  };

  const samples = Number(overallRow?.samples || 0);
  const success = Number(overallRow?.success || 0);
  const fail = Number(overallRow?.fail || 0);
  /** 没有样本时所有派生指标（TPS、均值、分位、占比）都不可计算，一律显示「—」而不是 0 */
  const hasSamples = samples > 0;
  const overallFailPercent = failPercent(fail, samples);

  /**
   * 主场景取样本最多的那个，而不是全部场景平铺：
   * 逐跳图一张只能讲一条链路，多场景时下方明细再按场景分行。
   */
  const primaryScenario = useMemo(() => {
    const scenarioRows = layeredRows.filter((row) => row.level === "scenario");
    if (!scenarioRows.length) return null;
    return [...scenarioRows].sort((left, right) => Number(right.samples || 0) - Number(left.samples || 0))[0];
  }, [layeredRows]);

  const hopRows = useMemo<HopRow[]>(() => {
    // 取树里全部接口行（按场景顺序），而不是只取主场景的子行：
    // summary 里存在场景定义之外的步骤时，它们会落在「未匹配」分组，
    // 只画主场景会把这些样本静默丢掉，页面数字就和总览对不上。
    const scenarioRows = layeredRows.filter((row) => row.level === "scenario");
    const interfaceRows = scenarioRows.length
      ? scenarioRows.flatMap((row) => row.children || [])
      : layeredRows.filter((row) => row.level === "interface");
    return interfaceRows.map((row) => {
      // 分组 key 形如 scenarioId:stepAlias，取末段还原到 summary 的原始 step 名
      const stepId = String(row.key || "").split(":").pop() || row.label;
      const byType = new Map<string, number>();
      failureDetails
        .filter((item) => item.label === row.label || item.label === stepId)
        .forEach((item) => byType.set(item.errorType, (byType.get(item.errorType) || 0) + Number(item.count || 0)));
      const topErrors = [...byType.entries()]
        .sort((left, right) => right[1] - left[1])
        .slice(0, 2)
        .map(([type, count]) => `${errorName(type)} ${int(count)}`)
        .join("，");
      const displayName = stepDisplayName(row.label, stepId);
      return {
        key: row.key,
        label: row.label,
        displayName,
        stepId,
        scenarioName: String(row.scenarioName || ""),
        samples: Number(row.samples || 0),
        success: Number(row.success || 0),
        fail: Number(row.fail || 0),
        failPercent: failPercent(Number(row.fail || 0), Number(row.samples || 0)),
        tps: Number(row.tps || 0),
        avgMs: Number(row.avgMs || 0),
        p95: Number(row.p95 || 0),
        p99: Number(row.p99 || 0),
        latencyPercentilesHidden: row.latencyPercentilesHidden,
        topErrors
      };
    });
  }, [failureDetails, layeredRows, primaryScenario]);

  /** 归因按错误类型合并：保留次数最多的一条错误信息与最集中的步骤 */
  const errorGroups = useMemo<ErrorGroup[]>(() => {
    const grouped = new Map<string, { count: number; msg: string; msgCount: number; step: string; stepCount: number }>();
    failureDetails.forEach((item) => {
      const type = String(item.errorType || "other");
      const current = grouped.get(type) || { count: 0, msg: "", msgCount: 0, step: "", stepCount: 0 };
      const count = Number(item.count || 0);
      current.count += count;
      if (count > current.msgCount) {
        current.msgCount = count;
        current.msg = item.errorMsg;
      }
      if (count > current.stepCount) {
        current.stepCount = count;
        current.step = item.label;
      }
      grouped.set(type, current);
    });
    const total = [...grouped.values()].reduce((sum, item) => sum + item.count, 0);
    let running = 0;
    return [...grouped.entries()]
      .map(([type, item]) => ({ type, ...item }))
      .sort((left, right) => right.count - left.count)
      .map((item) => {
        running += item.count;
        return {
          key: item.type,
          name: errorName(item.type),
          desc: errorDesc(item.type, item.msg),
          count: item.count,
          share: total > 0 ? (item.count / total) * 100 : 0,
          cumulative: total > 0 ? (running / total) * 100 : 0,
          step: item.step
        };
      });
  }, [failureDetails]);

  const worstHop = useMemo(
    () => [...hopRows].filter((row) => row.fail > 0).sort((left, right) => right.fail - left.fail)[0],
    [hopRows]
  );
  /**
   * 端到端：第一步进入的样本 vs 最后一步进入的样本。链路是串行的，
   * 中途失败就不会进入后续步骤，所以这组比值才是「整条链路跑通了多少」。
   * 步骤顺序来自场景定义，不能按样本数排序（排序会把递减关系打乱）。
   */
  const lastHop = hopRows.length > 1 ? hopRows[hopRows.length - 1] : undefined;
  const e2e = useMemo(() => {
    if (!lastHop) return null;
    const entered = Number(hopRows[0]?.samples || 0);
    const reached = Number(lastHop.samples || 0);
    if (!(entered > 0)) return null;
    return { entered, reached, percent: (reached / entered) * 100 };
  }, [hopRows, lastHop]);

  const topError = errorGroups[0];
  /**
   * 最差步骤里占主导的错误类型。
   * 结论带原来把「失败最集中在取认证信息 2160/4092」和「最高频错误 timeout 1924」
   * 并列陈述，读者得自己做除法才知道这两个数说的是同一批超时。这里直接算出来。
   */
  const worstHopTopError = useMemo(() => {
    if (!worstHop) return null;
    const byType = new Map<string, number>();
    failureDetails
      .filter((item) => item.label === worstHop.label || item.label === worstHop.stepId)
      .forEach((item) => byType.set(item.errorType, (byType.get(item.errorType) || 0) + Number(item.count || 0)));
    const ranked = [...byType.entries()].sort((left, right) => right[1] - left[1]);
    if (!ranked.length) return null;
    const [type, count] = ranked[0];
    return { name: errorName(type), count, share: worstHop.fail > 0 ? (count / worstHop.fail) * 100 : 0 };
  }, [failureDetails, worstHop]);

  const healthyHopCount = hopRows.filter((row) => row.fail === 0 && row.samples > 0).length;

  const runConfig = summaryRaw?.config || {};
  const concurrency = Number(runConfig.concurrency || stageRows[0]?.concurrency || 0);
  const durationSec = Number(
    runConfig.duration_sec || stageRows.reduce((sum, row) => sum + Number(row.durationSec || 0), 0) || 0
  );
  const scenarioTag = [
    // 「接口明细（summary 无场景维度）」是分组说明，不是链路名，不该占运行参数位
    scenarioLabel || (primaryScenario && !primaryScenario.scenarioDimensionUnavailable ? primaryScenario.scenarioName : "") || "",
    concurrency > 0 ? `${int(concurrency)} 并发` : "",
    durationSec > 0 ? `${int(durationSec)}s` : ""
  ]
    .filter(Boolean)
    .join(" / ");

  const failureReason = String(summaryRaw?.failure_reason || "").trim();
  const targetConcurrencyMissed = summaryRaw?.target_concurrency_reached === false;
  const configuredConcurrency = Number(summaryRaw?.configured_concurrency || runConfig.concurrency || 0);
  const actualPeakConcurrency = Number(summaryRaw?.actual_peak_concurrency || 0);

  /**
   * 结论标签只说事实：执行配置里没有 TPS/P95 目标，
   * 判「未达标」等于替用户编一个标准，所以只按失败率分档。
   * 但「执行失败」与「目标并发未达成」是客观事实，必须压过失败率分档：
   * 100 并发只跑到 50 并发且全部成功时，不能显示「全部成功」。
   */
  const verdict = useMemo(() => {
    if (failureReason) return { label: "执行失败", color: "error" as const };
    if (targetConcurrencyMissed) return { label: "目标并发未达成", color: "error" as const };
    if (!samples) return { label: "无结果", color: "default" as const };
    if (fail === 0) return { label: "全部成功", color: "success" as const };
    if ((overallFailPercent || 0) >= 50) return { label: "失败率偏高", color: "error" as const };
    return { label: "存在失败", color: "warning" as const };
  }, [failureReason, targetConcurrencyMissed, fail, overallFailPercent, samples]);

  const narrative = useMemo<ReactNode>(() => {
    if (failureReason) {
      return (
        <span>
          本次执行失败：<strong>{failureReason}</strong>。未产生有效的容量结论，请修正后重新执行。
        </span>
      );
    }
    if (!samples) {
      if (targetConcurrencyMissed) {
        return (
          <span>
            目标并发 <strong>{int(configuredConcurrency)}</strong> 未达成（实际峰值{" "}
            <strong>{int(actualPeakConcurrency)}</strong>），本次执行没有可用样本，不能作为容量结论。
          </span>
        );
      }
      return "尚未载入控制层结果。导入 summary.json，或完成一次控制层压测后回到此页查看结论。";
    }
    const parts: ReactNode[] = [
      <span key="base">
        本次共 <strong>{int(samples)}</strong> 次调用，失败 <strong>{int(fail)}</strong> 次（
        <strong>{dec(overallFailPercent, 1)}%</strong>）。
      </span>
    ];
    if (targetConcurrencyMissed) {
      parts.unshift(
        <span key="target-concurrency">
          目标并发 <strong>{int(configuredConcurrency)}</strong> 未达成（实际峰值{" "}
          <strong>{int(actualPeakConcurrency)}</strong>），以下数据只代表实际达到的并发水平。
        </span>
      );
    }
    if (worstHop) {
      const allFailed = worstHop.fail === worstHop.samples;
      parts.push(
        <span key="worst">
          失败最集中在 <strong>{worstHop.displayName}</strong>
          {worstHop.displayName === worstHop.label ? "" : `（${worstHop.label}）`}：{allFailed ? "全部 " : ""}
          <strong>{int(worstHop.fail)}</strong> / {int(worstHop.samples)} 次失败
          {allFailed ? "，该步骤没有成功样本，平均耗时与分位数不可计算" : ""}
          {worstHopTopError
            ? `，其中 ${dec(worstHopTopError.share, 0)}% 是 ${worstHopTopError.name}`
            : ""}
          。
        </span>
      );
    }
    // 最差步骤里已经有主导错误类型时，不再单独陈述「最高频错误」——
    // 两者通常是同一个错误，重复一遍只会让结论带多出一行。
    if (topError && !worstHopTopError) {
      parts.push(
        <span key="top">
          最高频错误为 <strong>{topError.name}</strong>（{int(topError.count)} 次，占失败{" "}
          {dec(topError.share, 1)}%）。
        </span>
      );
    }
    if (healthyHopCount > 0 && hopRows.length > 1) {
      parts.push(<span key="rest">其余 {healthyHopCount} 个步骤无失败，说明这些环节本身可用。</span>);
    }
    return parts;
  }, [failureReason, targetConcurrencyMissed, configuredConcurrency, actualPeakConcurrency, fail, healthyHopCount, hopRows.length, overallFailPercent, samples, topError, worstHop, worstHopTopError]);

  /** 口径说明：解释为什么 P95 是成功样本口径，以及全计时口径差多少 */
  const latencyNote = useMemo<ReactNode>(() => {
    if (!(fail > 0)) return null;
    const successP95 = Number(overallRow?.p95 || 0);
    const allTimedP95 = Number(summaryRaw?.latency_all_timed?.p95_ms || 0);
    if (allTimedP95 > 0 && successP95 > 0 && allTimedP95 > successP95) {
      return (
        <>
          当前结果包含失败请求。P95 / P99 按<strong>成功样本</strong>口径展示；全计时口径 P95 为{" "}
          <strong>{int(allTimedP95)}ms</strong>，比成功样本高{" "}
          <strong>{int(allTimedP95 - successP95)}ms</strong>，说明失败样本的超时值在拉高全量分位。
        </>
      );
    }
    return (
      <>
        当前结果包含失败请求。P95 / P99 按<strong>成功样本</strong>口径展示，失败请求的超时值不计入分位，
        因此这两个指标只反映成功调用的服务端表现。
      </>
    );
  }, [fail, overallRow?.p95, summaryRaw]);

  const maxHopSamples = Math.max(1, ...hopRows.map((row) => row.samples));
  const maxErrorCount = Math.max(1, ...errorGroups.map((row) => row.count));
  const cumulativeTop2 = errorGroups.length >= 2 ? errorGroups[1].cumulative : errorGroups[0]?.cumulative || 0;

  const detailRows = useMemo(() => {
    let rows = hopRows;
    if (activeHop) rows = rows.filter((row) => row.key === activeHop);
    if (onlyHighFailure) rows = rows.filter((row) => (row.failPercent || 0) >= 10);
    return rows;
  }, [activeHop, hopRows, onlyHighFailure]);

  const detailSamples = detailRows.reduce((sum, row) => sum + row.samples, 0);
  const multipleScenarios = new Set(hopRows.map((row) => row.scenarioName).filter(Boolean)).size > 1;

  /**
   * summary 只保留少量失败报文（本次真实数据 4,092 次失败只留了 20 条采样，
   * 且全部落在 accessPolicy）。跳转时必须能说清「这个步骤有失败计数但没有采样报文」，
   * 否则用户点进去看到空表会以为是页面坏了。
   */
  const sampledSteps = useMemo(() => {
    const set = new Set<string>();
    failureSamples.forEach((row) => {
      String(row.step || "")
        .split(STEP_SEP)
        .forEach((part) => {
          const key = part.trim().toLowerCase();
          if (key) set.add(key);
        });
    });
    return set;
  }, [failureSamples]);

  /** 有采样报文的错误类型；归因行只有命中这里才做成可点 */
  const sampledErrorTypes = useMemo(
    () => new Set(failureSamples.map((row) => String(row.errorType || "").trim().toLowerCase()).filter(Boolean)),
    [failureSamples]
  );
  const hasSamplesForError = (errorType: string) => sampledErrorTypes.has(String(errorType || "").trim().toLowerCase());

  const visibleSamples = useMemo(() => {
    if (!sampleFilter) return failureSamples;
    if (sampleFilter.kind === "step") {
      return failureSamples.filter((row) => stepMatches(row.step, sampleFilter.stepId));
    }
    const target = sampleFilter.errorType.trim().toLowerCase();
    return failureSamples.filter((row) => String(row.errorType || "").trim().toLowerCase() === target);
  }, [failureSamples, sampleFilter]);

  const detailColumns = useMemo(() => {
    const columns: any[] = [
      {
        title: "步骤",
        dataIndex: "label",
        width: 180,
        sorter: (left: HopRow, right: HopRow) => left.displayName.localeCompare(right.displayName),
        render: (value: string, row: HopRow) => (
          <span>
            <span className="cr-cell-main">{row.displayName}</span>
            <span className="cr-cell-sub">{row.stepId}</span>
          </span>
        )
      }
    ];
    if (multipleScenarios) {
      columns.push({ title: "场景", dataIndex: "scenarioName", width: 160, ellipsis: true });
    }
    columns.push(
      numCol({
        title: "样本",
        dataIndex: "samples",
        width: 84,
        sorter: (left: HopRow, right: HopRow) => left.samples - right.samples,
        render: (value: number) => int(value)
      }),
      numCol({
        title: "失败",
        dataIndex: "fail",
        width: 76,
        sorter: (left: HopRow, right: HopRow) => left.fail - right.fail,
        render: (value: number) =>
          Number(value) > 0 ? <span style={{ color: "var(--ui-error-text)", fontWeight: 600 }}>{int(value)}</span> : int(value)
      }),
      numCol({
        title: "失败率",
        dataIndex: "failPercent",
        width: 88,
        sorter: (left: HopRow, right: HopRow) => (left.failPercent || 0) - (right.failPercent || 0),
        render: (value: number | null) =>
          value === null ? "—" : <span className={toneClass(value)} style={{ fontWeight: 600 }}>{value.toFixed(1)}%</span>
      }),
      numCol({
        title: "TPS",
        dataIndex: "tps",
        width: 84,
        sorter: (left: HopRow, right: HopRow) => left.tps - right.tps,
        render: (value: number) => dec(value)
      }),
      numCol({
        title: "平均",
        dataIndex: "avgMs",
        width: 88,
        sorter: (left: HopRow, right: HopRow) => left.avgMs - right.avgMs,
        render: (value: number, row: HopRow) => (row.success > 0 ? int(value) : msCell(row.latencyPercentilesHidden, 0, "平均"))
      }),
      numCol({
        title: "P95",
        dataIndex: "p95",
        width: 84,
        sorter: (left: HopRow, right: HopRow) => left.p95 - right.p95,
        render: (value: number, row: HopRow) => msCell(row.latencyPercentilesHidden, value, "P95")
      }),
      numCol({
        title: "P99",
        dataIndex: "p99",
        width: 84,
        sorter: (left: HopRow, right: HopRow) => left.p99 - right.p99,
        render: (value: number, row: HopRow) => msCell(row.latencyPercentilesHidden, value, "P99")
      }),
      {
        title: "主要错误",
        dataIndex: "topErrors",
        render: (value: string) => <span className="cr-cell-sub">{value || "—"}</span>
      }
    );
    return columns;
  }, [multipleScenarios]);

  const stageColumns = useMemo(
    () => [
      { title: "阶段", dataIndex: "name", width: 180 },
      numCol({
        title: "计划并发",
        dataIndex: "concurrency",
        width: 100,
        sorter: (left: ControlStageRow, right: ControlStageRow) => left.concurrency - right.concurrency
      }),
      numCol({
        title: "实测并发",
        dataIndex: "actualConcurrency",
        width: 110,
        render: (value: number) => (Number(value) > 0 ? int(value) : "—")
      }),
      numCol({ title: "时长(s)", dataIndex: "durationSec", width: 96, render: (value: number) => int(value) }),
      numCol({ title: "样本", dataIndex: "samples", width: 96, render: (value: number) => int(value) }),
      numCol({ title: "成功", dataIndex: "success", width: 96, render: (value: number) => int(value) }),
      numCol({
        title: "失败",
        dataIndex: "fail",
        width: 96,
        render: (value: number) =>
          Number(value) > 0 ? <span style={{ color: "var(--ui-error-text)", fontWeight: 600 }}>{int(value)}</span> : int(value)
      }),
      numCol({ title: "TPS", dataIndex: "rps", width: 96, render: (value: number) => dec(value) }),
      numCol({ title: "平均", dataIndex: "avgMs", width: 96, render: (value: number) => int(value) }),
      numCol({ title: "P95", dataIndex: "p95", width: 96, render: (value: number) => int(value) }),
      numCol({ title: "P99", dataIndex: "p99", width: 96, render: (value: number) => int(value) })
    ],
    []
  );

  const trendColumns = useMemo(
    () => [
      {
        title: "采样时间",
        dataIndex: "at",
        width: 190,
        render: (value: string) => (value ? new Date(value).toLocaleString() : "—")
      },
      numCol({ title: "样本", dataIndex: "samples", width: 96, render: (value: number) => int(value) }),
      numCol({ title: "成功", dataIndex: "success", width: 96, render: (value: number) => int(value) }),
      numCol({
        title: "失败",
        dataIndex: "fail",
        width: 96,
        render: (value: number) =>
          Number(value) > 0 ? <span style={{ color: "var(--ui-error-text)", fontWeight: 600 }}>{int(value)}</span> : int(value)
      }),
      numCol({ title: "TPS", dataIndex: "tps", width: 96, render: (value: number) => dec(value) }),
      numCol({ title: "平均", dataIndex: "avgMs", width: 96, render: (value: number) => int(value) }),
      numCol({ title: "P95", dataIndex: "p95", width: 96, render: (value: number) => msCell(false, value, "P95") }),
      numCol({ title: "P99", dataIndex: "p99", width: 96, render: (value: number) => msCell(false, value, "P99") })
    ],
    []
  );

  const failureSampleColumns = useMemo(
    () => [
      {
        title: "时间",
        dataIndex: "at",
        width: 180,
        render: (value: string) => (value ? new Date(value).toLocaleString() : "—")
      },
      { title: "用户", dataIndex: "user", width: 130, ellipsis: true },
      { title: "接口", dataIndex: "step", width: 150, ellipsis: true },
      numCol({ title: "HTTP", dataIndex: "statusCode", width: 84 }),
      {
        title: "错误类型",
        dataIndex: "errorType",
        width: 200,
        ellipsis: true,
        render: (value: string) => errorName(value)
      },
      numCol({ title: "样本命中", dataIndex: "sampleCount", width: 96 }),
      { title: "错误信息", dataIndex: "errorMsg", ellipsis: { showTitle: true } }
    ],
    []
  );

  /**
   * 趋势可下钻到单个步骤：loader 在每个时间桶里除整体行（step 为空）外还会写
   * 按步骤拆分的行，解析后挂在 TrendPoint.steps 上。整体行是全部步骤的混合
   * 口径——平均响应被快步骤拉低，P95/P99 却由占比足够大的慢步骤决定；切到
   * 单个步骤后，图与表只统计该步骤自己的样本。
   */
  const trendStepNames = useMemo(() => {
    const names = new Set<string>();
    for (const point of trendPoints) {
      for (const step of point.steps || []) names.add(step.step);
    }
    return [...names].sort();
  }, [trendPoints]);
  const activeTrendPoints = useMemo(() => {
    if (trendStep === ALL_TREND_STEPS) return trendPoints;
    let bucketSec = 5;
    if (trendPoints.length >= 2) {
      const diff = (new Date(trendPoints[1].at).getTime() - new Date(trendPoints[0].at).getTime()) / 1000;
      if (Number.isFinite(diff) && diff > 0) bucketSec = diff;
    }
    return trendPoints.map((point): TrendPoint => {
      const step: TrendStepBucket | undefined = (point.steps || []).find((item) => item.step === trendStep);
      if (!step) {
        return { ...point, samples: 0, success: 0, fail: 0, tps: 0, avgMs: 0, p95: 0, p99: 0, latencyPercentilesHidden: true, steps: undefined };
      }
      return {
        ...point,
        samples: step.samples,
        success: step.success,
        fail: step.fail,
        tps: Number((step.samples / bucketSec).toFixed(2)),
        avgMs: step.avgMs,
        p95: step.p95,
        p99: step.p99,
        latencyPercentilesHidden: step.success < 10,
        steps: undefined
      };
    });
  }, [trendPoints, trendStep]);
  const shownTrendRows = useMemo(
    () => (trendStep === ALL_TREND_STEPS ? trendDisplayRows : [...activeTrendPoints].reverse()),
    [trendStep, trendDisplayRows, activeTrendPoints]
  );
  const trendCount = trendPoints.length;
  const showTrendCharts = trendCount >= 3;

  return (
    <Stack gap="md">
      <section className="cr-verdict" aria-label="结论">
        <div className="cr-verdict-main">
          <div className="cr-verdict-line">
            <h2 className="cr-verdict-title">控制层结果</h2>
            <Tag color={verdict.color}>{verdict.label}</Tag>
            {scenarioTag ? <Tag>{scenarioTag}</Tag> : null}
            {resultSource || remoteJobId ? (
              <Text type="secondary">来源: {resultSource || `执行任务 ${remoteJobId}`}</Text>
            ) : null}
          </div>
          <p className="cr-verdict-summary">{narrative}</p>
        </div>
        <dl className="cr-verdict-facts">
          {/*
            控制层执行配置里没有 TPS/P95 目标值，这里不再保留永远为空的目标位，
            只展示本次实测 TPS 与 P95；失败率/成功率已在结论句中给出。
          */}
          <div className="cr-fact">
            <dt>实测 TPS</dt>
            <dd>{hasSamples ? dec(overallRow?.tps) : "—"}</dd>
          </div>
          <div className="cr-fact">
            <dt>实测 P95</dt>
            <dd>{Number(overallRow?.p95 || 0) > 0 ? `${int(overallRow?.p95)}ms` : "—"}</dd>
          </div>
        </dl>
      </section>

      {/*
        指标带：这 6 个数就是结论带那句话的展开。原来单独一张卡片占掉约 190px，
        把「链路逐跳」挤到第二屏；压成一条读数带后，首屏能同时看到结论和链路。
      */}
      <div className="cr-strip" role="group" aria-label="核心指标">
        <span className="cr-strip-item">
          <em>失败样本</em>
          <b className={hasSamples && fail > 0 ? "is-bad" : undefined}>{hasSamples ? int(fail) : "—"}</b>
          <i>{!hasSamples ? "暂无样本" : topError ? `${topError.name} ${int(topError.count)} 次` : "无失败记录"}</i>
        </span>
        <span className="cr-strip-item">
          <em>成功样本</em>
          <b className={hasSamples ? "is-good" : undefined}>{hasSamples ? int(success) : "—"}</b>
          <i>{hasSamples ? `总样本 ${int(samples)}` : "暂无样本"}</i>
        </span>
        <span className="cr-strip-item">
          <em>全局 TPS</em>
          <b>{hasSamples ? dec(overallRow?.tps) : "—"}</b>
          <i>总请求 / 总时长</i>
        </span>
        <span className="cr-strip-item">
          <em>全局平均</em>
          <b>{success > 0 ? int(overallRow?.avgMs) : "—"}</b>
          <i>成功样本均值</i>
        </span>
        <span className="cr-strip-item">
          <em>全局 P95</em>
          <b>{Number(overallRow?.p95 || 0) > 0 ? int(overallRow?.p95) : "—"}</b>
          <i>成功样本 95 分位</i>
        </span>
        <span className="cr-strip-item">
          <em>全局 P99</em>
          <b>{Number(overallRow?.p99 || 0) > 0 ? int(overallRow?.p99) : "—"}</b>
          <i>成功样本 99 分位</i>
        </span>
      </div>
      {latencyNote ? (
        <div className="cr-note">
          <span className="cr-note-icon" aria-hidden="true">
            i
          </span>
          <div>{latencyNote}</div>
        </div>
      ) : null}

      <div className="cr-two-col">
        <Section
          title="链路逐跳"
          extra={
            <>
              <Text type="secondary">点行筛选明细</Text>
              <CaptionHint>
                条长按进入该步的样本数等比绘制，<strong>绿＝成功、红＝失败</strong>。右侧是失败率；
                全失败的步骤没有成功样本，平均耗时与分位数显示「—」而不是 0。
              </CaptionHint>
            </>
          }
        >
          {hopRows.length ? (
            <>
              <div className="cr-hops">
                {hopRows.map((row) => {
                  const width = (row.samples / maxHopSamples) * 100;
                  const successShare = row.samples > 0 ? (row.success / row.samples) * 100 : 0;
                  const selected = activeHop === row.key;
                  return (
                    <div
                      key={row.key}
                      role="button"
                      tabIndex={0}
                      aria-pressed={selected}
                      className="cr-hop"
                      style={selected ? { background: "var(--ui-brand-surface)" } : undefined}
                      onClick={() => setActiveHop(selected ? null : row.key)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setActiveHop(selected ? null : row.key);
                        }
                      }}
                    >
                      <span className="cr-hop-name" title={`${row.displayName}（${row.label}）`}>
                        {row.displayName}
                      </span>
                      <span className="cr-hop-track">
                        <i className="cr-hop-ok" style={{ width: `${(width * successShare) / 100}%` }} />
                        <i className="cr-hop-bad" style={{ width: `${(width * (100 - successShare)) / 100}%` }} />
                      </span>
                      <span className="cr-hop-count" title={`进入该步 ${int(row.samples)} 次`}>
                        {int(row.samples)}
                      </span>
                      <span
                        className={`cr-hop-rate ${row.fail > 0 ? toneClass(row.failPercent) : "is-good"}`}
                        title="失败率"
                      >
                        {row.failPercent === null ? "—" : `${row.failPercent.toFixed(1)}%`}
                      </span>
                      {/*
                        只有失败过的步骤才给入口：全成功的步骤跳过去必然空表。
                        按钮独立于行点击（行点击=筛接口明细），因此要阻断冒泡。
                      */}
                      <span className="cr-hop-action">
                        {row.fail > 0 ? (
                          <Button
                            type="link"
                            size="small"
                            onClick={(event) => {
                              event.stopPropagation();
                              jumpToSamples({ kind: "step", stepId: row.stepId, label: row.displayName });
                            }}
                            onKeyDown={(event) => event.stopPropagation()}
                            title={`查看 ${row.displayName} 的 ${int(row.fail)} 条失败样本`}
                          >
                            样本
                          </Button>
                        ) : null}
                      </span>
                    </div>
                  );
                })}
              </div>
              {e2e ? (
                <div className="cr-e2e">
                  <span className="cr-e2e-label">端到端跑通</span>
                  <span className="cr-e2e-value">
                    {dec(e2e.percent, 1)}
                    <small>%</small>
                  </span>
                  <span className="cr-e2e-note">
                    {int(e2e.reached)} / {int(e2e.entered)} 次调用走完最后一步（{lastHop?.displayName}）。
                    前面的步骤失败会让后续步骤收不到样本，因此逐跳样本数是递减的。
                  </span>
                </div>
              ) : null}
            </>
          ) : (
            <div className="cr-empty">没有可用的步骤级数据（summary 中缺少 steps）。</div>
          )}
        </Section>

        <Section
          title="失败归因"
          extra={
            <>
              {errorGroups.length >= 2 ? (
                <Text type="secondary">前 2 类占 {dec(cumulativeTop2, 1)}%</Text>
              ) : null}
              <CaptionHint>
                按错误类型合并统计，条长按次数等比，悬停可看占全部失败的比例与累计占比；
                第二行是该类型最集中的步骤。未分类表示 Agent 没有返回可映射的业务错误码。
              </CaptionHint>
            </>
          }
        >
          {errorGroups.length ? (
            <>
              <div className="cr-errors">
                {errorGroups.map((row, index) => (
                  <div
                    className={`cr-error${index === 0 ? " is-hot" : ""}${hasSamplesForError(row.key) ? " is-linked" : ""}`}
                    key={row.key}
                    role={hasSamplesForError(row.key) ? "button" : undefined}
                    tabIndex={hasSamplesForError(row.key) ? 0 : undefined}
                    title={hasSamplesForError(row.key) ? "查看该错误类型的采样报文" : undefined}
                    onClick={() => {
                      if (!hasSamplesForError(row.key)) return;
                      jumpToSamples({ kind: "error", errorType: row.key, label: row.name });
                    }}
                    onKeyDown={(event) => {
                      if (!hasSamplesForError(row.key)) return;
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      jumpToSamples({ kind: "error", errorType: row.key, label: row.name });
                    }}
                  >
                    <span style={{ minWidth: 0 }}>
                      <span className="cr-error-name" title={row.name}>
                        {row.name}
                      </span>
                      <span
                        className="cr-error-desc"
                        title={`${row.desc}${row.step ? `（集中在 ${row.step}）` : ""}`}
                      >
                        {row.desc}
                        {row.step ? ` · ${row.step}` : ""}
                      </span>
                    </span>
                    <span
                      className="cr-error-track"
                      title={`占失败 ${dec(row.share, 1)}%，累计 ${dec(row.cumulative, 1)}%`}
                    >
                      <i style={{ width: `${(row.count / maxErrorCount) * 100}%` }} />
                    </span>
                    <span className="cr-error-count" title={`占失败 ${dec(row.share, 1)}%`}>
                      {int(row.count)}
                    </span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="cr-empty">{hasSamples ? "本次没有失败记录，或 summary 未包含错误分类。" : "暂无样本，无法归因。"}</div>
          )}
        </Section>
      </div>

      <Section
        id={DETAIL_ANCHOR_ID}
        title="明细"
        extra={<Text type="secondary">{resultSource ? `数据来源：${resultSource}` : "按采样窗口动态切片"}</Text>}
      >
        <Tabs
          activeKey={activeTab}
          onChange={(key) => {
            setActiveTab(key);
            // 换页签等于放弃上一次的图表筛选，否则回到失败样本页会莫名只剩几行
            if (key !== "samples") setSampleFilter(null);
          }}
          items={[
            {
              key: "trend",
              label: "趋势采样",
              children: (
                <Stack gap="md">
                  {trendStepNames.length > 0 ? (
                    <div className="cr-detail-bar">
                      <Text type="secondary">趋势步骤</Text>
                      <Select
                        size="small"
                        style={{ minWidth: 200 }}
                        value={trendStep}
                        onChange={setTrendStep}
                        options={[
                          { value: ALL_TREND_STEPS, label: "全部步骤（混合口径）" },
                          ...trendStepNames.map((name) => ({ value: name, label: name }))
                        ]}
                      />
                      <Text type="secondary">
                        {trendStep === ALL_TREND_STEPS
                          ? "整体口径：平均响应按样本加权，P95/P99 由占比 ≥5% 的最慢步骤决定"
                          : `仅统计步骤「${trendStep}」自己的样本`}
                      </Text>
                    </div>
                  ) : null}
                  {showTrendCharts ? (
                    <AutoGrid minWidth={420}>
                      <div>
                        <Text type="secondary">吞吐量与响应时间</Text>
                        <ReactECharts style={{ height: 280 }} option={controlLatencyChartOption(activeTrendPoints)} />
                      </div>
                      <div>
                        <Text type="secondary">吞吐量与并发量</Text>
                        <ReactECharts style={{ height: 280 }} option={controlThroughputChartOption(activeTrendPoints)} />
                      </div>
                    </AutoGrid>
                  ) : (
                    <div className="cr-note">
                      <span className="cr-note-icon" aria-hidden="true">
                        i
                      </span>
                      <div>
                        本次只采到 <strong>{trendCount}</strong> 个采样窗口
                        {durationSec > 0 ? `（${int(durationSec)}s 单阶段）` : ""}，不足以画出趋势——
                        少于 3 个点时折线只是把单点连成直线，看不出波动。采样窗口 ≥ 3 时这里会显示吞吐 / 延迟双轴曲线。
                      </div>
                    </div>
                  )}
                  {trendPoints.length > 0 ? (
                    <Text type="secondary">
                      采样时间范围：{new Date(trendPoints[0].at).toLocaleString()} ~ {new Date(trendPoints[trendPoints.length - 1].at).toLocaleString()}
                    </Text>
                  ) : null}
                  <Table
                    {...dataTable({
                      scrollX: 940,
                      emptyText: <span className="cr-empty">没有趋势采样数据</span>
                    })}
                    rowKey="at"
                    dataSource={shownTrendRows}
                    columns={trendColumns}
                    pagination={shownTrendRows.length > 15 ? { pageSize: 15, size: "small", showSizeChanger: false, showTotal: (total: number) => `共 ${total} 个采样点` } : false}
                  />
                  {trendCount > 0 ? (
                    <p className="cr-tab-caption">
                      趋势采样共 {trendCount} 个采样点，按时间倒序分页展示；图表使用完整趋势数据。趋势表按原始毫秒样本精确计算分位；
                      结论与接口明细里的 summary 分位来自延迟直方图分桶插值（约 ±半个桶宽），两者不一致时以趋势表与分步骤口径为准。
                    </p>
                  ) : null}
                </Stack>
              )
            },
            {
              key: "interface",
              label: "接口明细",
              children: (
                <Stack gap="sm">
                  <div className="cr-detail-bar">
                    <Tag
                      color={onlyHighFailure ? "blue" : undefined}
                      style={{ cursor: "pointer", marginInlineEnd: 0 }}
                      onClick={() => setOnlyHighFailure((current) => !current)}
                    >
                      失败率 ≥ 10%{onlyHighFailure ? " ✓" : ""}
                    </Tag>
                    {activeHop ? (
                      <Tag
                        closable
                        color="blue"
                        style={{ marginInlineEnd: 0 }}
                        onClose={(event) => {
                          event.preventDefault();
                          setActiveHop(null);
                        }}
                      >
                        仅看 {hopRows.find((row) => row.key === activeHop)?.displayName || activeHop}
                      </Tag>
                    ) : null}
                    <span className="cr-detail-count">
                      {detailRows.length} / {hopRows.length} 步，共 {int(detailSamples)} 样本
                    </span>
                  </div>
                  <Table
                    {...dataTable({
                      scrollX: multipleScenarios ? 940 : 800,
                      emptyText: <span className="cr-empty">没有符合筛选的步骤</span>
                    })}
                    rowKey="key"
                    dataSource={detailRows}
                    columns={detailColumns}
                    pagination={false}
                  />
                  <p className="cr-tab-caption">
                    步骤名称下方的灰色文字是 summary 里的原始 key，方便和 Agent 日志对账；
                    分位数按成功样本计算，成功样本不足时显示「—」。
                    {multipleScenarios ? "同一步骤出现在多个场景时分行展示。" : ""}
                  </p>
                </Stack>
              )
            },
            {
              key: "stage",
              label: "阶段统计",
              children: stageRows.length ? (
                <Stack gap="sm">
                  <Table
                    {...dataTable({
                      scrollX: 1120,
                      emptyText: <span className="cr-empty">本次执行没有阶段划分</span>
                    })}
                    rowKey="key"
                    dataSource={stageRows}
                    columns={stageColumns}
                    pagination={false}
                  />
                  <p className="cr-tab-caption">
                    「计划并发 / 时长」是配置值，阶段 TPS 按阶段窗口折算；「实测并发」取运行时快照的在线峰值，
                    没有快照时显示「—」。整体结论以结论带与逐跳为准。
                  </p>
                </Stack>
              ) : (
                <div className="cr-empty">本次执行没有阶段划分（单阶段压测不产生阶段表）。</div>
              )
            },
            ...(failureSamples.length
              ? [
                  {
                    key: "samples",
                    label: `失败样本 (${failureSamples.length})`,
                    children: (
                      <Stack gap="sm">
                        {sampleFilter ? (
                          <div className="cr-detail-bar">
                            <Tag
                              closable
                              color="blue"
                              style={{ marginInlineEnd: 0 }}
                              onClose={(event) => {
                                event.preventDefault();
                                setSampleFilter(null);
                              }}
                            >
                              {sampleFilter.kind === "step"
                                ? `仅看 ${sampleFilter.label} 的失败样本`
                                : `仅看 ${sampleFilter.label}`}
                            </Tag>
                            <span className="cr-detail-count">
                              {visibleSamples.length} / {failureSamples.length} 条采样
                            </span>
                          </div>
                        ) : null}
                        {visibleSamples.length ? (
                          <Table
                            {...dataTable({
                              scrollX: 1200,
                              emptyText: <span className="cr-empty">没有失败样本</span>
                            })}
                            rowKey="key"
                            dataSource={visibleSamples}
                            columns={failureSampleColumns}
                            pagination={{ pageSize: 5, size: "small" }}
                            expandable={{
                              expandedRowRender: (row: ControlFailureSample) => (
                                <Stack gap="md">
                                  <Text strong>请求报文</Text>
                                  <pre className="cr-payload">{row.request || "无"}</pre>
                                  <Text strong>响应报文</Text>
                                  <pre className="cr-payload">{row.response || "无响应体"}</pre>
                                </Stack>
                              )
                            }}
                          />
                        ) : (
                          /*
                            有失败计数但没有采样报文是真实会发生的：summary 只留少量样本。
                            这里必须把「没有记录」和「没有失败」区分开，否则会被读成页面故障。
                          */
                          <div className="cr-empty">
                            {sampleFilter?.kind === "step" ? sampleFilter.label : "该错误类型"}
                            有失败计数，但 summary 里没有留下这个步骤的采样报文。
                            <br />
                            失败计数来自 <code>per_step_errors</code>，报文来自 <code>failure_samples</code>，
                            两者是不同的采集环节；报文缺失不影响上面的失败率与归因统计。
                          </div>
                        )}
                        <p className="cr-tab-caption">
                          相同 HTTP 状态、错误类型与错误信息的样本已去重合并（「样本命中」为合并条数）；
                          本次共记录 {failureSamples.length} 条采样，覆盖 {sampledSteps.size} 个步骤，
                          不代表失败总数 {int(failureTotal)}。
                        </p>
                      </Stack>
                    )
                  }
                ]
              : [])
          ]}
        />
      </Section>

      {resourcePanel}
    </Stack>
  );
}
