import type { AppModel } from "./types";

export const JMX_DEFAULT_TEMPLATES = [
  {
    id: "authInfo",
    name: "authInfo",
    method: "POST",
    path: "/controller/authn/authInfo",
    headers: { "Content-Type": "application/json" },
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:60001\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\",\"devInfo\":{\"osVersion\":\"${osVersion}\",\"osName\":\"${osName}\",\"os\":\"${os}\",\"devType\":\"${devType}\",\"devName\":\"${devName}\",\"brand\":\"${brand}\",\"isRoot\":\"${isRoot}\",\"mac\":\"${mac}\"}},\"extData\":{\"sessionId\":\"${sessionId}\"}}",
    extractors: []
  },
  {
    id: "getSpaKey",
    name: "getSpaKey",
    method: "POST",
    path: "/controller/authn/getSpaKey",
    headers: { "Content-Type": "application/json" },
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:60001\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\",\"devInfo\":{\"osVersion\":\"${osVersion}\",\"osName\":\"${osName}\",\"os\":\"${os}\",\"devType\":\"${devType}\",\"devName\":\"${devName}\",\"brand\":\"${brand}\",\"isRoot\":\"${isRoot}\",\"mac\":\"${mac}\"}},\"extData\":{\"sessionId\":\"${sessionId}\"}}",
    extractors: []
  },
  {
    id: "mfa",
    name: "mfa",
    method: "POST",
    path: "/controller/authn/mfa",
    headers: { "Content-Type": "application/json" },
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\",\"devInfo\":{\"osVersion\":\"${osVersion}\",\"osName\":\"${osName}\",\"os\":\"${os}\",\"devType\":\"${devType}\",\"devName\":\"${devName}\",\"brand\":\"${brand}\",\"isRoot\":\"${isRoot}\",\"mac\":\"${mac}\"}},\"extData\":{\"authType\":\"${authType}\",\"sessionId\":\"${sessionId}\",\"token\":\"\",\"principal\":\"${username}\"}}",
    extractors: [{ key: "preTicket", jsonPath: "$.data.preTicket" }]
  },
  {
    id: "login",
    name: "login",
    method: "POST",
    path: "/controller/authn/login",
    headers: { "Content-Type": "application/json" },
    bodyTemplate:
      "{\"extData\":{\"token\":\"\",\"isSecondAuth\":${isSecondAuth},\"authn\":{\"authType\":\"${authType}\",\"preTicket\":\"${preTicket}\",\"credentials\":{\"code\":\"${code}\"}},\"devInfoExt\":{\"cpuArchitecture\":\"${cpuArchitecture}\",\"brandName\":\"${brandName}\",\"brandModel\":\"${brandModel}\"}},\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\",\"devInfo\":{\"osVersion\":\"${osVersion}\",\"osName\":\"${osName}\",\"os\":\"${os}\",\"devType\":\"${devType}\",\"devName\":\"${devName}\",\"brand\":\"${brand}\",\"isRoot\":\"${isRoot}\",\"mac\":\"${mac}\"}}}",
    extractors: [{ key: "token", jsonPath: "$.data.token" }]
  },
  {
    id: "accessPolicy",
    name: "accessPolicy",
    method: "POST",
    path: "/controller/strategy/accessPolicy",
    headers: { "Content-Type": "application/json" },
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\",\"devInfo\":{\"osVersion\":\"${osVersion}\",\"osName\":\"${osName}\",\"os\":\"${os}\",\"devType\":\"${devType}\",\"devName\":\"${devName}\",\"brand\":\"${brand}\",\"isRoot\":\"${isRoot}\",\"mac\":\"${mac}\"}},\"extData\":{\"pubkey\":\"${PublicKey}\",\"token\":\"${token}\"}}",
    extractors: []
  },
  {
    id: "getDistributeServer",
    name: "getDistributeServer",
    method: "POST",
    path: "/controller/admin/getDistributeServer",
    headers: { "Content-Type": "application/json" },
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:60001\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\",\"devInfo\":{\"osVersion\":\"${osVersion}\",\"osName\":\"${osName}\",\"os\":\"${os}\",\"devType\":\"${devType}\",\"devName\":\"${devName}\",\"brand\":\"${brand}\",\"isRoot\":\"${isRoot}\",\"mac\":\"${mac}\"}},\"extData\":{\"token\":\"${token}\",\"osTypeDetails\":\"${osTypeDetails}\"}}",
    extractors: []
  },
  {
    id: "collectPolicy",
    name: "collectPolicy",
    method: "POST",
    path: "/controller/strategy/collectPolicy",
    headers: { "Content-Type": "application/json" },
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\",\"devInfo\":{\"osVersion\":\"${osVersion}\",\"osName\":\"${osName}\",\"os\":\"${os}\",\"devType\":\"${devType}\",\"devName\":\"${devName}\",\"brand\":\"${brand}\",\"isRoot\":\"${isRoot}\",\"mac\":\"${mac}\"}},\"extData\":{}}",
    extractors: []
  },
  {
    id: "getUserInfo",
    name: "getUserInfo",
    method: "POST",
    path: "/controller/authn/getUserInfo",
    headers: { "Content-Type": "application/json" },
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\",\"devInfo\":{\"osVersion\":\"${osVersion}\",\"osName\":\"${osName}\",\"os\":\"${os}\",\"devType\":\"${devType}\",\"devName\":\"${devName}\",\"brand\":\"${brand}\",\"isRoot\":\"${isRoot}\",\"mac\":\"${mac}\"}},\"extData\":{\"token\":\"${token}\"}}",
    extractors: []
  },
  {
    id: "deviceList",
    name: "deviceList",
    method: "POST",
    path: "/controller/strategy/deviceList",
    headers: { "Content-Type": "application/json" },
    bodyTemplate:
      "{\"extData\":{\"token\":\"${token}\",\"isSecondAuth\":${isSecondAuth},\"authn\":{\"authType\":\"${authType}\",\"preTicket\":\"${preTicket}\",\"credentials\":{\"code\":\"${code}\"}},\"devInfoExt\":{\"cpuArchitecture\":\"${cpuArchitecture}\",\"brandName\":\"${brandName}\",\"brandModel\":\"${brandModel}\"}},\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\",\"devInfo\":{\"osVersion\":\"${osVersion}\",\"osName\":\"${osName}\",\"os\":\"${os}\",\"devType\":\"${devType}\",\"devName\":\"${devName}\",\"brand\":\"${brand}\",\"isRoot\":\"${isRoot}\",\"mac\":\"${mac}\"}}}",
    extractors: []
  },
  {
    id: "accessPolicyAgain",
    name: "accessPolicyAgain",
    method: "POST",
    path: "/controller/strategy/accessPolicy",
    headers: { "Content-Type": "application/json" },
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:60001\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\",\"devInfo\":{\"osVersion\":\"${osVersion}\",\"osName\":\"${osName}\",\"os\":\"${os}\",\"devType\":\"${devType}\",\"devName\":\"${devName}\",\"brand\":\"${brand}\",\"isRoot\":\"${isRoot}\",\"mac\":\"${mac}\"}},\"extData\":{\"token\":\"${token}\",\"pubkey\":\"${PublicKey}\"}}",
    extractors: []
  },
  {
    id: "appList",
    name: "appList",
    method: "POST",
    path: "/controller/strategy/appList",
    headers: { "Content-Type": "application/json" },
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:60001\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\",\"devInfo\":{\"osVersion\":\"${osVersion}\",\"osName\":\"${osName}\",\"os\":\"${os}\",\"devType\":\"${devType}\",\"devName\":\"${devName}\",\"brand\":\"${brand}\",\"isRoot\":\"${isRoot}\",\"mac\":\"${mac}\"}},\"extData\":{\"token\":\"${token}\",\"app\":{\"pageNum\":1,\"pageSize\":20,\"tag\":\"\",\"appIds\":[]}}}",
    extractors: []
  },
  {
    id: "appLabelList",
    name: "appLabelList",
    method: "POST",
    path: "/controller/strategy/appLabelList",
    headers: { "Content-Type": "application/json" },
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:60001\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\",\"devInfo\":{\"osVersion\":\"${osVersion}\",\"osName\":\"${osName}\",\"os\":\"${os}\",\"devType\":\"${devType}\",\"devName\":\"${devName}\",\"brand\":\"${brand}\",\"isRoot\":\"${isRoot}\",\"mac\":\"${mac}\"}},\"extData\":{\"token\":\"${token}\",\"appLabel\":{\"pageNum\":1,\"pageSize\":20}}}",
    extractors: []
  },
  {
    id: "deviceUpload",
    name: "deviceUpload",
    method: "POST",
    path: "/controller/strategy/deviceUpload",
    headers: { "Content-Type": "application/json" },
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:60001\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\",\"devInfo\":{\"osVersion\":\"${osVersion}\",\"osName\":\"${osName}\",\"os\":\"${os}\",\"devType\":\"${devType}\",\"devName\":\"${devName}\",\"brand\":\"${brand}\",\"isRoot\":\"${isRoot}\",\"mac\":\"${mac}\"}},\"extData\":{\"devInfos\":\"${devInfos}\"}}",
    extractors: []
  },
  {
    id: "refreshToken",
    name: "refreshToken",
    method: "POST",
    path: "/controller/authn/refreshToken",
    headers: { "Content-Type": "application/json" },
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:60001\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\",\"devInfo\":{\"osVersion\":\"${osVersion}\",\"osName\":\"${osName}\",\"os\":\"${os}\",\"devType\":\"${devType}\",\"devName\":\"${devName}\",\"brand\":\"${brand}\",\"isRoot\":\"${isRoot}\",\"mac\":\"${mac}\"}},\"extData\":{\"token\":\"${token}\"}}",
    extractors: []
  },
  {
    id: "logout",
    name: "logout",
    method: "POST",
    path: "/controller/authn/logout",
    headers: { "Content-Type": "application/json" },
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:60001\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\",\"devInfo\":{\"osVersion\":\"${osVersion}\",\"osName\":\"${osName}\",\"os\":\"${os}\",\"devType\":\"${devType}\",\"devName\":\"${devName}\",\"brand\":\"${brand}\",\"isRoot\":\"${isRoot}\",\"mac\":\"${mac}\"}},\"extData\":{\"token\":\"${token}\"}}",
    extractors: []
  }
] as const;

export const DEFAULT_MODEL: AppModel = {
  language: "zh",
  goal: "验证 QUIC 控制层登录场景压测",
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
    }
  ],
  run: {
    host: "192.168.91.249",
    port: 60001,
    publicKey: "4WS0nBKgaVhXraEXPTb1TqIbI/fZvLeS4TuQyMcENVM=",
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
    remoteUrl: "http://127.0.0.1:18080",
    remotePullSec: 5
  }
};
