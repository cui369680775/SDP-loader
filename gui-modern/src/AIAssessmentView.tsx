import { useEffect, useMemo, useState } from "react";
import { Alert, Button, Card, Empty, Input, message, Space, Spin, Table, Tag, Typography } from "antd";
import { RobotOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { useAppShellJmxV5Context } from "./AppShellJmxV5Context";
import { fetchLLMConfig, runAIAnalysis, saveLLMConfig, testLLMConnection, type LLMConfig } from "./llmClient";
import {
  AI_CONFIDENCE_LABEL,
  AI_DATA_QUALITY_LABEL,
  AI_SEVERITY_LABEL,
  aiReportSections,
  validateAnalysisResponse,
  type AIAnalysisResponse,
  type AIStoredAnalysis
} from "./analysisReport";
import { extractSuspiciousPoints, type SuspiciousPoint } from "./suspiciousPoints";
import { listRunHistory, updateRunHistory, type RunHistoryRecord } from "./runHistory";
import { upsertManagerHistory } from "./managerClient";
import { FieldGrid, Field, Section, Stack } from "./ui/Layout";

const { Text, Paragraph } = Typography;
const { TextArea } = Input;

const DOMAIN_LABEL: Record<string, string> = {
  control: "控制层",
  business: "业务访问",
  wireguard: "客户端",
  tunnel: "网络链路",
  composite: "真实业务场景"
};

const SEVERITY_COLOR: Record<string, string> = {
  critical: "red",
  warning: "orange",
  info: "blue"
};

function recordEvidence(record: RunHistoryRecord) {
  return {
    hasResult: (record.rows || []).length > 0 || Boolean(record.summary) || Boolean(record.businessSummary),
    hasMonitoring: Boolean(record.monitoringSnapshot?.series?.length),
    hasAssessment: Boolean((record.summary as any)?.assessment),
    hasLogs: Boolean((record.execLog || []).length || (record.businessLog || []).length || (record.tunnelLog || []).length)
  };
}

export function AIAssessmentView() {
  const { managerBase, history, setHistory } = useAppShellJmxV5Context();
  const [config, setConfig] = useState<LLMConfig>({ base_url: "", model: "" });
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [apiKeySet, setApiKeySet] = useState(false);
  const [configLoading, setConfigLoading] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [testing, setTesting] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [extraNotes, setExtraNotes] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisError, setAnalysisError] = useState("");
  const [result, setResult] = useState<AIAnalysisResponse | null>(null);
  const [resultIssues, setResultIssues] = useState<string[]>([]);

  const records = useMemo(
    () => [...(history || [])].sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()),
    [history]
  );
  const selected = useMemo(() => records.find((record) => record.id === selectedId), [records, selectedId]);
  const suspiciousPoints = useMemo(() => (selected ? extractSuspiciousPoints(selected) : []), [selected]);

  useEffect(() => {
    let cancelled = false;
    setConfigLoading(true);
    fetchLLMConfig(managerBase)
      .then((response) => {
        if (cancelled) return;
        setConfig(response.config || { base_url: "", model: "" });
        setApiKeySet(Boolean(response.api_key_set));
        setApiKeyInput("");
      })
      .catch((error) => {
        if (!cancelled) message.error(`LLM 配置加载失败：${error instanceof Error ? error.message : String(error)}`);
      })
      .finally(() => {
        if (!cancelled) setConfigLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [managerBase]);

  useEffect(() => {
    if (!selectedId && records.length) setSelectedId(records[0].id);
  }, [records, selectedId]);

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    try {
      const response = await saveLLMConfig(managerBase, { ...config, api_key: apiKeyInput });
      setConfig(response.config || config);
      setApiKeySet(Boolean(response.api_key_set));
      setApiKeyInput("");
      message.success("LLM 配置已保存");
    } catch (error) {
      message.error(`配置保存失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    try {
      const response = await testLLMConnection(managerBase);
      message.success(`连接测试通过：${response.message || "连通正常"}（${response.model || config.model}）`);
    } catch (error) {
      message.error(`连接测试失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setTesting(false);
    }
  };

  const handleAnalyze = async () => {
    if (!selected) return;
    setAnalyzing(true);
    setAnalysisError("");
    setResult(null);
    setResultIssues([]);
    try {
      const points: SuspiciousPoint[] = extractSuspiciousPoints(selected);
      const response = await runAIAnalysis(managerBase, {
        record_id: selected.id,
        suspicious_points: points,
        extra_notes: extraNotes.trim()
      });
      const issues = validateAnalysisResponse(response);
      const stored: AIStoredAnalysis = {
        report: response.report,
        analyzed_at: response.analyzed_at,
        model: response.model,
        evidence_keys: response.evidence_keys,
        warnings: [...(response.warnings || []), ...issues],
        omitted_sections: response.omitted_sections,
        knowledge_docs: response.knowledge_docs,
        truncated: response.truncated,
        suspicious_points: points
      };
      const updated = updateRunHistory(selected.id, { aiAnalysis: stored });
      if (updated) upsertManagerHistory(managerBase, updated).catch(() => undefined);
      setHistory(listRunHistory());
      setResult(response);
      setResultIssues(issues);
      if (issues.length) message.warning("结论已生成，但部分引用未通过校验（已在结果中标注）");
      else message.success("AI 智能评估完成，已写入历史记录");
    } catch (error) {
      setAnalysisError(error instanceof Error ? error.message : String(error));
    } finally {
      setAnalyzing(false);
    }
  };

  const display: { report: AIStoredAnalysis["report"]; meta: AIStoredAnalysis } | null = useMemo(() => {
    if (result) {
      return {
        report: result.report,
        meta: {
          report: result.report,
          analyzed_at: result.analyzed_at,
          model: result.model,
          evidence_keys: result.evidence_keys,
          warnings: [...(result.warnings || []), ...resultIssues],
          omitted_sections: result.omitted_sections,
          knowledge_docs: result.knowledge_docs,
          truncated: result.truncated
        }
      };
    }
    if (selected?.aiAnalysis) return { report: selected.aiAnalysis.report, meta: selected.aiAnalysis };
    return null;
  }, [result, resultIssues, selected]);

  const configured = Boolean(config.base_url && config.model);

  const columns = [
    {
      title: "任务名称",
      dataIndex: "name",
      key: "name",
      width: 220,
      ellipsis: true,
      render: (value: string, record: RunHistoryRecord) => (
        <Space size={4}>
          <Text strong>{value || record.id}</Text>
          {record.aiAnalysis ? <Tag color="green">已分析</Tag> : null}
        </Space>
      )
    },
    {
      title: "专项",
      key: "domain",
      width: 110,
      render: (_: unknown, record: RunHistoryRecord) => DOMAIN_LABEL[record.domain || ""] || record.domain || "-"
    },
    {
      title: "状态",
      key: "status",
      width: 90,
      render: (_: unknown, record: RunHistoryRecord) => record.status || "-"
    },
    {
      title: "完成时间",
      key: "finishedAt",
      width: 170,
      render: (_: unknown, record: RunHistoryRecord) => (record.finishedAt || record.startedAt || "").replace("T", " ").slice(0, 19)
    },
    {
      title: "证据",
      key: "evidence",
      width: 230,
      render: (_: unknown, record: RunHistoryRecord) => {
        const evidence = recordEvidence(record);
        const points = record.aiAnalysis?.suspicious_points?.length ?? extractSuspiciousPoints(record).length;
        return (
          <Space size={4} wrap>
            <Tag color={evidence.hasResult ? "blue" : "default"}>{evidence.hasResult ? "结果" : "无结果"}</Tag>
            <Tag color={evidence.hasMonitoring ? "blue" : "default"}>{evidence.hasMonitoring ? "监控" : "无监控"}</Tag>
            <Tag color={evidence.hasAssessment ? "blue" : "default"}>{evidence.hasAssessment ? "规则评估" : "无评估"}</Tag>
            <Tag color={evidence.hasLogs ? "blue" : "default"}>{evidence.hasLogs ? "日志" : "无日志"}</Tag>
            {points > 0 ? <Tag color="orange">{points} 可疑点</Tag> : null}
          </Space>
        );
      }
    },
    {
      title: "分析时间",
      key: "analyzedAt",
      width: 170,
      render: (_: unknown, record: RunHistoryRecord) =>
        record.aiAnalysis ? String(record.aiAnalysis.analyzed_at || "").replace("T", " ").slice(0, 19) : "-"
    }
  ];

  return (
    <Stack>
      <div style={{ marginBottom: 16 }}>
        <Paragraph style={{ marginBottom: 4 }}>
          <RobotOutlined style={{ marginRight: 8 }} />
          <Text strong style={{ fontSize: 18 }}>AI 智能评估</Text>
        </Paragraph>
        <Text type="secondary">
          基于本次压测的真实结果数据、资源监控、日志与规则引擎评估，接入 LLM 产出可追溯的诊断结论。
          本页结论仅作诊断参考，容量验收判定始终以规则引擎（assessment）与纯函数结论为准。
        </Text>
      </div>

      <Section title="1. LLM 接入配置" extra={
        <Space>
          <Tag color={configured ? "green" : "red"}>{configured ? "已配置" : "未配置"}</Tag>
          <Button size="small" onClick={handleTestConnection} loading={testing} disabled={!configured || configLoading}>测试连接</Button>
          <Button size="small" type="primary" onClick={handleSaveConfig} loading={savingConfig}>保存配置</Button>
        </Space>
      }>
        {configLoading ? (
          <Spin size="small" />
        ) : (
          <FieldGrid columns={3}>
            <Field label="Base URL（OpenAI 兼容，含 /v1）">
              <Input
                value={config.base_url}
                placeholder="http://127.0.0.1:11434/v1 或 https://api.deepseek.com/v1"
                onChange={(event) => setConfig({ ...config, base_url: event.target.value })}
              />
            </Field>
            <Field label="模型名称">
              <Input
                value={config.model}
                placeholder="qwen-max / deepseek-v3 / llama3 等"
                onChange={(event) => setConfig({ ...config, model: event.target.value })}
              />
            </Field>
            <Field label={`API Key${apiKeySet ? "（已保存，留空保持不变）" : ""}`}>
              <Input.Password
                value={apiKeyInput}
                placeholder={apiKeySet ? "••••••（已保存）" : "sk-..."}
                onChange={(event) => setApiKeyInput(event.target.value)}
              />
            </Field>
            <Field label="超时（秒）">
              <Input
                type="number"
                value={config.timeout_sec ?? 180}
                onChange={(event) => setConfig({ ...config, timeout_sec: Number(event.target.value) || 180 })}
              />
            </Field>
            <Field label="最大输出 Token">
              <Input
                type="number"
                value={config.max_tokens ?? 4096}
                onChange={(event) => setConfig({ ...config, max_tokens: Number(event.target.value) || 4096 })}
              />
            </Field>
            <Field label="温度">
              <Input
                type="number"
                step={0.1}
                value={config.temperature ?? 0.2}
                onChange={(event) => setConfig({ ...config, temperature: Number(event.target.value) })}
              />
            </Field>
          </FieldGrid>
        )}
        <Alert
          style={{ marginTop: 12 }}
          type="info"
          showIcon
          message="配置保存在 Manager 侧 llm-config.json（0600），API Key 不会出现在页面回显或日志中。支持公有云与内网自建的 OpenAI 兼容端点。"
        />
      </Section>

      <Section title="2. 选择压测记录">
        <Table
          rowKey="id"
          size="small"
          columns={columns}
          dataSource={records}
          pagination={{ pageSize: 8, showSizeChanger: false }}
          rowClassName={(record) => (record.id === selectedId ? "ant-table-row-selected" : "")}
          onRow={(record) => ({
            onClick: () => {
              setSelectedId(record.id);
              setResult(null);
              setResultIssues([]);
              setAnalysisError("");
            }
          })}
          locale={{ emptyText: <Empty description="暂无历史记录，请先完成一次压测" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
        />
        {selected ? (
          <Card size="small" style={{ marginTop: 12 }} title={`可疑点预览：${selected.name || selected.id}`} extra={<Tag>{suspiciousPoints.length} 个</Tag>}>
            {suspiciousPoints.length ? (
              <Stack gap="xs">
                {suspiciousPoints.map((point, index) => (
                  <div key={`${point.metric}-${index}`}>
                    <Space size={6} wrap>
                      <Tag color={SEVERITY_COLOR[point.severity] || "default"}>{AI_SEVERITY_LABEL[point.severity] || point.severity}</Tag>
                      <Text strong>{point.node_id ? `${point.node_id} · ` : ""}{point.metric}</Text>
                      <Text type="secondary">峰值 {point.peak_value}</Text>
                      {point.start_at ? (
                        <Text type="secondary">
                          {point.start_at.replace("T", " ").slice(11, 19)} ~ {point.end_at.replace("T", " ").slice(11, 19)}
                        </Text>
                      ) : null}
                      {point.related_log_lines?.length ? <Tag color="purple">{point.related_log_lines.length} 条关联日志</Tag> : null}
                    </Space>
                    <div><Text type="secondary" style={{ fontSize: 12 }}>{point.reason}</Text></div>
                  </div>
                ))}
              </Stack>
            ) : (
              <Text type="secondary">未检测到指标异常窗口（监控告警/尖峰/对齐日志均无命中）。</Text>
            )}
          </Card>
        ) : null}
      </Section>

      <Section title="3. 执行智能评估">
        <FieldGrid columns={1}>
          <Field label="补充说明（可选）：传给模型的额外关注点">
            <TextArea
              rows={2}
              value={extraNotes}
              placeholder="例如：重点关注控制面接口在高并发下的延迟劣化；本次被测节点 svc-a 部署了网关与业务两套服务。"
              onChange={(event) => setExtraNotes(event.target.value)}
            />
          </Field>
        </FieldGrid>
        <Space style={{ marginTop: 12 }}>
          <Button
            type="primary"
            icon={<ThunderboltOutlined />}
            loading={analyzing}
            disabled={!selected || !configured}
            onClick={handleAnalyze}
          >
            {analyzing ? "分析中（约 30-90 秒）..." : "开始智能评估"}
          </Button>
          {selected && !configured ? <Text type="danger">请先完成 LLM 配置</Text> : null}
          {selected && configured ? <Text type="secondary">将分析「{selected.name || selected.id}」，含 {suspiciousPoints.length} 个可疑点</Text> : null}
        </Space>
        {analysisError ? (
          <Alert style={{ marginTop: 12 }} type="error" showIcon message="分析失败" description={analysisError} />
        ) : null}
      </Section>

      {display ? (
      <Section
        title="4. 分析结论"
        extra={
          <Space>
            {display.meta.model ? <Tag>模型 {display.meta.model}</Tag> : null}
            {display.meta.knowledge_docs?.length ? <Tag color="purple">知识库 {display.meta.knowledge_docs.length} 篇</Tag> : null}
            <Tag color={AI_CONFIDENCE_LABEL[display.report.confidence] === "高" ? "green" : "default"}>
                置信度 {AI_CONFIDENCE_LABEL[display.report.confidence] || display.report.confidence}
              </Tag>
              <Tag color={display.report.data_quality === "complete" ? "green" : "orange"}>
                数据 {AI_DATA_QUALITY_LABEL[display.report.data_quality] || display.report.data_quality}
              </Tag>
            </Space>
          }
        >
          {display.meta.truncated || display.meta.omitted_sections?.length ? (
            <Alert
              style={{ marginBottom: 12 }}
              type="warning"
              showIcon
              message="上下文经过裁剪"
              description={`为控制长度，以下章节未进入模型上下文：${(display.meta.omitted_sections || []).join("、") || "部分内容截断"}。结论的完整性受限，已在局限中说明。`}
            />
          ) : null}
          {(display.meta.warnings || []).length ? (
            <Alert
              style={{ marginBottom: 12 }}
              type="warning"
              showIcon
              message={`校验提示（${display.meta.warnings!.length}）`}
              description={
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {display.meta.warnings!.map((warning, index) => <li key={index}>{warning}</li>)}
                </ul>
              }
            />
          ) : null}
          {aiReportSections(display.report, {
            includeMeta: true,
            model: display.meta.model,
            analyzedAt: display.meta.analyzed_at
          }).map((section) => (
            <div key={section.key} style={{ marginBottom: 16 }}>
              <Text strong>{section.title}</Text>
              <div style={{ marginTop: 4 }}>
                {section.key === "findings"
                  ? chunkFindings(section.lines).map((finding, index) => (
                    <Card key={index} size="small" style={{ marginBottom: 8 }}>
                      {finding.map((line, lineIndex) => {
                        if (lineIndex === 0) {
                          const match = /^\[(.+?)\]\s*(.*)$/.exec(line);
                          return (
                            <div key={lineIndex}>
                              {match ? <Tag color={SEVERITY_COLOR[match[1]] || "default"}>{match[1]}</Tag> : null}
                              <Text strong>{match ? match[2] : line}</Text>
                            </div>
                          );
                        }
                        if (line.startsWith("  证据：")) {
                          return (
                            <div key={lineIndex}>
                              <Text type="secondary" style={{ fontSize: 12 }}>{line}</Text>
                            </div>
                          );
                        }
                        return (
                          <Paragraph key={lineIndex} style={{ margin: "4px 0", whiteSpace: "pre-wrap" }}>
                            <Text type={line.startsWith("  ") ? undefined : "secondary"}>{line.trim()}</Text>
                          </Paragraph>
                        );
                      })}
                    </Card>
                  ))
                  : section.lines.map((line, index) => (
                    <Paragraph key={index} style={{ margin: "4px 0", whiteSpace: "pre-wrap" }}>
                      <Text>{line}</Text>
                    </Paragraph>
                  ))}
              </div>
            </div>
          ))}
          <Alert
            type="info"
            showIcon
            message="红线提示"
            description="以上为 LLM 基于真实证据的诊断参考，不构成验收判定；验收结论请以目标验收页与报告中的规则引擎评估为准。"
          />
        </Section>
      ) : null}
    </Stack>
  );
}

function chunkFindings(lines: string[]): string[][] {
  const findings: string[][] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line.startsWith("[")) {
      if (current.length) findings.push(current);
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length) findings.push(current);
  return findings;
}
