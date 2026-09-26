import { MonitorOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Checkbox, Input, InputNumber, Select, Space, Switch, Table, Typography } from "antd";
import type { AppModel } from "./types";
import type { Agent } from "./managerClient";
import type { MonitoringNodeConfig, MonitoringSnapshot } from "./monitoringTypes";
import { ResourceCorrelationPanel } from "./ResourceCorrelationPanel";

const { Text } = Typography;

const MONITORING_TERMINAL_STATES = new Set(["completed", "partial", "failed"]);

type MonitoringViewProps = {
  model: AppModel;
  agents: Agent[];
  agentDisplayName: (agent: Agent) => string;
  patchMonitoring: (patch: Partial<AppModel["monitoring"]>) => void;
  patchMonitoringNode: (nodeId: string, patch: Partial<MonitoringNodeConfig>) => void;
  addMonitoringNode: () => void;
  removeMonitoringNode: (nodeId: string) => void;
  fetchAgents: (options?: { silent?: boolean }) => void | Promise<void>;
  monitoringValidationIssues: string[];
  monitoringLoading: boolean;
  monitoringRunId: string;
  monitoringSnapshot: MonitoringSnapshot | null;
  monitoringError: string;
  onRefreshError: (message: string) => void;
  startMonitoringRun: () => void | Promise<void>;
  stopMonitoringRun: () => void | Promise<void>;
  refreshMonitoringSnapshot: () => Promise<unknown>;
};

export function MonitoringView({
  model,
  agents,
  agentDisplayName,
  patchMonitoring,
  patchMonitoringNode,
  addMonitoringNode,
  removeMonitoringNode,
  fetchAgents,
  monitoringValidationIssues,
  monitoringLoading,
  monitoringRunId,
  monitoringSnapshot,
  monitoringError,
  onRefreshError,
  startMonitoringRun,
  stopMonitoringRun,
  refreshMonitoringSnapshot
}: MonitoringViewProps) {
  return (
    <Card className="monitoring-page" bordered={false} title={<Space><MonitorOutlined /><span>资源监控</span></Space>}>
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        <Alert
          type="info"
          showIcon
          message="资源监控与压测任务独立运行，采样结果按监控任务保存。"
          description="协调 Agent 负责访问 Prometheus 或接收 Categraf 数据；资源监控未配置时不会影响其他专项压测。"
        />
        <Card size="small" title="监控配置">
          <Space direction="vertical" style={{ width: "100%" }} size={12}>
            <Space wrap>
              <Switch checked={model.monitoring.enabled} checkedChildren="已启用" unCheckedChildren="未启用" onChange={(enabled) => patchMonitoring({ enabled })} />
              <Select
                style={{ width: 190 }}
                value={model.monitoring.source}
                options={[{ value: "prometheus", label: "Prometheus" }, { value: "categraf", label: "临时 Categraf" }, { value: "mixed", label: "Prometheus + Categraf" }]}
                onChange={(source) => patchMonitoring({ source: source as AppModel["monitoring"]["source"] })}
              />
              <Select
                showSearch
                optionFilterProp="label"
                style={{ width: 360 }}
                placeholder="选择监控协调 Agent"
                value={model.monitoring.coordinatorAgentId || undefined}
                options={agents.map((agent) => ({ label: `${agentDisplayName(agent)} | ${agent.status || "未知"} | ${agent.base_url}`, value: agent.id, disabled: agent.status !== "online" }))}
                onChange={(coordinatorAgentId) => patchMonitoring({ coordinatorAgentId })}
              />
              <Button onClick={() => fetchAgents()}>刷新 Agent</Button>
            </Space>
            <Space wrap>
              <Input addonBefore="Prometheus地址" placeholder="http://prometheus:9090" style={{ width: 390 }} value={model.monitoring.prometheusUrl} onChange={(event) => patchMonitoring({ prometheusUrl: event.target.value })} />
              <Input.Password addonBefore="Bearer Token" placeholder="仅本次运行使用，不写入项目" style={{ width: 330 }} value={model.monitoring.prometheusBearerToken || ""} onChange={(event) => patchMonitoring({ prometheusBearerToken: event.target.value })} />
              <Checkbox checked={model.monitoring.prometheusInsecureTLS} onChange={(event) => patchMonitoring({ prometheusInsecureTLS: event.target.checked })}>跳过 Prometheus TLS 校验</Checkbox>
            </Space>
            <Space wrap>
              <InputNumber addonBefore="采样间隔" addonAfter="秒" min={5} max={120} style={{ width: 170 }} value={model.monitoring.intervalSec} onChange={(value) => patchMonitoring({ intervalSec: Number(value) || 10 })} />
              <InputNumber addonBefore="基线" addonAfter="秒" min={0} style={{ width: 160 }} value={model.monitoring.baselineSec} onChange={(value) => patchMonitoring({ baselineSec: Number(value) || 0 })} />
              <InputNumber addonBefore="尾部" addonAfter="秒" min={0} style={{ width: 160 }} value={model.monitoring.tailSec} onChange={(value) => patchMonitoring({ tailSec: Number(value) || 0 })} />
              <Input addonBefore="Categraf接收地址" placeholder="留空使用协调 Agent 地址" style={{ width: 390 }} value={model.monitoring.categrafReceiverUrl} onChange={(event) => patchMonitoring({ categrafReceiverUrl: event.target.value })} />
              <Input addonBefore="安装目录" placeholder="可选，例如 /opt/categraf-monitoring" style={{ width: 340 }} value={model.monitoring.categrafInstallDir} onChange={(event) => patchMonitoring({ categrafInstallDir: event.target.value })} />
              <Checkbox checked={model.monitoring.categrafCleanupOnStop} onChange={(event) => patchMonitoring({ categrafCleanupOnStop: event.target.checked })}>停止时清理 Categraf</Checkbox>
            </Space>
          </Space>
        </Card>
        <Card size="small" title="被测服务节点">
          <Space direction="vertical" style={{ width: "100%" }} size={10}>
            <Space wrap>
              <Button type="primary" onClick={addMonitoringNode}>添加服务节点</Button>
              <Text type="secondary">Prometheus 节点可填写标签选择器，例如 <code>job="node-exporter",instance="10.0.0.8:9100"</code>；Categraf 节点需指定目标 Agent。</Text>
            </Space>
            <Table
              size="small"
              rowKey={(node: MonitoringNodeConfig, index) => node.node_id || `monitoring-node-${index}`}
              pagination={false}
              dataSource={model.monitoring.nodes}
              scroll={{ x: 1380 }}
              locale={{ emptyText: "尚未添加被测服务节点" }}
              columns={[
                {
                  title: "节点ID",
                  width: 190,
                  render: (_: unknown, node: MonitoringNodeConfig) => <Input value={node.node_id} onChange={(event) => {
                    const nextNodeId = event.target.value.trim();
                    patchMonitoring({ nodes: model.monitoring.nodes.map((item) => item.node_id === node.node_id ? { ...item, node_id: nextNodeId } : item), selectedNodeIds: model.monitoring.selectedNodeIds.map((id) => id === node.node_id ? nextNodeId : id) });
                  }} />
                },
                {
                  title: "显示名称",
                  width: 180,
                  render: (_: unknown, node: MonitoringNodeConfig) => <Input value={node.display_name || ""} onChange={(event) => patchMonitoringNode(node.node_id, { display_name: event.target.value })} />
                },
                {
                  title: "采集方式",
                  width: 170,
                  render: (_: unknown, node: MonitoringNodeConfig) => <Select style={{ width: "100%" }} value={node.source || (model.monitoring.source === "categraf" ? "categraf" : "prometheus")} options={[{ value: "prometheus", label: "Prometheus" }, { value: "categraf", label: "Categraf" }]} onChange={(source) => patchMonitoringNode(node.node_id, { source: source as MonitoringNodeConfig["source"] })} />
                },
                {
                  title: "Prometheus地址",
                  width: 300,
                  render: (_: unknown, node: MonitoringNodeConfig) => <Input disabled={(node.source || (model.monitoring.source === "categraf" ? "categraf" : "prometheus")) !== "prometheus"} placeholder="复用全局地址" value={node.prometheus_url || ""} onChange={(event) => patchMonitoringNode(node.node_id, { prometheus_url: event.target.value })} />
                },
                {
                  title: "标签选择器",
                  width: 300,
                  render: (_: unknown, node: MonitoringNodeConfig) => <Input disabled={(node.source || (model.monitoring.source === "categraf" ? "categraf" : "prometheus")) !== "prometheus"} placeholder={'可选，例如 instance="10.0.0.8:9100"'} value={node.selector || ""} onChange={(event) => patchMonitoringNode(node.node_id, { selector: event.target.value })} />
                },
                {
                  title: "Categraf目标 Agent",
                  width: 300,
                  render: (_: unknown, node: MonitoringNodeConfig) => <Select showSearch optionFilterProp="label" disabled={(node.source || (model.monitoring.source === "categraf" ? "categraf" : "prometheus")) !== "categraf"} style={{ width: "100%" }} placeholder="选择目标 Agent" value={node.categraf_agent_id || undefined} options={agents.map((agent) => ({ label: `${agentDisplayName(agent)} | ${agent.status || "未知"}`, value: agent.id, disabled: agent.status !== "online" }))} onChange={(categraf_agent_id) => patchMonitoringNode(node.node_id, { categraf_agent_id })} />
                },
                {
                  title: "操作",
                  width: 100,
                  render: (_: unknown, node: MonitoringNodeConfig) => <Button danger size="small" onClick={() => removeMonitoringNode(node.node_id)}>删除</Button>
                }
              ]}
            />
          </Space>
        </Card>
        {monitoringValidationIssues.length ? <Alert className="monitoring-validation-card" type="warning" showIcon message="资源监控配置待处理" description={<Space direction="vertical">{monitoringValidationIssues.map((issue) => <Text key={issue}>{issue}</Text>)}</Space>} /> : null}
        <Space wrap>
          <Button type="primary" loading={monitoringLoading} disabled={!model.monitoring.enabled || Boolean(monitoringRunId && monitoringSnapshot && !MONITORING_TERMINAL_STATES.has(monitoringSnapshot.state))} onClick={startMonitoringRun}>启动资源监控</Button>
          <Button danger loading={monitoringLoading} disabled={!monitoringRunId || !monitoringSnapshot || MONITORING_TERMINAL_STATES.has(monitoringSnapshot.state)} onClick={stopMonitoringRun}>停止并收尾</Button>
          <Button disabled={!monitoringRunId} onClick={() => refreshMonitoringSnapshot().catch((error) => onRefreshError((error as Error).message))}>刷新快照</Button>
          {monitoringRunId ? <Text type="secondary" copyable={{ text: monitoringRunId }}>任务ID：{monitoringRunId}</Text> : null}
        </Space>
        {monitoringError ? <Alert type="error" showIcon message="资源监控异常" description={monitoringError} /> : null}
        {monitoringSnapshot ? <ResourceCorrelationPanel title="当前资源监控" snapshot={monitoringSnapshot} /> : <Alert type="info" showIcon message="资源监控未启动" description="配置服务节点并启动后，这里会显示 CPU、内存、磁盘和网络采样曲线。" />}
      </Space>
    </Card>
  );
}
