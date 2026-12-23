import type { AppModel, InterfaceTemplate, TestEnvironmentConfig } from "./types";
import { DEFAULT_MONITORING_CONFIG } from "./monitoringTypes";
import { DEFAULT_SPECIFICATION_CONFIG } from "./specification";
import { defaultManagerBase } from "./webMode";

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
    extractors: [{ key: "privateKey", jsonPath: "$.privateKey" }, { key: "publicKey", jsonPath: "$.publicKey" }, { key: "wireguard_private_key", jsonPath: "$.wireguard_private_key" }, { key: "wireguard_public_key", jsonPath: "$.wireguard_public_key" }, { key: "vip4", jsonPath: "$.data.dataCenterList.vip4" }, { key: "allowIps", jsonPath: "$.data.dataCenterList.allowIps" }, { key: "MTU", jsonPath: "$.data.dataCenterList.MTU" }, { key: "l4gwVip", jsonPath: "$.data.dataCenterList.l4gwVip" }, { key: "l4gwPubkey", jsonPath: "$.data.dataCenterList.l4gwPubkey" }, { key: "dnsServers", jsonPath: "$.data.dataCenterList.dnsServers" }, { key: "appList", jsonPath: "$.data.dataCenterList.allowIps" }, { key: "wireguard_peer_public_key", jsonPath: "$.data.dataCenterList.l4gwPubkey" }, { key: "wireguard_address", jsonPath: "$.data.dataCenterList.vip4" }, { key: "wireguard_allowed_ips", jsonPath: "$.data.dataCenterList.allowIps" }, { key: "wireguard_mtu", jsonPath: "$.data.dataCenterList.MTU" }, { key: "wireguard_gateway_tunnel_ip", jsonPath: "$.data.dataCenterList.l4gwVip" }]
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
    id: "appList",
    name: "appList",
    method: "POST",
    path: "/controller/strategy/appList",
    headers: JSON_HEADER,
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\"},\"extData\":{\"token\":\"${token}\",\"app\":{\"pageNum\":1,\"pageSize\":20,\"tag\":\"\",\"appIds\":[]}}}",
    extractors: [{ key: "appList", jsonPath: "$.data" }, { key: "appCount", jsonPath: "$.data.total" }]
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
    extractors: [{ key: "token", jsonPath: "$.data.token" }, { key: "refreshResult", jsonPath: "$.code" }]
  },
  {
    id: "logout",
    name: "logout",
    method: "POST",
    path: "/controller/authn/logout",
    headers: JSON_HEADER,
    bodyTemplate:
      "{\"riskData\":{\"ipPrivate\":\"${ipPrivate}\",\"ipController\":\"${IP}:${ControllerPort}\",\"ipPublic\":\"${ipPublic}\",\"userId\":\"${username}\",\"agentVersion\":\"${agentVersion}\",\"devId\":\"${devId}\"},\"extData\":{\"token\":\"${token}\"}}",
    extractors: [{ key: "logoutResult", jsonPath: "$.code" }]
  }
];

const DEFAULT_ENVIRONMENT: TestEnvironmentConfig = {
  id: "env-default",
  name: "默认测试环境",
  controllerHost: "192.168.91.243",
  controllerPort: 60001,
  adminPort: 65443,
  controllerScheme: "https",
  businessBaseUrl: "https://10.0.0.10",
  gatewayHost: "",
  gatewayPort: 0,
  csvPath: "samples/users_base_info.csv",
  defaultUsername: "",
  defaultPassword: "Trusfort@20151010",
  tlsInsecure: true,
  remoteEnabled: false,
  remotePullSec: 5,
  variables: {
    IP: "192.168.91.243",
    ControllerPort: "60001",
    password: "Trusfort@20151010",
    agentVersion: "7.2.1",
    authType: "password",
    code: "Trusfort@20151010",
    isSecondAuth: "false",
    osTypeDetails: "Windows"
  }
};

export const DEFAULT_MODEL: AppModel = {
  language: "zh",
  goal: "验证 SDP 控制层登录认证、业务访问和隧道链路的综合性能",
  seedData: {
    enabled: false,
    executionMode: "local",
    agentId: "",
    adminBaseUrl: "https://192.168.91.243:65443",
    authMode: "password",
    adminUsername: "SuperAdmin",
    adminPassword: "",
    oauthBasic: "Basic cGlnOnBpZw==",
    loginRandomStr: "",
    loginCode: "",
    captchaToken: "",
    accessToken: "",
    cleanupBeforeCreate: false,
    cleanupDevices: true,
    createUserGroup: true,
    userGroupNamePrefix: "性能压测用户组",
    deptId: "1815337657354457089",
    userGroupId: "",
    userCount: 10,
    usernamePrefix: "test",
    userPassword: "Trusfort@2025",
    createToolApps: true,
    iperfAppPort: 10021,
    mockAppPort: 10022,
    toolTargetIp: "",
    toolTargetIpMock: "",
    appCount: 3,
    appNamePrefix: "性能压测应用",
    appTypes: ["l4", "l7", "l4_l7"],
    targetIp: "192.153.0.33",
    targetDomain: "192.153.0.33",
    targetPortStart: 18080,
    targetPortEnd: 18082,
    appCenterId: "1838776160025145346",
    appLabelId: "1704466587358134274",
    gatewayVip: "10.255.255.1",
    appAccountUsername: "root",
    appAccountPassword: "",
    bindAppAccount: true,
    authorizeApps: true,
    authValidStart: "",
    authValidEnd: ""
  },
  environment: DEFAULT_ENVIRONMENT,
  environments: [{ ...DEFAULT_ENVIRONMENT }],
  activeEnvironmentId: "env-default",
  activeScenarioId: "login_full_chain",
  templates: [...JMX_DEFAULT_TEMPLATES],
  scenarios: [
    {
      "id": "login_full_chain",
      "name": "完整登录链路",
      "steps": [
        {
          "templateId": "authInfo",
          "alias": "authInfo",
          "dependsOn": [],
          "variableBindings": []
        },
        {
          "templateId": "mfa",
          "alias": "mfa",
          "dependsOn": [
            "authInfo"
          ],
          "variableBindings": []
        },
        {
          "templateId": "accessPolicy",
          "alias": "accessPolicy",
          "dependsOn": [
            "login"
          ],
          "variableBindings": [
            {
              "from": "login.token",
              "to": "token"
            }
          ]
        },
        {
          "templateId": "getDistributeServer",
          "alias": "getDistributeServer_5",
          "dependsOn": [
            "login"
          ],
          "variableBindings": [
            {
              "from": "login.token",
              "to": "token"
            }
          ]
        },
        {
          "templateId": "getUserInfo",
          "alias": "getUserInfo_7",
          "dependsOn": [
            "login"
          ],
          "variableBindings": [
            {
              "from": "login.token",
              "to": "token"
            }
          ]
        },
        {
          "templateId": "deviceList",
          "alias": "deviceList_8",
          "dependsOn": [
            "login",
            "mfa"
          ],
          "variableBindings": [
            {
              "from": "login.token",
              "to": "token"
            },
            {
              "from": "mfa.preTicket",
              "to": "preTicket"
            }
          ]
        },
        {
          "templateId": "refreshToken",
          "alias": "refreshToken_9",
          "dependsOn": [
            "login"
          ],
          "variableBindings": [
            {
              "from": "login.token",
              "to": "token"
            }
          ]
        },
        {
          "templateId": "appList",
          "alias": "appList_10",
          "dependsOn": [],
          "variableBindings": []
        },
        {
          "templateId": "deviceUpload",
          "alias": "deviceUpload_11",
          "dependsOn": [],
          "variableBindings": []
        },
        {
          "templateId": "login",
          "alias": "login_10",
          "dependsOn": [],
          "variableBindings": []
        }
      ],
      "flow": {
        "id": "login_full_chain-flow",
        "name": "登录链路流程",
        "kind": "sequence",
        "enabled": true,
        "scope": "user",
        "children": [
          {
            "id": "login_full_chain-flow-action-1",
            "name": "authInfo (authInfo)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "authInfo"
            }
          },
          {
            "id": "login_full_chain-flow-action-2",
            "name": "mfa (mfa)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "mfa"
            }
          },
          {
            "id": "login_full_chain-flow-action-3",
            "name": "login (login)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "login"
            }
          },
          {
            "id": "login_full_chain-flow-action-4",
            "name": "accessPolicy (accessPolicy)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "accessPolicy"
            }
          },
          {
            "id": "login_full_chain-flow-action-5",
            "name": "getDistributeServer (getDistributeServer)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "getDistributeServer"
            }
          },
          {
            "id": "login_full_chain-flow-action-6",
            "name": "collectPolicy (collectPolicy)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "collectPolicy"
            }
          },
          {
            "id": "login_full_chain-flow-action-7",
            "name": "getUserInfo (getUserInfo)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "getUserInfo"
            }
          },
          {
            "id": "login_full_chain-flow-action-9",
            "name": "refreshToken (refreshToken)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "refreshToken"
            }
          },
          {
            "id": "login_full_chain-flow-action-10",
            "name": "appList (appList)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "appList"
            }
          },
          {
            "id": "login_full_chain-flow-action-11",
            "name": "deviceUpload (deviceUpload)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "deviceUpload"
            }
          }
        ]
      }
    },
    {
      "id": "scenario_1783420070730",
      "name": "完整登录链路（含登出）",
      "steps": [
        {
          "templateId": "authInfo",
          "alias": "authInfo_1",
          "dependsOn": [],
          "variableBindings": []
        },
        {
          "templateId": "mfa",
          "alias": "mfa_2",
          "dependsOn": [],
          "variableBindings": []
        },
        {
          "templateId": "login",
          "alias": "login_3",
          "dependsOn": [],
          "variableBindings": []
        },
        {
          "templateId": "accessPolicy",
          "alias": "accessPolicy_4",
          "dependsOn": [],
          "variableBindings": []
        },
        {
          "templateId": "getDistributeServer",
          "alias": "getDistributeServer_5",
          "dependsOn": [],
          "variableBindings": []
        },
        {
          "templateId": "collectPolicy",
          "alias": "collectPolicy_6",
          "dependsOn": [],
          "variableBindings": []
        },
        {
          "templateId": "getUserInfo",
          "alias": "getUserInfo_7",
          "dependsOn": [],
          "variableBindings": []
        },
        {
          "templateId": "deviceList",
          "alias": "deviceList_8",
          "dependsOn": [],
          "variableBindings": []
        },
        {
          "templateId": "appList",
          "alias": "appList_9",
          "dependsOn": [],
          "variableBindings": []
        },
        {
          "templateId": "deviceUpload",
          "alias": "deviceUpload_10",
          "dependsOn": [],
          "variableBindings": []
        },
        {
          "templateId": "refreshToken",
          "alias": "refreshToken_11",
          "dependsOn": [],
          "variableBindings": []
        },
        {
          "templateId": "logout",
          "alias": "logout_12",
          "dependsOn": [],
          "variableBindings": []
        }
      ],
      "flow": {
        "id": "scenario_1783420070730-flow",
        "name": "登录登出流程",
        "kind": "sequence",
        "enabled": true,
        "scope": "user",
        "children": [
          {
            "id": "scenario_1783420070730-flow-action-1",
            "name": "authInfo (authInfo)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "authInfo"
            }
          },
          {
            "id": "scenario_1783420070730-flow-action-2",
            "name": "mfa (mfa)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "mfa"
            }
          },
          {
            "id": "scenario_1783420070730-flow-action-3",
            "name": "login (login)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "login"
            }
          },
          {
            "id": "scenario_1783420070730-flow-action-4",
            "name": "accessPolicy (accessPolicy)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "accessPolicy"
            }
          },
          {
            "id": "scenario_1783420070730-flow-action-5",
            "name": "getDistributeServer (getDistributeServer)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "getDistributeServer"
            }
          },
          {
            "id": "scenario_1783420070730-flow-action-6",
            "name": "collectPolicy (collectPolicy)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "collectPolicy"
            }
          },
          {
            "id": "scenario_1783420070730-flow-action-7",
            "name": "getUserInfo (getUserInfo)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "getUserInfo"
            }
          },
          {
            "id": "scenario_1783420070730-flow-action-8",
            "name": "deviceList (deviceList)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "deviceList"
            }
          },
          {
            "id": "scenario_1783420070730-flow-action-9",
            "name": "appList (appList)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "appList"
            }
          },
          {
            "id": "scenario_1783420070730-flow-action-10",
            "name": "deviceUpload (deviceUpload)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "deviceUpload"
            }
          },
          {
            "id": "scenario_1783420070730-flow-action-11",
            "name": "refreshToken (refreshToken)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "refreshToken"
            }
          },
          {
            "id": "scenario_1783420070730-flow-action-12",
            "name": "logout (logout)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "logout"
            }
          }
        ]
      }
    },
    {
      "id": "scenario_1790070294714",
      "name": "简易登录（含权限获取）",
      "steps": [],
      "flow": {
        "id": "scenario_1790070294714-flow",
        "name": "登录",
        "kind": "sequence",
        "enabled": true,
        "scope": "user",
        "children": [
          {
            "id": "scenario_1790070294714-flow-action-1",
            "name": "authInfo (authInfo)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "authInfo"
            }
          },
          {
            "id": "scenario_1790070294714-flow-action-3",
            "name": "mfa (mfa)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "mfa"
            }
          },
          {
            "id": "scenario_1790070294714-flow-action-4",
            "name": "login (login)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "login"
            }
          },
          {
            "id": "node-1791528222050",
            "name": "accessPolicy (accessPolicy)",
            "kind": "action",
            "enabled": true,
            "scope": "user",
            "action": {
              "interface_id": "accessPolicy"
            }
          }
        ]
      }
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
    host: "192.168.91.243",
    port: 60001,
    publicKey: "4WS0nBKgaVhXraEXPTb1TqIbI/fZvLeS4TuQyMcENVM=",
    wireGuardKeyStrategy: "per_user",
    wireGuardPeerPublicKey: "gbQb7c3+8hhpM2W45vw6SLlGbMGQcr7pcDnA1lLDIjg=",
    wireGuardEndpoint: "",
    csvPath: "samples/users_base_info.csv",
    durationSec: 60,
    concurrency: 20,
    loadProfile: "fixed",
    loadPlan: { model: "fixed", targetConcurrency: 20, rampUpSec: 0, holdSec: 60 },
    scenarioExecutionMode: "sequence",
    warmupSec: 60,
    steadySec: 300,
    cooldownSec: 60,
    threeStagePhases: [
      { key: "warmup", name: "预热", concurrency: 10, scenarioIds: ["login_full_chain"] },
      { key: "steady", name: "稳态", concurrency: 6, scenarioIds: ["login_full_chain"] },
      { key: "cooldown", name: "冷却", concurrency: 4, scenarioIds: ["login_full_chain"] }
    ],
    stepStartConcurrency: 10,
    stepMaxConcurrency: 100,
    stepSize: 10,
    stepDurationSec: 120,
    timeoutSec: 10,
    mode: "reuse_connection",
    insecure: true,
    precheckEnabled: false,
    precheckTarget: 500,
    precheckConcurrency: 20,
    accessPolicyRps: 0,
    identityCloneLimit: 1,
    globalRps: 0,
    loginRps: 0,
    logoutRps: 0,
    refreshRps: 0,
    transientRetryAttempts: 0,
    transientRetryBackoffMs: 250,
    clientGuardMaxHeapMb: 0,
    clientGuardMaxGoroutines: 0,
    perWorkerTransport: false,
    autoStopEnabled: false,
    maxErrorRatePercent: 5,
    maxP95Ms: 3000,
    minSamplesForAutoStop: 100,
    remoteEnabled: false,
    remoteUrl: defaultManagerBase(),
    remotePullSec: 5,
    selectedAgentIds: [],
    agentWeights: {}
  },
  monitoring: {
    ...DEFAULT_MONITORING_CONFIG,
    enabled: true,
    source: "categraf",
    startDelaySec: 5,
    prometheusUrl: "http://192.168.91.243:9999",
    selectedNodeIds: ["103"],
    nodes: [
      {
        node_id: "249",
        display_name: "249环境",
        source: "prometheus",
        selector: "job=\"node-exporter\",instance=\"127.0.0.1\"",
        prometheus_url: "http://192.168.91.249:9999",
        label_name: "",
        label_value: ""
      },
      {
        node_id: "103",
        display_name: "103环境",
        source: "categraf",
        categraf_agent_id: "",
        selector: "",
        prometheus_url: "",
        label_name: "",
        label_value: ""
      }
    ]
  },
  specification: { ...DEFAULT_SPECIFICATION_CONFIG },
  tunnel: {
    enabled: false,
    autoServerEnabled: false,
    serverAgentId: "",
    clientAgentIds: [],
    protocol: "udp",
    server: "",
    port: 10021,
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
    loadProfile: "fixed",
    loadPlan: { model: "fixed", targetConcurrency: 20, rampUpSec: 0, holdSec: 60 },
    scenarioExecutionMode: "sequence",
    warmupSec: 60,
    steadySec: 300,
    cooldownSec: 60,
    threeStagePhases: [
      { key: "warmup", name: "预热", concurrency: 10, scenarioIds: ["business-default"] },
      { key: "steady", name: "稳态", concurrency: 6, scenarioIds: ["business-default"] },
      { key: "cooldown", name: "冷却", concurrency: 4, scenarioIds: ["business-default"] }
    ],
    stepStartConcurrency: 10,
    stepMaxConcurrency: 100,
    stepSize: 10,
    stepDurationSec: 120,
    timeoutSec: 10,
    insecureTLS: true,
    keepAlive: true,
    connectionMode: "request",
    failureSampleLimit: 50,
    autoStopEnabled: false,
    maxErrorRatePercent: 5,
    maxP95Ms: 3000,
    mockServerPort: 10022,
    minSamplesForAutoStop: 100,
    wireguardInterface: "wg0",
    contextPath: "user_contexts.jsonl",
    contextUpdatedAt: "",
    autoStartAfterControl: false,
    selectedScenarioIds: ["business-default"],
    scenarioOrder: ["business-default"],
    interfaces: [
      {
        id: "business-health",
        name: "203服务",
        kind: "http",
        method: "GET",
        url: "http://192.168.91.203:10022/index_128.html",
        headers: {},
        cookies: {},
        body: "",
        timeoutSec: 10,
        validation: { status_codes: [200] },
        extractors: [],
        upload: {},
        download: { save_body: false }
      },
      {
        id: "business-api-1786414757070",
        name: "登录",
        kind: "http",
        method: "POST",
        url: "https://192.168.91.243:65443/identity/oauth2/token?randomStr=&code=&grant_type=password&scope=server",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        cookies: {},
        body: "{\"username\":\"SuperAdmin\",\"password\":\"\"}",
        content_type: "form-urlencoded",
        timeoutSec: 10,
        validation: { status_codes: [200] },
        extractors: [{ name: "token", from: "json", path: "$.data.token" }],
        upload: {},
        download: { save_body: false }
      },
      {
        id: "capacity-mock-iface",
        name: "Agent内置Mock服务",
        kind: "http",
        method: "GET",
        url: "http://192.168.91.243:10022/test",
        headers: {},
        cookies: {},
        body: "",
        content_type: "none"
      }
    ],
    scenarios: [
      {
        id: "business-default",
        name: "203业务访问场景",
        mode: "weighted_random",
        weight: 100,
        think_ms: 0,
        steps: [{ interface_id: "business-health", enabled: true, weight: 100 }]
      },
      {
        id: "capacity-mock-scenario",
        name: "Agent内置Mock高并发场景",
        mode: "sequence",
        weight: 1,
        think_ms: 0,
        steps: [{ interface_id: "capacity-mock-iface", enabled: true }]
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
  mixedScenario: {
    enabled: false,
    journeyType: "login_business_logout",
    concurrency: 100,
    rampUpSec: 60,
    steadySec: 300,
    timeoutSec: 30,
    selectedAgentIds: [],
    agentWeights: {},
    maxClientsPerAgent: 200,
    deviceReportEnabled: true,
    appListPollEnabled: true,
    appListPollIntervalSec: 60,
    refreshTokenEnabled: true,
    refreshTokenIntervalSec: 300,
    tunnelReadyMode: "business_probe",
    businessEnabled: true,
    businessScenarioIds: ["business-default"],
    businessRpsMode: "per_user",
    businessRps: 1,
    businessDurationSec: 30,
    keepAlive: true,
    failureSampleLimit: 50,
    logoutEnabled: true,
    cleanupPolicy: "always",
    autoStopEnabled: true,
    thresholds: {
      maxLoginErrorRate: 1,
      maxPolicyErrorRate: 1,
      maxTunnelErrorRate: 3,
      maxBusinessErrorRate: 3,
      maxRefreshErrorRate: 1,
      maxLogoutErrorRate: 1,
      maxLoginP95Ms: 1000,
      maxTunnelReadyP95Ms: 5000,
      maxBusinessP95Ms: 1000
    }
  },
  realBusiness: {
    enabled: true,
    activeScenarioId: "real-login-business-logout",
    observationMode: "formal",
    loadMode: "fixed",
    unifiedLoadPlan: { model: "fixed", targetConcurrency: 100, rampUpSec: 60, holdSec: 300 },
    scenarioAllocationMode: "concurrency",
    totalConcurrency: 100,
    rampUpSec: 60,
    steadySec: 300,
    timeoutSec: 30,
    businessRpsMode: "per_user",
    businessRps: 1,
    keepAlive: true,
    failureSampleLimit: 50,
    readyPreflightUsers: 10,
    cleanupPolicy: "always",
    assignments: [
      { scenarioId: "real-online-idle", concurrency: 30, weight: 30, enabled: true },
      { scenarioId: "real-online-business", concurrency: 50, weight: 50, enabled: true },
      { scenarioId: "real-login-business-logout", concurrency: 20, weight: 20, enabled: true }
    ],
    stages: [
      {
        id: "stage-warmup",
        name: "预热",
        durationSec: 60,
        concurrency: 30,
        assignments: [
          { scenarioId: "real-online-idle", concurrency: 9, weight: 30, enabled: true },
          { scenarioId: "real-online-business", concurrency: 15, weight: 50, enabled: true },
          { scenarioId: "real-login-business-logout", concurrency: 6, weight: 20, enabled: true }
        ]
      },
      {
        id: "stage-steady",
        name: "稳态",
        durationSec: 300,
        concurrency: 100,
        assignments: [
          { scenarioId: "real-online-idle", concurrency: 30, weight: 30, enabled: true },
          { scenarioId: "real-online-business", concurrency: 50, weight: 50, enabled: true },
          { scenarioId: "real-login-business-logout", concurrency: 20, weight: 20, enabled: true }
        ]
      }
    ],
    scenarios: [
      {
        id: "real-online-idle",
        name: "在线不操作",
        description: "模拟用户登录、创建隧道、保持在线，不发起业务访问，用于验证最大在线用户容量。",
        enabled: true,
        mode: "long_lived",
        steps: [
          { id: "step-login", type: "control", action: "login", name: "客户端登录", enabled: true, phase: "init", runMode: "once", assetRef: { kind: "control_scenario", id: "login_full_chain", name: "登录获取策略场景" }, inputVars: ["csv.username", "csv.password", "devId", "pubkey"], outputVars: ["token", "privateKey", "publicKey", "vip4", "allowIps", "MTU", "l4gwVip", "appList"], failurePolicy: "stop_user", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: { controlScenarioId: "login_full_chain" } },
          { id: "step-client", type: "client", action: "create_client", name: "创建 WireGuard 客户端", enabled: true, phase: "init", runMode: "once", assetRef: { kind: "client_action", id: "create_namespace_client", name: "创建 namespace 客户端" }, inputVars: ["privateKey", "publicKey", "vip4", "allowIps", "MTU", "l4gwVip"], outputVars: ["namespace", "wgInterface", "clientReady"], failurePolicy: "stop_user", retryPolicy: { maxRetries: 1, backoff: "fixed", intervalSec: 2 }, config: { clientActionId: "create_namespace_client" } },
          { id: "step-ready", type: "wait", action: "wait_ready", name: "等待隧道握手 Ready", enabled: true, phase: "init", runMode: "wait_until", schedule: { waitTimeoutSec: 30 }, inputVars: ["namespace", "wgInterface"], outputVars: ["clientReady"], failurePolicy: "stop_user", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: { waitSec: 30 } },
          { id: "step-refresh", type: "control", action: "refresh_token", name: "保持在线会话", enabled: true, phase: "online", runMode: "interval", schedule: { intervalSec: 15, stopWhen: "journey_end" }, assetRef: { kind: "control_scenario", id: "online_refresh_token", name: "Token 刷新场景" }, inputVars: ["token"], outputVars: ["token"], failurePolicy: "mark_failed_continue", retryPolicy: { maxRetries: 1, backoff: "fixed", intervalSec: 2 }, config: { controlScenarioId: "online_refresh_token", intervalSec: 15 } },
          { id: "step-logout", type: "cleanup", action: "logout", name: "退出登录", enabled: true, phase: "cleanup", runMode: "on_exit", assetRef: { kind: "control_scenario", id: "logout", name: "登出场景" }, inputVars: ["token", "namespace"], outputVars: ["logoutResult"], failurePolicy: "continue", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: { controlScenarioId: "logout" } },
          { id: "step-cleanup", type: "cleanup", action: "cleanup_client", name: "清理客户端资源", enabled: true, phase: "cleanup", runMode: "on_exit", assetRef: { kind: "system_action", id: "cleanup_client", name: "断开隧道并清理 namespace" }, inputVars: ["namespace", "wgInterface"], outputVars: ["cleanupResult"], failurePolicy: "continue", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: {} }
        ]
      },
      {
        id: "real-online-business",
        name: "在线持续访问业务",
        description: "模拟用户登录、创建隧道、保持在线，并持续访问授权业务应用。",
        enabled: true,
        mode: "long_lived",
        steps: [
          { id: "step-login", type: "control", action: "login", name: "客户端登录", enabled: true, phase: "init", runMode: "once", assetRef: { kind: "control_scenario", id: "login_full_chain", name: "登录获取策略场景" }, inputVars: ["csv.username", "csv.password", "devId", "pubkey"], outputVars: ["token", "privateKey", "publicKey", "vip4", "allowIps", "MTU", "l4gwVip", "appList"], failurePolicy: "stop_user", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: { controlScenarioId: "login_full_chain" } },
          { id: "step-client", type: "client", action: "create_client", name: "创建 WireGuard 客户端", enabled: true, phase: "init", runMode: "once", assetRef: { kind: "client_action", id: "create_namespace_client", name: "创建 namespace 客户端" }, inputVars: ["privateKey", "publicKey", "vip4", "allowIps", "MTU", "l4gwVip"], outputVars: ["namespace", "wgInterface", "clientReady"], failurePolicy: "stop_user", retryPolicy: { maxRetries: 1, backoff: "fixed", intervalSec: 2 }, config: { clientActionId: "create_namespace_client" } },
          { id: "step-ready", type: "wait", action: "wait_ready", name: "等待隧道握手 Ready", enabled: true, phase: "init", runMode: "wait_until", schedule: { waitTimeoutSec: 30 }, inputVars: ["namespace", "wgInterface"], outputVars: ["clientReady"], failurePolicy: "stop_user", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: { waitSec: 30 } },
          { id: "step-refresh", type: "control", action: "refresh_token", name: "保持在线会话", enabled: true, phase: "online", runMode: "interval", schedule: { intervalSec: 15, stopWhen: "journey_end" }, assetRef: { kind: "control_scenario", id: "online_refresh_token", name: "Token 刷新场景" }, inputVars: ["token"], outputVars: ["token"], failurePolicy: "mark_failed_continue", retryPolicy: { maxRetries: 1, backoff: "fixed", intervalSec: 2 }, config: { controlScenarioId: "online_refresh_token", intervalSec: 15 } },
          { id: "step-business", type: "business", action: "business_access", name: "持续访问授权应用", enabled: true, phase: "business", runMode: "continuous", schedule: { stopWhen: "journey_end" }, assetRef: { kind: "business_scenario", id: "business-default", name: "默认业务访问场景" }, inputVars: ["namespace", "wgInterface", "appList", "allowIps"], outputVars: ["businessResult", "businessRps", "businessP95"], failurePolicy: "mark_failed_continue", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: { businessScenarioIds: ["business-default"] } },
          { id: "step-logout", type: "cleanup", action: "logout", name: "退出登录", enabled: true, phase: "cleanup", runMode: "on_exit", assetRef: { kind: "control_scenario", id: "logout", name: "登出场景" }, inputVars: ["token", "namespace"], outputVars: ["logoutResult"], failurePolicy: "continue", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: { controlScenarioId: "logout" } },
          { id: "step-cleanup", type: "cleanup", action: "cleanup_client", name: "清理客户端资源", enabled: true, phase: "cleanup", runMode: "on_exit", assetRef: { kind: "system_action", id: "cleanup_client", name: "断开隧道并清理 namespace" }, inputVars: ["namespace", "wgInterface"], outputVars: ["cleanupResult"], failurePolicy: "continue", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: {} }
        ]
      },
      {
        id: "real-login-business-logout",
        name: "登录后访问应用并退出",
        description: "模拟真实客户端登录、获取策略、创建隧道、访问授权应用、刷新应用列表和退出登录。",
        enabled: true,
        mode: "transactional",
        steps: [
          { id: "step-login", type: "control", action: "login", name: "客户端登录", enabled: true, phase: "init", runMode: "once", assetRef: { kind: "control_scenario", id: "login_full_chain", name: "登录获取策略场景" }, inputVars: ["csv.username", "csv.password", "devId", "pubkey"], outputVars: ["token", "privateKey", "publicKey", "vip4", "allowIps", "MTU", "l4gwVip", "appList"], failurePolicy: "stop_user", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: { controlScenarioId: "login_full_chain" } },
          { id: "step-client", type: "client", action: "create_client", name: "创建 WireGuard 客户端", enabled: true, phase: "init", runMode: "once", assetRef: { kind: "client_action", id: "create_namespace_client", name: "创建 namespace 客户端" }, inputVars: ["privateKey", "publicKey", "vip4", "allowIps", "MTU", "l4gwVip"], outputVars: ["namespace", "wgInterface", "clientReady"], failurePolicy: "stop_user", retryPolicy: { maxRetries: 1, backoff: "fixed", intervalSec: 2 }, config: { clientActionId: "create_namespace_client" } },
          { id: "step-ready", type: "wait", action: "wait_ready", name: "等待隧道握手 Ready", enabled: true, phase: "init", runMode: "wait_until", schedule: { waitTimeoutSec: 30 }, inputVars: ["namespace", "wgInterface"], outputVars: ["clientReady"], failurePolicy: "stop_user", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: { waitSec: 30 } },
          { id: "step-business", type: "business", action: "business_access", name: "访问一次授权应用", enabled: true, phase: "business", runMode: "once", assetRef: { kind: "business_scenario", id: "business-default", name: "默认业务访问场景" }, inputVars: ["namespace", "wgInterface", "appList", "allowIps"], outputVars: ["businessResult", "businessRps", "businessP95"], failurePolicy: "mark_failed_continue", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: { businessScenarioIds: ["business-default"] } },
          { id: "step-logout", type: "cleanup", action: "logout", name: "退出登录", enabled: true, phase: "cleanup", runMode: "on_exit", assetRef: { kind: "control_scenario", id: "logout", name: "登出场景" }, inputVars: ["token", "namespace"], outputVars: ["logoutResult"], failurePolicy: "continue", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: { controlScenarioId: "logout" } },
          { id: "step-cleanup", type: "cleanup", action: "cleanup_client", name: "清理客户端资源", enabled: true, phase: "cleanup", runMode: "on_exit", assetRef: { kind: "system_action", id: "cleanup_client", name: "断开隧道并清理 namespace" }, inputVars: ["namespace", "wgInterface"], outputVars: ["cleanupResult"], failurePolicy: "continue", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: {} }
        ]
      },
      {
        id: "real-login-logout-cycle",
        name: "登录等待后登出循环",
        description: "模拟用户登录、建立隧道、保持 5 秒后登出；行为组间隔结束后重新登录。",
        enabled: true,
        mode: "transactional",
        steps: [
          { id: "step-login", type: "control", action: "login", name: "客户端登录", enabled: true, phase: "init", runMode: "once", assetRef: { kind: "control_scenario", id: "login_full_chain", name: "登录获取策略场景" }, inputVars: ["csv.username", "csv.password", "devId", "pubkey"], outputVars: ["token", "privateKey", "publicKey", "vip4", "allowIps", "MTU", "l4gwVip", "appList"], failurePolicy: "stop_user", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: { controlScenarioId: "login_full_chain" } },
          { id: "step-client", type: "client", action: "create_client", name: "创建 WireGuard 客户端", enabled: true, phase: "init", runMode: "once", assetRef: { kind: "client_action", id: "create_namespace_client", name: "创建 namespace 客户端" }, inputVars: ["privateKey", "publicKey", "vip4", "allowIps", "MTU", "l4gwVip"], outputVars: ["namespace", "wgInterface", "clientReady"], failurePolicy: "stop_user", retryPolicy: { maxRetries: 1, backoff: "fixed", intervalSec: 2 }, config: { clientActionId: "create_namespace_client" } },
          { id: "step-ready", type: "wait", action: "wait_ready", name: "等待隧道握手 Ready", enabled: true, phase: "init", runMode: "wait_until", schedule: { waitTimeoutSec: 30 }, inputVars: ["namespace", "wgInterface"], outputVars: ["clientReady"], failurePolicy: "stop_user", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: { waitSec: 30 } },
          { id: "step-hold", type: "business", action: "wait", name: "保持登录 5 秒", enabled: true, phase: "business", runMode: "once", schedule: { delaySec: 5 }, failurePolicy: "continue", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: { waitSec: 5 } },
          { id: "step-logout", type: "cleanup", action: "logout", name: "退出登录", enabled: true, phase: "cleanup", runMode: "on_exit", assetRef: { kind: "control_scenario", id: "logout", name: "登出场景" }, inputVars: ["token", "namespace"], outputVars: ["logoutResult"], failurePolicy: "continue", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: { controlScenarioId: "logout" } },
          { id: "step-cleanup", type: "cleanup", action: "cleanup_client", name: "清理客户端资源", enabled: true, phase: "cleanup", runMode: "on_exit", assetRef: { kind: "system_action", id: "cleanup_client", name: "断开隧道并清理 namespace" }, inputVars: ["namespace", "wgInterface"], outputVars: ["cleanupResult"], failurePolicy: "continue", retryPolicy: { maxRetries: 0, backoff: "fixed", intervalSec: 1 }, config: {} }
        ]
      }
    ],
    loadPlan: {
      profile: "fixed",
      mixMode: "fixed_concurrency",
      totalConcurrency: 100,
      rampUpSec: 60,
      durationSec: 300,
      stepStartConcurrency: 100,
      stepMaxConcurrency: 1000,
      stepSize: 100,
      stepDurationSec: 300,
      stages: [],
      assignments: [
        { scenarioId: "real-online-idle", concurrency: 30, weight: 30, enabled: true },
        { scenarioId: "real-online-business", concurrency: 50, weight: 50, enabled: true },
        { scenarioId: "real-login-business-logout", concurrency: 20, weight: 20, enabled: true }
      ],
      refillTransactionalUsers: true,
      keepLongLivedUsers: true
    },
    thresholds: {
      minJourneySuccessRatePercent: 95,
      minReadyRatePercent: 95,
      minRefreshSuccessRatePercent: 99,
      minBusinessSuccessRatePercent: 95,
      maxActionP95Ms: 3000,
      maxBusinessP95Ms: 3000,
      maxErrorRatePercent: 5
    },
    metricModel: {
      userStates: { pending: 0, initializing: 0, ready: 0, online: 0, business_running: 0, cleanup: 0, done: 0, failed: 0 },
      journeyMetrics: [],
      actionMetrics: []
    }
  },
  wireguardClientSim: {
    enabled: false,
    mode: "managed_namespace",
    clientCount: 10,
    executionClientCount: 10,
    businessFullCoverage: true,
    businessExecutionMode: "interval",
    businessIntervalSec: 20,
    businessDurationSec: 300,
	businessClientParallelism: 4,
	businessRunMode: "validation",
	probeAllowedUrl: "",
	probeBlockedUrl: "",
	probeTimeoutSec: 3,
	loadDurationSec: 60,
	loadTargetRps: 0,
	businessValidationRounds: 1,
    tokenRefreshSec: 20,
	capacityEnabled: false,
	capacityInitialClients: 100,
	capacityStepClients: 100,
    capacityHoldSec: 30,
    capacityMinReadyRate: 95,
    capacityMaxFailureRate: 0,
    weakNetworkEnabled: false,
    weakNetworkRatio: 10,
    weakNetworkDelayMs: 60,
    weakNetworkJitterMs: 15,
    weakNetworkLossPercent: 2,
    weakNetworkRateKbps: 1000,
    namespacePrefix: "sdp-client",
    sourceIpPool: "",
    poolTTLHours: 2,
    wireguardInterfacePrefix: "wg-sdp",
    selectedAgentIds: [],
    agentWeights: {},
    businessScenarioIds: [],
    businessProbeUrl: "https://10.0.0.10/",
    cleanupPolicy: "manual",
    notes: "启用后在 Linux Agent 上创建多 namespace WireGuard 客户端池，客户端隧道地址和路由来自控制层返回的 vip4、allowIps、l4gwVip 和 MTU。"
  }
};

