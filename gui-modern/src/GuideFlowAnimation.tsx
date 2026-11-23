import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  CaretRightOutlined,
  CloudServerOutlined,
  DatabaseOutlined,
  DesktopOutlined,
  FileTextOutlined,
  MonitorOutlined,
  PauseOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  ThunderboltOutlined
} from "@ant-design/icons";

export type GuideSceneKind = "environment" | "seed" | "agent" | "monitoring" | "run" | "ai";

type GuideSceneStep = {
  at: number;
  title: string;
  detail: string;
};

export const GUIDE_SCENE_DURATIONS: Record<GuideSceneKind, number> = {
  environment: 10,
  seed: 10.5,
  agent: 10,
  monitoring: 11,
  run: 12,
  ai: 12
};

const GUIDE_SCENE_STEPS: Record<GuideSceneKind, GuideSceneStep[]> = {
  environment: [
    { at: 0, title: "读取当前环境", detail: "先确认正在编辑的环境和当前执行配置。" },
    { at: 2, title: "填写控制层地址", detail: "协议、主机和端口共同组成控制面接入点。" },
    { at: 4, title: "补充账号与 CSV", detail: "账号数据会供接口调试、铺底和压测复用。" },
    { at: 6, title: "应用到执行配置", detail: "编辑字段不会自动生效，需要主动应用。" },
    { at: 8, title: "环境已经生效", detail: "新任务会使用这份环境，当前控制层连接正常。" }
  ],
  seed: [
    { at: 0, title: "准备账号 CSV", detail: "检查用户名、密码和客户端字段是否齐全。" },
    { at: 2, title: "上传并读取文件", detail: "上传 CSV 后页面才能预览内容和执行字段体检。" },
    { at: 4, title: "执行字段体检", detail: "缺失字段会在铺底前暴露，而不是等到任务失败。" },
    { at: 6, title: "启动铺底任务", detail: "铺底任务会在本地或远端 Agent 上执行。" },
    { at: 8.5, title: "账号数据已就绪", detail: "查看 summary 后即可把这批账号用于正式压测。" }
  ],
  agent: [
    { at: 0, title: "选择 Agent 接入方式", detail: "本地、远端或 SSH 托管适用于不同网络环境。" },
    { at: 2, title: "准备运行文件", detail: "安装或更新前会校验文件完整性和版本。" },
    { at: 4, title: "启动 Agent 服务", detail: "确认监听地址和端口，而不只是进程存在。" },
    { at: 6, title: "接收心跳与能力", detail: "检查 HTTP、iperf3、WireGuard 等专项能力。" },
    { at: 8, title: "Agent 已经在线", detail: "此时 Manager 才能向它下发铺底、压测或诊断任务。" }
  ],
  monitoring: [
    { at: 0, title: "选择目标节点", detail: "明确需要采集的是控制层、客户端还是业务节点。" },
    { at: 2.2, title: "配置采集端", detail: "填写 Prometheus 或 Categraf 的实际回传地址。" },
    { at: 4.4, title: "启动采集任务", detail: "先启动监控，再启动压测，确保时间窗口重叠。" },
    { at: 6.6, title: "接收资源样本", detail: "CPU、内存、网络和磁盘数据持续回传。" },
    { at: 8.8, title: "资源数据已关联", detail: "压测结果可以与同一时间段的资源曲线一起分析。" }
  ],
  run: [
    { at: 0, title: "选择专项与场景", detail: "示例使用控制器专项和登录完整链路场景。" },
    { at: 2.4, title: "设置并发与时长", detail: "填写并发、梯度和持续时间，并选择执行 Agent。" },
    { at: 4.8, title: "执行启动预检", detail: "环境、Agent、账号和场景会在启动前检查。" },
    { at: 7.2, title: "Agent 分片执行", detail: "Manager 按 Agent 权重拆分任务并持续收集状态。" },
    { at: 9.6, title: "结果已经落盘", detail: "总览、阶段趋势、失败样本和报告数据均已生成。" }
  ],
  ai: [
    { at: 0, title: "选择压测记录", detail: "AI 只读取已经落盘的结果、监控和日志证据。" },
    { at: 2.4, title: "组装评估上下文", detail: "结果统计、可疑点和必要日志进入分析上下文。" },
    { at: 4.8, title: "在本机完成脱敏", detail: "Token、密钥、设备指纹、账号和邮箱先被替换。" },
    { at: 7.2, title: "模型生成评估建议", detail: "模型基于脱敏上下文归纳风险和优化方向。" },
    { at: 9.6, title: "结果写回本机报告", detail: "建议回到压测记录，必要时再进入 AI 智能诊断。" }
  ]
};

const STAGE_WIDTH = 900;
const STAGE_HEIGHT = 400;
const MAX_SCALE = 1.22;

const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const easeOut = (progress: number) => 1 - Math.pow(1 - progress, 3);
const round2 = (value: number) => Math.round(value * 100) / 100;

function stepIndexAt(scene: GuideSceneKind, time: number) {
  const steps = GUIDE_SCENE_STEPS[scene];
  let index = 0;
  for (let i = 0; i < steps.length; i += 1) {
    if (time >= steps[i].at) index = i;
  }
  return index;
}

function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function requestGuideFrame(callback: FrameRequestCallback) {
  if (typeof requestAnimationFrame === "function") return requestAnimationFrame(callback);
  return window.setTimeout(() => callback(performance.now()), 16);
}

function cancelGuideFrame(frame: number) {
  if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
  else window.clearTimeout(frame);
}

function SceneCard({
  title,
  subtitle,
  icon,
  className,
  children
}: {
  title: string;
  subtitle?: string;
  icon: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <article className={`guide-scene-card ${className || ""}`}>
      <header>
        <span className="guide-scene-card-icon">{icon}</span>
        <span>
          <strong>{title}</strong>
          {subtitle ? <small>{subtitle}</small> : null}
        </span>
      </header>
      {children}
    </article>
  );
}

function Kv({
  label,
  value,
  on,
  mono
}: {
  label: string;
  value: ReactNode;
  on?: boolean;
  mono?: boolean;
}) {
  return (
    <div className={["guide-scene-kv", on && "is-on", mono && "is-mono"].filter(Boolean).join(" ")}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function Check({
  children,
  on,
  tone = "success"
}: {
  children: ReactNode;
  on: boolean;
  tone?: "success" | "warning";
}) {
  return (
    <span className={`guide-scene-check ${on ? "is-on" : ""} is-${tone}`}>
      <i>{on ? "✓" : "·"}</i>
      {children}
    </span>
  );
}

function FakeButton({ children, on, done }: { children: ReactNode; on: boolean; done?: boolean }) {
  return (
    <span className={`guide-scene-button ${on ? "is-on" : ""} ${done ? "is-done" : ""}`}>
      {done ? "✓ " : ""}
      {children}
    </span>
  );
}

function EnvironmentScene({ step }: { step: number }) {
  const addressFilled = step >= 1;
  const csvFilled = step >= 2;
  const applied = step >= 3;
  const done = step >= 4;
  return (
    <div className="guide-scene-two-col environment-scene">
      <SceneCard title="测试环境" subtitle="编辑配置" icon={<CloudServerOutlined />}>
        <Kv label="环境名称" value="默认测试环境" on />
        <div className={addressFilled ? "guide-scene-address is-on" : "guide-scene-address"}>
          <span>HTTPS</span>
          <strong>{addressFilled ? "192.168.91.243" : "IP 或域名"}</strong>
          <span>{addressFilled ? "60001" : "端口"}</span>
        </div>
        <Kv label="管理平台端口" value="65443" on={addressFilled} mono />
        <div className={addressFilled ? "guide-scene-toggle is-on" : "guide-scene-toggle"}>
          <i>{addressFilled ? "✓" : ""}</i>
          跳过 TLS 校验
        </div>
        <Kv label="账号数据" value={csvFilled ? "users_base_info.csv" : "未选择 CSV"} on={csvFilled} />
        <FakeButton on={applied} done={done}>
          {done ? "已应用" : "应用到执行配置"}
        </FakeButton>
      </SceneCard>

      <div className={applied ? "guide-scene-link is-on" : "guide-scene-link"}>
        <i />
        <span>{applied ? "应用" : "等待"}</span>
      </div>

      <SceneCard
        title="当前执行配置"
        subtitle="后续任务读取这份配置"
        icon={<SafetyCertificateOutlined />}
        className={done ? "is-complete" : ""}
      >
        <div className={done ? "guide-scene-result is-on" : "guide-scene-result"}>
          <span className="guide-scene-result-dot" />
          <div>
            <strong>{done ? "环境已生效" : "等待应用"}</strong>
            <small>{done ? "https://192.168.91.243:60001" : "编辑中的值尚未用于新任务"}</small>
          </div>
        </div>
        <div className="guide-scene-mini-grid">
          <Kv label="环境" value="默认测试环境" on={done} />
          <Kv label="控制层" value={done ? "连接正常" : "未校验"} on={done} />
          <Kv label="CSV" value={done ? "已关联" : "-"} on={done} />
        </div>
      </SceneCard>
    </div>
  );
}

function SeedScene({ step }: { step: number }) {
  const loaded = step >= 1;
  const checked = step >= 2;
  const running = step >= 3;
  const done = step >= 4;
  const progress = running ? (done ? 100 : 68) : 0;
  return (
    <div className="guide-scene-seed">
      <SceneCard title="users_base_info.csv" subtitle="账号与设备数据" icon={<FileTextOutlined />}>
        <div className="guide-scene-table">
          <div className="guide-scene-table-head">
            <span>username</span>
            <span>password</span>
            <span>devId</span>
          </div>
          {["user-001", "user-002", "user-003"].map((user) => (
            <div className="guide-scene-table-row" key={user}>
              <span>{user}</span>
              <span>••••••</span>
              <span>{user.replace("user", "dev")}</span>
            </div>
          ))}
        </div>
        <div className={loaded ? "guide-scene-file is-on" : "guide-scene-file"}>
          <i>{loaded ? "✓" : "↑"}</i>
          <span>{loaded ? "文件已上传，共 3 行示例" : "点击上传 CSV 或填写执行端路径"}</span>
        </div>
      </SceneCard>

      <SceneCard title="字段体检" subtitle="铺底前检查" icon={<SafetyCertificateOutlined />}>
        <Check on={loaded}>username</Check>
        <Check on={checked}>password</Check>
        <Check on={checked}>devId / 设备信息</Check>
        <Check on={checked}>ipPrivate / ipPublic</Check>
        <div className={checked ? "guide-scene-inline-status is-on" : "guide-scene-inline-status"}>
          {checked ? "字段完整，可以开始铺底" : "等待字段检查"}
        </div>
      </SceneCard>

      <div className="guide-scene-bottom">
        <FakeButton on={checked} done={done}>
          {done ? "铺底完成" : running ? "铺底执行中" : "开始铺底"}
        </FakeButton>
        <div className="guide-scene-progress">
          <i style={{ width: `${progress}%` }} />
        </div>
        <span>{done ? "成功 100 / 失败 0" : running ? "Agent 正在创建账号数据" : "尚未执行"}</span>
      </div>
    </div>
  );
}

function AgentScene({ step }: { step: number }) {
  const downloaded = step >= 1;
  const started = step >= 2;
  const capabilities = step >= 3;
  const online = step >= 4;
  return (
    <div className="guide-scene-three-col agent-scene">
      <SceneCard title="安装方式" subtitle="Linux 远端 Agent" icon={<DesktopOutlined />}>
        <div className="guide-scene-command">curl -fsSL manager/install.sh</div>
        <Kv label="监听地址" value=":18080" on={started} mono />
        <div className="guide-scene-progress">
          <i style={{ width: downloaded ? (started ? "100%" : "72%") : "0%" }} />
        </div>
        <small className="guide-scene-small">
          {downloaded ? (started ? "文件校验完成" : "正在下载运行文件") : "等待安装"}
        </small>
      </SceneCard>

      <SceneCard title="quic-remote-agent" subtitle="服务状态" icon={<DesktopOutlined />}>
        <div className="guide-scene-terminal">
          <span className={started ? "is-on" : ""}>$ ./install.sh --listen :18080</span>
          <span className={started ? "is-on" : ""}>service started</span>
          <span className={online ? "is-on" : ""}>heartbeat sent · manager accepted</span>
        </div>
        <div className={online ? "guide-scene-result is-on" : "guide-scene-result"}>
          <span className="guide-scene-result-dot" />
          <div>
            <strong>{online ? "Agent 在线" : started ? "等待心跳" : "服务未启动"}</strong>
            <small>{online ? "192.0.2.28 · v0.6.11" : "尚未收到 Manager 心跳确认"}</small>
          </div>
        </div>
      </SceneCard>

      <SceneCard title="能力检测" subtitle="按专项检查" icon={<SafetyCertificateOutlined />}>
        <Check on={capabilities}>HTTP 任务</Check>
        <Check on={capabilities}>iperf3 链路测试</Check>
        <Check on={capabilities}>WireGuard / namespace</Check>
        <Check on={capabilities}>CAP_NET_ADMIN</Check>
      </SceneCard>
    </div>
  );
}

function MonitoringScene({ step }: { step: number }) {
  const selected = step >= 0;
  const configured = step >= 1;
  const running = step >= 2;
  const sampling = step >= 3;
  const correlated = step >= 4;
  return (
    <div className="guide-scene-monitor">
      <SceneCard title="资源监控" subtitle="节点与采集方式" icon={<MonitorOutlined />}>
        <Kv label="目标节点" value="controller-01" on={selected} />
        <Kv label="采集端" value="Categraf → Agent" on={configured} />
        <Kv label="回传地址" value="192.0.2.28:18080" on={configured} mono />
        <FakeButton on={configured} done={correlated}>
          {correlated ? "监控运行中" : running ? "采集中" : "启动采集"}
        </FakeButton>
      </SceneCard>

      <SceneCard
        title="资源趋势"
        subtitle="与压测时间窗口对齐"
        icon={<ThunderboltOutlined />}
        className={correlated ? "is-complete" : ""}
      >
        <svg className={sampling ? "guide-scene-chart is-drawing" : "guide-scene-chart"} viewBox="0 0 420 120">
          <path d="M8 94 C42 89 55 72 84 76 S134 88 160 61 S206 64 230 48 S276 55 302 35 S350 44 412 22" pathLength={1} />
        </svg>
        <div className="guide-scene-metric-strip">
          <span><small>CPU</small><strong>{sampling ? "68%" : "-"}</strong></span>
          <span><small>内存</small><strong>{sampling ? "4.2 GB" : "-"}</strong></span>
          <span><small>网络 RX</small><strong>{sampling ? "812 Mbps" : "-"}</strong></span>
          <span><small>丢包</small><strong>{sampling ? "0.02%" : "-"}</strong></span>
        </div>
      </SceneCard>
    </div>
  );
}

function RunScene({ step }: { step: number }) {
  const selected = step >= 0;
  const configured = step >= 1;
  const preflight = step >= 2;
  const running = step >= 3;
  const done = step >= 4;
  return (
    <div className="guide-scene-three-col run-scene">
      <SceneCard title="控制器专项" subtitle="执行配置" icon={<ThunderboltOutlined />}>
        <Kv label="场景" value="login_full_chain" on={selected} mono />
        <Kv label="并发" value="100" on={configured} />
        <Kv label="梯度" value="20 / 秒" on={configured} />
        <Kv label="持续" value="60 秒" on={configured} />
        <FakeButton on={preflight} done={done}>{done ? "执行完成" : running ? "压测运行中" : "启动预检"}</FakeButton>
      </SceneCard>

      <SceneCard title="执行阶段" subtitle="Manager → Agent" icon={<DesktopOutlined />}>
        <Check on={preflight}>环境与 Agent 预检</Check>
        <Check on={running}>任务分片下发</Check>
        <Check on={running}>持续采样与日志回传</Check>
        <Check on={done}>结果归一与落盘</Check>
        <div className="guide-scene-progress">
          <i style={{ width: done ? "100%" : running ? "72%" : preflight ? "28%" : "0%" }} />
        </div>
      </SceneCard>

      <SceneCard title="结果摘要" subtitle="控制器结果" icon={<FileTextOutlined />} className={done ? "is-complete" : ""}>
        <div className="guide-scene-result-big">
          <span>成功率</span>
          <strong>{done ? "99.8%" : "-"}</strong>
        </div>
        <Kv label="P95" value={done ? "423 ms" : "-"} on={done} mono />
        <Kv label="失败样本" value={done ? "2 条" : "-"} on={done} />
        <Kv label="结果状态" value={done ? "已写入历史" : "等待完成"} on={done} />
      </SceneCard>
    </div>
  );
}

function AiScene({ step }: { step: number }) {
  const selected = step >= 0;
  const collected = step >= 1;
  const masked = step >= 2;
  const analyzed = step >= 3;
  const done = step >= 4;
  return (
    <div className="guide-scene-ai">
      <div className="guide-scene-three-col">
        <SceneCard title="压测记录" subtitle="评估对象" icon={<DatabaseOutlined />}>
          <Kv label="任务" value="controller-20261109" on={selected} mono />
          <Kv label="结果" value={collected ? "已加载" : "未加载"} on={collected} />
          <Kv label="监控" value={collected ? "4 个节点" : "-"} on={collected} />
          <Kv label="日志" value={collected ? "错误切片 12 条" : "-"} on={collected} />
        </SceneCard>

        <SceneCard title="发送前脱敏" subtitle="本机执行" icon={<SafetyCertificateOutlined />}>
          <div className={masked ? "guide-scene-redact is-on" : "guide-scene-redact"}>
            <code>Authorization: Bearer sk-demo</code>
            <span>→</span>
            <code>[REDACTED]</code>
          </div>
          <div className={masked ? "guide-scene-redact is-on" : "guide-scene-redact"}>
            <code>devFp: ftq-demo</code>
            <span>→</span>
            <code>[REDACTED-ID]</code>
          </div>
          <Check on={masked}>模型只收到脱敏上下文</Check>
        </SceneCard>

        <SceneCard title="模型分析" subtitle="诊断建议" icon={<RobotOutlined />} className={done ? "is-complete" : ""}>
          <div className={analyzed ? "guide-scene-thinking is-on" : "guide-scene-thinking"}>
            <span>{analyzed ? "分析完成" : "等待脱敏上下文"}</span>
            <i /><i /><i />
          </div>
          <div className={done ? "guide-scene-ai-result is-on" : "guide-scene-ai-result"}>
            <strong>认证错误集中在 Token 续存</strong>
            <p>建议检查刷新间隔、策略下发时序和失败样本的会话状态。</p>
          </div>
        </SceneCard>
      </div>

      <div className={done ? "guide-scene-report-strip is-on" : "guide-scene-report-strip"}>
        <span>✓ 评估结果已写回本机记录</span>
        <span>数据质量：充分</span>
        <span>风险归因：认证链路</span>
        <span>优化建议：3 项</span>
      </div>
    </div>
  );
}

function SceneVisual({ scene, step }: { scene: GuideSceneKind; step: number }) {
  if (scene === "environment") return <EnvironmentScene step={step} />;
  if (scene === "seed") return <SeedScene step={step} />;
  if (scene === "agent") return <AgentScene step={step} />;
  if (scene === "monitoring") return <MonitoringScene step={step} />;
  if (scene === "run") return <RunScene step={step} />;
  return <AiScene step={step} />;
}

export function GuideFlowAnimation({ scene }: { scene: GuideSceneKind }) {
  const steps = GUIDE_SCENE_STEPS[scene];
  const duration = GUIDE_SCENE_DURATIONS[scene];
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [inView, setInView] = useState(true);
  const [documentVisible, setDocumentVisible] = useState(
    typeof document === "undefined" ? true : !document.hidden
  );
  const [layout, setLayout] = useState({ scale: 1, offsetX: 0 });
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);

  const viewportRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLElement>(null);
  const timeRef = useRef(0);
  const stepRef = useRef(0);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);

  useEffect(() => {
    if (!stageRef.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => setInView(entries[entries.length - 1]?.isIntersecting ?? true),
      { rootMargin: "80px 0px" }
    );
    observer.observe(stageRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const update = () => setDocumentVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  useEffect(() => {
    if (!viewportRef.current) return;
    const measure = () => {
      const width = viewportRef.current?.clientWidth || 0;
      if (!width) return;
      const scale = Math.min(MAX_SCALE, width / STAGE_WIDTH);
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
  }, []);

  const renderAt = (time: number) => {
    const t = clamp(time, 0, duration);
    const nextStep = stepIndexAt(scene, t);
    if (nextStep !== stepRef.current) {
      stepRef.current = nextStep;
      setStep(nextStep);
    }
    if (timelineRef.current) {
      timelineRef.current.style.width = `${round2((t / duration) * 100)}%`;
    }
  };

  useEffect(() => {
    if (!playing || !inView || !documentVisible) return;
    let frame = 0;
    let previous = 0;
    const tick = (now: number) => {
      if (!previous) previous = now;
      const delta = Math.min(0.05, (now - previous) / 1000);
      previous = now;
      timeRef.current = Math.min(duration, timeRef.current + delta);
      renderAt(timeRef.current);
      if (timeRef.current >= duration) {
        setPlaying(false);
        setCompleted(true);
        return;
      }
      frame = requestGuideFrame(tick);
    };
    frame = requestGuideFrame(tick);
    return () => cancelGuideFrame(frame);
  }, [documentVisible, duration, inView, playing, scene]);

  const startPlaying = () => {
    if (completed) {
      timeRef.current = 0;
      stepRef.current = 0;
      setStep(0);
      setCompleted(false);
      renderAt(0);
    }
    setPlaying(true);
  };

  const chooseStep = (index: number) => {
    const next = Math.max(0, Math.min(steps.length - 1, index));
    setPlaying(false);
    setCompleted(next === steps.length - 1);
    timeRef.current = steps[next].at + 0.01;
    stepRef.current = next;
    setStep(next);
    renderAt(timeRef.current);
  };

  const replay = () => {
    timeRef.current = 0;
    stepRef.current = 0;
    setStep(0);
    setCompleted(false);
    setPlaying(true);
    renderAt(0);
  };

  const current = steps[step];
  const statusText = playing ? "正在播放" : completed ? "演示完成" : reducedMotion ? "已暂停（减少动效）" : "已暂停";

  return (
    <div className="guide-flow">
      <div
        className="guide-flow-viewport"
        ref={viewportRef}
        style={{ height: STAGE_HEIGHT * layout.scale }}
      >
        <div
          className={`guide-scene ${layout.scale < 1 ? "is-compact" : ""}`}
          ref={stageRef}
          style={{
            left: layout.offsetX,
            transform: `scale(${layout.scale})`,
            transformOrigin: "0 0",
            "--guide-progress": `${(step / Math.max(1, steps.length - 1)) * 100}%`
          } as CSSProperties}
          aria-hidden="true"
        >
          <SceneVisual scene={scene} step={step} />
        </div>

        {!playing && !completed ? (
          <button
            type="button"
            className="guide-flow-center-play"
            onClick={startPlaying}
            aria-label="播放流程演示"
          >
            <span><CaretRightOutlined /></span>
            <strong>播放操作演示</strong>
            <small>查看本页操作如何完成</small>
          </button>
        ) : null}
        <span className={playing ? "guide-flow-live is-playing" : "guide-flow-live"}>
          <i />
          {statusText}
        </span>
      </div>

      <div className="guide-flow-statusbar">
        <span>步骤 {step + 1}/{steps.length}</span>
        <div className="guide-flow-timeline">
          <i ref={timelineRef} />
        </div>
        <span>{completed ? "已完成，不会自动循环" : playing ? "播放中" : "点击播放开始"}</span>
      </div>

      <div className="guide-flow-caption" aria-live="polite">
        <span>{step + 1}/{steps.length}</span>
        <div>
          <strong>{current.title}</strong>
          <p>{current.detail}</p>
        </div>
      </div>

      <div className="guide-flow-controls">
        <button
          type="button"
          className={playing ? "guide-flow-play is-playing" : "guide-flow-play"}
          aria-label={playing ? "暂停演示" : completed ? "重新播放" : "播放演示"}
          onClick={() => (playing ? setPlaying(false) : startPlaying())}
        >
          {playing ? <PauseOutlined /> : completed ? <ReloadOutlined /> : <CaretRightOutlined />}
          <span>{playing ? "暂停演示" : completed ? "重新播放" : "播放演示"}</span>
        </button>
        <button type="button" className="guide-flow-replay" onClick={replay}>
          <ReloadOutlined /> 从头播放
        </button>
        <div className="guide-flow-phases">
          {steps.map((item, index) => (
            <button
              type="button"
              key={item.title}
              className={index === step ? "is-current" : ""}
              aria-current={index === step ? "step" : undefined}
              onClick={() => chooseStep(index)}
            >
              {index + 1}. {item.title}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
