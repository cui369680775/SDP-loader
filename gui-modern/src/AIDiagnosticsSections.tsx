import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Drawer, Empty, Input, List, message, Select, Space, Spin, Table, Tag, Tooltip, Typography } from "antd";
import { CopyOutlined, ReloadOutlined, RobotOutlined } from "@ant-design/icons";
import { Section, Stack, Field, FieldGrid } from "./ui/Layout";

const { Text, Paragraph } = Typography;

type ChatAction = {
  tool: string;
  summary: string;
  args?: Record<string, unknown>;
  reason?: string;
  warning?: string;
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
  auth_required: boolean;
  container_writes: boolean;
  http_token_configured: boolean;
  http_token_source: "environment" | "saved" | "process" | string;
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
  onSaveToken: (token: string) => Promise<void>;
  onCopyGuide: () => void;
}) {
  const { managerBase, status, busy, loadError, onRefresh, onToggle, onSaveToken, onCopyGuide } = props;
  const exposed = Boolean(status?.exposed);
  const running = Boolean(status?.running);
  const [tokenInput, setTokenInput] = useState("");
  const [savingToken, setSavingToken] = useState(false);
  const tokenFromEnvironment = status?.http_token_source === "environment";
  const tokenConfigured = Boolean(status?.http_token_configured);

  const generateToken = useCallback(() => {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    let binary = "";
    for (const value of bytes) binary += String.fromCharCode(value);
    setTokenInput(btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""));
  }, []);

  const saveToken = useCallback(async () => {
    const token = tokenInput.trim();
    if (!token) {
      message.warning("请先填写或生成服务令牌");
      return;
    }
    setSavingToken(true);
    try {
      await onSaveToken(token);
      message.success("服务令牌已保存并生效");
    } catch (failure) {
      message.error(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSavingToken(false);
    }
  }, [onSaveToken, tokenInput]);

  const copyToken = useCallback(async () => {
    if (!tokenInput.trim()) return;
    try {
      await navigator.clipboard.writeText(tokenInput.trim());
      message.success("服务令牌已复制");
    } catch {
      message.warning("浏览器拒绝写入剪贴板，请手动复制");
    }
  }, [tokenInput]);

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

      <div style={{ marginTop: 16, paddingTop: 16, borderTop: "1px solid rgba(5, 5, 5, 0.08)" }}>
        <Space size={8} wrap style={{ marginBottom: 8 }}>
          <Text strong>服务令牌</Text>
          <Tag color={tokenConfigured ? "green" : "default"}>
            {tokenFromEnvironment ? "环境变量" : tokenConfigured ? "页面已配置" : "未配置"}
          </Tag>
        </Space>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <Input.Password
            value={tokenInput}
            disabled={tokenFromEnvironment || busy || savingToken}
            placeholder={
              tokenFromEnvironment
                ? "由 SDP_MCP_HTTP_TOKEN 环境变量提供"
                : tokenConfigured
                  ? "已保存；输入新令牌可轮换"
                  : "粘贴令牌，或点击右侧生成"
            }
            onChange={(event) => setTokenInput(event.target.value)}
            style={{ flex: "1 1 320px", minWidth: 240 }}
          />
          <Button
            icon={<ReloadOutlined />}
            disabled={tokenFromEnvironment || busy || savingToken}
            onClick={generateToken}
          >
            生成
          </Button>
          <Button
            type="primary"
            loading={savingToken}
            disabled={tokenFromEnvironment || busy || !tokenInput.trim()}
            onClick={saveToken}
          >
            保存令牌
          </Button>
          <Button
            icon={<CopyOutlined />}
            disabled={!tokenInput.trim()}
            onClick={copyToken}
          >
            复制
          </Button>
        </div>
        <Text type="secondary" style={{ display: "block", marginTop: 8, fontSize: 12 }}>
          {tokenFromEnvironment
            ? "环境变量优先级最高。如需在页面管理令牌，请移除 SDP_MCP_HTTP_TOKEN 后重启 Manager。"
            : "令牌保存在 Manager 工作目录，仅本机页面可配置。保存时会重启 MCP，已连接的外部 Agent 需要重新连接。"}
        </Text>
      </div>

      {exposed && (
        <Alert
          style={{ marginTop: 12 }}
          type="warning"
          showIcon
          message="已对外开放：访问需要 MCP 服务令牌"
          description={
            status?.container_writes
              ? "全局容器写开关已开启。diag.action 可执行受控的容器启停，运行时任务冲突仍会被 Manager 拦截；请继续用防火墙限制来源 IP。"
              : "容器启停仍被全局写开关禁用，原有诊断白名单保持不变。请用防火墙限制来源 IP，并妥善保管 SDP_MCP_HTTP_TOKEN。"
          }
        />
      )}
      {status && !status.http_token_configured && (
        <Alert
          style={{ marginTop: 12 }}
          type="info"
          showIcon
          message="当前使用进程内服务令牌，仅支持本机内置 Agent"
          description="如需开放给其他 Agent，请在下方生成或填写服务令牌并保存。"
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

