import { Alert, Button, Card, Checkbox, Collapse, Input, InputNumber, Select, Space, Tag, Typography } from "antd";
import type { AppModel } from "./types";
import type { Agent } from "./managerClient";
import type { RunPhase } from "./runJob";
import { downloadText } from "./download";
import { stringifyPretty } from "./debugLogParser";

const { Text } = Typography;

type SeedDataViewProps = {
  model: AppModel;
  agents: Agent[];
  csvContent: string;
  seedRunning: boolean;
  seedPhase: RunPhase;
  seedLog: string[];
  seedJobId: string;
  seedAgentBaseUrl: string;
  seedSummaryRaw: any;
  seedOutputDir: string;
  defaultAdminBaseUrl: string;
  patchSeedData: (patch: Partial<AppModel["seedData"]>) => void;
  fetchAgents: (options?: { silent?: boolean }) => Promise<unknown>;
  applyEnvironmentToSeedData: () => void;
  extractCsvDeviceFingerprints: (csvText: string) => string[];
  agentDisplayName: (agent: Agent) => string;
  startSeedDataJob: (mode?: "create" | "cleanup") => Promise<unknown>;
  stopSeedDataJob: () => Promise<unknown>;
  seedPlanPreview: () => unknown;
  createSeedLoaderConfig: () => unknown;
  seedSummaryUsersCsv: () => string;
  applySeedUsersToEnvironment: () => void;
  displayPath: (path: string) => string;
};

export function SeedDataView({
  model,
  agents,
  csvContent,
  seedRunning,
  seedPhase,
  seedLog,
  seedJobId,
  seedAgentBaseUrl,
  seedSummaryRaw,
  seedOutputDir,
  defaultAdminBaseUrl,
  patchSeedData,
  fetchAgents,
  applyEnvironmentToSeedData,
  extractCsvDeviceFingerprints,
  agentDisplayName,
  startSeedDataJob,
  stopSeedDataJob,
  seedPlanPreview,
  createSeedLoaderConfig,
  seedSummaryUsersCsv,
  applySeedUsersToEnvironment,
  displayPath
}: SeedDataViewProps) {
  return (
    <Card bordered={false} title="铺底数据">
      <Space direction="vertical" style={{ width: "100%" }} size={16}>
        <Alert
          type="info"
          showIcon
          message="铺底数据用于压测前创建管理端测试资产，包括用户、4层应用、7层应用、4+7层应用和应用账号绑定。默认参数按常见压测场景给出，通常只需要调整数量、目标地址和认证方式。"
        />
        <Card size="small" title="执行端">
          <Space direction="vertical" style={{ width: "100%" }} size={12}>
            <Space wrap>
              <Select
                style={{ width: 180 }}
                value={model.seedData.executionMode}
                options={[
                  { label: "本地托管 Agent", value: "local" },
                  { label: "指定 Agent", value: "agent" }
                ]}
                onChange={(v) => patchSeedData({ executionMode: v, agentId: v === "local" ? "" : model.seedData.agentId })}
              />
              {model.seedData.executionMode === "agent" && (
                <>
                  <Select
                    showSearch
                    style={{ width: 360 }}
                    placeholder="选择在线 Agent"
                    value={model.seedData.agentId || undefined}
                    optionFilterProp="label"
                    options={agents.map((agent) => ({
                      label: `${agentDisplayName(agent)} | ${agent.status || "未知"} | ${agent.base_url}`,
                      value: agent.id,
                      disabled: agent.status !== "online"
                    }))}
                    onChange={(v) => patchSeedData({ agentId: v })}
                  />
                  <Button onClick={() => fetchAgents()}>刷新 Agent</Button>
                </>
              )}
            </Space>
            <Text type="secondary">铺底任务只访问管理平台接口，默认本地执行即可；只有本机无法访问管理平台时，再选择能访问该地址的 Agent。</Text>
          </Space>
        </Card>
        <Card size="small" title="管理端认证">
          <Space direction="vertical" style={{ width: "100%" }} size={12}>
            <Space wrap>
              <Input addonBefore="管理平台地址" value={model.seedData.adminBaseUrl} style={{ width: 420 }} onChange={(e) => patchSeedData({ adminBaseUrl: e.target.value })} />
              <Button onClick={() => patchSeedData({ adminBaseUrl: defaultAdminBaseUrl })}>使用默认管理平台</Button>
              <Button onClick={applyEnvironmentToSeedData}>使用测试环境地址</Button>
              <Select
                style={{ width: 180 }}
                value={model.seedData.authMode}
                options={[
                  { label: "账号密码", value: "password" },
                  { label: "Bearer Token", value: "token" }
                ]}
                onChange={(v) => patchSeedData({ authMode: v })}
              />
            </Space>
            {model.seedData.authMode === "password" ? (
              <Space wrap>
                <Input addonBefore="管理员账号" value={model.seedData.adminUsername} style={{ width: 260 }} onChange={(e) => patchSeedData({ adminUsername: e.target.value })} />
                <Input.Password addonBefore="管理员密码" value={model.seedData.adminPassword} style={{ width: 320 }} onChange={(e) => patchSeedData({ adminPassword: e.target.value })} />
                <Input addonBefore="OAuth Basic" value={model.seedData.oauthBasic} style={{ width: 300 }} onChange={(e) => patchSeedData({ oauthBasic: e.target.value })} />
                <Input addonBefore="randomStr" placeholder="图形验证码 randomStr，可空" value={model.seedData.loginRandomStr} style={{ width: 300 }} onChange={(e) => patchSeedData({ loginRandomStr: e.target.value })} />
                <Input addonBefore="验证码" placeholder="图形验证码 code，可空" value={model.seedData.loginCode} style={{ width: 260 }} onChange={(e) => patchSeedData({ loginCode: e.target.value })} />
                <Input addonBefore="验证码令牌" placeholder="captchaToken，可空" value={model.seedData.captchaToken} style={{ width: 360 }} onChange={(e) => patchSeedData({ captchaToken: e.target.value })} />
                <Text type="secondary">账密登录会按管理端前端 JS 加密；若开启图形验证码，填 randomStr/code；若开启二次验证，可改用 Bearer Token。</Text>
              </Space>
            ) : (
              <Input.TextArea
                rows={3}
                value={model.seedData.accessToken}
                placeholder="粘贴请求标头 Authorization 的完整值，例如 Bearer xxxxxx"
                onChange={(e) => patchSeedData({ accessToken: e.target.value })}
              />
            )}
          </Space>
        </Card>
        <Card size="small" title="用户铺底">
          <Space direction="vertical" style={{ width: "100%" }} size={10}>
            <Space wrap>
              <Checkbox checked={model.seedData.cleanupBeforeCreate} onChange={(e) => patchSeedData({ cleanupBeforeCreate: e.target.checked })}>执行前清理同前缀资产</Checkbox>
              <Text type="secondary">会按用户组前缀、应用名前缀、用户名前缀查找并删除历史铺底数据。</Text>
            </Space>
            <Space wrap>
              <Checkbox checked={model.seedData.cleanupDevices} onChange={(e) => patchSeedData({ cleanupDevices: e.target.checked })}>清理用户绑定设备</Checkbox>
              <Tag color={extractCsvDeviceFingerprints(csvContent).length ? "green" : "orange"}>CSV设备指纹 {extractCsvDeviceFingerprints(csvContent).length} 个</Tag>
              <Text type="secondary">优先按 CSV 中 devFp/devId 精确清理；CSV 无设备指纹时才按用户名前缀兜底清理。</Text>
            </Space>
            <Space wrap>
              <Checkbox checked={model.seedData.createUserGroup} onChange={(e) => patchSeedData({ createUserGroup: e.target.checked })}>创建用户组</Checkbox>
              <Input addonBefore="用户组前缀" value={model.seedData.userGroupNamePrefix} style={{ width: 300 }} onChange={(e) => patchSeedData({ userGroupNamePrefix: e.target.value })} />
              <Input addonBefore="已有用户组ID" value={model.seedData.userGroupId} style={{ width: 300 }} onChange={(e) => patchSeedData({ userGroupId: e.target.value })} />
              <Input addonBefore="部门ID" value={model.seedData.deptId} style={{ width: 320 }} onChange={(e) => patchSeedData({ deptId: e.target.value })} />
              <InputNumber addonBefore="用户数" min={1} value={model.seedData.userCount} style={{ width: 180 }} onChange={(v) => patchSeedData({ userCount: Number(v) || 1 })} />
              <Input addonBefore="用户名前缀" value={model.seedData.usernamePrefix} style={{ width: 240 }} onChange={(e) => patchSeedData({ usernamePrefix: e.target.value })} />
              <Input.Password addonBefore="用户初始密码" value={model.seedData.userPassword} style={{ width: 300 }} onChange={(e) => patchSeedData({ userPassword: e.target.value })} />
            </Space>
          </Space>
        </Card>
        <Card size="small" title="应用铺底">
          <Space direction="vertical" style={{ width: "100%" }} size={12}>
            <Space wrap>
              <Select
                mode="multiple"
                style={{ width: 320 }}
                value={model.seedData.appTypes}
                options={[
                  { label: "4层应用", value: "l4" },
                  { label: "7层应用", value: "l7" },
                  { label: "4+7层应用", value: "l4_l7" }
                ]}
                onChange={(v) => patchSeedData({ appTypes: v as Array<"l4" | "l7" | "l4_l7"> })}
              />
              <InputNumber addonBefore="每类应用数" min={1} value={model.seedData.appCount} style={{ width: 180 }} onChange={(v) => patchSeedData({ appCount: Number(v) || 1 })} />
              <Input addonBefore="应用名前缀" value={model.seedData.appNamePrefix} style={{ width: 280 }} onChange={(e) => patchSeedData({ appNamePrefix: e.target.value })} />
            </Space>
            <Space wrap>
              <Input addonBefore="应用目标起始IP" value={model.seedData.targetIp} style={{ width: 280 }} onChange={(e) => patchSeedData({ targetIp: e.target.value })} />
              <Input addonBefore="7层目标域名" value={model.seedData.targetDomain} style={{ width: 300 }} onChange={(e) => patchSeedData({ targetDomain: e.target.value })} />
              <InputNumber addonBefore="起始端口" min={1} value={model.seedData.targetPortStart} style={{ width: 180 }} onChange={(v) => patchSeedData({ targetPortStart: Number(v) || 1 })} />
              <InputNumber addonBefore="结束端口" min={1} value={model.seedData.targetPortEnd} style={{ width: 180 }} onChange={(v) => patchSeedData({ targetPortEnd: Number(v) || 1 })} />
              <Input addonBefore="接入区域ID" value={model.seedData.appCenterId} style={{ width: 300 }} onChange={(e) => patchSeedData({ appCenterId: e.target.value })} />
              <Input addonBefore="应用标签ID" value={model.seedData.appLabelId} style={{ width: 300 }} onChange={(e) => patchSeedData({ appLabelId: e.target.value })} />
              <Input addonBefore="网关虚拟IP" value={model.seedData.gatewayVip} style={{ width: 260 }} onChange={(e) => patchSeedData({ gatewayVip: e.target.value })} />
            </Space>
            <Text type="secondary">7层和 4+7层应用的目标域名需要管理平台可解析；测试环境没有 DNS 时可先填写目标 IP。</Text>
          </Space>
        </Card>
        <Card size="small" title="应用账号绑定">
          <Space wrap>
            <Checkbox checked={model.seedData.bindAppAccount} onChange={(e) => patchSeedData({ bindAppAccount: e.target.checked })}>创建应用账号绑定</Checkbox>
            <Input addonBefore="应用账号" value={model.seedData.appAccountUsername} style={{ width: 260 }} onChange={(e) => patchSeedData({ appAccountUsername: e.target.value })} />
            <Input.Password addonBefore="应用账号密码" value={model.seedData.appAccountPassword} style={{ width: 320 }} onChange={(e) => patchSeedData({ appAccountPassword: e.target.value })} />
          </Space>
        </Card>
        <Card size="small" title="用户应用授权">
          <Space direction="vertical" style={{ width: "100%" }} size={10}>
            <Space wrap>
              <Checkbox checked={model.seedData.authorizeApps} onChange={(e) => patchSeedData({ authorizeApps: e.target.checked })}>自动授权本次用户访问本次应用</Checkbox>
              <Input addonBefore="授权开始" placeholder="留空默认执行当天 00:00:00" value={model.seedData.authValidStart} style={{ width: 330 }} onChange={(e) => patchSeedData({ authValidStart: e.target.value })} />
              <Input addonBefore="授权结束" placeholder="留空长期有效" value={model.seedData.authValidEnd} style={{ width: 300 }} onChange={(e) => patchSeedData({ authValidEnd: e.target.value })} />
            </Space>
            <Text type="secondary">铺底数据阶段只负责创建测试资产并完成可压测授权；失败原因会在执行结果中直接显示，详细资产写入输出文件。</Text>
          </Space>
        </Card>
        <Card size="small" title="执行控制">
          <Space wrap style={{ width: "100%", marginBottom: 12 }}>
            <Button type="primary" loading={seedRunning} onClick={() => startSeedDataJob()}>执行铺底任务</Button>
            <Button danger disabled={seedRunning} onClick={() => startSeedDataJob("cleanup")}>仅清理资产</Button>
            <Button danger disabled={!seedRunning || !seedJobId} onClick={stopSeedDataJob}>停止任务</Button>
            <Button onClick={() => downloadText("seed-plan.json", stringifyPretty(model.seedData), "application/json;charset=utf-8")}>导出页面配置</Button>
            <Button onClick={() => downloadText("seed-loader-config.json", stringifyPretty(createSeedLoaderConfig()), "application/json;charset=utf-8")}>导出执行配置</Button>
            <Button disabled={!seedSummaryUsersCsv()} onClick={() => downloadText("seed-users-control.csv", seedSummaryUsersCsv(), "text/csv;charset=utf-8")}>导出压测CSV</Button>
            <Button type="default" disabled={!seedSummaryUsersCsv()} onClick={applySeedUsersToEnvironment}>应用到测试环境</Button>
          </Space>
          <Alert
            type="info"
            showIcon
            message="铺底任务会通过本地托管 Agent 调用 seed-loader 执行。"
            description="执行前清理会先删除同前缀资产再创建；仅清理资产只删除同前缀用户组、应用和用户。输出 summary.json、seed_users.csv、seed_users_assets.csv、seed_apps.jsonl、seed_bindings.jsonl 和 seed_authorizations.jsonl。"
          />
          <Collapse
            style={{ marginTop: 12 }}
            size="small"
            items={[{
              key: "seed-plan-preview",
              label: "执行计划预览",
              children: <Input.TextArea rows={12} readOnly value={stringifyPretty(seedPlanPreview())} />
            }]}
          />
          {(seedJobId || seedLog.length > 0 || seedSummaryRaw) && (
            <Card size="small" title="执行结果" style={{ marginTop: 12 }}>
              <Space direction="vertical" style={{ width: "100%" }} size={12}>
                <Space wrap>
                  <Tag color={seedPhase === "done" ? "success" : seedPhase === "failed" ? "error" : seedRunning ? "processing" : "default"}>{seedPhase}</Tag>
                  {seedSummaryRaw && <Text>用户 {Array.isArray(seedSummaryRaw.users) ? seedSummaryRaw.users.length : 0} / 应用 {Array.isArray(seedSummaryRaw.apps) ? seedSummaryRaw.apps.length : 0} / 绑定 {Array.isArray(seedSummaryRaw.bindings) ? seedSummaryRaw.bindings.length : 0} / 授权 {Array.isArray(seedSummaryRaw.authorizations) ? seedSummaryRaw.authorizations.length : 0}</Text>}
                  {seedJobId && <Text copyable>任务ID: {seedJobId}</Text>}
                  {seedAgentBaseUrl && <Text copyable>Agent: {seedAgentBaseUrl}</Text>}
                  {seedOutputDir && <Text copyable>输出目录: {displayPath(seedOutputDir)}</Text>}
                </Space>
                {Array.isArray(seedSummaryRaw?.errors) && seedSummaryRaw.errors.length ? (
                  <Alert
                    type="error"
                    showIcon
                    message="铺底任务失败原因"
                    description={
                      <Space direction="vertical">
                        {seedSummaryRaw.errors.map((item: string, index: number) => <Text key={index} type="danger">{item}</Text>)}
                        {seedSummaryRaw.errors.some((item: string) => /auth failed|access_token|token/i.test(item)) ? (
                          <Text type="secondary">如果管理端账号密码登录需要验证码，请填写 randomStr/code 或 captchaToken；二次校验场景建议切换为 Bearer Token。</Text>
                        ) : null}
                      </Space>
                    }
                  />
                ) : null}
                <Collapse
                  size="small"
                  items={[{
                    key: "seed-log",
                    label: "执行日志",
                    children: <Input.TextArea rows={8} readOnly value={seedLog.join("\n")} placeholder="铺底任务日志会显示在这里" />
                  }, {
                    key: "seed-summary",
                    label: "summary.json",
                    children: seedSummaryRaw ? <Input.TextArea rows={12} readOnly value={stringifyPretty(seedSummaryRaw)} /> : <Text type="secondary">暂无 summary</Text>
                  }]}
                />
              </Space>
            </Card>
          )}
        </Card>
      </Space>
    </Card>
  );
}
