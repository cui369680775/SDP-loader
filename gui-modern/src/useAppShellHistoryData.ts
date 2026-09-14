import { useMemo } from "react";
import { message } from "antd";
import { buildHistoryCompareCsv, buildHistoryCompareMarkdown, buildHistoryCompareRow } from "./historyCompare";
import { downloadText } from "./download";
import { fixedNumber } from "./appShellHelpers";
import type { RunHistoryRecord } from "./runHistory";

export function useAppShellHistoryData(input: {
  history: RunHistoryRecord[];
  historyKeyword: string;
  historyStatusFilter: string;
  historyModeFilter: string;
  historyRangeFilter: string;
  historyCompareIds: string[];
  historyBaselineId: string;
}) {
  const { history, historyKeyword, historyStatusFilter, historyModeFilter, historyRangeFilter, historyCompareIds, historyBaselineId } = input;

  const filteredHistory = useMemo(() => {
    const keyword = historyKeyword.trim().toLowerCase();
    const now = Date.now();
    const maxAgeMs = historyRangeFilter === "7d" ? 7 * 24 * 3600 * 1000 : historyRangeFilter === "30d" ? 30 * 24 * 3600 * 1000 : 0;
    return history.filter((record) => {
      if (historyStatusFilter !== "all" && record.status !== historyStatusFilter) return false;
      if (historyModeFilter !== "all" && record.mode !== historyModeFilter) return false;
      if (maxAgeMs > 0 && now - new Date(record.startedAt).getTime() > maxAgeMs) return false;
      if (!keyword) return true;
      const haystack = [
        record.id,
        record.name,
        record.status,
        record.mode,
        ...(record.scenarioNames || []),
        ...(record.jobs || []).map((job) => `${job.label} ${job.jobId} ${job.baseUrl}`),
        ...(record.businessJobs || []).map((job) => `${job.label} ${job.jobId} ${job.baseUrl}`)
      ].join(" ").toLowerCase();
      return haystack.includes(keyword);
    });
  }, [history, historyKeyword, historyModeFilter, historyRangeFilter, historyStatusFilter]);
  const historyOverview = useMemo(() => {
    const total = history.length;
    const done = history.filter((record) => record.status === "done").length;
    const failed = history.filter((record) => record.status === "failed").length;
    const running = history.filter((record) => record.status === "running").length;
    const remote = history.filter((record) => record.mode === "remote").length;
    const latest = history[0];
    const successRate = total ? (done / total) * 100 : 0;
    return {
      total,
      done,
      failed,
      running,
      remote,
      successRate,
      latestAt: latest?.startedAt || "",
      latestName: latest?.name || latest?.id || "-"
    };
  }, [history]);
  const historyBaselineRecord = useMemo(() => (
    history.find((record) => record.id === historyBaselineId) || null
  ), [history, historyBaselineId]);
  const historyBaselineRow = useMemo(() => (
    historyBaselineRecord ? buildHistoryCompareRow(historyBaselineRecord) : undefined
  ), [historyBaselineRecord]);
  const historyCompareRecords = useMemo(() => {
    const selected = new Set(historyCompareIds);
    const rows = history.filter((record) => selected.has(record.id));
    if (historyBaselineRecord && !selected.has(historyBaselineRecord.id)) {
      return [historyBaselineRecord, ...rows];
    }
    return rows;
  }, [history, historyBaselineRecord, historyCompareIds]);
  const historyCompareRows = useMemo(() => (
    historyCompareRecords.map(buildHistoryCompareRow)
  ), [historyCompareRecords]);
  const historyCompareSuggestions = useMemo(() => {
    if (historyCompareRows.length < 2) return ["勾选至少 2 条历史任务后，可以横向对比控制层、业务层、客户端专项和网络链路专项关键指标。"];
    const bestControl = historyCompareRows.reduce((best, row) => row.controlTps > best.controlTps ? row : best, historyCompareRows[0]);
    const bestBusiness = historyCompareRows.reduce((best, row) => row.businessRps > best.businessRps ? row : best, historyCompareRows[0]);
    const bestTunnel = historyCompareRows.reduce((best, row) => row.tunnelMaxRxMbps > best.tunnelMaxRxMbps ? row : best, historyCompareRows[0]);
    const out = [
      historyBaselineRow ? `当前基线: ${historyBaselineRow.name}。表格括号内为相对基线差值，正数代表高于基线。` : "未设置基线时，只展示横向排名；建议把最近一次稳定任务设为基线。",
      `控制层最高 TPS: ${bestControl.name}，${fixedNumber(bestControl.controlTps)} TPS，P95 ${fixedNumber(bestControl.controlP95)}ms。`,
      `业务层最高 RPS: ${bestBusiness.name}，${fixedNumber(bestBusiness.businessRps)} RPS，成功率 ${fixedNumber(bestBusiness.businessSuccessRate)}%。`,
      `隧道最高接收吞吐: ${bestTunnel.name}，${fixedNumber(bestTunnel.tunnelMaxRxMbps)} Mbps。`
    ];
    if (historyCompareRows.some((row) => row.controlSamples <= 0)) out.push("选中任务中存在控制层结果缺失项，对比时请结合单任务报告确认执行范围。");
    if (historyCompareRows.some((row) => row.businessTotal <= 0)) out.push("选中任务中存在业务层结果缺失项，业务 RPS/吞吐对比可能不完整。");
    if (historyCompareRows.some((row) => row.wireGuardTotal > 0 && row.wireGuardReady < row.wireGuardTotal)) out.push("选中任务中存在 WireGuard 客户端未 Ready，建议查看对应任务健康验收明细。");
    return out;
  }, [historyBaselineRow, historyCompareRows]);
  const exportHistoryCompareCsv = () => {
    if (historyCompareRows.length < 2) {
      message.warning("请至少选择 2 条历史任务进行对比");
      return;
    }
    downloadText(`history-compare-${Date.now()}.csv`, buildHistoryCompareCsv(historyCompareRows, historyBaselineRow), "text/csv;charset=utf-8");
  };
  const exportHistoryCompareMarkdown = () => {
    if (historyCompareRows.length < 2) {
      message.warning("请至少选择 2 条历史任务进行对比");
      return;
    }
    downloadText(`history-compare-${Date.now()}.md`, buildHistoryCompareMarkdown(historyCompareRows, historyBaselineRow), "text/markdown;charset=utf-8");
  };

  return {
    filteredHistory,
    historyOverview,
    historyBaselineRecord,
    historyBaselineRow,
    historyCompareRecords,
    historyCompareRows,
    historyCompareSuggestions,
    exportHistoryCompareCsv,
    exportHistoryCompareMarkdown
  };
}
