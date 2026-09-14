import { Card, Input, Space } from "antd";
import { stringifyPretty as stringifyPrettyDefault } from "./debugLogParser";
import type { ResultViewProps } from "./resultViewTypes";

export function RawResultView(props: ResultViewProps) {
  const {
    summaryRaw,
    tunnelSummaries,
    tunnelClientLogJobs,
    wireGuardClientsJobs,
    businessSummaryRaw,
    execLog,
    businessLog,
    tunnelLog,
    stringifyPretty: stringifyPrettyProp
  } = props;
  const stringifyPretty = stringifyPrettyProp || stringifyPrettyDefault;

  return (
    <Space direction="vertical" style={{ width: "100%" }} size={12}>
      <Card size="small" title="控制层 summary.json">
        <Input.TextArea rows={12} readOnly value={summaryRaw ? stringifyPretty(summaryRaw) : "暂无 summary 数据"} />
      </Card>
      <Card size="small" title="隧道原始汇总">
        <Input.TextArea rows={10} readOnly value={tunnelSummaries.length ? stringifyPretty(tunnelSummaries) : "暂无隧道汇总数据"} />
      </Card>
      <Card size="small" title="iperf3 Client 原始日志">
        <Input.TextArea
          rows={12}
          readOnly
          value={tunnelClientLogJobs.length ? stringifyPretty(tunnelClientLogJobs.map((job: any) => ({
            agent: job.label,
            jobId: job.jobId,
            path: job.iperf3ClientLogPath,
            truncated: Boolean(job.iperf3ClientLogTruncated),
            log: job.iperf3ClientLog || ""
          }))) : "暂无 iperf3 client 原始日志"}
        />
      </Card>
      <Card size="small" title="WireGuard 客户端池原始数据">
        <Input.TextArea rows={10} readOnly value={wireGuardClientsJobs.length ? stringifyPretty(wireGuardClientsJobs) : "暂无 WireGuard 客户端池数据"} />
      </Card>
      <Card size="small" title="业务层原始汇总">
        <Input.TextArea rows={10} readOnly value={businessSummaryRaw ? stringifyPretty(businessSummaryRaw) : "暂无业务层汇总数据"} />
      </Card>
      <Card size="small" title="执行日志">
        <Input.TextArea rows={10} readOnly value={[...execLog, ...businessLog, ...tunnelLog].join("\n") || "暂无日志"} />
      </Card>
    </Space>
  );
}
