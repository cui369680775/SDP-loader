import { CalculatorOutlined, CheckCircleOutlined, InfoCircleOutlined, QuestionCircleOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { Alert, Card, Col, Divider, Form, InputNumber, Row, Slider, Space, Table, Tag, Tooltip, Typography } from "antd";
import React, { useMemo, useState } from "react";
import { calculateCapacityPlan, extractCapacityBaseline } from "./capacityPlanning";
import type { MonitoringSnapshot } from "./monitoringTypes";

const { Text, Title } = Typography;

interface CapacityPlannerCardProps {
  testedOnlineUsers: number;
  testedActiveUsers: number;
  monitoringSnapshot?: MonitoringSnapshot | null;
  businessRps?: number;
}

export function CapacityPlannerCard({
  testedOnlineUsers,
  testedActiveUsers,
  monitoringSnapshot,
  businessRps = 0
}: CapacityPlannerCardProps) {
  const [targetOnline, setTargetOnline] = useState<number>(Math.max(2000, (testedOnlineUsers || 1000) * 2));
  const [activeRatio, setActiveRatio] = useState<number>(20);
  const [safetyMargin, setSafetyMargin] = useState<number>(30);
  const [nodeCount, setNodeCount] = useState<number>(2);

  const baseline = useMemo(() => {
    return extractCapacityBaseline(testedOnlineUsers, testedActiveUsers, monitoringSnapshot, businessRps);
  }, [testedOnlineUsers, testedActiveUsers, monitoringSnapshot, businessRps]);

  const plan = useMemo(() => {
    return calculateCapacityPlan(baseline, {
      targetOnlineUsers: targetOnline,
      targetActiveRatioPct: activeRatio,
      safetyMarginPct: safetyMargin,
      targetNodeCount: nodeCount
    });
  }, [baseline, targetOnline, activeRatio, safetyMargin, nodeCount]);

  const sysctlColumns = [
    { title: "内核参数 (Kernel Sysctl)", dataIndex: "param", key: "param", render: (t: string) => <code>{t}</code> },
    { title: "推荐值", dataIndex: "value", key: "value", render: (v: string) => <Tag color="blue">{v}</Tag> },
    { title: "调优原因与防护场景", dataIndex: "reason", key: "reason" }
  ];

  return (
    <Card
      title={
        <Space>
          <CalculatorOutlined style={{ color: "#1677ff" }} />
          <span>生产容量与硬件选型规划器 (Capacity & Hardware Sizing)</span>
          <Tag color="cyan">决策模型</Tag>
        </Space>
      }
      style={{ marginTop: 16, border: "1px solid #e6f4ff", background: "#fafcff" }}
      size="small"
    >
      {baseline.valid ? (
        <Alert
          type="info"
          showIcon
          icon={<ThunderboltOutlined />}
          message="基于本次实测基准换算"
          description={
            <div>
              本次测试规模：在线 <strong>{baseline.testedOnlineUsers}</strong> 客户端，
              活跃 <strong>{baseline.testedActiveUsers}</strong> 并发。
              推导基线：单在线客户端内存开销约 <strong>{plan.perOnlineMemMb} MB</strong>，
              单活跃并发算力约 <strong>{plan.perActiveCpuCore} Core</strong>，
              人均峰值带宽约 <strong>{Math.round(plan.perActiveBps / 1000)} Kbps</strong>。
            </div>
          }
          style={{ marginBottom: 16 }}
        />
      ) : (
        <Alert
          type="warning"
          showIcon
          message="监控基准不可用：缺少本次压测的 CPU/内存实测采样"
          description="本任务没有可采信的资源监控数据，下方规划结果按通用经验参数粗估，仅供参考，不能作为容量验收依据。请启用被测服务资源监控后重跑。"
          style={{ marginBottom: 16 }}
        />
      )}

      <Row gutter={[24, 16]}>
        {/* Left: Input sliders */}
        <Col xs={24} md={10}>
          <Card size="small" title="生产目标规模设定" style={{ background: "#fff" }}>
            <Form layout="vertical">
              <Form.Item label={
                <Space>
                  <span>期望在线用户规模 (Online Users)</span>
                  <Tooltip title="计划接入此 SDP 网关集群的在册/总在线客户端连接数">
                    <QuestionCircleOutlined />
                  </Tooltip>
                </Space>
              }>
                <InputNumber
                  min={100}
                  max={200000}
                  step={500}
                  value={targetOnline}
                  onChange={(v) => v && setTargetOnline(v)}
                  style={{ width: "100%" }}
                  addonAfter="人"
                />
              </Form.Item>

              <Form.Item label={
                <Space>
                  <span>峰值活跃率 (Active Concurrency Ratio)</span>
                  <Tooltip title="同时发起业务数据流、隧道请求的用户占比，企业办公场景通常在 15%~30%">
                    <QuestionCircleOutlined />
                  </Tooltip>
                  <Tag color="purple">{activeRatio}% ({plan.targetActiveUsers} 并发)</Tag>
                </Space>
              }>
                <Slider
                  min={5}
                  max={100}
                  step={5}
                  value={activeRatio}
                  onChange={(v) => setActiveRatio(v)}
                />
              </Form.Item>

              <Form.Item label={
                <Space>
                  <span>冗余安全缓冲 (Safety Margin)</span>
                  <Tooltip title="预留以应对瞬间重连风暴、突发大报文加解密及系统突增流量">
                    <QuestionCircleOutlined />
                  </Tooltip>
                  <Tag color="orange">+{safetyMargin}%</Tag>
                </Space>
              }>
                <Slider
                  min={10}
                  max={100}
                  step={5}
                  value={safetyMargin}
                  onChange={(v) => setSafetyMargin(v)}
                />
              </Form.Item>

              <Form.Item label="推荐部署节点数 (Node Count)">
                <InputNumber
                  min={1}
                  max={32}
                  value={nodeCount}
                  onChange={(v) => v && setNodeCount(v)}
                  style={{ width: "100%" }}
                  addonAfter="台 (负载均衡)"
                />
              </Form.Item>
            </Form>
          </Card>
        </Col>

        {/* Right: Sizing outputs */}
        <Col xs={24} md={14}>
          <Card size="small" title="推荐硬件规格与集群配置" style={{ background: "#fff" }}>
            <Row gutter={[16, 16]}>
              <Col span={12}>
                <div style={{ padding: 12, background: "#f6ffed", border: "1px solid #b7eb8f", borderRadius: 6 }}>
                  <Text type="secondary">单机规格推荐 (Per Node)</Text>
                  <div style={{ fontSize: 20, fontWeight: "bold", color: "#389e0d", marginTop: 4 }}>
                    {plan.perNodeCpuCores} 核 CPU / {plan.perNodeMemGb} GB 内存
                  </div>
                  <div style={{ fontSize: 12, color: "#52c41a", marginTop: 4 }}>
                    集群共计 {nodeCount} 台 · 总资源: {plan.perNodeCpuCores * nodeCount}C / {plan.perNodeMemGb * nodeCount}G
                  </div>
                </div>
              </Col>

              <Col span={12}>
                <div style={{ padding: 12, background: "#e6f4ff", border: "1px solid #91caff", borderRadius: 6 }}>
                  <Text type="secondary">网络出口带宽规划</Text>
                  <div style={{ fontSize: 20, fontWeight: "bold", color: "#0958d9", marginTop: 4 }}>
                    {plan.recommendedBandwidthMbps} Mbps
                  </div>
                  <div style={{ fontSize: 12, color: "#1677ff", marginTop: 4 }}>
                    预留突发流量缓冲后建议独享带宽
                  </div>
                </div>
              </Col>

              <Col span={12}>
                <div style={{ padding: 12, background: "#fff7e6", border: "1px solid #ffd591", borderRadius: 6 }}>
                  <Text type="secondary">预计稳定态 CPU 水位</Text>
                  <div style={{ fontSize: 18, fontWeight: "bold", color: "#d46b08", marginTop: 4 }}>
                    ~{plan.estimatedCpuLoadPct}%
                  </div>
                  <div style={{ fontSize: 12, color: "#fa8c16", marginTop: 4 }}>
                    留出 {100 - plan.estimatedCpuLoadPct}% 算力应对握手与热变更
                  </div>
                </div>
              </Col>

              <Col span={12}>
                <div style={{ padding: 12, background: "#f9f0ff", border: "1px solid #d3adf7", borderRadius: 6 }}>
                  <Text type="secondary">预计内存总占用</Text>
                  <div style={{ fontSize: 18, fontWeight: "bold", color: "#531dab", marginTop: 4 }}>
                    ~{plan.totalRequiredMemGb} GB
                  </div>
                  <div style={{ fontSize: 12, color: "#722ed1", marginTop: 4 }}>
                    含操作系统及网关服务进程基底
                  </div>
                </div>
              </Col>
            </Row>

            <Divider style={{ margin: "16px 0 12px 0" }} />

            <div>
              <Text strong style={{ fontSize: 13, color: "#262626" }}>
                <CheckCircleOutlined style={{ color: "#52c41a", marginRight: 6 }} />
                推荐配套 Linux 内核参数优化 (Sysctl Tunings)
              </Text>
              <Table
                dataSource={plan.kernelSysctlRecommendations}
                columns={sysctlColumns}
                rowKey="param"
                pagination={false}
                size="small"
                style={{ marginTop: 8 }}
              />
            </div>
          </Card>
        </Col>
      </Row>
    </Card>
  );
}
