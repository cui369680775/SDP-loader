import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Drawer, Empty, Input, List, Select, Space, Spin, Table, Tag, Tooltip, Typography } from "antd";
import { RobotOutlined } from "@ant-design/icons";
import { Section, Stack, Field, FieldGrid } from "./ui/Layout";

const { Text, Paragraph } = Typography;

type ChatAction = {
  tool: string;
  summary: string;
  args?: Record<string, unknown>;
  reason?: string;
  write: boolean;
};

/**
 * MCP 服务卡片。
 *
 * 只控制"是否对外暴露"，端口固定 18089 —— 接入指南和防火墙规则都写死了这个端口，
 * 让它可配置等于让两份文档同时失效。开关的语义是绑定地址变化：
 * 关闭 = 127.0.0.1（仅本机），打开 = 0.0.0.0（其他 agent 可连）。
 */
export type McpStatus = {
  running: boolean;
  exposed: boolean;
  port: number;
  endpoint: string;
  tools: number;
  version: string;
  pid: number;
  started_at: string;
  last_error: string;
  binary_present: boolean;
};

function statusTag(status: McpStatus | null) {
  if (!status) return <Tag>读取中</Tag>;
  if (!status.binary_present) return <Tag color="red">缺少二进制</Tag>;
  if (!status.running) return <Tag color="default">未启动</Tag>;
  return status.exposed ? <Tag color="orange">已对外开放</Tag> : <Tag color="green">仅本机</Tag>;
}

export function McpServiceCard(props: {
  managerBase: string;
  status: McpStatus | null;
  busy: boolean;
  loadError?: string;
  onRefresh: () => void;
  onToggle: (enabled: boolean, expose: boolean) => void;
  onCopyGuide: () => void;
}) {
  const { managerBase, status, busy, loadError, onRefresh, onToggle, onCopyGuide } = props;
  const exposed = Boolean(status?.exposed);
  const running = Boolean(status?.running);

  return (
    <Section
      title="MCP 服务（供外部 Agent 接入）"
      collapsible
      defaultCollapsed
      storageKey="ai-diagnostics-mcp"
      extra={
        <Space>
          {statusTag(status)}
          <Button size="small" onClick={onRefresh} loading={busy}>刷新</Button>
        </Space>
      }
    >
      <Paragraph type="secondary" style={{ marginBottom: 12 }}>
        把压测与诊断能力通过 MCP 协议开放给其他 AI（Codex、DeepSeek Harness、Claude 等）。
        服务由 Manager 托管，关闭页面不影响已连接的 Agent。
      </Paragraph>

      {loadError ? (
        <Alert
          style={{ marginBottom: 12 }}
          type="warning"
          showIcon
          message="读取 MCP 服务状态失败"
          description={`${loadError}。请确认 Manager 已启动且地址为 ${managerBase}，修改后可点右上「刷新」重试。`}
        />
      ) : null}

      <dl className="ui-kv ui-kv-compact" style={{ gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr)" }}>
        <div className="ui-kv-item">
          <dt className="ui-kv-label">服务地址</dt>
          <dd className="ui-kv-value">
            <Text code ellipsis style={{ maxWidth: "100%" }}>{status?.endpoint || `http://127.0.0.1:${status?.port || 18089}/mcp`}</Text>
          </dd>
        </div>
        <div className="ui-kv-item">
          <dt className="ui-kv-label">工具数量</dt>
          <dd className="ui-kv-value">{status?.running ? status.tools : "—"}</dd>
        </div>
        <div className="ui-kv-item">
          <dt className="ui-kv-label">进程 PID</dt>
          <dd className="ui-kv-value">{status?.pid ? status.pid : "—"}</dd>
        </div>
      </dl>

      <Space style={{ marginTop: 12 }} wrap>
        <Button
          type={running ? "default" : "primary"}
          loading={busy}
          onClick={() => onToggle(!running, exposed)}
        >
          {running ? "停止服务" : "启动服务"}
        </Button>
        <Button
          disabled={busy}
          danger={exposed}
          onClick={() => onToggle(true, !exposed)}
        >
          {exposed ? "改为仅本机访问" : "对外开放给其他 Agent"}
        </Button>
        <Button disabled={!running} onClick={onCopyGuide}>复制接入指南</Button>
      </Space>

      {exposed && (
        <Alert
          style={{ marginTop: 12 }}
          type="warning"
          showIcon
          message="已对外开放：该端点没有鉴权"
          description="diag.action 包含重启/停止服务等 7 个写操作。请用防火墙限制来源 IP，不要直接暴露到办公网段。"
        />
      )}
      {status?.last_error && (
        <Alert style={{ marginTop: 12 }} type="error" showIcon message={status.last_error} />
      )}
      {status && !status.binary_present && (
        <Alert
          style={{ marginTop: 12 }}
          type="error"
          showIcon
          message="未找到 sdp-perf-mcp 可执行文件"
          description="请确认它和 Manager 在同一目录，或以 -mcp-bin 指定路径后重启 Manager。"
        />
      )}
      <Text type="secondary" style={{ display: "block", marginTop: 12, fontSize: 12 }}>
        Manager: {managerBase}
      </Text>
    </Section>
  );
}

/**
 * 内置助手（内置 AI Agent）。
 *
 * 三个能力点在这里汇合：
 *  1. 技能：不同的问法用不同的工具子集和输出契约，避免「问报告却去压测」。
 *  2. 记忆：会话落盘可恢复；实测结论由 finalize 自动写入，可在这里查。
 *  3. 知识库：Manager 侧按问题检索，只把相关段落塞进上下文。
 *
 * 和 MCP 的区别：MCP 是把工具交给"别人的 agent"，内置助手是 Manager 自己
 * 调 LLM 并执行同一批工具。两者共用「AI智能评估」里那份 LLM 配置。
 */
export { BuiltinAssistant } from "./BuiltinAssistant";
export type { ChatAction } from "./BuiltinAssistant";

