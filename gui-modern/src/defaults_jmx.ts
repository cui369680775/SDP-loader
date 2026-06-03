import type { AppModel, InterfaceTemplate } from "./types";

const JSON_HEADER = { "Content-Type": "application/json" };

export const JMX_DEFAULT_TEMPLATES: InterfaceTemplate[] = [
  {
    id: "authInfo",
    name: "authInfo",
    method: "POST",
    path: "/controller/authn/authInfo",
    headers: JSON_HEADER,
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\"},\"extData\":{\"sessionId\":\"${sessionId}\"}}",
    extractors: []
  },
  {
    id: "getSpaKey",
    name: "getSpaKey",
    method: "POST",
    path: "/controller/authn/getSpaKey",
    headers: JSON_HEADER,
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\"},\"extData\":{\"sessionId\":\"${sessionId}\"}}",
    extractors: []
  },
  {
    id: "mfa",
    name: "mfa",
    method: "POST",
    path: "/controller/authn/mfa",
    headers: JSON_HEADER,
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\"},\"extData\":{\"authType\":\"${authType}\",\"sessionId\":\"${sessionId}\",\"token\":\"\",\"principal\":\"${username}\"}}",
    extractors: [{ key: "preTicket", jsonPath: "$.data.content.preTicket" }]
  },
  {
    id: "login",
    name: "login",
    method: "POST",
    path: "/controller/authn/login",
    headers: JSON_HEADER,
    bodyTemplate:
      "{\"extData\":{\"token\":\"\",\"isSecondAuth\":${isSecondAuth},\"authn\":{\"authType\":\"${authType}\",\"preTicket\":\"${preTicket}\",\"credentials\":{\"code\":\"${code}\"}},\"devInfoExt\":{\"cpuArchitecture\":\"${cpuArchitecture}\",\"brandName\":\"${brandName}\",\"brandModel\":\"${brandModel}\"}},\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\"}}",
    extractors: [{ key: "token", jsonPath: "$.data.token" }]
  },
  {
    id: "accessPolicy",
    name: "accessPolicy",
    method: "POST",
    path: "/controller/strategy/accessPolicy",
    headers: JSON_HEADER,
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\"},\"extData\":{\"token\":\"${token}\",\"pubkey\":\"${PublicKey}\"}}",
    extractors: []
  },
  {
    id: "getDistributeServer",
    name: "getDistributeServer",
    method: "POST",
    path: "/controller/admin/getDistributeServer",
    headers: JSON_HEADER,
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\"},\"extData\":{\"token\":\"${token}\",\"osTypeDetails\":\"${osTypeDetails}\"}}",
    extractors: []
  },
  {
    id: "collectPolicy",
    name: "collectPolicy",
    method: "POST",
    path: "/controller/strategy/collectPolicy",
    headers: JSON_HEADER,
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\"},\"extData\":{\"token\":\"${token}\"}}",
    extractors: []
  },
  {
    id: "getUserInfo",
    name: "getUserInfo",
    method: "POST",
    path: "/controller/authn/getUserInfo",
    headers: JSON_HEADER,
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\"},\"extData\":{\"token\":\"${token}\"}}",
    extractors: []
  },
  {
    id: "deviceList",
    name: "deviceList",
    method: "POST",
    path: "/controller/strategy/deviceList",
    headers: JSON_HEADER,
    bodyTemplate:
      "{\"extData\":{\"token\":\"${token}\",\"isSecondAuth\":${isSecondAuth},\"authn\":{\"authType\":\"${authType}\",\"preTicket\":\"${preTicket}\",\"credentials\":{\"code\":\"${code}\"}},\"devInfoExt\":{\"cpuArchitecture\":\"${cpuArchitecture}\",\"brandName\":\"${brandName}\",\"brandModel\":\"${brandModel}\"}},\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\"}}",
    extractors: []
  },
  {
    id: "accessPolicyAgain",
    name: "accessPolicyAgain",
    method: "POST",
    path: "/controller/strategy/accessPolicy",
    headers: JSON_HEADER,
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\"},\"extData\":{\"token\":\"${token}\",\"pubkey\":\"${PublicKey}\"}}",
    extractors: []
  },
  {
    id: "appList",
    name: "appList",
    method: "POST",
    path: "/controller/strategy/appList",
    headers: JSON_HEADER,
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\"},\"extData\":{\"token\":\"${token}\",\"app\":{\"pageNum\":1,\"pageSize\":20,\"tag\":\"\",\"appIds\":[]}}}",
    extractors: []
  },
  {
    id: "appLabelList",
    name: "appLabelList",
    method: "POST",
    path: "/controller/strategy/appLabelList",
    headers: JSON_HEADER,
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\"},\"extData\":{\"token\":\"${token}\",\"appLabel\":{\"pageNum\":1,\"pageSize\":20}}}",
    extractors: []
  },
  {
    id: "deviceUpload",
    name: "deviceUpload",
    method: "POST",
    path: "/controller/strategy/deviceUpload",
    headers: JSON_HEADER,
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\"},\"extData\":{\"token\":\"${token}\",\"devInfos\":\"${devInfos}\"}}",
    extractors: []
  },
  {
    id: "refreshToken",
    name: "refreshToken",
    method: "POST",
    path: "/controller/authn/refreshToken",
    headers: JSON_HEADER,
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\"},\"extData\":{\"token\":\"${token}\"}}",
    extractors: []
  },
  {
    id: "logout",
    name: "logout",
    method: "POST",
    path: "/controller/authn/logout",
    headers: JSON_HEADER,
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\"},\"extData\":{\"token\":\"${token}\"}}",
    extractors: []
  }
];

export const DEFAULT_MODEL: AppModel = {
  language: "zh",
  goal: "验证 SDP 控制层登录认证、业务访问和隧道链路的综合性能",
  environment: {
    name: "默认测试环境",
    controllerHost: "192.168.91.249",
    controllerPort: 60001,
    controllerScheme: "https",
    businessBaseUrl: "https://10.0.0.10",
    gatewayHost: "",
    gatewayPort: 0,
    csvPath: ".\\users-platform-password.csv",
    defaultUsername: "",
    defaultPassword: "Trusfort@20151010",
    tlsInsecure: true,
    remoteEnabled: false,
    remotePullSec: 5,
    variables: {
      IP: "192.168.91.249",
      ControllerPort: "60001",
      password: "Trusfort@20151010",
      agentVersion: "7.2.1",
      authType: "password",
      code: "Trusfort@20151010",
      isSecondAuth: "false",
      osTypeDetails: "Windows"
    }
  },
  activeScenarioId: "login_full_chain",
  templates: [...JMX_DEFAULT_TEMPLATES],
  scenarios: [
    {
      id: "login_full_chain",
      name: "登录完整链路",
      steps: [
        { templateId: "authInfo", alias: "authInfo", dependsOn: [], variableBindings: [] },
        { templateId: "mfa", alias: "mfa", dependsOn: ["authInfo"], variableBindings: [] },
        { templateId: "login", alias: "login", dependsOn: ["mfa"], variableBindings: [{ from: "mfa.preTicket", to: "preTicket" }] },
        { templateId: "accessPolicy", alias: "accessPolicy", dependsOn: ["login"], variableBindings: [{ from: "login.token", to: "token" }] }
      ]
    },
    {
      id: "login_app_list",
      name: "登录并拉取授权应用",
      steps: [
        { templateId: "authInfo", alias: "authInfo", dependsOn: [], variableBindings: [] },
        { templateId: "mfa", alias: "mfa", dependsOn: ["authInfo"], variableBindings: [] },
        { templateId: "login", alias: "login", dependsOn: ["mfa"], variableBindings: [{ from: "mfa.preTicket", to: "preTicket" }] },
        { templateId: "accessPolicy", alias: "accessPolicy", dependsOn: ["login"], variableBindings: [{ from: "login.token", to: "token" }] },
        { templateId: "appList", alias: "appList", dependsOn: ["login"], variableBindings: [{ from: "login.token", to: "token" }] },
        { templateId: "appLabelList", alias: "appLabelList", dependsOn: ["login"], variableBindings: [{ from: "login.token", to: "token" }] }
      ]
    },
    {
      id: "online_refresh_token",
      name: "在线用户Token刷新",
      steps: [
        { templateId: "authInfo", alias: "authInfo", dependsOn: [], variableBindings: [] },
        { templateId: "mfa", alias: "mfa", dependsOn: ["authInfo"], variableBindings: [] },
        { templateId: "login", alias: "login", dependsOn: ["mfa"], variableBindings: [{ from: "mfa.preTicket", to: "preTicket" }] },
        { templateId: "refreshToken", alias: "refreshToken", dependsOn: ["login"], variableBindings: [{ from: "login.token", to: "token" }] }
      ]
    }
  ],
  run: {
    host: "192.168.91.249",
    port: 60001,
    publicKey: "4WS0nBKgaVhXraEXPTb1TqIbI/fZvLeS4TuQyMcENVM=",
    wireGuardKeyStrategy: "static",
    wireGuardPeerPublicKey: "gbQb7c3+8hhpM2W45vw6SLlGbMGQcr7pcDnA1lLDIjg=",
    wireGuardEndpoint: "",
    csvPath: ".\\users-platform-password.csv",
    durationSec: 60,
    concurrency: 20,
    timeoutSec: 10,
    mode: "reuse_connection",
    insecure: true,
    precheckEnabled: false,
    precheckTarget: 500,
    precheckConcurrency: 20,
    accessPolicyRps: 0,
    remoteEnabled: false,
    remoteUrl: "http://127.0.0.1:18081",
    remotePullSec: 5,
    selectedAgentIds: [],
    agentWeights: {}
  },
  tunnel: {
    enabled: false,
    autoServerEnabled: false,
    serverAgentId: "",
    protocol: "udp",
    server: "",
    port: 5201,
    durationSec: 60,
    parallel: 1,
    bandwidth: "100M",
    reverse: false
  },
  business: {
    enabled: false,
    concurrency: 20,
    durationSec: 60,
    rps: 0,
    timeoutSec: 10,
    insecureTLS: true,
    keepAlive: true,
    failureSampleLimit: 50,
    wireguardInterface: "wg0",
    contextPath: "user_contexts.jsonl",
    autoStartAfterControl: false,
    selectedScenarioIds: ["business-default"],
    scenarioOrder: ["business-default"],
    interfaces: [
      {
        id: "business-health",
        name: "业务系统健康检查",
        kind: "http",
        method: "GET",
        url: "https://10.0.0.10/",
        headers: {},
        cookies: {},
        body: "",
        timeoutSec: 10,
        validation: { status_codes: [200] },
        extractors: [],
        upload: {},
        download: { save_body: false }
      }
    ],
    scenarios: [
      {
        id: "business-default",
        name: "默认业务访问场景",
        mode: "sequence",
        weight: 100,
        think_ms: 0,
        steps: [{ interface_id: "business-health", enabled: true }]
      }
    ]
  },
  composite: {
    enabled: false,
    profile: "mixed_lifecycle",
    virtualUsers: 100,
    rampUpSec: 300,
    durationSec: 1800,
    newUsersPerSec: 2,
    tokenRefreshSec: 600,
    heartbeatSec: 60,
    appListRefreshSec: 300,
    businessRpsPerUser: 0.2,
    reconnectPercent: 1,
    includeBusinessTraffic: true,
    includeTunnelMetrics: true,
    controlLifecycle: [
      {
        id: "login_and_app_list",
        name: "登录认证并拉取授权应用",
        scenarioId: "login_app_list",
        durationSec: 300,
        concurrencyPercent: 100,
        accessPolicyRps: 0,
        enabled: true
      },
      {
        id: "token_refresh",
        name: "在线用户 Token 刷新",
        scenarioId: "online_refresh_token",
        durationSec: 1800,
        concurrencyPercent: 20,
        accessPolicyRps: 0,
        enabled: true
      },
      {
        id: "app_list_poll",
        name: "在线用户授权应用列表轮询",
        scenarioId: "login_app_list",
        durationSec: 1800,
        concurrencyPercent: 20,
        accessPolicyRps: 0,
        enabled: true
      }
    ],
    notes: "真实用户生命周期：登录认证 -> 拉取授权应用 -> 在线刷新/心跳 -> 通过隧道访问授权应用。"
  },
  wireguardClientSim: {
    enabled: false,
    mode: "existing_tunnel",
    clientCount: 10,
    namespacePrefix: "sdp-client",
    sourceIpPool: "",
    wireguardInterfacePrefix: "wg-sdp",
    businessProbeUrl: "https://10.0.0.10/",
    cleanupPolicy: "always",
    notes: "第一阶段使用已有隧道或源IP绑定验证业务流量；多 namespace 托管客户端需要 Linux Agent 具备 ip netns 和 wg 工具链。"
  }
};

