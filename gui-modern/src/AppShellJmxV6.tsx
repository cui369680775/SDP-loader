import { useMemo, useState } from "react";
import { Card, Input, Modal } from "antd";
import { useEffect, useRef } from "react";

export default function AppShellJmxV6() {
  const [helpOpen, setHelpOpen] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const helpText = useMemo(
    () => `Agent 帮助手册

1) Linux 安装/更新 Agent
curl -fsSL http://<manager-ip>:18081/api/bundle/install.sh | bash

2) 查看服务状态
sudo systemctl status quic-remote-agent --no-pager

3) 启动/停止/重启
sudo systemctl start quic-remote-agent
sudo systemctl stop quic-remote-agent
sudo systemctl restart quic-remote-agent

4) 开机自启
sudo systemctl enable quic-remote-agent
sudo systemctl disable quic-remote-agent

5) 日志排查
sudo journalctl -u quic-remote-agent -n 200 --no-pager
ss -lntp | grep 18080
curl -v --max-time 3 http://127.0.0.1:18080/health

6) 卸载 Agent
sudo systemctl stop quic-remote-agent
sudo systemctl disable quic-remote-agent
sudo systemctl reset-failed quic-remote-agent || true
sudo pkill -f quic-remote-agent || true
sudo rm -f /etc/systemd/system/multi-user.target.wants/quic-remote-agent.service
sudo rm -f /etc/systemd/system/quic-remote-agent.service
sudo systemctl daemon-reload
sudo rm -rf /opt/quic-remote

7) 安装后快速核对（建议）
ss -lntp | grep 18080
curl -s http://127.0.0.1:18080/health
curl -s http://<manager-ip>:18081/api/agent/list

8) 手动注册到 Manager（可选）
curl -X POST http://<manager-ip>:18081/api/agent/register \\
  -H "Content-Type: application/json" \\
  -d '{"name":"<agent-name>","host":"<agent-ip>","agent_port":18080,"base_url":"http://<agent-ip>:18080"}'
`,
    []
  );

  useEffect(() => {
    const installFetchProxy = () => {
      try {
        const win = iframeRef.current?.contentWindow as (Window & {
          __agentProxyPatched?: boolean;
          __statusRetryMap?: Record<string, number>;
        }) | null;
        if (!win || win.__agentProxyPatched) return;
        const rawFetch = win.fetch.bind(win);
        const defaultManagerBase = "http://127.0.0.1:18081";
        win.__statusRetryMap = win.__statusRetryMap || {};
        win.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
          const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          const isAgentCall = /^https?:\/\/[^/]+:18080\/(api\/run\/|health)/i.test(rawUrl);
          if (!isAgentCall) {
            return rawFetch(input as RequestInfo, init);
          }
          const headers: Record<string, string> = {};
          if (init?.headers && typeof init.headers === "object") {
            if (Array.isArray(init.headers)) {
              for (const [k, v] of init.headers) headers[String(k)] = String(v);
            } else if (init.headers instanceof Headers) {
              init.headers.forEach((v, k) => {
                headers[k] = v;
              });
            } else {
              for (const [k, v] of Object.entries(init.headers as Record<string, string>)) headers[k] = String(v);
            }
          }
          const body = typeof init?.body === "string" ? init.body : "";
          const managerBase = defaultManagerBase;
          const proxyPayload = {
            target_url: rawUrl,
            method: (init?.method || "GET").toUpperCase(),
            headers,
            body
          };
          const doProxy = async (): Promise<Response> =>
            await rawFetch(`${managerBase}/api/agent/proxy`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(proxyPayload)
            });

          const isStartCall = /\/api\/run\/start$/i.test(rawUrl);
          const isStatusCall = /\/api\/run\/[^/]+\/status$/i.test(rawUrl);
          let proxyResp = await doProxy();
          if (!isStatusCall && !isStartCall) return proxyResp;
          if (!proxyResp.ok) return proxyResp;

          let statusObj: any = null;
          try {
            statusObj = await proxyResp.clone().json();
          } catch {
            return proxyResp;
          }
          const status = String(statusObj?.status || "").toLowerCase();
          const terminal = status === "done" || status === "failed" || status === "stopped";
          const missingSummary = terminal && !statusObj?.summary;
          const jobId = String(statusObj?.job_id || "").trim();

          // Some legacy agents return terminal status too early in start response.
          // Force one round of polling by downgrading to running.
          if (isStartCall && missingSummary && jobId) {
            statusObj.status = "running";
            return new Response(JSON.stringify(statusObj), {
              status: 200,
              headers: { "Content-Type": "application/json" }
            });
          }

          if (!isStatusCall || !missingSummary) return proxyResp;

          for (let i = 0; i < 5; i += 1) {
            await new Promise((resolve) => window.setTimeout(resolve, 800));
            const nextResp = await doProxy();
            if (!nextResp.ok) continue;
            try {
              const nextObj = await nextResp.clone().json();
              statusObj = nextObj;
              const nextStatus = String(nextObj?.status || "").toLowerCase();
              const nextTerminal = nextStatus === "done" || nextStatus === "failed" || nextStatus === "stopped";
              if (!nextTerminal || nextObj?.summary) {
                if (jobId) win.__statusRetryMap![jobId] = 0;
                return nextResp;
              }
            } catch {
              return nextResp;
            }
          }

          // Keep polling for a while if terminal status has no summary yet.
          if (jobId) {
            const hit = (win.__statusRetryMap![jobId] || 0) + 1;
            win.__statusRetryMap![jobId] = hit;
            if (hit <= 3) {
              statusObj.status = "running";
            }
          }
          return new Response(JSON.stringify(statusObj), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        };
        win.__agentProxyPatched = true;
      } catch {
        // ignore patch failures
      }
    };

    const injectHelpButton = () => {
      try {
        const doc = iframeRef.current?.contentDocument;
        if (!doc) return;
        if (doc.getElementById("agent-help-manual-btn")) return;
        const buttons = Array.from(doc.querySelectorAll("button"));
        const anchor =
          buttons.find((b) => (b.textContent || "").includes("生成一键部署命令")) ||
          buttons.find((b) => (b.textContent || "").includes("同步部署服务列表"));
        if (!anchor || !anchor.parentElement) return;
        const btn = doc.createElement("button");
        btn.id = "agent-help-manual-btn";
        btn.type = "button";
        btn.className = anchor.className;
        btn.textContent = "Agent帮助手册";
        btn.onclick = (e) => {
          e.preventDefault();
          setHelpOpen(true);
        };
        anchor.parentElement.insertBefore(btn, anchor.nextSibling);
      } catch {
        // ignore timing issues
      }
    };

    const iframe = iframeRef.current;
    const onLoad = () => {
      installFetchProxy();
      injectHelpButton();
    };
    iframe?.addEventListener("load", onLoad);
    const timer = window.setInterval(() => {
      installFetchProxy();
      injectHelpButton();
    }, 1200);
    return () => {
      iframe?.removeEventListener("load", onLoad);
      window.clearInterval(timer);
    };
  }, []);

  return (
    <div style={{ padding: 8, height: "100vh", overflow: "hidden" }}>
      <Card bordered={false} bodyStyle={{ padding: 0 }}>
        <iframe
          ref={iframeRef}
          title="legacy-quic-runner"
          src="/legacy/index.html"
          style={{ width: "100%", height: "calc(100vh - 16px)", border: "none", borderRadius: 8 }}
        />
      </Card>

      <Modal
        title="Agent帮助手册"
        open={helpOpen}
        onCancel={() => setHelpOpen(false)}
        onOk={() => setHelpOpen(false)}
        width={920}
        cancelButtonProps={{ style: { display: "none" } }}
      >
        <Input.TextArea readOnly autoSize={{ minRows: 16, maxRows: 30 }} value={helpText} />
      </Modal>
    </div>
  );
}
