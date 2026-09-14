import { Alert, Button, Card, Input, Progress, Space, Table, Tag, Typography } from "antd";
import { SectionTitle } from "./AppShellPrimitives";
import type { ResultViewProps } from "./resultViewTypes";

const { Text } = Typography;

export function ControlExecutionPanel(props: ResultViewProps) {
  const {
    runPhase,
    running,
    remoteJobId,
    elapsedSec,
    resultSource,
    executionJobs,
    summaryRaw,
    controlLiveObservation,
    fixedNumber,
    confirmStartWithReadiness,
    startRunMature,
    stopRunMature,
    exportProject,
    projectInputRef,
    importProject,
    cmdLine,
    remoteStatus,
    targetDuration,
    execLog
  } = props;

  return (
    <Card
      size="small"
      title={<SectionTitle title="控制层执行" help="开始压测会真实调用执行端 API。当前 Job 状态会持续回写到日志和结果展示。" />}
    >
      <Alert
        type={runPhase === "failed" ? "error" : running ? "warning" : "success"}
        showIcon
        message={
          <Space wrap>
            <Text strong>状态: {runPhase}</Text>
            <Text>任务ID: {remoteJobId || "-"}</Text>
            <Text>耗时: {elapsedSec}s</Text>
            <Text>结果来源: {resultSource || "-"}</Text>
          </Space>
        }
      />
      {(running || executionJobs.length || summaryRaw) ? (
        <Card size="small" title="运行时观测">
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <Space wrap size={20}>
              <Text>当前阶段任务数: <Text strong>{controlLiveObservation?.jobRows.length || 0}</Text></Text>
              {controlLiveObservation?.currentStage ? <Text>当前阶段: <Text strong>{controlLiveObservation.currentStage}</Text></Text> : null}
              <Text>阶段已耗时: <Text strong>{controlLiveObservation?.elapsedSec || 0}s</Text></Text>
              <Text>阶段剩余: <Text strong>{controlLiveObservation?.remainingSec || 0}s</Text></Text>
              <Text>样本数: <Text strong>{controlLiveObservation?.stageRows.find((row: any) => row.key === controlLiveObservation.currentStageId)?.total_steps || 0}</Text></Text>
              <Text>成功样本: <Text strong>{controlLiveObservation?.stageRows.find((row: any) => row.key === controlLiveObservation.currentStageId)?.success || 0}</Text></Text>
              <Text>失败样本: <Text strong type={Number(controlLiveObservation?.stageRows.find((row: any) => row.key === controlLiveObservation.currentStageId)?.fail || 0) > 0 ? "danger" : undefined}>{controlLiveObservation?.stageRows.find((row: any) => row.key === controlLiveObservation.currentStageId)?.fail || 0}</Text></Text>
            </Space>
            {(controlLiveObservation?.plannedSec || 0) > 0 ? <Progress percent={Math.min(100, Number(((Number(controlLiveObservation?.elapsedSec || 0) / Number(controlLiveObservation?.plannedSec || 1) * 100).toFixed(1))))} status={runPhase === "failed" ? "exception" : running ? "active" : "normal"} /> : null}
            {controlLiveObservation?.stageRows?.length ? <Table rowKey="key" size="small" pagination={false} dataSource={controlLiveObservation.stageRows} columns={[{ title: "阶段", dataIndex: "name" }, { title: "并发", dataIndex: "concurrency", width: 90 }, { title: "样本", dataIndex: "total_steps", width: 90 }, { title: "成功", dataIndex: "success", width: 90 }, { title: "失败", dataIndex: "fail", width: 90 }, { title: "RPS", dataIndex: "rps", width: 90, render: (v: number) => fixedNumber(v) }]} /> : null}
            <Table
              rowKey="jobId"
              size="small"
              pagination={false}
              dataSource={controlLiveObservation?.jobRows || []}
              locale={{ emptyText: "当前阶段尚未启动执行端任务。" }}
              columns={[
                { title: "任务", dataIndex: "agent", width: 180 },
                { title: "任务ID", dataIndex: "jobId", width: 260 },
                { title: "状态", dataIndex: "status", width: 100, render: (value: string) => <Tag color={value === "done" ? "green" : value === "failed" ? "red" : value === "running" ? "blue" : "orange"}>{value}</Tag> },
                { title: "并发", dataIndex: "concurrency", width: 90 }
              ]}
              scroll={{ x: 900 }}
            />
          </Space>
        </Card>
      ) : null}
      <Space>
        <Button type="primary" onClick={() => confirmStartWithReadiness("控制层压测", startRunMature)} loading={runPhase === "starting"} disabled={running}>开始压测</Button>
        <Button danger onClick={stopRunMature} loading={runPhase === "stopping"} disabled={!running || runPhase === "stopping"}>停止压测</Button>
        <Button onClick={exportProject}>导出完整项目</Button>
        <Button onClick={() => projectInputRef.current?.click()}>导入项目文件</Button>
        <input ref={projectInputRef} type="file" accept=".json" style={{ display: "none" }} onChange={(e) => importProject(e.target.files?.[0])} />
        <Button onClick={() => navigator.clipboard.writeText(cmdLine)}>复制命令</Button>
      </Space>
      <Text type="secondary">任务ID: {remoteJobId || "-"}</Text>
      <Text type="secondary">执行状态: {remoteStatus || "-"}</Text>
      {running && (
        <Alert
          type="warning"
          message={
            <Space>
              <Text strong>压测执行中</Text>
              <Text>已耗时: {elapsedSec}s</Text>
              {targetDuration > 0 && <Text>预计剩余: {Math.max(0, targetDuration - elapsedSec)}s</Text>}
            </Space>
          }
        />
      )}
      <Input.TextArea rows={10} value={execLog.join("\n")} readOnly />
    </Card>
  );
}
