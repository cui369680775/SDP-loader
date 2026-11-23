import { useRef, useState, type ReactNode } from "react";
import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  CloudServerOutlined,
  DatabaseOutlined,
  DesktopOutlined,
  MonitorOutlined,
  ReadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  ThunderboltOutlined
} from "@ant-design/icons";
import { Button, Tag } from "antd";
import { useAppShellJmxV5Context } from "./AppShellJmxV5Context";
import {
  GUIDE_SCENE_DURATIONS,
  GuideFlowAnimation,
  type GuideSceneKind
} from "./GuideFlowAnimation";

type GuideAction = "environment" | "seed" | "agent" | "monitoring" | "run" | "ai";

type GuideInstruction = {
  title: string;
  detail: string;
};

type GuideChapter = {
  id: string;
  nav: string;
  title: string;
  goal: string;
  icon: ReactNode;
  instructions: GuideInstruction[];
  note: string;
  expected: string;
  action: GuideAction;
  actionLabel: string;
  animation: GuideSceneKind;
};

const GUIDE_CHAPTERS: GuideChapter[] = [
  {
    id: "environment",
    nav: "测试环境",
    title: "先配置一个可用的测试环境",
    goal: "让 GUI、Manager 和被测 SDP 控制层指向同一个环境，后续铺底、压测和监控都会复用这份配置。",
    icon: <CloudServerOutlined />,
    instructions: [
      {
        title: "打开环境配置",
        detail: "进入「测试准备 → 测试环境」，选择已有环境或新增一个环境。"
      },
      {
        title: "填写控制层地址",
        detail: "选择 HTTP/HTTPS，填写 IP 或域名、控制层端口和管理平台端口；自签名证书可勾选跳过 TLS 校验。"
      },
      {
        title: "配置账号数据",
        detail: "上传 CSV 或填写执行端路径。账号数据会用于接口调试、铺底数据和压测。"
      },
      {
        title: "应用到执行配置",
        detail: "修改后点击「应用到执行配置」。仅编辑字段不会自动替换当前正在使用的配置。"
      }
    ],
    note: "Agent 必须能访问控制层地址。CSV 路径模式只在执行端读取，页面无法提前预览文件内容。",
    expected: "环境名称、控制层地址和「当前生效环境」提示保持一致。",
    action: "environment",
    actionLabel: "去配置测试环境",
    animation: "environment"
  },
  {
    id: "seed",
    nav: "铺底数据",
    title: "准备可复用的账号铺底数据",
    goal: "在正式压测前准备账号、设备和客户端上下文，避免每次测试临时生成、难以复盘的数据。",
    icon: <DatabaseOutlined />,
    instructions: [
      {
        title: "准备 CSV",
        detail: "CSV 至少准备 username 和 password；客户端专项还会使用 devId、设备信息、私网 IP 等字段。"
      },
      {
        title: "上传或配置路径",
        detail: "上传文件可供页面做字段体检；只填路径时，页面会等执行端启动后再读取。"
      },
      {
        title: "选择执行方式",
        detail: "选择本地托管 Agent 或指定 Agent，并根据管理端能力选择账号密码或 Bearer Token 登录。"
      },
      {
        title: "执行并核对结果",
        detail: "启动铺底后查看执行日志和 summary，确认用户数量、失败原因和可复用数据。"
      }
    ],
    note: "团队协作时优先上传 CSV。路径模式更适合执行端已有固定数据文件的环境。",
    expected: "字段体检通过，铺底任务完成，并生成了后续测试可用的用户数据。",
    action: "seed",
    actionLabel: "去创建铺底数据",
    animation: "seed"
  },
  {
    id: "agent",
    nav: "终端 Agent",
    title: "安装并确认 Agent 在线",
    goal: "让压测机接收 Manager 调度，执行控制层、业务访问、WireGuard 客户端和网络链路任务。",
    icon: <DesktopOutlined />,
    instructions: [
      {
        title: "进入终端管理",
        detail: "在「测试准备 → 终端管理」选择本地托管 Agent、远端 Agent 或 SSH 托管。"
      },
      {
        title: "安装运行文件",
        detail: "使用页面提供的安装包和安装命令，在线更新会先校验文件完整性。"
      },
      {
        title: "启动 Agent 服务",
        detail: "确认实际监听地址和端口，普通 HTTP 任务使用普通用户即可。"
      },
      {
        title: "检查在线状态和能力",
        detail: "确认心跳在线，并检查 iperf3、WireGuard、namespace 等当前专项所需能力。"
      }
    ],
    note: "WireGuard 客户端任务需要 Linux root 或 CAP_NET_ADMIN；只开放 SSH 的压测机可使用 SSH 托管。",
    expected: "Agent 在终端列表中显示在线，版本、监听端口和能力检测符合任务要求。",
    action: "agent",
    actionLabel: "去管理终端 Agent",
    animation: "agent"
  },
  {
    id: "monitoring",
    nav: "资源监控",
    title: "把资源曲线和压测结果放在一起看",
    goal: "在压测期间同步采集 CPU、内存、网络和磁盘指标，判断性能瓶颈是否来自资源侧。",
    icon: <MonitorOutlined />,
    instructions: [
      {
        title: "选择目标节点",
        detail: "为控制层、客户端或业务节点配置资源采集，明确每台机器由哪个 Agent 接收数据。"
      },
      {
        title: "选择采集方式",
        detail: "支持 Prometheus 和 Categraf。Categraf 需要绑定部署在被测机上的采集 Agent。"
      },
      {
        title: "启动采集",
        detail: "在压测开始前启动监控任务，确认采集覆盖度、样本时间和异常状态。"
      },
      {
        title: "关联分析",
        detail: "在结果和 AI 评估中同时查看压测指标与资源曲线，避免只凭单一 TPS 判断瓶颈。"
      }
    ],
    note: "跨机回传必须使用采集端可达的 Agent 地址和实际监听端口，页面展示的隧道地址不一定适合远端采集。",
    expected: "监控任务运行中，节点覆盖完整，资源曲线与压测时间窗口重叠。",
    action: "monitoring",
    actionLabel: "去配置资源监控",
    animation: "monitoring"
  },
  {
    id: "run",
    nav: "压测执行",
    title: "配置并执行一次专项压测",
    goal: "从接口库或场景库形成执行计划，由 Manager 分片下发到 Agent，并持续收集任务状态与结果。",
    icon: <ThunderboltOutlined />,
    instructions: [
      {
        title: "选择专项",
        detail: "控制器、业务访问、客户端、网络链路和真实业务场景分别使用不同执行器与参数。"
      },
      {
        title: "选择接口或场景",
        detail: "控制层和业务访问从对应接口库、场景库选择；客户端和链路专项先配置拓扑与目标。"
      },
      {
        title: "设置负载",
        detail: "填写并发、梯度、持续时间、数据分片和失败策略，再运行预检。"
      },
      {
        title: "启动并观察",
        detail: "任务会按 Agent 权重分片执行，页面展示阶段、成功率、错误和原始结果。"
      }
    ],
    note: "本页用控制器专项作为示例。目标验收结论必须来自实测证据，不能用计划并发或 HTTP TPS 代替。",
    expected: "所有 Agent 分片状态清楚，任务完成后能看到结果总览、阶段趋势和错误归因。",
    action: "run",
    actionLabel: "去配置控制器专项",
    animation: "run"
  },
  {
    id: "ai",
    nav: "AI 智辅",
    title: "用 AI 解释结果，再继续诊断",
    goal: "AI 智能评估负责解释已有压测结果，AI 智能诊断负责对话式排查运行环境、日志和诊断工具。",
    icon: <RobotOutlined />,
    instructions: [
      {
        title: "接入模型",
        detail: "在 AI 智能评估中填写 Base URL、模型名和 API Key，并先测试连接。"
      },
      {
        title: "选择压测记录",
        detail: "勾选一条已落盘结果作为评估对象，可补充本次测试背景和重点关注项。"
      },
      {
        title: "保持发送前脱敏",
        detail: "默认会在本机替换 Token、密钥、设备指纹、用户标识、手机号和邮箱，再发送给模型。"
      },
      {
        title: "阅读建议并继续诊断",
        detail: "AI 评估给出证据链和改进建议；需要检查环境或工具时，再进入 AI 智能诊断。"
      }
    ],
    note: "AI 只负责解释和辅助排查，容量验收结论仍由规则引擎和实测证据给出。AI 智能诊断复用同一份 LLM 配置。",
    expected: "得到带证据链的评估建议，并能判断下一步是优化压测配置、检查环境，还是继续用 AI 诊断。",
    action: "ai",
    actionLabel: "去 AI 智能评估",
    animation: "ai"
  }
];

export function AppUsageGuideView() {
  const [activeIndex, setActiveIndex] = useState(0);
  const contentRef = useRef<HTMLElement>(null);
  const {
    setView,
    setRunDomain,
    setAssetMode,
    setControlWorkStep
  } = useAppShellJmxV5Context();

  const current = GUIDE_CHAPTERS[activeIndex];
  const progress = ((activeIndex + 1) / GUIDE_CHAPTERS.length) * 100;

  const selectChapter = (index: number) => {
    setActiveIndex(index);
    window.requestAnimationFrame(() => {
      contentRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    });
  };

  const openCurrentTarget = () => {
    switch (current.action) {
      case "environment":
        setView("environment");
        return;
      case "seed":
        setView("seed");
        return;
      case "agent":
        setAssetMode("none");
        setRunDomain("env");
        setView("run");
        return;
      case "monitoring":
        setView("monitoring");
        return;
      case "run":
        setAssetMode("none");
        setRunDomain("control");
        setControlWorkStep("execution");
        setView("run");
        return;
      case "ai":
        setView("aiAssessment");
        return;
    }
  };

  return (
    <div className="usage-guide">
      <header className="usage-guide-hero">
        <div className="usage-guide-hero-copy">
          <span className="usage-guide-kicker"><ReadOutlined /> 新手使用向导</span>
          <h2>从测试环境到 AI 诊断，走完一次完整压测</h2>
          <p>按顺序阅读六章，每章先用文字说明操作，再用短动画展示数据如何流动。所有示例均为教学模式，不会修改当前配置。</p>
        </div>
        <div className="usage-guide-progress">
          <strong>{activeIndex + 1}/{GUIDE_CHAPTERS.length}</strong>
          <span>当前章节</span>
          <div className="usage-guide-progress-bar">
            <i style={{ width: `${progress}%` }} />
          </div>
          <small>建议首次使用时按顺序完成</small>
        </div>
      </header>

      <div className="usage-guide-layout">
        <nav className="usage-guide-rail" aria-label="使用向导章节">
          {GUIDE_CHAPTERS.map((chapter, index) => (
            <button
              type="button"
              key={chapter.id}
              className={[
                index === activeIndex && "is-current",
                index < activeIndex && "is-done"
              ].filter(Boolean).join(" ")}
              aria-current={index === activeIndex ? "step" : undefined}
              onClick={() => selectChapter(index)}
            >
              <span className="usage-guide-rail-icon">{chapter.icon}</span>
              <span className="usage-guide-rail-copy">
                <strong>{index + 1}. {chapter.nav}</strong>
                <small>{index < activeIndex ? "已阅读" : index === activeIndex ? "正在查看" : "待阅读"}</small>
              </span>
              <span className="usage-guide-rail-chevron">›</span>
            </button>
          ))}
        </nav>

        <main className="usage-guide-content" ref={contentRef}>
          <div className="usage-guide-chapter-head">
            <div>
              <Tag color="blue">第 {activeIndex + 1} 章</Tag>
              <h3>{current.title}</h3>
              <p>{current.goal}</p>
            </div>
            <div className="usage-guide-chapter-aside">
              <span className="usage-guide-chapter-icon">{current.icon}</span>
              <Button size="small" type="primary" onClick={openCurrentTarget}>
                {current.actionLabel}
              </Button>
            </div>
          </div>

          <ol className="usage-guide-instructions">
            {current.instructions.map((instruction, index) => (
              <li key={instruction.title}>
                <span>{index + 1}</span>
                <div>
                  <strong>{instruction.title}</strong>
                  <p>{instruction.detail}</p>
                </div>
              </li>
            ))}
          </ol>

          <section className="usage-guide-animation" aria-label={`${current.nav}动画演示`}>
            <div className="usage-guide-animation-head">
              <div>
                <strong><ThunderboltOutlined /> 动态流程演示</strong>
                <span>点击播放查看完整流程，也可以直接选择阶段</span>
              </div>
              <Tag>约 {Math.round(GUIDE_SCENE_DURATIONS[current.animation])} 秒</Tag>
            </div>
            <GuideFlowAnimation key={current.id} scene={current.animation} />
          </section>

          <div className="usage-guide-note">
            <SafetyCertificateOutlined />
            <div>
              <strong>使用时注意</strong>
              <p>{current.note}</p>
            </div>
          </div>

          <div className="usage-guide-expected">
            <span>完成标志</span>
            <strong>{current.expected}</strong>
          </div>

          <div className="usage-guide-actions">
            <Button
              icon={<ArrowLeftOutlined />}
              disabled={activeIndex === 0}
              onClick={() => selectChapter(activeIndex - 1)}
            >
              上一章
            </Button>
            <span className="usage-guide-actions-spacer" />
            {current.action === "ai" ? (
              <Button onClick={() => setView("aiDiagnostics")}>去 AI 智能诊断</Button>
            ) : null}
            <Button type="primary" onClick={openCurrentTarget}>
              {current.actionLabel}
            </Button>
            {activeIndex < GUIDE_CHAPTERS.length - 1 ? (
              <Button icon={<ArrowRightOutlined />} onClick={() => selectChapter(activeIndex + 1)}>
                下一章
              </Button>
            ) : (
              <Button onClick={() => selectChapter(0)}>从头再看</Button>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
