import { Alert, Button, Card, Checkbox, Input, InputNumber, Select, Space, Switch, Table, Tabs, Tag, Typography } from "antd";
import type { AppModel } from "./types";
import type { Agent } from "./managerClient";
import type { RunPhase, TunnelExecutionJob } from "./runJob";
import { RunDomainLabel, SectionTitle } from "./AppShellPrimitives";

const { Text } = Typography;

type TunnelWorkStep = "topology" | "execution";

type TunnelRunViewProps = {
  model: AppModel;
  patchModel: (next: AppModel) => void;
  tunnelWorkStep: TunnelWorkStep;
  setTunnelWorkStep: (value: TunnelWorkStep) => void;
  selectedAgents: Agent[];
  tunnelPhase: RunPhase;
  tunnelRunning: boolean;
  tunnelJobs: TunnelExecutionJob[];
  tunnelSummaries: unknown[];
  tunnelTimingText: string;
  tunnelDisplayRows: unknown[];
  tunnelLog: string[];
  confirmStartWithReadiness: (title: string, starter: () => Promise<void>) => Promise<void>;
  startTunnelTest: () => Promise<void>;
  stopTunnelTest: () => Promise<void>;
  onOpenTunnelResult: () => void;
};

function agentHostName(agent: Agent): string {
  if (agent.host) return agent.host;
  try {
    return new URL(agent.base_url || "").hostname;
  } catch {
    return String(agent.id || "").split(":")[0] || "";
  }
}

function agentDisplayName(agent: Agent): string {
  return agent.display_name?.trim() || agentHostName(agent) || agent.name || agent.label || agent.id || "-";
}

function safeUrlHostname(value: string): string {
  try {
    return new URL(value).hostname;
  } catch {
    return "";
  }
}

function formatDurationSec(value: unknown): string {
  const total = Math.max(0, Math.floor(Number(value || 0)));
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return min > 0 ? `${min}分${sec.toString().padStart(2, "0")}秒` : `${sec}秒`;
}

export function TunnelRunView({
  model,
  patchModel,
  tunnelWorkStep,
  setTunnelWorkStep,
  selectedAgents,
  tunnelPhase,
  tunnelRunning,
  tunnelJobs,
  tunnelSummaries,
  tunnelTimingText,
  tunnelDisplayRows,
  tunnelLog,
  confirmStartWithReadiness,
  startTunnelTest,
  stopTunnelTest,
  onOpenTunnelResult
}: TunnelRunViewProps) {
  return (
    <Card
      id="tunnel-test-card"
      size="small"
      title={<SectionTitle title="网络链路专项" help="通过本地或远程 Agent 调用 iperf3，适合观察 WireGuard 隧道吞吐、丢包率、jitter 和长时间稳定性。" />}
      extra={<Switch checked={model.tunnel.enabled} onChange={(enabled) => patchModel({ ...model, tunnel: { ...model.tunnel, enabled } })} />}
    >
      {model.tunnel.enabled ? (
        <Space direction="vertical" style={{ width: "100%" }} size={12}>
          <Tabs
            activeKey={tunnelWorkStep}
            onChange={(key) => setTunnelWorkStep(key as TunnelWorkStep)}
            items={[
              { key: "topology", label: <RunDomainLabel title="拓扑配置" desc="Server/协议/带宽" /> },
              { key: "execution", label: <RunDomainLabel title="执行状态" desc="任务/日志/结果" /> }
            ]}
          />
          {tunnelWorkStep === "topology" && (
            <>
              <Space wrap>
                <Text>iperf3 Server</Text>
                <Select
                  style={{ width: 240 }}
                  value={model.tunnel.autoServerEnabled ? "agent" : "custom"}
                  options={[{ label: "自定义 Server", value: "custom" }, { label: "使用已有 Agent", value: "agent" }]}
                  onChange={(value) => patchModel({ ...model, tunnel: { ...model.tunnel, autoServerEnabled: value === "agent" } })}
                />
                {model.tunnel.autoServerEnabled ? (
                  <Select
                    style={{ width: 320 }}
                    placeholder={model.run.remoteEnabled ? "选择 Server Agent" : "本地执行端"}
                    value={model.run.remoteEnabled ? (model.tunnel.serverAgentId || undefined) : "local"}
                    disabled={!model.run.remoteEnabled}
                    options={model.run.remoteEnabled ? selectedAgents.map((agent) => ({ label: `${agentDisplayName(agent)} (${agent.host || safeUrlHostname(agent.base_url) || agent.base_url})`, value: agent.id })) : [{ label: "本地执行端 (127.0.0.1)", value: "local" }]}
                    onChange={(value) => patchModel({ ...model, tunnel: { ...model.tunnel, serverAgentId: value } })}
                  />
                ) : (
                  <Input placeholder="192.168.91.202" value={model.tunnel.server} style={{ width: 320 }} onChange={(event) => patchModel({ ...model, tunnel: { ...model.tunnel, server: event.target.value } })} />
                )}
                {model.tunnel.autoServerEnabled && model.run.remoteEnabled && !selectedAgents.length ? <Text type="danger">请先在远程 Agent 列表中勾选至少一个节点</Text> : null}
              </Space>
              <Space wrap>
                <Select style={{ width: 140 }} value={model.tunnel.protocol} options={[{ label: "UDP", value: "udp" }, { label: "TCP", value: "tcp" }]} onChange={(value) => patchModel({ ...model, tunnel: { ...model.tunnel, protocol: value, reverse: value === "udp" ? false : model.tunnel.reverse } })} />
                <InputNumber addonBefore="端口" value={model.tunnel.port} style={{ width: 170 }} onChange={(value) => patchModel({ ...model, tunnel: { ...model.tunnel, port: Number(value) || 5201 } })} />
                <InputNumber addonBefore="时长(s)" value={model.tunnel.durationSec} style={{ width: 180 }} onChange={(value) => patchModel({ ...model, tunnel: { ...model.tunnel, durationSec: Number(value) || 60 } })} />
                <InputNumber addonBefore="并行流" value={model.tunnel.parallel} style={{ width: 170 }} onChange={(value) => patchModel({ ...model, tunnel: { ...model.tunnel, parallel: Number(value) || 1 } })} />
                {model.tunnel.protocol === "udp" ? <Input addonBefore="带宽" value={model.tunnel.bandwidth} style={{ width: 180 }} placeholder="100M" onChange={(event) => patchModel({ ...model, tunnel: { ...model.tunnel, bandwidth: event.target.value } })} /> : null}
                <Checkbox
                  checked={model.tunnel.protocol !== "udp" && model.tunnel.reverse}
                  disabled={model.tunnel.protocol === "udp"}
                  onChange={(event) => patchModel({ ...model, tunnel: { ...model.tunnel, reverse: event.target.checked } })}
                >反向模式</Checkbox>
              </Space>
            </>
          )}
          {tunnelWorkStep === "execution" && (
            <>
              <Alert
                type={tunnelPhase === "failed" ? "error" : tunnelRunning ? "warning" : "success"}
                showIcon
                message={<Space wrap><Text strong>状态: {tunnelPhase}</Text><Text>执行模式: {model.run.remoteEnabled ? "远程 Agent" : "本地 Agent"}</Text><Text>日志拉取频率: {Math.max(1, model.run.remotePullSec)}s</Text></Space>}
              />
              {(tunnelRunning || tunnelJobs.length || tunnelSummaries.length) ? (
                <Card size="small" title="运行时观测">
                  <Space direction="vertical" style={{ width: "100%" }} size={8}>
                    <Space wrap size={20}>
                      <Text>任务数: <Text strong>{tunnelJobs.length}</Text></Text>
                      <Text>计时: <Text strong>{tunnelJobs.length ? tunnelTimingText : "未启动"}</Text></Text>
                      <Text>样本数: <Text strong>{tunnelDisplayRows.length}</Text></Text>
                      <Text>协议: <Text strong>{model.tunnel.protocol.toUpperCase()}</Text></Text>
                      <Text>并行流: <Text strong>{model.tunnel.parallel}</Text></Text>
                      <Text>计划时长: <Text strong>{formatDurationSec(model.tunnel.durationSec)}</Text></Text>
                    </Space>
                    <Table
                      rowKey="jobId"
                      size="small"
                      pagination={false}
                      dataSource={tunnelJobs}
                      locale={{ emptyText: "启动网络链路专项后显示 iperf3 任务状态。" }}
                      columns={[
                        { title: "任务", dataIndex: "label", width: 180 },
                        { title: "任务ID", dataIndex: "jobId", width: 260 },
                        { title: "状态", dataIndex: "status", width: 100, render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : value === "running" ? "blue" : "orange"}>{value}</Tag> },
                        { title: "Server", dataIndex: "server", width: 180, render: (value: string) => value || model.tunnel.server || "-" },
                        { title: "错误", dataIndex: "error", render: (value: string) => value || "-" }
                      ]}
                      scroll={{ x: 900 }}
                    />
                  </Space>
                </Card>
              ) : null}
              <Space>
                <Button type="primary" onClick={() => confirmStartWithReadiness("网络链路专项", startTunnelTest)} loading={tunnelPhase === "starting"} disabled={tunnelRunning}>开始链路测试</Button>
                <Button danger onClick={stopTunnelTest} loading={tunnelPhase === "stopping"} disabled={!tunnelRunning || tunnelPhase === "stopping"}>停止链路测试</Button>
                <Button onClick={onOpenTunnelResult}>查看链路结果</Button>
              </Space>
              <Input.TextArea rows={5} value={tunnelLog.join("\n")} readOnly />
            </>
          )}
        </Space>
      ) : <Text type="secondary">关闭。开启后可单独启动 iperf3 网络链路专项，不依赖下方控制层压测按钮。</Text>}
    </Card>
  );
}
