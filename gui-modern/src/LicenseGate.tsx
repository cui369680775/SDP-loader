import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Modal, Space, Typography } from "antd";
import { FileProtectOutlined, ReloadOutlined, UploadOutlined } from "@ant-design/icons";
import { isLicenseBlocking, type LicenseEvaluation } from "./licenseStatus";
import {
  importLicenseFromText,
  isDesktopShell,
  probeLicense,
  readLicenseStartupFailure,
  restartLocalServices
} from "./licenseBridge";

const { Paragraph, Text } = Typography;

const STATE_LABEL: Record<string, string> = {
  missing: "未找到许可证",
  malformed: "许可证内容无效",
  expired: "许可证已过期",
  not_yet_valid: "许可证尚未生效",
  invalid_signature: "许可证签名校验未通过",
  rejected: "服务拒绝启动"
};

/**
 * Startup gate.
 *
 * Manager and Agent refuse to start without a valid license, so this modal is
 * the operator's way back in: it reads the file directly through the desktop
 * shell, never through the Manager API. It disappears as soon as a usable
 * license lands on disk.
 */
export function LicenseGate() {
  const [evaluation, setEvaluation] = useState<LicenseEvaluation | null>(null);
  const [starting, setStarting] = useState(false);
  const [picking, setPicking] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // Only refusals logged from this session onward count: manager.log is
  // append-only, so an older line must not keep the gate open forever.
  const refusalSinceRef = useRef<number>(Date.now() - 15000);

  const probe = useCallback(async () => {
    const failure = await readLicenseStartupFailure(refusalSinceRef.current);
    setEvaluation(await probeLicense(failure));
  }, []);

  useEffect(() => {
    void probe();
  }, [probe]);

  const desktop = isDesktopShell();
  const blocking = desktop && !!evaluation && isLicenseBlocking(evaluation.state);

  // The file may be replaced from the License page or by hand, and the
  // Manager may write a refusal only after we first probed, so keep re-reading
  // instead of latching onto a stale verdict.
  useEffect(() => {
    if (!desktop || !evaluation) return;
    const timer = window.setInterval(() => {
      void probe();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [desktop, evaluation, probe]);

  const startServices = useCallback(async () => {
    setStarting(true);
    const attemptedAt = Date.now();
    try {
      await restartLocalServices();
    } catch (error) {
      const raw = (error as Error).message || String(error);
      // Report what the Manager actually said instead of the bare port
      // number: a refused license and a busy port look identical otherwise.
      const failure = await readLicenseStartupFailure(attemptedAt - 15000);
      const evaluation = failure ? await probeLicense(failure) : null;
      Modal.error({
        title: "本地服务启动失败",
        content: evaluation && evaluation.state !== "valid" ? evaluation.reason : raw
      });
    } finally {
      setStarting(false);
      await probe();
    }
  }, [probe]);

  const handlePick = async (file?: File) => {
    if (!file) return;
    const raw = await file.text();
    setPicking(true);
    try {
      const outcome = await importLicenseFromText(raw);
      if (!outcome.ok) {
        Modal.error({ title: "无法导入许可证", content: outcome.error });
        return;
      }
      await probe();
      if (isLicenseBlocking(outcome.incoming.state)) {
        Modal.warning({
          title: "许可证已导入",
          content: outcome.warning || "该许可证当前仍不可用，服务将继续拒绝启动。"
        });
        return;
      }
      await startServices();
    } catch (error) {
      Modal.error({ title: "导入失败", content: (error as Error).message || String(error) });
    } finally {
      setPicking(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  if (!desktop) return null;

  return (
    <>
      <Modal
        open={blocking}
        title={
          <Space>
            <FileProtectOutlined />
            License授权
          </Space>
        }
        closable={false}
        maskClosable={false}
        width={560}
        footer={
          <Space>
            <Button
              type="primary"
              icon={<UploadOutlined />}
              loading={picking}
              onClick={() => inputRef.current?.click()}
            >
              导入许可证
            </Button>
            <Button icon={<ReloadOutlined />} loading={starting} onClick={() => void startServices()}>
              启动本地服务
            </Button>
            <Button icon={<ReloadOutlined />} onClick={() => void probe()}>
              重新检测
            </Button>
          </Space>
        }
      >
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message={STATE_LABEL[evaluation?.state ?? ""] || "许可证不可用"}
          description={evaluation?.reason}
        />
        <Paragraph>
          平台未获得有效授权，本地服务（Manager 与 Agent）不会启动。请使用供应商签发的{" "}
          <Text code>license.dat</Text> 文件完成授权。
        </Paragraph>
        <Paragraph type="secondary" style={{ marginBottom: 0 }}>
          授权方式为离线时间授权：仅校验签名与有效期，不绑定机器。许可证导入后需启动本地服务方可生效。
        </Paragraph>
      </Modal>
      <input
        ref={inputRef}
        type="file"
        accept=".dat,application/json,text/plain"
        style={{ display: "none" }}
        onChange={(event) => void handlePick(event.target.files?.[0])}
      />
    </>
  );
}
