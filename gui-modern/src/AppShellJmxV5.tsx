import { ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { AppShellJmxV5Context } from "./AppShellJmxV5Context";
import { useAppShellJmxV5Controller } from "./AppShellJmxV5Controller";
import { AppShellJmxV5Layout } from "./AppShellJmxV5Layout";
import { antdTheme } from "./ui/theme";

// The recovered v3.0.1-era application is deliberately split by responsibility:
// state/effects live in the controller, while the shell and feature views render
// from one shared context. Keep this tiny public entry stable for main.tsx.
export default function AppShellJmxV5() {
  const controller = useAppShellJmxV5Controller();

  return (
    <ConfigProvider theme={antdTheme} locale={zhCN}>
      <AppShellJmxV5Context.Provider value={controller}>
        <AppShellJmxV5Layout />
      </AppShellJmxV5Context.Provider>
    </ConfigProvider>
  );
}
