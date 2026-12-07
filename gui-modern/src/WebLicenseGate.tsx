import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Spin } from "antd";
import { MODEL_STORAGE_KEY } from "./storage";
import { WebLicensePanel } from "./WebLicensePanel";
import { fetchWebLicense, type WebLicenseStatus } from "./webLicense";
import { hydrateWebModel, installWebModelFlushOnUnload } from "./webModel";
import { isWebMode } from "./webMode";

type GateState = "checking" | "required" | "ready";

/**
 * 登录之后的许可证闸门。没有有效许可证时 Manager 对其他 API 返回 503，
 * 所以服务端配置必须等授权成功后再 hydrate。
 */
export function WebLicenseGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>(() => (isWebMode() ? "checking" : "ready"));
  const [status, setStatus] = useState<WebLicenseStatus | null>(null);
  const startedRef = useRef(false);

  const finish = useCallback(async () => {
    await hydrateWebModel(MODEL_STORAGE_KEY);
    installWebModelFlushOnUnload();
    setState("ready");
  }, []);

  useEffect(() => {
    if (state !== "checking" || startedRef.current) return;
    startedRef.current = true;
    void (async () => {
      const license = await fetchWebLicense();
      setStatus(license);
      if (license.valid) {
        await finish();
      } else {
        setState("required");
      }
    })();
  }, [state, finish]);

  if (state === "ready") return <>{children}</>;
  if (state === "checking") {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <Spin size="large" />
      </div>
    );
  }

  return (
    <div style={{ minHeight: "100vh", background: "#f5f7fa", padding: "48px 16px" }}>
      <div style={{ maxWidth: 720, margin: "0 auto" }}>
        <WebLicensePanel onActivated={() => void finish()} />
      </div>
    </div>
  );
}
