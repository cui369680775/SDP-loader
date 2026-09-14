import { Alert, Button, Card, Space, Table, Tag, Typography } from "antd";

const { Text } = Typography;

export type ReportCoverageRow = {
  key: string;
  domain: string;
  status: "ready" | "warn" | "missing";
  content: string;
  evidence: string;
};

export type ReportOverview = {
  coverage: string;
  controlSamples: number;
  businessRequests: number;
  wireGuardReady: string;
  tunnelSamples: number;
  rawEvidence: string;
};

type ReportViewProps = {
  reportOverview: ReportOverview;
  reportCoverageRows: ReportCoverageRow[];
  reportPlanSuggestions: string[];
  reportReadyCount: number;
  hasExportableData: boolean;
  onPreviewHtml: () => void;
  onExportCsv: () => void;
  onExportJson: () => void;
  onExportMarkdown: () => void;
  onCopyMarkdown: () => void;
  onPrintHtml: () => void;
  onExportHtml: () => void;
  onViewResult: () => void;
  onViewHistory: () => void;
};

export function ReportView({
  reportOverview,
  reportCoverageRows,
  reportPlanSuggestions,
  reportReadyCount,
  hasExportableData,
  onPreviewHtml,
  onExportCsv,
  onExportJson,
  onExportMarkdown,
  onCopyMarkdown,
  onPrintHtml,
  onExportHtml,
  onViewResult,
  onViewHistory
}: ReportViewProps) {
  return (
    <Card bordered={false} title="导出报告">
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        <div className="report-summary-grid">
          <Card size="small" className="metric-card">
            <Text type="secondary">报告完整度</Text>
            <div>{reportOverview.coverage}</div>
          </Card>
          <Card size="small" className="metric-card">
            <Text type="secondary">控制样本</Text>
            <div>{reportOverview.controlSamples}</div>
          </Card>
          <Card size="small" className="metric-card">
            <Text type="secondary">业务请求</Text>
            <div>{reportOverview.businessRequests}</div>
          </Card>
          <Card size="small" className="metric-card">
            <Text type="secondary">WG Ready</Text>
            <div>{reportOverview.wireGuardReady}</div>
          </Card>
          <Card size="small" className="metric-card">
            <Text type="secondary">隧道采样</Text>
            <div>{reportOverview.tunnelSamples}</div>
          </Card>
          <Card size="small" className="metric-card">
            <Text type="secondary">原始证据</Text>
            <div>{reportOverview.rawEvidence}</div>
          </Card>
        </div>
        <Alert
          type={hasExportableData ? (reportCoverageRows.some((row) => row.status === "warn") ? "warning" : "success") : "info"}
          showIcon
          message={
            <Space wrap>
              <Text strong>报告完整度: {reportReadyCount}/{reportCoverageRows.length}</Text>
              <Text>结构: 测试信息 {"->"} 容量结论 {"->"} 控制层 {"->"} 业务层 {"->"} WireGuard 客户端池 {"->"} 隧道链路 {"->"} 原始证据</Text>
            </Space>
          }
        />
        <Card size="small" title="报告范围与数据完整度">
          <Table
            rowKey="key"
            size="small"
            pagination={false}
            dataSource={reportCoverageRows}
            columns={[
              { title: "模块", dataIndex: "domain", width: 170 },
              {
                title: "状态",
                dataIndex: "status",
                width: 110,
                render: (value: ReportCoverageRow["status"]) => value === "ready"
                  ? <Tag color="green">已覆盖</Tag>
                  : value === "warn"
                    ? <Tag color="orange">需关注</Tag>
                    : <Tag>缺少</Tag>
              },
              { title: "报告内容", dataIndex: "content" },
              { title: "当前证据", dataIndex: "evidence", width: 240 }
            ]}
          />
        </Card>
        <Card size="small" title="导出前建议">
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            {reportPlanSuggestions.map((item, index) => (
              <Alert key={index} type={item.includes("完整") ? "success" : "warning"} showIcon message={item} />
            ))}
          </Space>
        </Card>
        <Card size="small" title="交付报告规划">
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <Text>1. HTML 用于评审和归档，包含图表、诊断建议、健康验收和明细表。</Text>
            <Text>2. Markdown 用于交付底稿、结论撰写和转 Word/PDF，保留关键证据但不堆原始日志。</Text>
            <Text>3. JSON 用于二次分析，保留控制层、业务层、WireGuard 客户端池、隧道链路和原始对象。</Text>
            <Text>4. CSV 用于 Excel 透视和横向对比，按 section 拆分控制层、业务层、隧道和客户端池明细。</Text>
            <Text>5. 正式交付前建议先从历史任务恢复一次，确认结果页各分区都有数据，再导出 HTML + Markdown + JSON。</Text>
            <Text>6. 报告里的业务吞吐和隧道吞吐是不同指标口径：业务层反映授权应用访问链路，隧道链路反映 iperf3 对 WireGuard 通道的独立压测。</Text>
          </Space>
        </Card>
        <Space>
          <Button onClick={onPreviewHtml} disabled={!hasExportableData}>预览HTML报告</Button>
          <Button onClick={onExportCsv} disabled={!hasExportableData}>导出CSV</Button>
          <Button onClick={onExportJson} disabled={!hasExportableData}>导出JSON</Button>
          <Button onClick={onExportMarkdown} disabled={!hasExportableData}>导出Markdown</Button>
          <Button onClick={onCopyMarkdown} disabled={!hasExportableData}>复制Markdown</Button>
          <Button onClick={onPrintHtml} disabled={!hasExportableData}>打印/PDF</Button>
          <Button type="primary" onClick={onExportHtml} disabled={!hasExportableData}>导出HTML</Button>
          <Button onClick={onViewResult} disabled={!hasExportableData}>查看结果</Button>
          <Button onClick={onViewHistory}>从历史任务恢复</Button>
        </Space>
      </Space>
    </Card>
  );
}
