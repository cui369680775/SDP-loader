import { Button, Card, Input, Space } from "antd";
import { FolderOpenOutlined } from "@ant-design/icons";
import { AgentSummaryCards, AgentTable } from "./AgentViews";
import { SectionTitle } from "./AppShellPrimitives";
import type { ResultViewProps } from "./resultViewTypes";

export function AgentEnvironmentPanel(props: ResultViewProps) {
  const {
    agents,
    agentUpdateState,
    agentBaseUrl,
    setAgentBaseUrl,
    agentName,
    setAgentName,
    agentToken,
    setAgentToken,
    saveManualAgent,
    fetchAgents,
    runtimeCheckLoading,
    runRuntimeCheck,
    showInstallCommand,
    copyInstallCommand,
    openOfflineBundleFolder,
    renderSSHManagedAgentPanel,
    agentHostName,
    agentDisplayName,
    agentResourceText,
    updateRemoteAgent,
    diagnoseAgent,
    showAgentRuntimeInfo,
    disconnectSSHAgent,
    deleteAgent,
    saveAgentDisplayName
  } = props;

  return (
    <Card
      size="small"
      title={<SectionTitle title="压测环境" help="压测环境用于管理远程 Agent、确认节点在线状态、版本、namespace/WireGuard 能力、iperf3 能力，并配置多 Agent 分压比例。" />}
    >
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        <AgentSummaryCards agents={agents} agentUpdateState={agentUpdateState} />
        <Space className="agent-toolbar" wrap>
          <Input addonBefore="Agent地址" placeholder="http://192.168.91.201:18080" value={agentBaseUrl} style={{ width: 360 }} onChange={(e) => setAgentBaseUrl(e.target.value)} />
          <Input addonBefore="名称" placeholder="可选" value={agentName} style={{ width: 220 }} onChange={(e) => setAgentName(e.target.value)} />
          <Input.Password addonBefore="Token" placeholder="可选；与安全安装命令保持一致" value={agentToken} style={{ width: 320 }} onChange={(e) => setAgentToken(e.target.value)} />
          <Button type="primary" onClick={saveManualAgent}>保存并探测</Button>
          <Button onClick={() => fetchAgents()}>刷新 Agent</Button>
          <Button loading={runtimeCheckLoading} onClick={runRuntimeCheck}>环境自检</Button>
          <Button onClick={showInstallCommand}>Agent手册</Button>
          <Button onClick={copyInstallCommand}>复制安装/更新命令</Button>
          <Button icon={<FolderOpenOutlined />} onClick={openOfflineBundleFolder}>打开离线安装包目录</Button>
        </Space>
        {renderSSHManagedAgentPanel()}
        <AgentTable
          agents={agents}
          editableDisplayName
          agentUpdateState={agentUpdateState}
          agentHostName={agentHostName}
          agentDisplayName={agentDisplayName}
          agentResourceText={agentResourceText}
          agentBuildRevisionLabel={props.agentBuildRevisionLabel}
          onUpdate={updateRemoteAgent}
          onDiagnose={diagnoseAgent}
          onShowRuntimeInfo={showAgentRuntimeInfo}
          onDisconnect={disconnectSSHAgent}
          onDelete={deleteAgent}
          onSaveDisplayName={saveAgentDisplayName}
        />
      </Space>
    </Card>
  );
}
