// @ts-nocheck
import { Alert, Button, Card, Checkbox, Input, InputNumber, Modal, Popconfirm, Space, Switch, Table, Tag, Typography, message } from "antd";
import type { Agent } from "./managerClient";
import type { SSHAgentForm } from "./appShellHelpers";
import { agentDisplayName } from "./appShellHelpers";
import { agentBuildRevisionLabel, agentUpdateState } from "./appShellDataHelpers";
import { clampPercent } from "./runJob";
import { newSSHAgentForm } from "./appShellHelpers";
import { connectSSHManagedAgent, deleteAgentById, disconnectSSHManagedAgent, listAgents, refreshAgents, registerAgent, renameAgent, testSSHManagedAgent, updateAgent } from "./managerClient";
import { SectionTitle } from "./AppShellPrimitives";

export function useAgentManagementController(context: Record<string, any>) {
  const { Text } = Typography;
  const { model, patchModel, managerBase, agentBaseUrl, agentName, agentToken, setAgentBaseUrl, setAgentName, setAgentToken, fetchAgents, agents, agentWeights, wireGuardAgentWeights, selectedVisibleAgentIds, selectedWeightTotal, loadCandidateAgents, wireGuardSelectedAgents, wireGuardSelectedWeightTotal, sshManagedEnabled, setSshManagedEnabled, sshAgentForms, setSshAgentForms, sshAgentLoading, setSshAgentLoading, setAgents, runtimeCheckLoading, setRuntimeCheckLoading, proxyAgent, probeAgentOnline, ensureManagedLocalAgent, checkDesktopDeliveryReadiness } = context;

  const saveManualAgent = async () => {
    const baseUrl = agentBaseUrl.trim().replace(/\/+$/, "");
    if (!baseUrl) {
      message.warning("请输入 Agent 地址");
      return;
    }
    try {
      await registerAgent(managerBase, baseUrl, agentName, agentToken);
      setAgentBaseUrl("");
      setAgentName("");
      setAgentToken("");
      await fetchAgents();
      message.success("Agent 已保存并加入列表");
    } catch (e) {
      message.error(`保存 Agent 失败: ${(e as Error).message}`);
    }
  };

  const patchSSHAgentForm = (key: string, patch: Partial<SSHAgentForm>) => {
    setSshAgentForms((prev) => prev.map((item) => item.key === key ? { ...item, ...patch } : item));
  };

  const sshAgentPayload = (form: SSHAgentForm) => ({
    name: form.name.trim(),
    host: form.host.trim(),
    port: Number(form.port) || 22,
    user: form.user.trim(),
    password: form.password,
    private_key: form.privateKey,
    local_port: Number(form.localPort) || 0,
    remote_agent_host: form.remoteAgentHost.trim() || "127.0.0.1",
    remote_agent_port: Number(form.remoteAgentPort) || 18080,
    install_dir: form.installDir.trim() || "$HOME/quic-remote",
    auth_token: agentToken.trim(),
    ensure_agent: form.ensureAgent,
    upload_bundle: form.uploadBundle,
    auto_reconnect: form.autoReconnect
  });

  const testSSHAgent = async (form: SSHAgentForm) => {
    if (!form.host.trim() || !form.user.trim()) {
      message.warning("请填写 SSH 地址和用户名");
      return;
    }
    setSshAgentLoading(true);
    try {
      const resp = await testSSHManagedAgent(managerBase, sshAgentPayload(form));
      Modal.success({
        title: "SSH 连接测试通过",
        width: 640,
        content: <pre style={{ whiteSpace: "pre-wrap", background: "#f6f8fa", padding: 12, borderRadius: 6 }}>{resp.output || "OK"}</pre>
      });
    } catch (error) {
      Modal.error({
        title: "SSH 托管 Agent 连接失败",
        width: 860,
        content: (
          <pre style={{ whiteSpace: "pre-wrap", background: "#f6f8fa", padding: 12, borderRadius: 6, maxHeight: 420, overflow: "auto" }}>
            {(error as Error).message}
          </pre>
        )
      });
    } finally {
      setSshAgentLoading(false);
    }
  };

  const connectSSHAgent = async (form: SSHAgentForm) => {
    if (!form.host.trim() || !form.user.trim()) {
      message.warning("请填写 SSH 地址和用户名");
      return;
    }
    setSshAgentLoading(true);
    try {
      const resp = await connectSSHManagedAgent(managerBase, sshAgentPayload(form));
      await fetchAgents();
      Modal.success({
        title: "SSH 托管 Agent 已连接",
        width: 760,
        content: (
          <Space direction="vertical" style={{ width: "100%" }}>
            <Text>GUI 后续将通过 <Text code>{resp.base_url}</Text> 访问远端 Agent。</Text>
            <Text type="secondary">远端地址: {resp.remote_url || `${form.remoteAgentHost}:${form.remoteAgentPort}`}</Text>
            {resp.logs?.length ? <pre style={{ whiteSpace: "pre-wrap", background: "#f6f8fa", padding: 12, borderRadius: 6, maxHeight: 320, overflow: "auto" }}>{resp.logs.join("\n")}</pre> : null}
          </Space>
        )
      });
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setSshAgentLoading(false);
    }
  };

  const disconnectSSHAgent = async (agent: Agent) => {
    try {
      await disconnectSSHManagedAgent(managerBase, { id: agent.id, base_url: agent.base_url });
      message.success("SSH 隧道已断开");
      await fetchAgents();
    } catch (error) {
      message.error((error as Error).message);
    }
  };

  const updateSelectedAgentIds = (nextIds: string[]) => {
    const avg = nextIds.length ? Math.floor(100 / nextIds.length) : 0;
    const nextWeights: Record<string, number> = {};
    nextIds.forEach((id, index) => {
      nextWeights[id] = index === nextIds.length - 1 ? 100 - avg * (nextIds.length - 1) : avg;
    });
    patchModel({ ...model, run: { ...model.run, selectedAgentIds: nextIds, agentWeights: nextWeights } });
  };

  const patchAgentWeight = (agentId: string, weight: number) => {
    patchModel({ ...model, run: { ...model.run, agentWeights: { ...agentWeights, [agentId]: clampPercent(weight) } } });
  };

  const updateWireGuardSelectedAgentIds = (nextIds: string[]) => {
    const avg = nextIds.length ? Math.floor(100 / nextIds.length) : 0;
    const nextWeights: Record<string, number> = {};
    nextIds.forEach((id, index) => {
      nextWeights[id] = index === nextIds.length - 1 ? 100 - avg * (nextIds.length - 1) : avg;
    });
    patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, selectedAgentIds: nextIds, agentWeights: nextWeights } });
  };

  const patchWireGuardAgentWeight = (agentId: string, weight: number) => {
    patchModel({ ...model, wireguardClientSim: { ...model.wireguardClientSim, agentWeights: { ...wireGuardAgentWeights, [agentId]: clampPercent(weight) } } });
  };

  const renderAgentAssignmentCard = (title = "Agent 压测分配") => (
    <Card size="small" title={<SectionTitle title={title} help="按权重把本专项压测任务分配到已选择的远程 Agent；权重合计需要为 100%。" />}>
      {model.run.remoteEnabled ? (
        <Space direction="vertical" style={{ width: "100%" }} size={8}>
          <Table
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={loadCandidateAgents}
            columns={[
              {
                title: "选择",
                width: 72,
                render: (_, agent: Agent) => (
                  <Checkbox
                    checked={selectedVisibleAgentIds.includes(agent.id)}
                    onChange={(e) => {
                      const nextIds = e.target.checked
                        ? Array.from(new Set([...selectedVisibleAgentIds, agent.id]))
                        : selectedVisibleAgentIds.filter((id) => id !== agent.id);
                      updateSelectedAgentIds(nextIds);
                    }}
                  />
                )
              },
              { title: "Agent", width: 180, render: (_, agent: Agent) => agentDisplayName(agent) },
              { title: "地址", dataIndex: "base_url" },
              { title: "状态", width: 100, render: (_, agent: Agent) => agent.status === "online" ? <Tag color="green">在线</Tag> : <Tag color="orange">{agent.status || "未知"}</Tag> },
              {
                title: "分压权重",
                width: 160,
                render: (_, agent: Agent) => (
                  <InputNumber
                    min={0}
                    max={100}
                    addonAfter="%"
                    disabled={!selectedVisibleAgentIds.includes(agent.id)}
                    value={clampPercent(agentWeights[agent.id] || 0)}
                    onChange={(v) => patchAgentWeight(agent.id, Number(v) || 0)}
                  />
                )
              }
            ]}
          />
          <Text type={selectedWeightTotal === 100 ? "secondary" : "danger"}>
            Agent 分压总和: {selectedWeightTotal}%{selectedWeightTotal < 100 ? `，剩余 ${100 - selectedWeightTotal}%` : selectedWeightTotal > 100 ? `，超出 ${selectedWeightTotal - 100}%` : ""}
          </Text>
        </Space>
      ) : (
        <Alert type="info" showIcon message="当前为本地执行；开启远程执行后可在这里选择多 Agent 并配置分压权重。" />
      )}
    </Card>
  );

  const renderSSHManagedAgentPanel = () => (
    <Card
      size="small"
      title={<SectionTitle title="SSH 托管 Agent" help="客户压测机只开放 SSH 端口时开启。GUI 会为每台机器建立本地端口转发，后续仍按普通 Agent 选择和执行。" />}
      extra={<Switch checked={sshManagedEnabled} onChange={setSshManagedEnabled} checkedChildren="开启" unCheckedChildren="关闭" />}
    >
      {sshManagedEnabled ? (
        <Space direction="vertical" style={{ width: "100%" }} size={10}>
          <Alert
            type="info"
            showIcon
            message="GUI 会通过 SSH 建立本地端口转发，把远端 127.0.0.1:18080 映射为本机 127.0.0.1:本地端口。SSH 托管 Agent 本身可使用普通用户目录；WireGuard namespace、路由和 wg 操作仍需要 root 或 CAP_NET_ADMIN。"
          />
          {sshAgentForms.map((form, index) => (
            <Card
              key={form.key}
              size="small"
              title={`SSH 托管节点 ${index + 1}`}
              extra={<Button size="small" danger disabled={sshAgentForms.length <= 1} onClick={() => setSshAgentForms((prev) => prev.filter((item) => item.key !== form.key))}>删除</Button>}
            >
              <Space direction="vertical" style={{ width: "100%" }} size={10}>
                <Space wrap>
                  <Input addonBefore="节点名称" placeholder="客户压测机-01" value={form.name} style={{ width: 260 }} onChange={(e) => patchSSHAgentForm(form.key, { name: e.target.value })} />
                  <Input addonBefore="SSH地址" placeholder="公网SSH地址/堡垒机地址" value={form.host} style={{ width: 300 }} onChange={(e) => patchSSHAgentForm(form.key, { host: e.target.value })} />
                  <InputNumber addonBefore="SSH端口" min={1} max={65535} value={form.port} style={{ width: 160 }} onChange={(v) => patchSSHAgentForm(form.key, { port: Number(v) || 22 })} />
                  <Input addonBefore="用户名" placeholder="普通用户或 root" value={form.user} style={{ width: 180 }} onChange={(e) => patchSSHAgentForm(form.key, { user: e.target.value })} />
                  <Input.Password addonBefore="密码" placeholder={form.autoReconnect ? "将用于自动恢复 SSH 隧道" : "不保存，仅本次连接使用"} value={form.password} style={{ width: 260 }} onChange={(e) => patchSSHAgentForm(form.key, { password: e.target.value })} />
                </Space>
                <Space wrap>
                  <Input addonBefore="远端目录" placeholder="$HOME/quic-remote" value={form.installDir} style={{ width: 330 }} onChange={(e) => patchSSHAgentForm(form.key, { installDir: e.target.value })} />
                  <Input addonBefore="远端Agent" value={form.remoteAgentHost} style={{ width: 220 }} onChange={(e) => patchSSHAgentForm(form.key, { remoteAgentHost: e.target.value })} />
                  <InputNumber addonBefore="远端端口" min={1} max={65535} value={form.remoteAgentPort} style={{ width: 170 }} onChange={(v) => patchSSHAgentForm(form.key, { remoteAgentPort: Number(v) || 18080 })} />
                  <InputNumber addonBefore="本地端口" placeholder="自动" min={0} max={65535} value={form.localPort || undefined} style={{ width: 170 }} onChange={(v) => patchSSHAgentForm(form.key, { localPort: Number(v) || 0 })} />
                  <Checkbox checked={form.uploadBundle} onChange={(e) => patchSSHAgentForm(form.key, { uploadBundle: e.target.checked })}>自动上传/更新运行文件</Checkbox>
                  <Checkbox checked={form.ensureAgent} onChange={(e) => patchSSHAgentForm(form.key, { ensureAgent: e.target.checked })}>连接前尝试启动远端 Agent</Checkbox>
                  <Checkbox checked={form.autoReconnect} onChange={(e) => patchSSHAgentForm(form.key, { autoReconnect: e.target.checked })}>记住凭据并自动恢复</Checkbox>
                </Space>
                {form.user.trim() !== "" && form.user.trim() !== "root" && form.installDir.trim().startsWith("/opt/") ? (
                  <Alert
                    type="warning"
                    showIcon
                    message="当前是普通用户但远端目录位于 /opt，通常会因为没有写入权限导致上传失败。建议改为 $HOME/quic-remote 或 /home/用户名/quic-remote。"
                  />
                ) : null}
                <Input.TextArea
                  rows={3}
                  placeholder={form.autoReconnect ? "私钥可选。勾选自动恢复时会保存到本地 manager store，用于 GUI 重启后重建 SSH 隧道。" : "私钥可选。填私钥时可以不填密码；不会保存。"}
                  value={form.privateKey}
                  onChange={(e) => patchSSHAgentForm(form.key, { privateKey: e.target.value })}
                />
                <Space wrap>
                  <Button loading={sshAgentLoading} onClick={() => testSSHAgent(form)}>测试 SSH</Button>
                  <Button type="primary" loading={sshAgentLoading} onClick={() => connectSSHAgent(form)}>建立 SSH 托管 Agent</Button>
                </Space>
              </Space>
            </Card>
          ))}
          <Button onClick={() => setSshAgentForms((prev) => [...prev, newSSHAgentForm()])}>添加 SSH 托管 Agent</Button>
        </Space>
      ) : (
        <Text type="secondary">开启后可配置一台或多台只开放 SSH 的客户压测机，并通过隧道托管为普通 Agent 使用。</Text>
      )}
    </Card>
  );

  const deleteAgent = async (agent: Agent) => {
    try {
      await deleteAgentById(managerBase, agent.id);
      await fetchAgents();
      message.success("Agent 已删除");
    } catch (e) {
      message.error(`删除 Agent 失败: ${(e as Error).message}`);
    }
  };

  const updateRemoteAgent = async (agent: Agent) => {
    const versionInfo = agentUpdateState(agent);
    if (versionInfo.status === "latest") {
      message.info("当前 Agent 已是最新版本");
      return;
    }
    try {
      message.loading({ content: `正在更新 ${agentDisplayName(agent)} ...`, key: `agent-update-${agent.id}` });
      const resp = await updateAgent(managerBase, { id: agent.id, base_url: agent.base_url });
      const jobText = resp.job_id ? `任务 ${resp.job_id}` : "更新请求";
      message.loading({ content: `${jobText} 已下发，等待 ${agentDisplayName(agent)} 重启并上报构建修订 ...`, key: `agent-update-${agent.id}` });
      let latestVersion = agent.version || "";
      let latestBuild = agent.bundle_revision || "";
      let latestAgents: Agent[] = [];
      for (let i = 0; i < 40; i += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
        try {
          await refreshAgents(managerBase);
          latestAgents = [...await listAgents(managerBase)].sort((a, b) => agentDisplayName(a).localeCompare(agentDisplayName(b), "zh-Hans-CN"));
          setAgents(latestAgents);
          const updated = latestAgents.find((item) => item.id === agent.id || item.base_url === agent.base_url);
          latestVersion = updated?.version || latestVersion;
          latestBuild = updated?.bundle_revision || latestBuild;
          if (updated && agentUpdateState(updated).status === "latest") {
            message.success({ content: `${agentDisplayName(updated)} 已更新完成：${agentBuildRevisionLabel(updated)}`, key: `agent-update-${agent.id}`, duration: 5 });
            return;
          }
          message.loading({ content: `${jobText} 已下发，正在确认 ${agentDisplayName(agent)} 重启（${i + 1}/40）...`, key: `agent-update-${agent.id}` });
        } catch {
          // The agent may be restarting. Keep polling until timeout.
        }
      }
      throw new Error(`更新任务已下发，但 ${agentDisplayName(agent)} 未在 60 秒内上报最新构建，当前功能版本 ${latestVersion || "未知"}，构建修订 ${latestBuild ? latestBuild.slice(0, 8) : "未知"}。请查看 Agent 诊断或重新执行安装命令。`);
    } catch (e) {
      message.error({ content: `更新 Agent 失败: ${(e as Error).message}`, key: `agent-update-${agent.id}` });
      await fetchAgents();
    }
  };

  const saveAgentDisplayName = async (agent: Agent, displayName: string) => {
    const normalized = displayName.trim();
    if ((agent.display_name || "") === normalized) return;
    try {
      await renameAgent(managerBase, { id: agent.id, base_url: agent.base_url }, normalized);
      setAgents((prev) => prev.map((item) => item.id === agent.id ? { ...item, display_name: normalized } : item));
      message.success("Agent 显示名称已保存");
      await fetchAgents();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const diagnoseAgent = async (agent: Agent) => {
    const lines: string[] = [];
    const started = Date.now();
    try {
      const data = await proxyAgent(agent.base_url, "/health");
      lines.push(`[health] OK ${agent.base_url}/health cost=${Date.now() - started}ms`);
      lines.push(JSON.stringify(data, null, 2));
    } catch (e) {
      lines.push(`[health] FAIL ${agent.base_url}/health cost=${Date.now() - started}ms`);
      lines.push((e as Error).message);
    }
    Modal.info({
      title: `Agent 诊断 - ${agentDisplayName(agent)}`,
      width: 760,
      content: <pre style={{ whiteSpace: "pre-wrap", background: "#f6f8fa", padding: 12, borderRadius: 6 }}>{lines.join("\n")}</pre>
    });
  };

  const showAgentRuntimeInfo = async (agent: Agent) => {
    const lines: string[] = [];
    lines.push(`Agent: ${agentDisplayName(agent)}`);
    lines.push(`地址: ${agent.base_url}`);
    lines.push(`状态: ${agent.status || "-"}`);
    lines.push("");
    try {
      const health = await proxyAgent(agent.base_url, "/health");
      lines.push("[health]");
      lines.push(JSON.stringify(health, null, 2));
    } catch (error) {
      lines.push(`[health] 获取失败: ${(error as Error).message}`);
    }
    lines.push("");
    try {
      const list = await proxyAgent(agent.base_url, "/api/run/list");
      lines.push("[最近运行任务]");
      lines.push(JSON.stringify(list, null, 2));
    } catch (error) {
      lines.push(`[最近运行任务] 获取失败: ${(error as Error).message}`);
    }
    Modal.info({
      title: `Agent 运行信息 - ${agentDisplayName(agent)}`,
      width: 860,
      content: <pre style={{ whiteSpace: "pre-wrap", background: "#f6f8fa", padding: 12, borderRadius: 6, maxHeight: 520, overflow: "auto" }}>{lines.join("\n")}</pre>
    });
  };

  const runRuntimeCheck = async () => {
    setRuntimeCheckLoading(true);
    const lines: string[] = [];
    const mark = (ok: boolean, text: string) => lines.push(`${ok ? "[OK]" : "[FAIL]"} ${text}`);
    try {
      lines.push(`检查时间: ${new Date().toLocaleString()}`);
      try {
        const readiness = await checkDesktopDeliveryReadiness();
        if (readiness) {
          lines.push(`发布目录: ${readiness.root_dir}`);
          mark(readiness.ready, readiness.ready ? "发布包运行时文件完整" : `发布包缺少运行时文件: ${readiness.missing_bins.join(", ")}`);
        }
      } catch (error) {
        mark(false, `发布包自检失败: ${(error as Error).message}`);
      }
      try {
        const resp = await fetch(`${managerBase}/api/health`);
        mark(resp.ok, `Manager 健康检查 HTTP ${resp.status}`);
      } catch (error) {
        mark(false, `Manager 健康检查失败: ${(error as Error).message}`);
      }

      try {
        await refreshAgents(managerBase);
        mark(true, "Agent 状态刷新成功");
      } catch (error) {
        mark(false, `Agent 状态刷新失败: ${(error as Error).message}`);
      }

      let latestAgents: Agent[] = [];
      try {
        latestAgents = await listAgents(managerBase);
        setAgents(latestAgents);
        const duplicated = latestAgents.length - new Set(latestAgents.map((item) => item.base_url)).size;
        mark(duplicated === 0, duplicated === 0 ? `Agent 列表无重复，共 ${latestAgents.length} 个` : `Agent 列表存在 ${duplicated} 个重复地址`);
      } catch (error) {
        mark(false, `Agent 列表获取失败: ${(error as Error).message}`);
      }

      for (const agent of latestAgents) {
        const ok = await probeAgentOnline(agent.base_url);
        mark(ok, `${agentDisplayName(agent)} ${agent.base_url} ${ok ? "可达" : "不可达"}`);
      }

      try {
        const local = await ensureManagedLocalAgent();
        mark(Boolean(local.base_url), `本地 Agent 已就绪: ${local.base_url || "-"}`);
        if (local.base_url) {
          const ok = await probeAgentOnline(local.base_url);
          mark(ok, `本地 Agent 代理链路 ${ok ? "可达" : "不可达"}`);
        }
      } catch (error) {
        mark(false, `本地 Agent 启动/探测失败: ${(error as Error).message}`);
      }
    } finally {
      setRuntimeCheckLoading(false);
      Modal.info({
        title: "环境自检结果",
        width: 820,
        content: <pre style={{ whiteSpace: "pre-wrap", background: "#f6f8fa", padding: 12, borderRadius: 6 }}>{lines.join("\n")}</pre>
      });
    }
  };

  return {
    saveManualAgent,
    patchSSHAgentForm,
    sshAgentPayload,
    testSSHAgent,
    connectSSHAgent,
    disconnectSSHAgent,
    updateSelectedAgentIds,
    patchAgentWeight,
    updateWireGuardSelectedAgentIds,
    patchWireGuardAgentWeight,
    renderAgentAssignmentCard,
    renderSSHManagedAgentPanel,
    deleteAgent,
    updateRemoteAgent,
    saveAgentDisplayName,
    diagnoseAgent,
    showAgentRuntimeInfo,
    runRuntimeCheck
  };
}
