import { Button, Card, Input, Space, Table, Tag, Tooltip, Typography } from "antd";
import type { Agent } from "./managerClient";
import { agentStatusTag, capabilityTag } from "./AppShellPrimitives";

const { Text } = Typography;

export type AgentUpdateState = {
  status: string;
  label: string;
  color: string;
};

type AgentViewHelpers = {
  agentUpdateState: (agent: Pick<Agent, "version" | "update_available">) => AgentUpdateState;
  agentHostName: (agent: Agent) => string;
  agentDisplayName: (agent: Agent) => string;
  agentResourceText: (agent: Agent) => string;
  agentBuildRevisionLabel: (agent: Pick<Agent, "bundle_revision" | "bundle_built_at">) => string;
};

type AgentActions = {
  onUpdate: (agent: Agent) => void;
  onDiagnose: (agent: Agent) => void;
  onShowRuntimeInfo: (agent: Agent) => void;
  onDisconnect?: (agent: Agent) => void;
  onDelete: (agent: Agent) => void;
  onSaveDisplayName?: (agent: Agent, displayName: string) => void;
};

export function AgentSummaryCards({ agents, agentUpdateState }: { agents: Agent[]; agentUpdateState: AgentViewHelpers["agentUpdateState"] }) {
  return (
    <div className="agent-summary-grid">
      <Card size="small" className="metric-card">
        <Text type="secondary">在线节点</Text>
        <div>{agents.filter((agent) => agent.status === "online").length}/{agents.length}</div>
      </Card>
      <Card size="small" className="metric-card">
        <Text type="secondary">版本达标</Text>
        <div>{agents.filter((agent) => agentUpdateState(agent).status === "latest").length}/{agents.length}</div>
      </Card>
      <Card size="small" className="metric-card">
        <Text type="secondary">多 WG 能力</Text>
        <div>{agents.filter((agent) => agent.namespace_mode).length}/{agents.length}</div>
      </Card>
      <Card size="small" className="metric-card">
        <Text type="secondary">iperf3 可用</Text>
        <div>{agents.filter((agent) => agent.iperf3_available).length}/{agents.length}</div>
      </Card>
    </div>
  );
}

export function AgentTable({
  agents,
  editableDisplayName = false,
  agentUpdateState,
  agentHostName,
  agentDisplayName,
  agentResourceText,
  agentBuildRevisionLabel,
  onUpdate,
  onDiagnose,
  onShowRuntimeInfo,
  onDisconnect,
  onDelete,
  onSaveDisplayName
}: { agents: Agent[]; editableDisplayName?: boolean } & AgentViewHelpers & AgentActions) {
  return (
    <Table<Agent>
      rowKey="id"
      dataSource={agents}
      rowClassName={(agent) => agent.status === "online" ? "agent-row-online" : "agent-row-offline"}
      tableLayout="fixed"
      className="agent-table"
      scroll={{ x: 1180 }}
      pagination={{ pageSize: 8 }}
      columns={[
        {
          title: "节点",
          width: 330,
          render: (_: unknown, agent: Agent) => (
            <Space direction="vertical" size={2} style={{ width: "100%" }}>
              <Space size={6} wrap>
                {editableDisplayName ? (
                  <Input
                    size="small"
                    style={{ width: 190 }}
                    defaultValue={agent.display_name || ""}
                    placeholder={agentHostName(agent) || "默认使用节点IP"}
                    onPressEnter={(event) => onSaveDisplayName?.(agent, event.currentTarget.value)}
                    onBlur={(event) => onSaveDisplayName?.(agent, event.currentTarget.value)}
                  />
                ) : (
                  <Text strong ellipsis style={{ maxWidth: 190 }}>{agentDisplayName(agent)}</Text>
                )}
                {agentStatusTag(agent.status)}
                {agent.transport === "ssh_tunnel" ? <Tag color="geekblue">SSH托管</Tag> : null}
                {agent.auth_token ? <Tag color="blue">Token</Tag> : <Tag>无Token</Tag>}
              </Space>
              {editableDisplayName ? <Text type="secondary" ellipsis>显示名: {agentDisplayName(agent)}</Text> : null}
              <Text type="secondary" ellipsis>{agent.base_url || "-"}</Text>
              <Text type="secondary" ellipsis>ID: {agent.id || "-"}</Text>
            </Space>
          )
        },
        {
          title: "版本",
          dataIndex: "version",
          width: 210,
          render: (_: unknown, agent: Agent) => {
            const state = agentUpdateState(agent);
            return (
              <Space direction="vertical" size={1}>
                <Tag color={state.color}>{state.status === "latest" ? (agent.version || state.label) : `${agent.version || "版本未知"} (${state.label})`}</Tag>
                <Tooltip title={agent.bundle_revision || "远端尚未上报构建清单"}>
                  <Text type="secondary" ellipsis style={{ maxWidth: 190 }}>{agentBuildRevisionLabel(agent)}</Text>
                </Tooltip>
              </Space>
            );
          }
        },
        {
          title: "资源 / 任务",
          width: 150,
          render: (_: unknown, agent: Agent) => (
            <Space direction="vertical" size={2}>
              <Text>{agentResourceText(agent)}</Text>
              <Text type="secondary">任务 {agent.jobs_running || 0}/{agent.jobs_total || 0}</Text>
            </Space>
          )
        },
        {
          title: "能力",
          width: 360,
          render: (_: unknown, agent: Agent) => (
            <Space direction="vertical" size={4} style={{ width: "100%" }}>
              <Space size={4} wrap>
                {capabilityTag(agent.business_loader, "business", "business缺失")}
                {capabilityTag(agent.wg_loader, "wg-loader", "wg-loader缺失", true)}
                {capabilityTag(agent.namespace_mode, "多WG", "多WG未就绪", true)}
                {capabilityTag(agent.iperf3_available, "iperf3", "iperf3不可用")}
              </Space>
              {agent.iperf3_available ? (
                <Text type="secondary" ellipsis>{agent.iperf3_version || "iperf3 可用"} | {agent.iperf3_source || agent.iperf3_path || "-"}</Text>
              ) : (
                <Text type="danger" ellipsis>{agent.iperf3_error || "iperf3 不可用"}</Text>
              )}
            </Space>
          )
        },
        {
          title: "最近状态",
          width: 190,
          render: (_: unknown, agent: Agent) => (
            <Space direction="vertical" size={2}>
              <Text type={agent.last_error ? "danger" : "secondary"} ellipsis style={{ maxWidth: 170 }}>{agent.last_error || "无错误"}</Text>
              <Text type="secondary">{agent.last_seen ? new Date(agent.last_seen).toLocaleString() : "-"}</Text>
            </Space>
          )
        },
        {
          title: "操作",
          width: 190,
          fixed: "right",
          render: (_: unknown, agent: Agent) => (
            <Space direction="vertical" size={4}>
              <Button size="small" onClick={() => onUpdate(agent)} disabled={agentUpdateState(agent).status === "latest"}>更新</Button>
              <Button size="small" onClick={() => onDiagnose(agent)}>诊断</Button>
              <Button size="small" onClick={() => onShowRuntimeInfo(agent)}>运行信息</Button>
              {agent.transport === "ssh_tunnel" && onDisconnect ? <Button size="small" onClick={() => onDisconnect(agent)}>断开隧道</Button> : null}
              <Button danger size="small" onClick={() => onDelete(agent)}>删除</Button>
            </Space>
          )
        }
      ]}
    />
  );
}
