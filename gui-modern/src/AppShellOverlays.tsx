import type { ComponentProps } from "react";
import { Button, Modal } from "antd";
import type { AppModel, BusinessScenario, ScenarioModel } from "./types";
import { BusinessInterfaceEditor } from "./BusinessInterfaceEditor";
import { DebugViews } from "./DebugViews";
import { FlowConfigEditor } from "./AppShellPrimitives";
import { InterfaceEditorModal, JmxImportPreviewModal, StepConfigModal } from "./SetupDialogs";

export type AppShellOverlaysProps = {
  controlScenario?: ScenarioModel;
  businessScenario?: BusinessScenario;
  templates: AppModel["templates"];
  businessInterfaces: AppModel["business"]["interfaces"];
  onCloseControlFlow: () => void;
  onCloseBusinessFlow: () => void;
  onPatchControlScenario: (scenario: ScenarioModel) => void;
  onPatchBusinessScenario: (id: string, patch: Partial<BusinessScenario>) => void;
  reportPreviewHtml: string;
  onCloseReportPreview: () => void;
  onPrintHtmlReport: () => void;
  onExportHtmlReport: () => void;
  businessInterfaceEditorProps: ComponentProps<typeof BusinessInterfaceEditor>;
  jmxImportPreviewModalProps: ComponentProps<typeof JmxImportPreviewModal>;
  interfaceEditorModalProps: ComponentProps<typeof InterfaceEditorModal>;
  stepConfigModalProps: ComponentProps<typeof StepConfigModal>;
  debugViewsProps: ComponentProps<typeof DebugViews>;
};

export function AppShellOverlays({
  controlScenario,
  businessScenario,
  templates,
  businessInterfaces,
  onCloseControlFlow,
  onCloseBusinessFlow,
  onPatchControlScenario,
  onPatchBusinessScenario,
  reportPreviewHtml,
  onCloseReportPreview,
  onPrintHtmlReport,
  onExportHtmlReport,
  businessInterfaceEditorProps,
  jmxImportPreviewModalProps,
  interfaceEditorModalProps,
  stepConfigModalProps,
  debugViewsProps
}: AppShellOverlaysProps) {
  return (
    <>
      <Modal title="控制层流程树配置" open={Boolean(controlScenario)} onCancel={onCloseControlFlow} footer={null} width={980}>
        {controlScenario ? (
          <FlowConfigEditor
            scenario={controlScenario}
            actionOptions={templates.map((template) => ({
              value: template.id,
              label: `${template.name || template.id} (${template.id})`
            }))}
            initialActionOptions={controlScenario.steps.map((step) => {
              const template = templates.find((item) => item.id === step.templateId);
              return { value: step.templateId, label: `${template?.name || step.templateId} (${step.templateId})` };
            })}
            onChange={(flow) => onPatchControlScenario({ ...controlScenario, flow })}
          />
        ) : null}
      </Modal>

      <Modal title="业务层流程树配置" open={Boolean(businessScenario)} onCancel={onCloseBusinessFlow} footer={null} width={980}>
        {businessScenario ? (
          <FlowConfigEditor
            scenario={businessScenario}
            actionOptions={businessInterfaces.map((iface) => ({
              value: iface.id,
              label: `${iface.name || iface.id} (${iface.id})`
            }))}
            initialActionOptions={businessScenario.steps.filter((step) => step.enabled !== false).map((step) => {
              const iface = businessInterfaces.find((item) => item.id === step.interface_id);
              return { value: step.interface_id, label: `${iface?.name || step.interface_id} (${step.interface_id})` };
            })}
            onChange={(flow) => onPatchBusinessScenario(businessScenario.id, { flow })}
          />
        ) : null}
      </Modal>

      <Modal
        title="HTML 报告预览"
        open={Boolean(reportPreviewHtml)}
        onCancel={onCloseReportPreview}
        width={1180}
        footer={[
          <Button key="close" onClick={onCloseReportPreview}>关闭</Button>,
          <Button key="print" onClick={onPrintHtmlReport}>打印/PDF</Button>,
          <Button key="export" type="primary" onClick={onExportHtmlReport}>导出HTML</Button>
        ]}
      >
        <iframe
          title="report-preview"
          srcDoc={reportPreviewHtml}
          style={{ width: "100%", height: "70vh", border: "1px solid #dde3ea", borderRadius: 6, background: "#fff" }}
        />
      </Modal>

      <BusinessInterfaceEditor {...businessInterfaceEditorProps} />
      <JmxImportPreviewModal {...jmxImportPreviewModalProps} />
      <InterfaceEditorModal {...interfaceEditorModalProps} />
      <StepConfigModal {...stepConfigModalProps} />
      <DebugViews {...debugViewsProps} />
    </>
  );
}
