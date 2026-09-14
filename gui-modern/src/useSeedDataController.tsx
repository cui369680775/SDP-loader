// @ts-nocheck
import { Modal, Space, Typography, message } from "antd";
import type { AppModel } from "./types";
import { extractCsvDeviceFingerprints, fileNameFromPath } from "./appShellHelpers";
import { agentDisplayName } from "./appShellHelpers";
import { isTerminalJobStatus } from "./runJob";
import { stringifyPretty } from "./debugLogParser";

type RemoteStartResponse = { job_id: string; status?: string; command?: string };
type RemoteStatusResponse = { status: string; logs?: string; output_dir?: string; summary?: any; error?: string };
const CSV_CACHE_KEY = "quic-loader.csv-cache.v1";
type EffectiveCsvInput = { content: string; name: string; path: string; displayName: string; source: string };
type SeedDataController = Record<string, any> & {
  getEffectiveCsvInput: (preferredPath?: string) => EffectiveCsvInput;
};

export function useSeedDataController(context: Record<string, any>): SeedDataController {
  const { Text } = Typography;
  const { model, patchModel, activeEnvironment, agents, managerBase, csvContent, csvName, csvSource, csvPathPreview, setCsvContent, setCsvName, setCsvSource, setCsvPathPreview, setAgents, seedPollTimerRef, seedJobId, seedAgentBaseUrl, seedRunning, seedSummaryRaw, setSeedRunning, setSeedPhase, setSeedJobId, setSeedAgentBaseUrl, setSeedSummaryRaw, setSeedLog, setSeedOutputDir, ensureManagedLocalAgent, proxyAgent } = context;

  const patchSeedData = (patch: Partial<AppModel["seedData"]>) => {
    patchModel({ ...model, seedData: { ...model.seedData, ...patch } });
  };
  const patchEnvironment = (patch: Partial<AppModel["environment"]>) => {
    patchModel({ ...model, environment: { ...model.environment, ...patch } });
  };
  const clearUploadedCsvCache = (notify = false) => {
    if (!csvContent && !csvName) return;
    setCsvContent("");
    setCsvName("");
    setCsvSource("");
    localStorage.removeItem(CSV_CACHE_KEY);
    if (notify) {
      message.info("已切换为执行端路径读取 CSV，压测时会重新读取路径文件");
    }
  };
  const updateEnvironmentCsvPath = (csvPath: string) => {
    clearUploadedCsvCache(Boolean(csvPath));
    patchEnvironment({ csvPath });
  };
  const getCachedCsv = () => {
    return { content: csvContent, name: csvName, source: csvSource };
  };
  const getEffectiveCsvInput = (preferredPath = "") => {
    const cached = getCachedCsv();
    const path = preferredPath || activeEnvironment.csvPath || model.run.csvPath;
    const previewContent = csvPathPreview?.content && !csvPathPreview.error ? csvPathPreview.content : "";
    const content = csvContent || cached.content || previewContent;
    const name = csvName || cached.name || (previewContent ? fileNameFromPath(csvPathPreview?.path || path) : "");
    return {
      content,
      name,
      path: content ? "" : path,
      displayName: name || fileNameFromPath(path),
      source: content ? (cached.source || (previewContent ? "desktop-path" : "uploaded")) : "path"
    };
  };
  const isLocalAgentTarget = (baseUrl = "") => {
    const host = safeUrlHostname(baseUrl || "http://127.0.0.1:18080").toLowerCase();
    return !host || host === "127.0.0.1" || host === "localhost" || host === "::1";
  };
  const csvPathForAgentTarget = (csvPath: string, targetBaseUrl = "http://127.0.0.1:18080") => {
    if ((csvContent || csvPathPreview?.content || "").trim()) return csvPath;
    if (isLocalAgentTarget(targetBaseUrl) && csvPathPreview?.path && !csvPathPreview.error) {
      return csvPathPreview.path;
    }
    return csvPath;
  };
  const applyEnvironmentToExecution = () => {
    patchModel({
      ...model,
      run: {
        ...model.run,
        host: activeEnvironment.controllerHost,
        port: activeEnvironment.controllerPort,
        csvPath: activeEnvironment.csvPath,
        insecure: activeEnvironment.tlsInsecure,
        remoteEnabled: model.run.remoteEnabled,
        remotePullSec: model.run.remotePullSec
      }
    });
    message.success("已将当前测试环境应用到执行配置");
  };

  const applyEnvironmentToSeedData = () => {
    patchSeedData({ adminBaseUrl: environmentController });
    message.success("已使用当前测试环境控制层地址作为管理平台地址");
  };

  const seedPlanPreview = () => {
    const seed = model.seedData;
    const targetAgent = agents.find((agent) => agent.id === seed.agentId);
    return {
      execution: seed.executionMode === "agent"
        ? `指定 Agent: ${targetAgent?.label || targetAgent?.name || seed.agentId || "未选择"}`
        : "本地托管 Agent",
      auth: seed.authMode === "token" ? "Bearer Token 复用" : "账号密码获取 token",
      adminBaseUrl: seed.adminBaseUrl,
      userGroup: seed.createUserGroup ? `${seed.userGroupNamePrefix}{timestamp}` : (seed.userGroupId || "使用已有用户组"),
      users: {
        count: seed.userCount,
        username: `${seed.usernamePrefix}{1..${seed.userCount}}`,
        deptId: seed.deptId,
        password: seed.userPassword ? "[已配置]" : "[未配置]"
      },
      apps: {
        count: seed.appCount,
        types: seed.appTypes,
        name: `${seed.appNamePrefix}{type}{index}`,
        target: {
          ip: seed.targetIp,
          domain: seed.targetDomain,
          portRange: `${seed.targetPortStart}-${seed.targetPortEnd}`
        }
      },
      appAccount: seed.bindAppAccount ? {
        username: seed.appAccountUsername,
        password: seed.appAccountPassword ? "[已配置]" : "[未配置]"
      } : "不绑定应用账号",
      authorization: seed.authorizeApps ? {
        enabled: true,
        validStart: seed.authValidStart || "执行当天 00:00:00",
        validEnd: seed.authValidEnd || "长期有效"
      } : "不自动授权用户访问应用"
    };
  };

  const createSeedLoaderConfig = () => {
    const seed = model.seedData;
    return {
      admin_base_url: seed.adminBaseUrl.trim(),
      auth_mode: seed.authMode,
      admin_username: seed.adminUsername.trim(),
      admin_password: seed.adminPassword,
      oauth_basic: seed.oauthBasic.trim(),
      login_random_str: seed.loginRandomStr.trim(),
      login_code: seed.loginCode.trim(),
      captcha_token: seed.captchaToken.trim(),
      access_token: seed.accessToken.trim(),
      insecure_tls: activeEnvironment.tlsInsecure,
      cleanup_before_create: seed.cleanupBeforeCreate,
      cleanup_only: false,
      cleanup_devices: seed.cleanupDevices,
      cleanup_device_fps: extractCsvDeviceFingerprints(csvContent),
      create_user_group: seed.createUserGroup,
      user_group_name_prefix: seed.userGroupNamePrefix.trim(),
      dept_id: seed.deptId.trim(),
      user_group_id: seed.userGroupId.trim(),
      user_count: seed.userCount,
      username_prefix: seed.usernamePrefix.trim(),
      user_password: seed.userPassword,
      app_count: seed.appCount,
      app_name_prefix: seed.appNamePrefix.trim(),
      app_types: seed.appTypes,
      target_ip: seed.targetIp.trim(),
      target_domain: seed.targetDomain.trim(),
      target_port_start: seed.targetPortStart,
      target_port_end: seed.targetPortEnd,
      app_center_id: seed.appCenterId.trim(),
      app_label_id: seed.appLabelId.trim(),
      gateway_vip: seed.gatewayVip.trim(),
      app_account_username: seed.appAccountUsername.trim(),
      app_account_password: seed.appAccountPassword,
      bind_app_account: seed.bindAppAccount,
      authorize_apps: seed.authorizeApps,
      auth_valid_start: seed.authValidStart.trim(),
      auth_valid_end: seed.authValidEnd.trim()
    };
  };

  const validateSeedData = () => {
    const seed = model.seedData;
    if (seed.executionMode === "agent" && !seed.agentId.trim()) {
      throw new Error("指定 Agent 执行时，请先选择一个在线 Agent");
    }
    if (!seed.adminBaseUrl.trim()) throw new Error("请填写管理平台地址");
    if (seed.authMode === "password" && (!seed.adminUsername.trim() || !seed.adminPassword)) {
      throw new Error("账号密码登录需要填写管理员账号和密码");
    }
    if (seed.authMode === "token" && !seed.accessToken.trim()) {
      throw new Error("Bearer Token 复用需要粘贴 access_token");
    }
    if (!seed.createUserGroup && !seed.userGroupId.trim()) {
      throw new Error("不创建用户组时，需要填写已有用户组ID");
    }
    if (!seed.appTypes.length) throw new Error("请至少选择一种应用类型");
    if (seed.appTypes.length > 0 && !seed.targetIp.trim()) {
      throw new Error("创建应用时，请填写应用目标起始IP");
    }
    if (seed.bindAppAccount && !seed.appAccountUsername.trim()) {
      throw new Error("创建应用账号绑定时，请填写应用账号");
    }
    if (seed.targetPortEnd < seed.targetPortStart) throw new Error("结束端口不能小于起始端口");
  };

  const validateSeedCleanup = () => {
    const seed = model.seedData;
    if (seed.executionMode === "agent" && !seed.agentId.trim()) {
      throw new Error("指定 Agent 执行时，请先选择一个在线 Agent");
    }
    if (!seed.adminBaseUrl.trim()) throw new Error("请填写管理平台地址");
    if (seed.authMode === "password" && (!seed.adminUsername.trim() || !seed.adminPassword)) {
      throw new Error("账号密码登录需要填写管理员账号和密码");
    }
    if (seed.authMode === "token" && !seed.accessToken.trim()) {
      throw new Error("Bearer Token 复用需要粘贴 access_token");
    }
    if (!seed.userGroupNamePrefix.trim() && !seed.appNamePrefix.trim() && !seed.usernamePrefix.trim()) {
      throw new Error("请至少保留一个用户组、应用或用户名清理前缀");
    }
  };

  const stopSeedPolling = () => {
    if (seedPollTimerRef.current) {
      window.clearInterval(seedPollTimerRef.current);
      seedPollTimerRef.current = null;
    }
  };

  const pollSeedJob = async (baseUrl: string, jobId: string) => {
    const status = await proxyAgent(baseUrl, `/api/seed/${jobId}/status?log_tail=240`) as RemoteStatusResponse;
    setSeedLog(String(status.logs || "").split("\n").filter(Boolean).slice(-240));
    setSeedOutputDir(status.output_dir || "");
    if (status.summary) setSeedSummaryRaw(status.summary);
    if (isTerminalJobStatus(status.status)) {
      stopSeedPolling();
      setSeedRunning(false);
      setSeedPhase(status.status === "done" ? "done" : "failed");
      if (status.status === "done") {
        message.success(status.summary?.config?.cleanup_only ? "铺底资产清理完成" : "铺底数据创建完成");
      } else {
        message.error(status.error || "铺底数据创建失败，请查看日志和 summary");
      }
    } else {
      setSeedPhase("running");
    }
    return status;
  };

  const resolveSeedExecutionTarget = async () => {
    if (model.seedData.executionMode === "agent") {
      await refreshAgents(managerBase);
      const latestAgents = [...await listAgents(managerBase)].sort((a, b) => agentDisplayName(a).localeCompare(agentDisplayName(b), "zh-Hans-CN"));
      setAgents(latestAgents);
      const target = latestAgents.find((agent) => agent.id === model.seedData.agentId);
      if (!target?.base_url) throw new Error("未找到铺底任务选择的 Agent，请刷新后重新选择");
      if (target.status !== "online") throw new Error(`选择的 Agent 当前不是在线状态: ${target.status || "未知"}`);
      return target.base_url;
    }
    const ensured = await ensureManagedLocalAgent();
    return ensured.base_url || "http://127.0.0.1:18080";
  };

  const stopSeedDataJob = async () => {
    if (!seedJobId || !seedAgentBaseUrl) return;
    stopSeedPolling();
    setSeedPhase("stopping");
    try {
      await proxyAgent(seedAgentBaseUrl, `/api/seed/${seedJobId}/stop`, "POST");
      await pollSeedJob(seedAgentBaseUrl, seedJobId);
      message.success("已发送停止铺底任务请求");
    } catch (error) {
      setSeedRunning(false);
      setSeedPhase("failed");
      message.error(`停止铺底任务失败: ${(error as Error).message}`);
    }
  };

  const seedSummaryUsersCsv = () => {
    const users = Array.isArray(seedSummaryRaw?.users) ? seedSummaryRaw.users : [];
    if (!users.length) return "";
    const cfg = seedSummaryRaw?.config || createSeedLoaderConfig();
    const headers = [
      "username",
      "ipPrivate",
      "NginxIP",
      "acePort",
      "ipPublic",
      "agentVersion",
      "devId",
      "osVersion",
      "osName",
      "os",
      "devType",
      "devName",
      "brand",
      "isRoot",
      "mac",
      "authType",
      "isSecondAuth",
      "code",
      "cpuArchitecture",
      "brandName",
      "brandModel",
      "osTypeDetails"
    ];
    const csvEscape = (value: any) => {
      const text = String(value ?? "");
      return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, "\"\"")}"` : text;
    };
    const rows = users.map((user: any, index: number) => {
      const username = String(user.username || "");
      const row: Record<string, any> = {
        username,
        ipPrivate: `172.16.${Math.floor(index / 240)}.${10 + (index % 240)}`,
        NginxIP: "",
        acePort: "",
        ipPublic: "1.203.158.118",
        agentVersion: activeEnvironment.variables.agentVersion || "V6.2.6_1",
        devId: String(user.dev_id || user.devId || `seed-${username || index + 1}`),
        osVersion: "Windows 11 专业版",
        osName: "Windows",
        os: "windows",
        devType: "1",
        devName: `seed-${index + 1}`,
        brand: "Windows 11 专业版",
        isRoot: "0",
        mac: String(user.mac || `02:00:${(index + 1).toString(16).padStart(2, "0")}:00:00:01`),
        authType: activeEnvironment.variables.authType || "password",
        isSecondAuth: "false",
        code: cfg.user_password || model.seedData.userPassword,
        cpuArchitecture: "amd64",
        brandName: "Windows",
        brandModel: "Windows",
        osTypeDetails: activeEnvironment.variables.osTypeDetails || "Windows"
      };
      return headers.map((header) => csvEscape(row[header])).join(",");
    });
    return [headers.join(","), ...rows].join("\n");
  };

  const applySeedUsersToEnvironment = () => {
    const csv = seedSummaryUsersCsv();
    if (!csv) {
      message.warning("当前铺底结果没有可应用的用户 CSV");
      return;
    }
    const name = `seed-users-${new Date().toISOString().replace(/[:.]/g, "-")}.csv`;
    setCsvContent(csv);
    setCsvName(name);
    setCsvSource("seed-data");
    localStorage.setItem(CSV_CACHE_KEY, JSON.stringify({ name, content: csv, updatedAt: Date.now(), source: "seed-data" }));
    patchModel({
      ...model,
      environment: {
        ...model.environment,
        csvPath: name,
        defaultPassword: model.seedData.userPassword,
        variables: {
          ...model.environment.variables,
          password: model.seedData.userPassword,
          code: model.seedData.userPassword,
          authType: model.environment.variables.authType || "password",
          agentVersion: model.environment.variables.agentVersion || "V6.2.6_1",
          osTypeDetails: model.environment.variables.osTypeDetails || "Windows"
        }
      },
      run: {
        ...model.run,
        csvPath: name
      }
    });
    message.success("已将铺底用户 CSV 应用到测试环境，接口调试会使用这些用户数据");
  };

  const startSeedDataJob = async (mode: "create" | "cleanup" = "create") => {
    if (mode === "cleanup") {
      const confirmed = await new Promise<boolean>((resolve) => {
        Modal.confirm({
          title: "确认清理铺底资产？",
          okText: "确认清理",
          okButtonProps: { danger: true },
          cancelText: "取消",
          content: (
            <Space direction="vertical">
              <Text>将按当前前缀清理管理平台中的测试用户组、测试应用和测试用户。</Text>
              <Text type="secondary">用户组前缀: {model.seedData.userGroupNamePrefix || "-"}</Text>
              <Text type="secondary">应用前缀: {model.seedData.appNamePrefix || "-"}</Text>
              <Text type="secondary">用户名前缀: {model.seedData.usernamePrefix || "-"}</Text>
            </Space>
          ),
          onOk: () => resolve(true),
          onCancel: () => resolve(false)
        });
      });
      if (!confirmed) return;
    }
    try {
      if (mode === "cleanup") {
        validateSeedCleanup();
      } else {
        validateSeedData();
      }
    } catch (error) {
      message.error((error as Error).message);
      return;
    }
    if (mode === "create") {
      const seed = model.seedData;
      const targetAgent = agents.find((agent) => agent.id === seed.agentId);
      const confirmed = await new Promise<boolean>((resolve) => {
        Modal.confirm({
          title: "确认执行铺底任务？",
          okText: "确认执行",
          cancelText: "取消",
          content: (
            <Space direction="vertical">
              <Text>将按当前配置在管理平台创建测试用户、测试应用，并按配置完成场景组和授权。</Text>
              <Text type="secondary">管理平台: {seed.adminBaseUrl || "-"}</Text>
              <Text type="secondary">执行端: {seed.executionMode === "agent" ? (targetAgent?.label || targetAgent?.name || seed.agentId || "-") : "本地托管 Agent"}</Text>
              <Text type="secondary">用户: {seed.usernamePrefix}{`1..${seed.userCount}`}，默认密码: {seed.userPassword ? "已填写" : "未填写"}</Text>
              <Text type="secondary">应用: {seed.appNamePrefix || "-"}，数量: {seed.appCount}，类型: {seed.appTypes.join(", ") || "-"}</Text>
              <Text type="secondary">用户组: {seed.createUserGroup ? `${seed.userGroupNamePrefix || "未命名"}{timestamp}` : (seed.userGroupId || "不创建/未指定")}</Text>
              <Text type="secondary">授权: {seed.authorizeApps ? "自动授权用户/用户组访问本次应用" : "不自动授权"}</Text>
            </Space>
          ),
          onOk: () => resolve(true),
          onCancel: () => resolve(false)
        });
      });
      if (!confirmed) return;
    }
    stopSeedPolling();
    setSeedRunning(true);
    setSeedPhase("starting");
    setSeedJobId("");
    setSeedOutputDir("");
    setSeedSummaryRaw(null);
    setSeedLog([`正在准备执行端并提交${mode === "cleanup" ? "清理任务" : "铺底任务"}...`]);
    try {
      const targetBaseUrl = await resolveSeedExecutionTarget();
      setSeedAgentBaseUrl(targetBaseUrl);
      const config = createSeedLoaderConfig();
      const payload = {
        config_name: "seed-config.json",
        config_content: stringifyPretty(mode === "cleanup" ? { ...config, cleanup_only: true, cleanup_before_create: true } : config),
        pull_interval_sec: 1
      };
      const started = await proxyAgent(targetBaseUrl, "/api/seed/start", "POST", payload) as RemoteStartResponse;
      if (!started.job_id) throw new Error("执行端未返回铺底任务ID");
      setSeedJobId(started.job_id);
      setSeedPhase("running");
      setSeedLog((prev) => [...prev, `${mode === "cleanup" ? "清理任务" : "铺底任务"}已启动: ${started.job_id}`, started.command || ""].filter(Boolean).slice(-240));
      const firstStatus = await pollSeedJob(targetBaseUrl, started.job_id);
      if (!isTerminalJobStatus(firstStatus.status)) {
        seedPollTimerRef.current = window.setInterval(() => {
          pollSeedJob(targetBaseUrl, started.job_id).catch((error) => {
            stopSeedPolling();
            setSeedRunning(false);
            setSeedPhase("failed");
            setSeedLog((prev) => [...prev, `轮询铺底任务失败: ${(error as Error).message}`].slice(-240));
          });
        }, 1000);
      }
    } catch (error) {
      stopSeedPolling();
      setSeedRunning(false);
      setSeedPhase("failed");
      setSeedLog((prev) => [...prev, `启动铺底任务失败: ${(error as Error).message}`].slice(-240));
      message.error(`启动铺底任务失败: ${(error as Error).message}`);
    }
  };

  return {
    patchSeedData,
    patchEnvironment,
    clearUploadedCsvCache,
    updateEnvironmentCsvPath,
    getCachedCsv,
    getEffectiveCsvInput,
    isLocalAgentTarget,
    csvPathForAgentTarget,
    applyEnvironmentToExecution,
    applyEnvironmentToSeedData,
    seedPlanPreview,
    createSeedLoaderConfig,
    validateSeedData,
    validateSeedCleanup,
    stopSeedPolling,
    pollSeedJob,
    resolveSeedExecutionTarget,
    stopSeedDataJob,
    seedSummaryUsersCsv,
    applySeedUsersToEnvironment,
    startSeedDataJob
  };
}
