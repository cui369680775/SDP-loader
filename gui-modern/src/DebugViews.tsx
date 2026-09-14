import { Alert, Button, Card, Input, Modal, Select, Space, Table, Tag, Typography } from "antd";
import type { BusinessInterface, InterfaceTemplate } from "./types";
import { parseDebugLogs, stringifyPretty } from "./debugLogParser";
import { trimPolledLogs } from "./runJob";
import { BUILTIN_VARIABLES } from "./variablePlanner";
import { extractTemplateRefs } from "./scenarioBuilder";

const { Text } = Typography;

type DebugResult = {
  status: number;
  data: any;
  time: string;
} | null;

type BusinessDebugResult = {
  status: number;
  data: any;
  time: string;
  logs?: string;
} | null;

type DebugStepView = {
  alias: string;
  templateId: string;
  name: string;
  method: string;
  path: string;
  bodyTemplate: string;
  dependsOn: string[];
  variableBindings: Array<{ from: string; to: string }>;
};

type DebugViewsProps = {
  businessDebugTarget: BusinessInterface | null;
  setBusinessDebugTarget: (target: BusinessInterface | null) => void;
  businessDebugResult: BusinessDebugResult;
  setBusinessDebugResult: (result: BusinessDebugResult) => void;
  businessDebugLoading: boolean;
  debugBusinessInterface: (target: BusinessInterface) => void | Promise<unknown>;
  controlDebugTarget: InterfaceTemplate | null;
  setControlDebugTarget: (target: InterfaceTemplate | null) => void;
  debugResult: DebugResult;
  setDebugResult: (result: DebugResult) => void;
  debugLoading: boolean;
  debugTemplate: (target: InterfaceTemplate) => void | Promise<unknown>;
  csvVariableNames: string[];
};

function businessMissingVarHint(name: string): string {
  const lower = name.toLowerCase();
  if (["username", "password", "code", "ipprivate", "ippublic", "devid", "agentversion"].includes(lower)) {
    return "通常来自 CSV 用户数据，请检查调试 CSV 或用户上下文。";
  }
  if (["token", "preticket", "sessionid", "publickey"].includes(lower)) {
    return "通常来自控制层登录链路，请先生成 user_contexts.jsonl 或检查控制层提取变量。";
  }
  return "可能来自上游业务接口响应提取变量，请检查业务场景顺序和上游接口的提取变量配置。";
}

export function DebugViews({
  businessDebugTarget,
  setBusinessDebugTarget,
  businessDebugResult,
  setBusinessDebugResult,
  businessDebugLoading,
  debugBusinessInterface,
  controlDebugTarget,
  setControlDebugTarget,
  debugResult,
  setDebugResult,
  debugLoading,
  debugTemplate,
  csvVariableNames
}: DebugViewsProps) {
  return (
    <>
      <Modal
        title="业务接口调试页"
        open={!!businessDebugTarget}
        onCancel={() => { setBusinessDebugTarget(null); setBusinessDebugResult(null); }}
        footer={[<Button key="ok" onClick={() => { setBusinessDebugTarget(null); setBusinessDebugResult(null); }}>关闭</Button>]}
        width={980}
        bodyStyle={{ maxHeight: "72vh", overflowY: "auto" }}
      >
        {businessDebugTarget ? (
          <Space direction="vertical" style={{ width: "100%", marginBottom: 12 }} size={8}>
            <Alert
              type="info"
              showIcon
              message={`调试接口: ${businessDebugTarget.name}`}
              description={`${businessDebugTarget.method} ${businessDebugTarget.url || "未配置URL"}；点击下方按钮后使用当前测试环境与上下文执行一次调试请求。`}
            />
            <Space wrap>
              <Button type="primary" loading={businessDebugLoading} onClick={() => debugBusinessInterface(businessDebugTarget)}>发送调试请求</Button>
              <Text type="secondary">调试完成后会在本页展示请求、响应、提取变量和业务变量快照。</Text>
            </Space>
          </Space>
        ) : null}
        {businessDebugResult && (() => {
          const data = typeof businessDebugResult.data === "object" && businessDebugResult.data ? businessDebugResult.data : { raw: businessDebugResult.data };
          const steps = Array.isArray(data.steps) ? data.steps : [];
          return (
            <Space direction="vertical" style={{ width: "100%" }} size={12}>
              <Alert
                type={businessDebugResult.status < 400 && data.success !== false ? "success" : "error"}
                showIcon
                message={`状态: ${data.success === false ? "failed" : "done"} | 用户: ${data.user || "-"} | 时间: ${businessDebugResult.time}`}
                description={
                  <div>
                    <div>调试接口: {data.debug_interface_id || "-"}</div>
                    <div>调试场景: {data.debug_scenario_id || "-"}</div>
                    <div>最终业务变量: {data.final_business_vars ? Object.keys(data.final_business_vars).join(", ") || "-" : "-"}</div>
                  </div>
                }
              />
              {data.context ? (
                <Card size="small" title="变量上下文快照">
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }}>
                    <Card size="small" title="业务层变量">
                      <pre style={{ whiteSpace: "pre-wrap", margin: 0, maxHeight: 180, overflow: "auto" }}>{stringifyPretty(data.context.business || data.final_business_vars || {})}</pre>
                    </Card>
                  </div>
                </Card>
              ) : null}
              {steps.map((step: any, index: number) => (
                <Card
                  key={`${step.interface_id}-${index}`}
                  size="small"
                  title={`接口: ${step.interface || step.interface_id}`}
                  extra={<Tag color={step.success ? "green" : "red"}>{step.success ? "成功" : "失败"}</Tag>}
                >
                  <Space direction="vertical" style={{ width: "100%" }} size={10}>
                    <Text strong>{`${step.method || ""} ${step.url || ""}`}</Text>
                    {step.missing_vars?.length ? (
                      <Alert
                        type="warning"
                        showIcon
                        message={`缺失变量: ${step.missing_vars.join(", ")}`}
                        description={
                          <Space direction="vertical" size={2}>
                            {step.missing_vars.map((name: string) => <Text key={name}>{name}: {businessMissingVarHint(name)}</Text>)}
                          </Space>
                        }
                      />
                    ) : null}
                    {step.error_msg ? (
                      <Alert type="error" showIcon message={`接口名: ${step.interface || step.interface_id}，请求错误: ${step.error_msg}`} description={step.error_type || ""} />
                    ) : null}
                    <div>
                      <Text strong>请求报文信息</Text>
                      <pre style={{ whiteSpace: "pre-wrap", marginTop: 8, background: "#fafafa", padding: 12, borderRadius: 6, maxHeight: 260, overflow: "auto" }}>{stringifyPretty(step.request || "")}</pre>
                    </div>
                    <div>
                      <Text strong>接收报文信息</Text>
                      <pre style={{ whiteSpace: "pre-wrap", marginTop: 8, background: "#fafafa", padding: 12, borderRadius: 6, maxHeight: 320, overflow: "auto" }}>{stringifyPretty(step.response || "")}</pre>
                    </div>
                    <div>
                      <Text strong>提取变量</Text>
                      <pre style={{ whiteSpace: "pre-wrap", marginTop: 8, background: "#f6ffed", padding: 12, borderRadius: 6 }}>{stringifyPretty(step.extracted || {})}</pre>
                    </div>
                  </Space>
                </Card>
              ))}
              {data.error ? (
                <Card size="small" title="错误详情">
                  <pre style={{ whiteSpace: "pre-wrap", margin: 0, background: "#fff7e6", padding: 12, borderRadius: 6 }}>{stringifyPretty(data.error)}</pre>
                </Card>
              ) : null}
              {businessDebugResult.logs ? (
                <Card size="small" title="执行端日志">
                  <Input.TextArea rows={6} readOnly value={businessDebugResult.logs} />
                </Card>
              ) : null}
            </Space>
          );
        })()}
      </Modal>
      <Modal
        title="控制层接口调试页"
        open={!!controlDebugTarget}
        onCancel={() => { setControlDebugTarget(null); setDebugResult(null); }}
        footer={[<Button key="ok" onClick={() => { setControlDebugTarget(null); setDebugResult(null); }}>关闭</Button>]}
        width={980}
        bodyStyle={{ maxHeight: "72vh", overflowY: "auto" }}
      >
        {controlDebugTarget ? (
          <Space direction="vertical" style={{ width: "100%", marginBottom: 12 }} size={8}>
            <Alert
              type="info"
              showIcon
              message={`调试接口: ${controlDebugTarget.name}`}
              description={`${controlDebugTarget.method} ${controlDebugTarget.path || "未配置路径"}；点击下方按钮后使用当前测试环境和 CSV 第一条数据执行一次控制层调试请求。`}
            />
            <Space wrap>
              <Button type="primary" loading={debugLoading} onClick={() => debugTemplate(controlDebugTarget)}>发送调试请求</Button>
              <Text type="secondary">调试完成后会在本页展示执行链路、实际请求、响应和控制层变量。</Text>
            </Space>
          </Space>
        ) : null}
        {debugResult && (() => {
          const data = typeof debugResult.data === "object" && debugResult.data ? debugResult.data : { raw: debugResult.data };
          const stepViews: DebugStepView[] = Array.isArray(data.steps_meta) ? data.steps_meta : [];
          const logs = trimPolledLogs(data?.status?.logs);
          const logMap = parseDebugLogs(logs);
          const validation = data.validation;
          return (
            <Space direction="vertical" style={{ width: "100%" }} size={12}>
              <Alert
                type={debugResult.status < 400 ? "success" : "error"}
                showIcon
                message={`状态: ${debugResult.status < 400 ? "done" : "failed"} | 时间: ${debugResult.time}`}
                description={
                  <div>
                    <div>提示: {data.hint || "-"}</div>
                    <div>执行步骤: {(data.executed_steps || stepViews.map((item: DebugStepView) => item.alias) || []).join(" -> ") || "-"}</div>
                  </div>
                }
              />
              {validation ? (
                <Alert
                  type={validation.preTicketEmpty ? "error" : "success"}
                  showIcon
                  message={validation.message}
                  description={`mfa提取preTicket: ${validation.preTicketExtracted ? "是" : "否"}`}
                />
              ) : null}
              {(data.context || data.final_vars || data.final_control_vars) ? (
                <Card size="small" title="变量上下文快照">
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }}>
                    <Card size="small" title="CSV变量">
                      <pre style={{ whiteSpace: "pre-wrap", margin: 0, maxHeight: 180, overflow: "auto" }}>{stringifyPretty(data.context?.csv || data.csv_vars || {})}</pre>
                    </Card>
                    <Card size="small" title="控制层变量">
                      <pre style={{ whiteSpace: "pre-wrap", margin: 0, maxHeight: 180, overflow: "auto" }}>{stringifyPretty(data.context?.control || data.final_control_vars || data.final_vars || {})}</pre>
                    </Card>
                  </div>
                </Card>
              ) : null}
              {stepViews.map((step) => {
                const detail = logMap.get(step.alias);
                const refs = extractTemplateRefs(step.bodyTemplate || "").filter((name) => !BUILTIN_VARIABLES.has(name));
                const boundTargets = new Set(step.variableBindings.map((item) => item.to));
                const csvKeys = new Set(csvVariableNames.map((item) => item.toLowerCase()));
                const unboundRefs = refs.filter((name) => !boundTargets.has(name) && !csvKeys.has(name.toLowerCase()));
                return (
                  <Card
                    key={step.alias}
                    size="small"
                    title={`${step.alias} | ${step.name}`}
                    extra={<Text type={detail?.error ? "danger" : "secondary"}>{detail?.error ? "请求失败" : (detail?.summary || "待检查")}</Text>}
                  >
                    <Space direction="vertical" style={{ width: "100%" }} size={8}>
                      <Text strong>{`${step.method} ${step.path}`}</Text>
                      {refs.length ? (
                        <div>
                          <Text strong>变量检查</Text>
                          <div style={{ marginTop: 8 }}>
                            {refs.map((name) => (
                              <Tag key={name} color={boundTargets.has(name) ? "green" : csvKeys.has(name.toLowerCase()) ? "blue" : "orange"}>
                                {name}{boundTargets.has(name) ? " 已绑定" : csvKeys.has(name.toLowerCase()) ? " CSV来源" : " 未显式绑定"}
                              </Tag>
                            ))}
                          </div>
                          {unboundRefs.length ? (
                            <Alert style={{ marginTop: 8 }} type="warning" showIcon message={`以下变量未显式绑定: ${unboundRefs.join(", ")}。如果变量来自 CSV 或内置上下文可忽略；如果来自上游接口，请在场景步骤配置中绑定。`} />
                          ) : null}
                        </div>
                      ) : null}
                      <div>
                        <Text strong>请求报文信息</Text>
                        {detail?.request ? null : (
                          <Alert style={{ marginTop: 8, marginBottom: 8 }} type="info" showIcon message="当前步骤没有采集到实际请求，下面展示的是接口模板，${...} 会在执行端运行时替换。" />
                        )}
                        <pre style={{ whiteSpace: "pre-wrap", marginTop: 8, background: "#fafafa", padding: 12, borderRadius: 6 }}>{stringifyPretty(detail?.request || step.bodyTemplate)}</pre>
                      </div>
                      <div>
                        <Text strong>接收报文信息</Text>
                        <pre style={{ whiteSpace: "pre-wrap", marginTop: 8, background: "#fafafa", padding: 12, borderRadius: 6 }}>{stringifyPretty(detail?.response)}</pre>
                      </div>
                      {detail?.extracts?.length ? (
                        <div>
                          <Text strong>提取变量</Text>
                          <pre style={{ whiteSpace: "pre-wrap", marginTop: 8, background: "#fafafa", padding: 12, borderRadius: 6 }}>{detail.extracts.join("\n")}</pre>
                        </div>
                      ) : null}
                      {detail?.error ? (
                        <Alert type="error" showIcon message={`请求错误: ${detail.error}`} />
                      ) : null}
                      {step.variableBindings.length ? (
                        <Text type="secondary">变量绑定: {step.variableBindings.map((item) => `${item.to} <= ${item.from}`).join(" | ")}</Text>
                      ) : null}
                    </Space>
                  </Card>
                );
              })}
              {data.error ? (
                <Card size="small" title="错误详情">
                  <pre style={{ whiteSpace: "pre-wrap", margin: 0, background: "#fff7e6", padding: 12, borderRadius: 6 }}>{stringifyPretty(data.error)}</pre>
                </Card>
              ) : null}
              <Card size="small" title="执行端场景模板（非实际请求）">
                <Alert style={{ marginBottom: 8 }} type="info" showIcon message="这里是发送给本地执行端的场景配置模板，不是最终请求报文；实际请求请以上方每个步骤的“请求报文信息”为准。" />
                <pre style={{ whiteSpace: "pre-wrap", margin: 0, background: "#fafafa", padding: 12, borderRadius: 6 }}>{stringifyPretty(data.request)}</pre>
              </Card>
            </Space>
          );
        })()}
      </Modal>
    </>
  );
}
