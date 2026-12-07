import React from "react";
import ReactDOM from "react-dom/client";
import App from "./AppShellJmxV5";
import { WebLicenseGate } from "./WebLicenseGate";
import { WebLoginGate } from "./WebLoginGate";
import "antd/dist/reset.css";
import "./styles.css";

// Web 模式先过登录闸门（见 WebLoginGate）：认证成功后才拉取服务端配置并挂载，
// 保证 loadModel() 首次读到的就是最新一份；桌面模式闸门直接放行。
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <WebLoginGate>
      <WebLicenseGate>
        <App />
      </WebLicenseGate>
    </WebLoginGate>
  </React.StrictMode>
);
