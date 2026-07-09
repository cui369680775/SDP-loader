import type { AppModel } from "./types";

export const DEFAULT_MODEL: AppModel = {
  language: "zh",
  goal: "验证 QUIC 控制层认证链路吞吐与稳定性",
  activeScenarioId: "login_chain",
  templates: [
    {
      id: "auth_info",
      name: "authInfo",
      method: "POST",
      path: "/auth/v1/info",
      headers: { "Content-Type": "application/json" },
      bodyTemplate: "{\"username\":\"${username}\"}",
      extractors: [{ key: "preTicket", jsonPath: "$.data.preTicket" }]
    },
    {
      id: "login",
      name: "login",
      method: "POST",
      path: "/auth/v1/login",
      headers: { "Content-Type": "application/json" },
      bodyTemplate: "{\"username\":\"${username}\",\"preTicket\":\"${preTicket}\"}",
      extractors: [{ key: "token", jsonPath: "$.data.token" }]
    }
  ],
  scenarios: [
    {
      id: "login_chain",
      name: "登录链路",
      steps: [
        { templateId: "auth_info", alias: "authInfo", dependsOn: [], variableBindings: [] },
        {
          templateId: "login",
          alias: "login",
          dependsOn: ["authInfo"],
          variableBindings: [{ from: "authInfo.preTicket", to: "preTicket" }]
        }
      ]
    }
  ],
  run: {
    host: "192.168.91.249",
    port: 60001,
    publicKey: "",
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
