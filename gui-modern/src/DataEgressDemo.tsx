import { useEffect, useRef, useState } from "react";
import {
  CaretRightOutlined,
  CloudServerOutlined,
  DatabaseOutlined,
  FileTextOutlined,
  PauseOutlined,
  RobotOutlined,
  SafetyCertificateOutlined
} from "@ant-design/icons";

type DataEgressDemoStep = {
  at: number;
  short: string;
  title: string;
  detail: string;
};

export const DATA_EGRESS_DEMO_STEPS: DataEgressDemoStep[] = [
  {
    at: 0,
    short: "采集",
    title: "提取压测证据",
    detail: "结果统计、日志切片与可疑点被装入一封待分析信件。"
  },
  {
    at: 2,
    short: "入站",
    title: "证据进入本机脱敏助手",
    detail: "信件没有离开本机，先交给本地规则引擎逐行检查。"
  },
  {
    at: 4,
    short: "脱敏",
    title: "扫描并替换敏感字段",
    detail: "Token、设备指纹和邮箱被剥离，替换成稳定的脱敏标记。"
  },
  {
    at: 9,
    short: "外发",
    title: "只有脱敏信件离开本机",
    detail: "真实值留在本机，模型只能读到 [REDACTED] 等占位内容。"
  },
  {
    at: 11.2,
    short: "分析",
    title: "模型返回诊断建议",
    detail: "模型基于脱敏上下文分析数据质量、风险归因与优化方向。"
  },
  {
    at: 14,
    short: "回写",
    title: "评估结果写回本机报告",
    detail: "分析建议回到当前压测记录，原始敏感值不会恢复或外发。"
  }
];

export const DATA_EGRESS_DEMO_DURATION = 18;

const LAST_STEP = DATA_EGRESS_DEMO_STEPS.length - 1;
const STAGE_WIDTH = 900;
const STAGE_HEIGHT = 380;
const MAX_STAGE_SCALE = 1.4;

const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const segment = (time: number, from: number, to: number) => clamp((time - from) / (to - from));
const lerp = (from: number, to: number, progress: number) => from + (to - from) * progress;
const easeOut = (progress: number) => 1 - Math.pow(1 - progress, 3);
const easeInOut = (progress: number) =>
  progress < 0.5 ? 4 * progress * progress * progress : 1 - Math.pow(-2 * progress + 2, 3) / 2;
const easeBack = (progress: number) => {
  const c = 1.70158;
  const p = progress - 1;
  return 1 + (c + 1) * p * p * p + c * p * p;
};
const round2 = (value: number) => Math.round(value * 100) / 100;
const cx = (...values: Array<string | false | null | undefined>) => values.filter(Boolean).join(" ");

function stepIndexAt(time: number) {
  let index = 0;
  for (let i = 0; i < DATA_EGRESS_DEMO_STEPS.length; i += 1) {
    if (time >= DATA_EGRESS_DEMO_STEPS[i].at) index = i;
  }
  return index;
}

function phaseAt(time: number) {
  if (time < 2) return "collect";
  if (time < 4) return "inbound";
  if (time < 9) return "redact";
  if (time < 11.2) return "outbound";
  if (time < 14) return "analyze";
  return "report";
}

function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

type StyleNode = HTMLElement & { __egressStyle?: Record<string, string> };

function setStyle(node: HTMLElement | null | undefined, property: string, value: string) {
  if (!node) return;
  const styled = node as StyleNode;
  styled.__egressStyle ||= {};
  if (styled.__egressStyle[property] === value) return;
  styled.__egressStyle[property] = value;
  styled.style.setProperty(property, value);
}

function setOpacity(node: HTMLElement | null | undefined, value: number) {
  setStyle(node, "opacity", String(round2(clamp(value))));
}

function place(
  node: HTMLElement | null | undefined,
  x: number,
  y: number,
  rotation: number,
  scale: number,
  opacity: number
) {
  setStyle(
    node,
    "transform",
    `translate(${round2(x)}px, ${round2(y)}px) rotate(${round2(rotation)}deg) scale(${round2(scale)})`
  );
  setOpacity(node, opacity);
}

function bezier(
  from: [number, number],
  to: [number, number],
  lift: number,
  progress: number
): [number, number] {
  const control: [number, number] = [(from[0] + to[0]) / 2, Math.min(from[1], to[1]) - lift];
  const inverse = 1 - progress;
  return [
    inverse * inverse * from[0] + 2 * inverse * progress * control[0] + progress * progress * to[0],
    inverse * inverse * from[1] + 2 * inverse * progress * control[1] + progress * progress * to[1]
  ];
}

function scanFrame(callback: FrameRequestCallback) {
  if (typeof requestAnimationFrame === "function") return requestAnimationFrame(callback);
  return window.setTimeout(() => callback(performance.now()), 16);
}

function cancelScanFrame(frame: number) {
  if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
  else window.clearTimeout(frame);
}

function formatDemoTime(time: number) {
  const seconds = Math.max(0, Math.round(time));
  return `0:${String(seconds).padStart(2, "0")}`;
}

export function DataEgressDemo() {
  const [opened, setOpened] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [activeStep, setActiveStep] = useState(0);
  const [inView, setInView] = useState(true);
  const [documentVisible, setDocumentVisible] = useState(
    typeof document === "undefined" ? true : !document.hidden
  );
  const [layout, setLayout] = useState({ scale: 1, offsetX: 0 });
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);

  const panelRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLInputElement>(null);
  const timeLabelRef = useRef<HTMLSpanElement>(null);
  const agentStatusRef = useRef<HTMLSpanElement>(null);
  const nodesRef = useRef<Record<string, HTMLElement>>({});
  const timeRef = useRef(0);
  const activeStepRef = useRef(0);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);

  useEffect(() => {
    if (!opened || !panelRef.current || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => setInView(entries[entries.length - 1]?.isIntersecting ?? true),
      { rootMargin: "120px 0px" }
    );
    observer.observe(panelRef.current);
    return () => observer.disconnect();
  }, [opened]);

  useEffect(() => {
    if (!opened || typeof document === "undefined") return;
    const update = () => setDocumentVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, [opened]);

  useEffect(() => {
    if (!opened || !viewportRef.current) return;
    const measure = () => {
      const width = viewportRef.current?.clientWidth || 0;
      if (!width) return;
      const scale = Math.min(MAX_STAGE_SCALE, width / STAGE_WIDTH);
      setLayout({
        scale,
        offsetX: Math.max(0, (width - STAGE_WIDTH * scale) / 2)
      });
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(viewportRef.current);
    return () => observer.disconnect();
  }, [opened]);

  const cacheNodes = () => {
    const root = stageRef.current;
    if (!root) return;
    const nodes: Record<string, HTMLElement> = {};
    root.querySelectorAll<HTMLElement>("[data-anim]").forEach((node) => {
      const key = node.dataset.anim;
      if (key) nodes[key] = node;
    });
    nodesRef.current = nodes;
  };

  const node = (key: string) => nodesRef.current[key];

  const drawTrail = (path: Array<number> | null, color: string) => {
    for (let i = 0; i < 8; i += 1) {
      const trail = node(`trail-${i}`);
      if (!path || path[4] >= 1) {
        setOpacity(trail, 0);
        continue;
      }
      const delayed = path[4] - (i + 1) * 0.045;
      if (delayed <= 0) {
        setOpacity(trail, 0);
        continue;
      }
      const [x, y] = bezier([path[0], path[1]], [path[2], path[3]], 45, delayed);
      setStyle(trail, "transform", `translate(${round2(x)}px, ${round2(y)}px)`);
      setStyle(trail, "background", color);
      setOpacity(trail, (1 - i / 8) * 0.42);
    }
  };

  const renderAt = (time: number) => {
    const t = clamp(time, 0, DATA_EGRESS_DEMO_DURATION);
    const nextStep = stepIndexAt(t);
    if (nextStep !== activeStepRef.current) {
      activeStepRef.current = nextStep;
      setActiveStep(nextStep);
    }
    if (stageRef.current) stageRef.current.dataset.phase = phaseAt(t);

    if (progressRef.current) {
      progressRef.current.value = String(Math.round((t / DATA_EGRESS_DEMO_DURATION) * 1000));
      progressRef.current.setAttribute(
        "aria-valuetext",
        `${nextStep + 1}/${DATA_EGRESS_DEMO_STEPS.length} ${DATA_EGRESS_DEMO_STEPS[nextStep].title}`
      );
    }
    if (timeLabelRef.current) timeLabelRef.current.textContent = formatDemoTime(t);
    if (agentStatusRef.current) {
      agentStatusRef.current.textContent =
        t < 2
          ? "等待证据"
          : t < 4
            ? "读取信件"
            : t < 9
              ? "扫描并替换"
              : t < 11.2
                ? "脱敏完成"
                : "已写回本机";
    }

    for (let i = 0; i < 4; i += 1) {
      const row = node(`source-row-${i}`);
      const reveal = easeOut(segment(t, 0.15 + i * 0.22, 0.65 + i * 0.22));
      setOpacity(row, reveal);
      setStyle(row, "transform", `translateY(${round2((1 - reveal) * 7)}px)`);
    }

    const paper = node("paper");
    let path: Array<number> | null = null;
    const trailColor = "#1677ff";
    const fromSource: [number, number] = [170, 100];
    const onDesk: [number, number] = [290, 158];
    const toProvider: [number, number] = [690, 90];

    if (t < 1.4) {
      setOpacity(paper, 0);
    } else if (t < 2.1) {
      const grow = easeOut(segment(t, 1.4, 2.1));
      place(paper, fromSource[0], fromSource[1], -7, lerp(0.22, 0.38, grow), grow);
    } else if (t < 4) {
      const progress = easeInOut(segment(t, 2.1, 4));
      const [x, y] = bezier(fromSource, onDesk, 55, progress);
      path = [fromSource[0], fromSource[1], onDesk[0], onDesk[1], progress];
      place(paper, x, y, lerp(-7, 0, progress), lerp(0.38, 1, progress), 1);
    } else if (t < 9.2) {
      place(paper, onDesk[0], onDesk[1], 0, 1, 1);
    } else if (t < 11.2) {
      const progress = easeInOut(segment(t, 9.2, 10.9));
      const [x, y] = bezier(onDesk, toProvider, 60, progress);
      path = [onDesk[0], onDesk[1], toProvider[0], toProvider[1], progress];
      place(
        paper,
        x,
        y,
        lerp(0, 8, progress),
        lerp(1, 0.36, progress),
        1 - segment(t, 10.75, 11.1)
      );
    } else {
      setOpacity(paper, 0);
    }
    drawTrail(path, trailColor);

    const scan = segment(t, 4.25, 5.9);
    const scanning = t >= 4.2 && t < 5.95;
    setOpacity(node("scanner"), scanning ? 0.9 * (1 - segment(t, 5.72, 5.95)) : 0);
    setStyle(node("scanner"), "transform", `translate(290px, ${round2(176 + scan * 112)}px)`);

    for (let i = 0; i < 3; i += 1) {
      const real = node(`paper-real-${i}`);
      const code = node(`paper-code-${i}`);
      const hole = node(`paper-hole-${i}`);
      const highlight = segment(t, 4.35 + i * 0.32, 4.78 + i * 0.32);
      const replace = easeInOut(segment(t, 5.15 + i * 0.34, 5.75 + i * 0.34));
      setStyle(real, "background", highlight > 0.15 && replace < 0.9 ? "var(--ui-warning-surface)" : "transparent");
      setStyle(real, "color", highlight > 0.15 && replace < 0.9 ? "var(--ui-warning-text)" : "var(--ui-text-1)");
      setOpacity(real, 1 - replace);
      setStyle(real, "transform", `translateY(${round2(-6 * replace)}px) scale(${round2(1 - replace * 0.04)})`);
      setOpacity(code, replace);
      setStyle(code, "transform", `scale(${round2(0.82 + 0.18 * easeBack(replace))})`);
      setOpacity(hole, highlight * (1 - replace * 0.92));

      const fly = node(`token-${i}`);
      const flight = segment(t, 5.05 + i * 0.25, 5.7 + i * 0.25);
      if (flight > 0 && flight < 1) {
        const start: [number, number] = [425, 188 + i * 30];
        const end: [number, number] = [394, 125 + i * 4];
        const [x, y] = bezier(start, end, 34, easeInOut(flight));
        setStyle(fly, "transform", `translate(${round2(x)}px, ${round2(y)}px)`);
        setOpacity(fly, Math.sin(Math.PI * flight) * 0.95);
      } else {
        setOpacity(fly, 0);
      }
    }

    const seal = easeBack(segment(t, 7.15, 7.7));
    setOpacity(node("paper-seal"), segment(t, 7.15, 7.45));
    setStyle(node("paper-seal"), "transform", `scale(${round2(0.5 + 0.5 * seal)}) rotate(-7deg)`);

    setOpacity(node("provider-payload"), segment(t, 10.45, 11.05));
    const thinking = t >= 10.65 && t < 12.85;
    for (let i = 0; i < 3; i += 1) {
      const dot = node(`provider-dot-${i}`);
      setOpacity(dot, thinking ? 0.3 + 0.7 * Math.max(0, Math.sin(t * 8 - i * 1.1)) : 0);
    }
    const result = easeOut(segment(t, 12.2, 13.1));
    setOpacity(node("provider-result"), result);
    setStyle(node("provider-result"), "transform", `translateY(${round2((1 - result) * 7)}px)`);

    const reply = node("reply");
    if (t >= 12.75 && t < 15.1) {
      const progress = easeInOut(segment(t, 12.75, 14.75));
      const start: [number, number] = [722, 220];
      const end: [number, number] = [150, 245];
      const [x, y] = bezier(start, end, 55, progress);
      place(reply, x, y, lerp(6, 0, progress), lerp(0.52, 0.78, progress), 1 - segment(t, 14.8, 15.1));
      drawTrail([start[0], start[1], end[0], end[1], progress], "#52c41a");
    } else {
      setOpacity(reply, 0);
    }

    for (let i = 0; i < 3; i += 1) {
      const row = node(`report-row-${i}`);
      const reveal = easeOut(segment(t, 14.55 + i * 0.2, 14.85 + i * 0.2));
      setOpacity(row, reveal);
      setStyle(row, "transform", `translateY(${round2((1 - reveal) * 6)}px)`);
    }
    const check = easeBack(segment(t, 15.05, 15.55));
    setOpacity(node("report-check"), segment(t, 15.05, 15.3));
    setStyle(node("report-check"), "transform", `scale(${round2(0.35 + 0.65 * check)})`);
  };

  useEffect(() => {
    if (!opened) return;
    const frame = scanFrame(() => {
      cacheNodes();
      renderAt(timeRef.current);
    });
    return () => cancelScanFrame(frame);
  }, [opened]);

  useEffect(() => {
    if (!opened || !playing || !inView || !documentVisible) return;
    let frame = 0;
    let previous = 0;
    const tick = (now: number) => {
      if (!previous) previous = now;
      const delta = Math.min(0.05, (now - previous) / 1000);
      previous = now;
      timeRef.current = Math.min(DATA_EGRESS_DEMO_DURATION, timeRef.current + delta);
      renderAt(timeRef.current);
      if (timeRef.current >= DATA_EGRESS_DEMO_DURATION) {
        setPlaying(false);
        return;
      }
      frame = scanFrame(tick);
    };
    frame = scanFrame(tick);
    return () => cancelScanFrame(frame);
  }, [documentVisible, inView, opened, playing]);

  useEffect(() => {
    if (!opened || !reducedMotion) return;
    setPlaying(false);
    timeRef.current = DATA_EGRESS_DEMO_DURATION;
    activeStepRef.current = LAST_STEP;
    setActiveStep(LAST_STEP);
    const frame = scanFrame(() => {
      cacheNodes();
      renderAt(DATA_EGRESS_DEMO_DURATION);
    });
    return () => cancelScanFrame(frame);
  }, [opened, reducedMotion]);

  const toggleOpened = () => {
    if (opened) {
      setPlaying(false);
      setOpened(false);
      return;
    }
    const start = reducedMotion ? DATA_EGRESS_DEMO_DURATION : 0;
    timeRef.current = start;
    activeStepRef.current = stepIndexAt(start);
    setActiveStep(stepIndexAt(start));
    setPlaying(!reducedMotion);
    setOpened(true);
  };

  const togglePlaying = () => {
    if (timeRef.current >= DATA_EGRESS_DEMO_DURATION) {
      timeRef.current = 0;
      activeStepRef.current = 0;
      setActiveStep(0);
      cacheNodes();
      renderAt(0);
      setPlaying(true);
      return;
    }
    setPlaying((current) => !current);
  };

  const chooseStep = (index: number) => {
    const next = Math.max(0, Math.min(LAST_STEP, index));
    const time = DATA_EGRESS_DEMO_STEPS[next].at + 0.01;
    setPlaying(false);
    timeRef.current = time;
    activeStepRef.current = next;
    setActiveStep(next);
    cacheNodes();
    renderAt(time);
  };

  const current = DATA_EGRESS_DEMO_STEPS[activeStep];

  return (
    <section className="egress-demo" aria-labelledby="egress-demo-title">
      <button
        type="button"
        className="egress-demo-entry"
        aria-expanded={opened}
        aria-controls="egress-demo-panel"
        onClick={toggleOpened}
      >
        <span className="egress-demo-entry-icon" aria-hidden="true">
          <SafetyCertificateOutlined />
        </span>
        <span className="egress-demo-entry-copy">
          <span className="egress-demo-entry-title" id="egress-demo-title">
            数据出境与脱敏原理演示
          </span>
          <span className="egress-demo-entry-sub">跟随一封分析信件，完整走一遍本机脱敏与模型外发</span>
        </span>
        <span className="egress-demo-entry-meta">0:18</span>
        <span className="egress-demo-entry-caret" aria-hidden="true" />
      </button>

      {opened ? (
        <div className="egress-demo-panel" id="egress-demo-panel" ref={panelRef}>
          <div
            className="egress-demo-viewport"
            ref={viewportRef}
            style={{ height: STAGE_HEIGHT * layout.scale }}
          >
            <div
              className={cx("egress-motion-stage", layout.scale < 1 && "is-compact")}
              ref={stageRef}
              style={{
                left: layout.offsetX,
                transform: `scale(${layout.scale})`,
                transformOrigin: "0 0"
              }}
              data-step={activeStep}
              data-phase="collect"
              aria-hidden="true"
            >
              <span className="egress-motion-lane egress-motion-lane-local">本机环境</span>
              <span className="egress-motion-lane egress-motion-lane-remote">模型服务</span>
              <span className="egress-motion-boundary">
                <span>网络边界</span>
              </span>

              <article className="egress-motion-source">
                <header>
                  <span className="egress-motion-node-icon">
                    <DatabaseOutlined />
                  </span>
                  <span>
                    <strong>压测记录</strong>
                    <small>Manager 本机</small>
                  </span>
                </header>
                <div className="egress-motion-source-rows">
                  <span data-anim="source-row-0"><em>结果统计</em><strong>P95 423 ms</strong></span>
                  <span data-anim="source-row-1"><em>日志切片</em><code>Authorization: sk-demo-****</code></span>
                  <span data-anim="source-row-2"><em>客户端</em><code>devFp: ftq-demo</code></span>
                  <span data-anim="source-row-3"><em>可疑点</em><strong>认证失败集中</strong></span>
                </div>
              </article>

              <div className="egress-motion-agent">
                <span className="egress-motion-agent-ring" />
                <svg viewBox="0 0 160 200" className="egress-motion-agent-svg">
                  <g className="egress-motion-agent-float">
                    <line x1="80" y1="22" x2="80" y2="8" stroke="#1677ff" strokeWidth="3" strokeLinecap="round" />
                    <circle cx="80" cy="7" r="5" fill="#52c41a" />
                    <path
                      d="M80 28C118 42 132 50 132 80v58c0 28-26 44-52 53-26-9-52-25-52-53V80c0-30 14-38 52-52Z"
                      fill="#1677ff"
                    />
                    <path
                      d="M80 39c29 11 40 17 40 41v55c0 20-18 33-40 42-22-9-40-22-40-42V80c0-24 11-30 40-41Z"
                      fill="#eaf3ff"
                    />
                    <circle cx="80" cy="87" r="37" fill="#ffffff" stroke="#cfe3ff" strokeWidth="2" />
                    <g className="egress-motion-agent-eyes" fill="#0958d9">
                      <ellipse cx="65" cy="86" rx="4.5" ry="6" />
                      <ellipse cx="95" cy="86" rx="4.5" ry="6" />
                    </g>
                    <path d="M67 103c8 7 18 7 26 0" fill="none" stroke="#0958d9" strokeWidth="3" strokeLinecap="round" />
                    <path
                      d="M63 139c5-13 12-20 17-20s12 7 17 20c-5 9-10 14-17 18-7-4-12-9-17-18Z"
                      fill="#1677ff"
                      opacity=".92"
                    />
                    <circle cx="80" cy="146" r="7" fill="none" stroke="#ffffff" strokeWidth="2.5" />
                    <path d="M77 143l2 2 4-5" fill="none" stroke="#ffffff" strokeWidth="2.2" strokeLinecap="round" />
                    <rect x="17" y="91" width="17" height="42" rx="8" fill="#1677ff" />
                    <rect x="126" y="91" width="17" height="42" rx="8" fill="#1677ff" />
                  </g>
                </svg>
                <span className="egress-motion-agent-status" ref={agentStatusRef}>等待证据</span>
              </div>

              <div className="egress-motion-dock">
                <span>本机处理区</span>
              </div>

              <div className="egress-motion-letter" data-anim="paper">
                <div className="egress-motion-letter-head">
                  <span>AI 分析请求</span>
                  <small>待发送上下文</small>
                </div>
                {[
                  ["Account", "yetone@example.com", "[REDACTED-EMAIL]"],
                  ["Token", "Bearer sk-demo-****", "[REDACTED]"],
                  ["Device", "ftq-demo", "[REDACTED-ID]"]
                ].map(([label, real, code], index) => (
                  <div className="egress-motion-letter-row" key={label}>
                    <span>{label}</span>
                    <span className="egress-motion-slot">
                      <span className="egress-motion-slot-hole" data-anim={`paper-hole-${index}`} />
                      <code className="egress-motion-real" data-anim={`paper-real-${index}`}>{real}</code>
                      <code className="egress-motion-code" data-anim={`paper-code-${index}`}>{code}</code>
                    </span>
                  </div>
                ))}
                <span className="egress-motion-letter-seal" data-anim="paper-seal">LOCAL REDACTED</span>
              </div>

              <span className="egress-motion-scanner" data-anim="scanner" />

              <span className="egress-motion-token" data-anim="token-0">sk-demo</span>
              <span className="egress-motion-token" data-anim="token-1">devFp</span>
              <span className="egress-motion-token" data-anim="token-2">email</span>

              <article className="egress-motion-provider">
                <header>
                  <span className="egress-motion-node-icon is-remote">
                    <CloudServerOutlined />
                  </span>
                  <span>
                    <strong>模型服务</strong>
                    <small>远程，不在你的电脑上</small>
                  </span>
                </header>
                <div className="egress-motion-provider-payload" data-anim="provider-payload">
                  <span>收到的信件</span>
                  <code>Account: [REDACTED-EMAIL]</code>
                  <code>Token: [REDACTED]</code>
                  <code>Device: [REDACTED-ID]</code>
                </div>
                <div className="egress-motion-thinking">
                  <span>正在分析</span>
                  <i data-anim="provider-dot-0" />
                  <i data-anim="provider-dot-1" />
                  <i data-anim="provider-dot-2" />
                </div>
                <div className="egress-motion-provider-result" data-anim="provider-result">
                  <span><RobotOutlined /> 诊断建议</span>
                  <p>认证阶段错误集中，建议核对 Token 续存与策略下发时序。</p>
                  <strong>数据质量充分 · 风险归因：认证链路</strong>
                </div>
              </article>

              <article className="egress-motion-report">
                <header>
                  <span className="egress-motion-node-icon is-success">
                    <FileTextOutlined />
                  </span>
                  <span>
                    <strong>评估报告</strong>
                    <small>写回本机记录</small>
                  </span>
                  <span className="egress-motion-report-check" data-anim="report-check">✓</span>
                </header>
                <div>
                  <span data-anim="report-row-0"><em>数据质量</em><strong>充分</strong></span>
                  <span data-anim="report-row-1"><em>风险归因</em><strong>认证链路</strong></span>
                  <span data-anim="report-row-2"><em>优化建议</em><strong>3 项</strong></span>
                </div>
              </article>

              <div className="egress-motion-reply" data-anim="reply">
                <span><RobotOutlined /> 模型分析</span>
                <p>认证错误集中，建议检查 Token 续存。</p>
                <small>已生成 3 项建议</small>
              </div>

              {Array.from({ length: 8 }, (_, index) => (
                <i className="egress-motion-trail" data-anim={`trail-${index}`} key={index} />
              ))}
            </div>
          </div>

          <div className="egress-demo-caption" aria-live="polite">
            <span className="egress-demo-caption-index">
              {activeStep + 1}/{DATA_EGRESS_DEMO_STEPS.length}
            </span>
            <div>
              <h4>{current.title}</h4>
              <p>{current.detail}</p>
            </div>
          </div>

          <div className="egress-demo-controls">
            <button
              type="button"
              className="egress-demo-play"
              onClick={togglePlaying}
              title={playing ? "暂停演示" : "播放演示"}
              aria-label={playing ? "暂停演示" : "播放演示"}
            >
              {playing ? <PauseOutlined /> : <CaretRightOutlined />}
            </button>
            <input
              ref={progressRef}
              className="egress-demo-range"
              type="range"
              min={0}
              max={1000}
              step={1}
              defaultValue={0}
              aria-label="演示进度"
              onChange={(event) => {
                const time = (Number(event.currentTarget.value) / 1000) * DATA_EGRESS_DEMO_DURATION;
                setPlaying(false);
                timeRef.current = time;
                cacheNodes();
                renderAt(time);
              }}
            />
            <span className="egress-demo-progress-text" ref={timeLabelRef}>0:00</span>
            {reducedMotion ? <span className="egress-demo-motion-note">已减少动效</span> : null}
          </div>

          <div className="egress-demo-step-list" aria-label="演示步骤">
            {DATA_EGRESS_DEMO_STEPS.map((item, index) => (
              <button
                type="button"
                key={item.title}
                className={cx(index === activeStep && "is-current", index < activeStep && "is-done")}
                aria-current={index === activeStep ? "step" : undefined}
                onClick={() => chooseStep(index)}
              >
                <span>{index + 1}</span>
                {item.short}
              </button>
            ))}
          </div>

          <p className="egress-demo-footnote">
            演示使用虚构数据，不发起网络请求；实际外发范围以当前配置和脱敏规则为准。
          </p>
        </div>
      ) : null}
    </section>
  );
}
