import React from "react";
import { Alert, Button, Card, Modal, Space, Tag, Typography, message } from "antd";
import {
  BulbOutlined,
  CheckCircleFilled,
  CloseCircleFilled,
  CloudServerOutlined,
  CopyOutlined,
  ExclamationCircleFilled,
  LockOutlined,
  ReloadOutlined,
  ThunderboltOutlined
} from "@ant-design/icons";
import type { TunnelDiagnosticResult } from "./tunnelDiagnostics";

const { Text, Paragraph } = Typography;

interface TunnelDiagnosticModalProps {
  open: boolean;
  onClose: () => void;
  result: TunnelDiagnosticResult | null;
  loading?: boolean;
  onRetry?: () => void;
  onStartServer?: () => Promise<void>;
  startingServer?: boolean;
  controllerHost?: string;
  controllerPort?: number;
}

export function TunnelDiagnosticModal({
  open,
  onClose,
  result,
  loading = false,
  onRetry,
  onStartServer,
  startingServer = false,
  controllerHost = "",
  controllerPort = 443
}: TunnelDiagnosticModalProps) {
  if (!result) return null;

  const copyText = (text: string, label: string) => {
    void navigator.clipboard.writeText(text);
    message.success(`已复制${label}`);
  };

  const isOk = result.category === "ok";
  const isRbac = result.category === "rbac_unauthorized";
  const isServerNotListening = result.category === "server_not_listening";
  const isNetwork = result.category === "network_unreachable";

  const statusColor = isOk ? "success" : isRbac ? "error" : isServerNotListening ? "warning" : "error";
  const alertType = isOk ? "success" : isRbac ? "error" : isServerNotListening ? "warning" : "error";

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={720}
      title={
        <Space align="center" size={8}>
          {isOk ? (
            <CheckCircleFilled style={{ color: "#52c41a", fontSize: 20 }} />
          ) : isServerNotListening ? (
            <ExclamationCircleFilled style={{ color: "#faad14", fontSize: 20 }} />
          ) : (
            <CloseCircleFilled style={{ color: "#ff4d4f", fontSize: 20 }} />
          )}
          <span style={{ fontSize: 16, fontWeight: 600 }}>全链路逐层诊断 · {result.title}</span>
        </Space>
      }
      footer={[
        <Button key="close" onClick={onClose}>
          关闭
        </Button>,
        onStartServer && isServerNotListening ? (
          <Button
            key="startServer"
            type="primary"
            style={{ background: "#52c41a", borderColor: "#52c41a" }}
            icon={<ThunderboltOutlined />}
            loading={startingServer}
            onClick={onStartServer}
          >
            下发指令启动 iperf server
          </Button>
        ) : null,
        onRetry ? (
          <Button key="retry" type="primary" icon={<ReloadOutlined />} loading={loading} onClick={onRetry}>
            重新探测
          </Button>
        ) : null
      ]}
    >
      <Space direction="vertical" style={{ width: "100%" }} size={16}>
        {/* 顶部结论 Banner */}
        <Alert
          type={alertType}
          showIcon
          message={result.title}
          description={result.summary}
        />

        {/* 逐层核验依据卡片 */}
        <Card size="small" title="逐层定界核验链" style={{ borderRadius: 6 }}>
          <Space direction="vertical" style={{ width: "100%" }} size={10}>
            {result.steps.map((step) => {
              const tagColor =
                step.status === "pass"
                  ? "green"
                  : step.status === "fail"
                    ? "red"
                    : step.status === "warn"
                      ? "orange"
                      : "default";
              const tagText =
                step.status === "pass"
                  ? "已通过"
                  : step.status === "fail"
                    ? "未通过"
                    : step.status === "warn"
                      ? "提示"
                      : "跳过";

              return (
                <div
                  key={step.layer}
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    justifyContent: "space-between",
                    padding: "6px 8px",
                    borderRadius: 4,
                    background: step.status === "fail" ? "#fff2f0" : step.status === "warn" ? "#fffbe6" : "#f9f9f9"
                  }}
                >
                  <div style={{ flex: 1 }}>
                    <Space size={8}>
                      <Tag color={tagColor}>{tagText}</Tag>
                      <Text strong>{step.layer} · {step.name}</Text>
                    </Space>
                    <div style={{ marginTop: 4, marginLeft: 2, fontSize: 13, color: "#555" }}>
                      {step.detail}
                    </div>
                  </div>
                </div>
              );
            })}
          </Space>
        </Card>

        {/* 目标与上下文关键信息 */}
        <div style={{ background: "#fafafa", padding: "10px 14px", borderRadius: 6, border: "1px solid #f0f0f0" }}>
          <Space direction="vertical" size={4} style={{ width: "100%", fontSize: 13 }}>
            <div>
              <Text type="secondary" style={{ width: 120, display: "inline-block" }}>目标 Server：</Text>
              <Text strong>{result.serverIp}:{result.serverPort}</Text>
            </div>
            <div>
              <Text type="secondary" style={{ width: 120, display: "inline-block" }}>测试账号：</Text>
              <Text>{result.username}</Text>
            </div>
            {controllerHost ? (
              <div>
                <Text type="secondary" style={{ width: 120, display: "inline-block" }}>SDP 控制器：</Text>
                <Text>{controllerHost}:{controllerPort}</Text>
              </div>
            ) : null}
          </Space>
        </div>

        {/* 处置与排查建议 */}
        <div>
          <Text strong style={{ fontSize: 14, display: "inline-flex", alignItems: "center", gap: 6 }}>
            <BulbOutlined style={{ color: "#faad14" }} />
            处置与排查建议：
          </Text>
          <ol style={{ paddingLeft: 20, margin: "8px 0 0 0", lineHeight: 1.8 }}>
            {result.actionSuggestions.map((action, idx) => (
              <li key={idx}>
                {action.includes("iperf3 -s") ? (
                  <span>
                    {action.split("iperf3 -s")[0]}
                    <code style={{ background: "#f5f5f5", padding: "2px 6px", borderRadius: 4, color: "#1677ff" }}>
                      iperf3 -s -p {result.serverPort}
                    </code>
                    <Button
                      type="link"
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={() => copyText(`iperf3 -s -p ${result.serverPort}`, "服务端启动命令")}
                    >
                      复制命令
                    </Button>
                    {action.split(`iperf3 -s -p ${result.serverPort}`)[1] || ""}
                  </span>
                ) : (
                  action
                )}
              </li>
            ))}
          </ol>
        </div>
      </Space>
    </Modal>
  );
}
