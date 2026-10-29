import { useCallback, useEffect, useState } from "react";
import { Alert, message, Typography } from "antd";
import { ApiOutlined } from "@ant-design/icons";
import { useAppShellJmxV5Context } from "./AppShellJmxV5Context";
import { BuiltinAssistant, McpServiceCard, type McpStatus } from "./AIDiagnosticsSections";
import { Stack } from "./ui/Layout";
import { fetchLLMConfig } from "./llmClient";

const { Paragraph, Text } = Typography;

/**
 * AI 智能诊断。
 *
 * 这一页放两条"让 AI 来诊断"的路径：
 *  1. MCP 服务——把压测/诊断能力交给外部 agent（Codex、DSH、Claude）。
 *  2. 内置助手——不接外部 agent 时，Manager 自己调 LLM 并执行同一批工具。
 * 两条路互不依赖，但共用「AI智能评估」里那一份 LLM 配置（key 不出 Manager）。
 */
export function AIDiagnosticsView() {
  const { managerBase, setView } = useAppShellJmxV5Context();
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [busy, setBusy] = useState(false);
  // 内置助手的可用性由「AI智能评估」里那份 LLM 配置决定；这里只读，不提供
  // 第二份配置入口，否则同一个 key 会有两处来源、改一处另一处不生效。
  const [llmConfigured, setLlmConfigured] = useState(false);
  // 读取失败只记状态，不弹全局 toast：这个组件在非当前视图时也会挂载，
  // 一进「历史对比」「专项报告」就先弹两条「读取 MCP 状态失败」，
  // 用户还没打开这一页就被报错拦住。失败原因改在页内提示条展示。
  const [loadError, setLoadError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const resp = await fetch(`${managerBase.replace(/\/+$/, "")}/api/analysis/mcp`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      setStatus(await resp.json());
      setLoadError("");
    } catch (failure) {
      setLoadError(failure instanceof Error ? failure.message : String(failure));
    }
  }, [managerBase]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    let cancelled = false;
    fetchLLMConfig(managerBase)
      .then((response) => {
        if (cancelled) return;
        setLlmConfigured(Boolean(response.configured ?? (response.config?.base_url && response.config?.model)));
      })
      .catch(() => {
        if (!cancelled) setLlmConfigured(false);
      });
    return () => {
      cancelled = true;
    };
  }, [managerBase]);

  const toggle = useCallback(
    async (enabled: boolean, expose: boolean) => {
      setBusy(true);
      try {
        const resp = await fetch(`${managerBase.replace(/\/+$/, "")}/api/analysis/mcp`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled, expose })
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data?.error || `HTTP ${resp.status}`);
        setStatus(data);
        message.success(enabled ? (expose ? "已启动并对外开放" : "已启动（仅本机）") : "已停止 MCP 服务");
      } catch (failure) {
        message.error(failure instanceof Error ? failure.message : String(failure));
        void refresh();
      } finally {
        setBusy(false);
      }
    },
    [managerBase, refresh]
  );

  const copyGuide = useCallback(async () => {
    const guide = [
      "# sdp-perf-mcp 接入片段",
      "",
      "Codex (config.toml):",
      "[mcp_servers.sdp_perf]",
      'command = "D:\\性能脚本优化\\quic-loader\\sdp-perf-mcp.exe"',
      'args = ["-manager", "http://127.0.0.1:18081", "-tool-name-style", "underscore"]',
      "",
      "DSH（设置 → 能力 → 添加能力 → 本地命令），参数每行一个：",
      "-manager",
      "http://127.0.0.1:18081",
      "-tool-name-style",
      "underscore",
      "",
      "HTTP 方式（已在页面开启对外暴露时）：",
      `http://<ManagerIP>:${status?.port || 18089}/mcp`,
      "",
      "详细说明见 docs/sdp-perf-mcp接入指南.md"
    ].join("\n");
    try {
      await navigator.clipboard.writeText(guide);
      message.success("接入指南已复制到剪贴板");
    } catch {
      message.warning("浏览器拒绝写入剪贴板，请手动从文档复制");
    }
  }, [status]);

  return (
    <Stack>
      <div style={{ marginBottom: 16 }}>
        <Paragraph style={{ marginBottom: 4 }}>
          <ApiOutlined style={{ marginRight: 8 }} />
          <Text strong style={{ fontSize: 18 }}>AI 智能诊断</Text>
        </Paragraph>
        <Text type="secondary">
          直接用内置助手对话，或把能力通过 MCP 协议开放给外部 AI。两者复用「AI智能评估」里同一份 LLM 配置，本页不再重复配置 key。
        </Text>
      </div>

      <McpServiceCard
        managerBase={managerBase}
        status={status}
        busy={busy}
        loadError={loadError}
        onRefresh={refresh}
        onToggle={toggle}
        onCopyGuide={copyGuide}
      />

      <BuiltinAssistant
        managerBase={managerBase}
        configured={llmConfigured}
        onConfigure={() => setView("aiAssessment")}
      />
    </Stack>
  );
}
