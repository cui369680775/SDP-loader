import { useMemo, useState } from "react";
import { Alert, Button, Collapse, Input, InputNumber, Select, Segmented, Space, Steps, Table, Tag, Typography } from "antd";
import { CheckCircleOutlined, CloudServerOutlined, ExperimentOutlined, SettingOutlined, StopOutlined } from "@ant-design/icons";
import type { Agent } from "./managerClient";
import type { TunnelTestConfig } from "./types";
import { useAppShellJmxV5Context } from "./AppShellJmxV5Context";
import { SPECIFICATION_PROFILES, specificationProfile, type SpecificationProfileId } from "./specification";
import { evaluateTunnelAcceptance } from "./acceptanceTask";
import { Field, FieldGrid, MetricGrid, MetricTile, Section, Stack } from "./ui/Layout";

type ServerMode = "auto" | "custom";

function agentName(agent: Agent): string {
  return agent.display_name || agent.label || agent.name || agent.host || agent.base_url || agent.id;
}

function phaseLabel(phase: string): string {
  return ({ idle: "未执行", starting: "准备中", running: "采样中", done: "已完成", failed: "失败", stopped: "已停止" } as Record<string, string>)[phase] || phase || "未执行";
}

function stateLabel(state: string): string {
  return ({ not_measured: "未测", running: "执行中", pass: "达标", fail: "未达标", inconclusive: "无法判断" } as Record<string, string>)[state] || state;
}

export function AcceptanceTaskView() {
  const {
    model,
    patchModel,
    setView,
    setResultSubView,
    pressureTestAgents,
    tunnelServerAgents,
    tunnelPhase,
    tunnelRunning,
    tunnelJobs,
    tunnelDisplayRows,
    tunnelLog,
    tunnelTiming,
    startTunnelTest,
    stopTunnelTest
  } = useAppShellJmxV5Context();
  const [profileId, setProfileId] = useState<SpecificationProfileId>(model.specification.profileId);
  const [serverMode, setServerMode] = useState<ServerMode>(model.tunnel.autoServerEnabled === false ? "custom" : "auto");
  const [protocol, setProtocol] = useState<"udp" | "tcp">(model.tunnel.protocol || "udp");
  const [durationSec, setDurationSec] = useState(Math.max(10, Number(model.tunnel.durationSec || 60)));
  const [parallel, setParallel] = useState(Math.max(1, Number(model.tunnel.parallel || 4)));
  const profile = specificationProfile(profileId);
  const targetMbps = profile.encryptedTrafficMinMbps;
  const remote = Boolean(model.run.remoteEnabled);
  const configuredClientIds = [...new Set((model.tunnel.clientAgentIds?.length ? model.tunnel.clientAgentIds : model.run.selectedAgentIds || []).filter(Boolean))];
  const serverAgentId = serverMode === "auto" ? (model.tunnel.serverAgentId || "") : "";
  const clientIds = configuredClientIds.filter((id) => id !== serverAgentId);
  const onlineClients = pressureTestAgents.filter((agent) => clientIds.includes(agent.id) && agent.status === "online");
  const serverAgent = tunnelServerAgents.find((agent) => agent.id === serverAgentId && agent.status === "online");
  const customServer = model.tunnel.server.trim();
  const executionAgentCount = remote ? onlineClients.length : 1;
  const perAgentTargetMbps = Math.ceil(targetMbps / Math.max(1, executionAgentCount));

  const taskResult = useMemo(() => evaluateTunnelAcceptance({
    profileId,
    phase: tunnelPhase,
    rows: (tunnelDisplayRows || []) as Array<{ jobId?: string; sentMbps?: unknown; receivedMbps?: unknown; status?: unknown; final?: boolean; error?: unknown }>
  }), [profileId, tunnelDisplayRows, tunnelPhase]);

  const readiness = [
    { label: "执行端", ok: !remote || onlineClients.length > 0, detail: remote ? `${onlineClients.length} 个在线客户端 Agent` : "使用本机托管 Agent" },
    {
      label: "Server",
      ok: serverMode === "auto" ? remote && Boolean(serverAgent) : Boolean(customServer),
      detail: serverMode === "auto"
        ? remote
          ? serverAgent ? agentName(serverAgent) : "请选择在线 Server Agent"
          : "本机自动 Server 会形成回环，规格验收需要独立的 Server"
        : customServer || "请填写隧道内可达的 iperf3 Server 地址"
    },
    {
      label: "测量口径",
      ok: true,
      detail: `${protocol.toUpperCase()} 接收侧保证线 ${targetMbps} Mbps，稳定采样 ${durationSec}s${executionAgentCount > 1 ? `，${executionAgentCount} 个执行端各发约 ${perAgentTargetMbps} Mbps` : ""}`
    }
  ];
  const canStart = !tunnelRunning && readiness.every((item) => item.ok);

  const patchTunnel = (next: Partial<TunnelTestConfig>) => {
    const tunnel = { ...model.tunnel, ...next };
    patchModel({
      ...model,
      specification: { ...model.specification, profileId },
      tunnel
    });
  };

  const startAcceptance = async () => {
    const nextTunnel: TunnelTestConfig = {
      ...model.tunnel,
      enabled: true,
      autoServerEnabled: serverMode === "auto",
      protocol,
      durationSec,
      parallel,
      bandwidth: protocol === "udp" ? `${perAgentTargetMbps}M` : model.tunnel.bandwidth,
      clientAgentIds: clientIds,
      serverAgentId,
      server: customServer
    };
    patchModel({ ...model, specification: { ...model.specification, enabled: true, profileId }, tunnel: nextTunnel });
    await startTunnelTest(nextTunnel);
  };

  const openAgentSetup = () => {
    setView("agents");
  };

  const openTunnelResult = () => {
    setView("result");
    setResultSubView("tunnel");
  };

  return (
    <div className="acceptance-task-page">
      <div className="acceptance-task-heading">
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>目标验收</Typography.Title>
          <Typography.Text type="secondary">从产品指标出发创建一次可解释的验收任务，工具负责执行链路检查、打流和结论汇总。</Typography.Text>
        </div>
        <Tag icon={<ExperimentOutlined />} color="blue">不需要手动穿插专项</Tag>
      </div>

      <Alert
        showIcon
        type="info"
        message="隧道吞吐验收"
        description="本任务验证规格保证线，并以 iperf3 接收侧最终汇总判定结果；它不把一次固定带宽测试冒充“最大值”。需要寻找峰值时，应使用独立的梯度探测任务。"
      />

      <Section title="1. 选择要验证的目标" description="只选择产品规格，实际的 iperf3 参数由任务模板自动带出。">
        <FieldGrid columns={2} minColumnWidth={280}>
          <Field label="规格 Profile">
            <Select
              value={profileId}
              style={{ width: "100%" }}
              options={Object.values(SPECIFICATION_PROFILES).map((item) => ({ label: item.name, value: item.id }))}
              onChange={(value) => {
                const next = value as SpecificationProfileId;
                setProfileId(next);
                patchModel({ ...model, specification: { ...model.specification, enabled: true, profileId: next } });
              }}
            />
          </Field>
          <Field label="本任务目标">
            <div className="acceptance-target-line">
              <strong>{targetMbps} Mbps</strong>
              <span>隧道内单方向加密吞吐保证线</span>
              {profile.encryptedTrafficPressureMbps ? <Tag color="orange">压力线 {profile.encryptedTrafficPressureMbps} Mbps 另行验证</Tag> : null}
            </div>
          </Field>
        </FieldGrid>
      </Section>

      <Section title="2. 确认测试路径" description="Server 地址必须命中 WireGuard 业务路由，不能用普通 Agent 管理地址代替；高级参数在下方折叠。">
        <FieldGrid columns={2} minColumnWidth={280}>
          <Field label="iperf3 Server">
            <Segmented
              block
              value={serverMode}
              options={[{ label: "自动 Server Agent", value: "auto" }, { label: "已有 Server", value: "custom" }]}
              onChange={(value) => {
                const next = value as ServerMode;
                setServerMode(next);
                patchTunnel({ autoServerEnabled: next === "auto", serverAgentId: next === "auto" ? model.tunnel.serverAgentId : "" });
              }}
            />
            {serverMode === "auto" ? (
              remote ? (
                <Select
                  style={{ width: "100%", marginTop: 8 }}
                  placeholder="选择 Server Agent"
                  value={model.tunnel.serverAgentId || undefined}
                  options={tunnelServerAgents.filter((agent) => agent.status === "online").map((agent) => ({ label: `${agentName(agent)} · ${agent.host || agent.base_url}`, value: agent.id }))}
                  onChange={(value) => patchTunnel({ serverAgentId: value, clientAgentIds: configuredClientIds.filter((id) => id !== value) })}
                />
              ) : <Typography.Text type="secondary">规格验收不支持本机自动 Server，避免把同机回环误判为隧道吞吐。</Typography.Text>
            ) : (
              <Input style={{ marginTop: 8 }} value={model.tunnel.server} placeholder="例如 10.255.255.10（隧道内服务地址）" onChange={(event) => patchTunnel({ server: event.target.value })} />
            )}
          </Field>
          <Field label="业务流量执行端">
            {remote ? (
              <Select
                mode="multiple"
                allowClear
                style={{ width: "100%" }}
                placeholder="选择在线客户端 Agent"
                value={clientIds}
                options={pressureTestAgents.filter((agent) => agent.id !== serverAgentId).map((agent) => ({ label: `${agentName(agent)} · ${agent.status === "online" ? "在线" : agent.status || "未知"}`, value: agent.id, disabled: agent.status !== "online" }))}
                onChange={(value) => patchTunnel({ clientAgentIds: (value as string[]).filter((id) => id !== serverAgentId) })}
              />
            ) : <Typography.Text type="secondary">本机 Agent 会作为 iperf3 Client 执行。</Typography.Text>}
            <Typography.Text type="secondary">至少需要一个在线客户端；自动 Server 已从 Client 候选中排除，防止同机回环。</Typography.Text>
          </Field>
        </FieldGrid>
      </Section>

      <Section title="3. 执行与结论" description="启动后自动完成预检、启动 Server、稳定采样和结果汇总。">
        <Steps
          size="small"
          current={tunnelRunning ? 2 : taskResult.state === "pass" || taskResult.state === "fail" || taskResult.state === "inconclusive" ? 4 : 0}
          items={[{ title: "检查路径" }, { title: "启动 iperf3" }, { title: "稳定采样" }, { title: "整理证据" }]}
        />
        <MetricGrid className="acceptance-metric-grid">
          <MetricTile label="规格目标" value={targetMbps} suffix="Mbps" />
          <MetricTile label={taskResult.measurement === "offered" ? "当前发送" : "接收实测"} value={taskResult.actualMbps === undefined ? "-" : taskResult.actualMbps.toFixed(1)} suffix="Mbps" tone={taskResult.state === "pass" ? "success" : taskResult.state === "fail" ? "error" : "default"} footnote={taskResult.measurement === "offered" ? "运行中观测，不能作为验收结论" : "以最终接收侧汇总判定"} />
          <MetricTile label="任务状态" value={stateLabel(taskResult.state)} tone={taskResult.state === "pass" ? "success" : taskResult.state === "fail" ? "error" : taskResult.state === "running" ? "warning" : "default"} />
          <MetricTile label="执行耗时" value={tunnelTiming?.value || "-"} footnote={tunnelTiming?.footnote} />
        </MetricGrid>
        <Alert
          showIcon
          type={taskResult.state === "pass" ? "success" : taskResult.state === "fail" ? "error" : taskResult.state === "inconclusive" ? "warning" : "info"}
          message={taskResult.state === "not_measured" ? "准备开始" : stateLabel(taskResult.state)}
          description={taskResult.explanation}
        />
        <div className="acceptance-readiness-list">
          {readiness.map((item) => <div key={item.label} className="acceptance-readiness-row"><Tag color={item.ok ? "green" : "red"}>{item.ok ? "就绪" : "待处理"}</Tag><strong>{item.label}</strong><span>{item.detail}</span></div>)}
        </div>
        <Space wrap>
          <Button type="primary" icon={<CheckCircleOutlined />} onClick={startAcceptance} loading={tunnelPhase === "starting"} disabled={!canStart}>开始隧道吞吐验收</Button>
          <Button danger icon={<StopOutlined />} onClick={stopTunnelTest} disabled={!tunnelRunning}>停止任务</Button>
          <Button icon={<CloudServerOutlined />} onClick={openTunnelResult} disabled={!tunnelJobs.length && !tunnelDisplayRows.length}>查看原始链路证据</Button>
          {!readiness.every((item) => item.ok) ? <Button type="link" icon={<SettingOutlined />} onClick={openAgentSetup}>去处理执行节点</Button> : null}
          <Button type="link" onClick={() => setView("run")}>进入专项诊断</Button>
        </Space>
      </Section>

      <Collapse
        items={[{
          key: "advanced",
          label: "高级参数（通常不需要修改）",
          children: (
            <FieldGrid columns={3} minColumnWidth={220}>
              <Field label="传输协议" hint="UDP 更适合验证可控的规格吞吐线；TCP 用于观察拥塞控制下的表现。">
                <Segmented block value={protocol} options={[{ label: "UDP（推荐）", value: "udp" }, { label: "TCP", value: "tcp" }]} onChange={(value) => setProtocol(value as "udp" | "tcp")} />
              </Field>
              <Field label="稳定采样时长">
                <InputNumber min={10} max={3600} addonAfter="秒" style={{ width: "100%" }} value={durationSec} onChange={(value) => setDurationSec(Math.max(10, Number(value) || 60))} />
              </Field>
              <Field label="并行流数">
                <InputNumber min={1} max={64} style={{ width: "100%" }} value={parallel} onChange={(value) => setParallel(Math.max(1, Number(value) || 1))} />
              </Field>
            </FieldGrid>
          )
        }]}
      />

      {tunnelJobs.length ? (
        <Section title="任务进度" description="这里只展示任务级状态；逐秒样本和 iperf3 原始输出可在链路结果中查看。">
          <Table
            size="small"
            pagination={false}
            rowKey="jobId"
            dataSource={tunnelJobs}
            columns={[
              { title: "执行端", dataIndex: "label" },
              { title: "状态", dataIndex: "status", render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : "blue"}>{phaseLabel(value)}</Tag> },
              { title: "错误", dataIndex: "error", render: (value: string) => value || "-" }
            ]}
          />
          <Collapse ghost items={[{ key: "log", label: `任务日志（${tunnelLog.length} 条）`, children: <pre className="acceptance-task-log">{tunnelLog.join("\n") || "暂无日志"}</pre> }]} />
        </Section>
      ) : null}
    </div>
  );
}
