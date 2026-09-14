import React from "react";
import { Card, Tag, Alert, Typography, Collapse, Space, Button, message } from "antd";
import {
  AlertFilled,
  CheckCircleOutlined,
  CopyOutlined,
  ExclamationCircleFilled,
  InfoCircleOutlined,
  ThunderboltOutlined,
  ToolOutlined
} from "@ant-design/icons";
import { diagnoseSystemBottlenecks, type BottleneckDiagnosis } from "./kernelDiagnostics";
import type { MonitoringSnapshot } from "./monitoringTypes";

const { Text, Paragraph } = Typography;
const { Panel } = Collapse;

interface KernelDiagnosticsCardProps {
  snapshot?: MonitoringSnapshot;
  errorRate?: number;
  p95LatencyMs?: number;
  totalRequests?: number;
  failedRequests?: number;
}

export function KernelDiagnosticsCard({
  snapshot,
  errorRate,
  p95LatencyMs,
  totalRequests,
  failedRequests
}: KernelDiagnosticsCardProps) {
  const diagnoses = React.useMemo(() => {
    return diagnoseSystemBottlenecks({
      snapshot,
      errorRate,
      p95LatencyMs,
      totalRequests,
      failedRequests
    });
  }, [snapshot, errorRate, p95LatencyMs, totalRequests, failedRequests]);

  const copyFix = (cmd: string) => {
    navigator.clipboard.writeText(cmd).then(() => {
      message.success("修复命令已复制到剪贴板");
    });
  };

  const criticalCount = diagnoses.filter(d => d.severity === "critical").length;
  const warningCount = diagnoses.filter(d => d.severity === "warning").length;

  return (
    <Card
      size="small"
      style={{ marginTop: 16, borderColor: criticalCount > 0 ? "#ffa39e" : "#d9d9d9" }}
      title={
        <Space>
          <ToolOutlined style={{ color: criticalCount > 0 ? "#ff4d4f" : "#1677ff" }} />
          <span>内核与系统底层瓶颈智能诊断 (Kernel Diagnostics)</span>
          {criticalCount > 0 && <Tag color="error">{criticalCount} 项高危瓶颈</Tag>}
          {warningCount > 0 && <Tag color="warning">{warningCount} 项潜在风险</Tag>}
          {diagnoses.length === 0 && <Tag color="success">系统底层运转健康</Tag>}
        </Space>
      }
    >
      {diagnoses.length === 0 ? (
        <Alert
          type="success"
          showIcon
          icon={<CheckCircleOutlined />}
          message="未检测到网卡软中断倾斜、连接跟踪表爆满或 UDP 接收溢出等底层瓶颈"
          description="系统各项内核级资源指标均在健康水线之内，当前业务性能主要取决于网关应用层逻辑与端到端网络 RTT。"
        />
      ) : (
        <div>
          <Paragraph type="secondary" style={{ marginBottom: 12 }}>
            系统通过交叉分析网关主机的软中断、nf_conntrack、UDP RcvbufErrors 与内存换页时序，自动定位出以下底层瓶颈根因与优化建议：
          </Paragraph>
          <Collapse defaultActiveKey={diagnoses.map(d => d.id)}>
            {diagnoses.map(d => (
              <Panel
                key={d.id}
                header={
                    <Space style={{ width: "100%", justifyContent: "space-between" }}>
                    <Space>
                      {d.severity === "critical" ? (
                        <AlertFilled style={{ color: "#ff4d4f" }} />
                      ) : (
                        <ExclamationCircleFilled style={{ color: "#faad14" }} />
                      )}
                      <Text strong>{d.title}</Text>
                      {d.nodeId && <Tag>{d.nodeId}</Tag>}
                    </Space>
                    <Tag color={d.severity === "critical" ? "error" : "warning"}>
                      {d.severity === "critical" ? "高危瓶颈" : "性能隐患"}
                    </Tag>
                  </Space>
                }
              >
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div>
                    <Text type="secondary">【证据现象】：</Text>
                    <Text code>{d.evidence}</Text>
                  </div>
                  <div>
                    <Text type="secondary">【业务影响】：</Text>
                    <Text>{d.impact}</Text>
                  </div>
                  <div>
                    <Text type="secondary">【优化建议】：</Text>
                    <Text type="success">{d.recommendation}</Text>
                  </div>
                  {d.kernelParamFix && (
                    <div style={{ marginTop: 4, background: "#f5f5f5", padding: "8px 12px", borderRadius: 4, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <div>
                        <Text strong style={{ marginRight: 8 }}>推荐内核调优命令:</Text>
                        <Text code>{d.kernelParamFix}</Text>
                      </div>
                      <Button size="small" icon={<CopyOutlined />} onClick={() => copyFix(d.kernelParamFix!)}>
                        复制命令
                      </Button>
                    </div>
                  )}
                </div>
              </Panel>
            ))}
          </Collapse>
        </div>
      )}
    </Card>
  );
}
