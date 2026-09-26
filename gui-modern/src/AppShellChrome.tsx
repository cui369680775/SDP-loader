import type { ReactNode } from "react";
import { Layout, Menu, Steps } from "antd";
import { ApartmentOutlined, ApiOutlined, BarChartOutlined, CloudServerOutlined, DatabaseOutlined, DesktopOutlined, FileTextOutlined, FundProjectionScreenOutlined, HistoryOutlined, MonitorOutlined, RocketOutlined, ThunderboltOutlined } from "@ant-design/icons";
import sdpPerfLogo from "./assets/sdp-perf-logo.svg";
import { APP_VERSION_LABEL } from "./releaseVersion.generated";

const { Sider, Content } = Layout;

type AppShellChromeProps = {
  workflowLabel: string;
  workflowStep: number;
  selectedNavKey: string;
  onNavigate: (key: string) => void;
  children: ReactNode;
};

export function AppShellChrome({ workflowLabel, workflowStep, selectedNavKey, onNavigate, children }: AppShellChromeProps) {
  return (
    <>
      <header className="app-command-header">
        <div className="brand-lockup">
          <div className="brand-mark-wrap">
            <img className="app-brand-logo" src={sdpPerfLogo} alt="SDP性能测试平台" />
          </div>
          <div className="brand-copy">
            <div className="brand-title-row">
              <span className="brand-title">SDP性能测试平台</span>
              <span className="brand-version">{APP_VERSION_LABEL}</span>
            </div>
            <span className="brand-caption">全链路性能验证工作台</span>
          </div>
        </div>
        <div className="workflow-shell" aria-label={`当前流程：${workflowLabel}`}>
          <div className="workflow-context">
            <span>当前流程</span>
            <strong>{workflowLabel}</strong>
          </div>
          <Steps className="app-workflow" size="small" responsive={false} current={workflowStep} items={[{ title: "测试环境" }, { title: "铺底数据" }, { title: "终端管理" }, { title: "配置资产" }, { title: "性能测试" }, { title: "测试结果" }, { title: "历史对比" }, { title: "专项报告" }]} />
        </div>
      </header>
      <Layout className="tree-layout">
        <Sider width={232} className="tree-sider">
          <Menu
            mode="inline"
            inlineIndent={14}
            defaultOpenKeys={["prepare", "performance"]}
            selectedKeys={[selectedNavKey]}
            items={[
              {
                key: "prepare",
                label: "测试准备",
                icon: <RocketOutlined />,
                children: [
                  { key: "environment", label: "测试环境", icon: <CloudServerOutlined /> },
                  { key: "seed", label: "铺底数据", icon: <DatabaseOutlined /> },
                  { key: "loadEnv", label: "终端管理", icon: <DesktopOutlined /> },
                  { key: "monitoring", label: "资源监控", icon: <MonitorOutlined /> }
                ]
              },
              {
                key: "assets",
                label: "配置资产",
                icon: <ApiOutlined />,
                children: [
                  { key: "assetControlInterfaces", label: "控制层接口库", icon: <ApiOutlined /> },
                  { key: "assetControlScenarios", label: "控制层场景库", icon: <ApartmentOutlined /> },
                  { key: "assetBusinessInterfaces", label: "业务接口库", icon: <ApiOutlined /> },
                  { key: "assetBusinessScenarios", label: "业务场景库", icon: <ApartmentOutlined /> }
                ]
              },
              {
                key: "performance",
                label: "性能测试",
                icon: <ThunderboltOutlined />,
                children: [
                  { key: "runControl", label: "控制器专项", icon: <ThunderboltOutlined /> },
                  { key: "runWireguard", label: "客户端专项", icon: <DesktopOutlined /> },
                  { key: "runBusiness", label: "业务访问专项", icon: <ApiOutlined /> },
                  { key: "runTunnel", label: "网络链路专项", icon: <CloudServerOutlined /> },
                  { key: "runComposite", label: "真实业务场景", icon: <FundProjectionScreenOutlined /> }
                ]
              },
              {
                key: "outputs",
                label: "测试结果",
                icon: <BarChartOutlined />,
                children: [
                  { key: "resultControl", label: "控制层结果", icon: <BarChartOutlined /> },
                  { key: "resultWireguard", label: "客户端业务结果", icon: <BarChartOutlined /> },
                  { key: "resultBusiness", label: "业务层结果", icon: <ApiOutlined /> },
                  { key: "resultTunnel", label: "隧道链路结果", icon: <CloudServerOutlined /> },
                  { key: "resultScenario", label: "真实业务场景结果", icon: <BarChartOutlined /> }
                ]
              },
              { key: "history", label: "历史对比", icon: <HistoryOutlined /> },
              { key: "report", label: "专项报告", icon: <FileTextOutlined /> }
            ]}
            onClick={(event) => onNavigate(String(event.key))}
          />
        </Sider>
        <Content className="tree-content">{children}</Content>
      </Layout>
    </>
  );
}
