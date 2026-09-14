import { Button, Card, Space, Typography } from "antd";
import { HelpTip, SectionTitle } from "./AppShellPrimitives";
import { BusinessResultView } from "./BusinessResultView";
import { ControlResultView } from "./ControlResultView";
import { RawResultView } from "./RawResultView";
import { ScenarioResultView } from "./ScenarioResultView";
import { TunnelResultView } from "./TunnelResultView";
import { WireGuardResultView } from "./WireGuardResultView";
import type { ResultViewProps } from "./resultViewTypes";

const { Text } = Typography;

export function ResultView(props: ResultViewProps) {
  const {
    activeHistoryId,
    historyCompareIds,
    setHistoryCompareIds,
    setView,
    resultSubView,
    currentResultTaskLabel,
    summaryInputRef,
    loadSummary
  } = props;

  return (
    <Card bordered={false}>
      <Space style={{ marginBottom: 12 }} wrap>
        <SectionTitle
          title={
            resultSubView === "control" ? "控制层结果" :
            resultSubView === "business" ? "业务层结果" :
            resultSubView === "wireguard" ? "客户端业务结果" :
            resultSubView === "tunnel" ? "隧道链路结果" :
            resultSubView === "raw" ? "原始数据" :
            "真实业务场景结果"
          }
          help="结果页已拆分为左侧子菜单。真实业务场景用于业务容量结论；控制层、业务层、网络链路和原始数据用于专项诊断。"
        />
        <Button type="primary" onClick={() => summaryInputRef.current?.click()}>导入 summary.json</Button>
        <input ref={summaryInputRef} type="file" accept=".json,application/json" style={{ display: "none" }} onChange={(e) => loadSummary(e.target.files?.[0])} />
        <Button
          onClick={() => {
            if (activeHistoryId && !historyCompareIds.includes(activeHistoryId)) {
              setHistoryCompareIds([...historyCompareIds, activeHistoryId]);
            }
            setView("history");
          }}
        >
          到历史任务对比
        </Button>
        <Text type="secondary">来源: {currentResultTaskLabel}</Text>
        <HelpTip title="当前来源表示页面正在展示的任务或导入数据。切换左侧结果子菜单不会改变数据来源，只改变分析视角。" />
      </Space>

      {resultSubView === "scenario" ? <ScenarioResultView {...props} /> : null}
      {resultSubView === "control" ? <ControlResultView {...props} /> : null}
      {resultSubView === "business" ? <BusinessResultView {...props} /> : null}
      {resultSubView === "wireguard" ? <WireGuardResultView {...props} /> : null}
      {resultSubView === "tunnel" ? <TunnelResultView {...props} /> : null}
      {resultSubView === "raw" ? <RawResultView {...props} /> : null}
    </Card>
  );
}
