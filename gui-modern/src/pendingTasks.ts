import type { RunHistoryRecord } from "./runHistory";
import { isTerminalJobStatus } from "./runJob";

// GUI 关闭或重启后，Agent 侧的任务不会自动结束。全局停止历史上只处理内存里
// “续接”的那一个任务，于是有两类任务会漏停：真实业务场景（composite，续接逻辑
// 直接 return，只弹提示不接轮询），以及同一次会话里其它并发的非终态任务。
// 这个模块把历史里所有非终态任务摊平成统一的停止目标，供启动提示、关闭拦截、
// 全局停止三处复用，保证不再有遗漏。

export type PendingStopTarget = {
  recordId: string;
  recordName: string;
  domain: RunHistoryRecord["domain"];
  /** 执行端 baseUrl（reverse://… 或 http://…），停止请求按它路由。 */
  baseUrl: string;
  jobId: string;
  /** 该域对应的 Agent 停止端点。 */
  path: string;
};

const hasPending = (jobs?: unknown[]): boolean =>
  Boolean(jobs && jobs.some((job) => !isTerminalJobStatus(String((job as any)?.status || ""))));

export function recordHasPendingJobs(record: RunHistoryRecord): boolean {
  return (
    hasPending(record.jobs) ||
    hasPending(record.businessJobs) ||
    hasPending(record.tunnelJobs) ||
    hasPending(record.wireGuardClientsJobs)
  );
}

// 与 BaseController 的 businessJobApiPath 保持一致：namespace 策略走 wireguard 池。
function businessStopPath(job: any): string {
  return job?.strategy === "wireguard_namespace"
    ? `/api/wireguard/clients/${job.jobId}/stop`
    : `/api/business/${job.jobId}/stop`;
}

// 把一条历史记录里所有非终态 job 摊平成停止目标。domain 决定 record.jobs 的
// 停止端点：composite(真实业务场景)是 /api/mixed，其余控制层是 /api/run。
export function collectRecordStopTargets(record: RunHistoryRecord): PendingStopTarget[] {
  const base = { recordId: record.id, recordName: record.name || record.id, domain: record.domain };
  const out: PendingStopTarget[] = [];
  const push = (job: any, path: string) => {
    if (!job?.jobId || !job?.baseUrl) return;
    if (isTerminalJobStatus(String(job.status || ""))) return;
    out.push({ ...base, baseUrl: job.baseUrl, jobId: job.jobId, path });
  };
  (record.jobs || []).forEach((job) => push(job, record.domain === "composite" ? `/api/mixed/${job.jobId}/stop` : `/api/run/${job.jobId}/stop`));
  (record.tunnelJobs || []).forEach((job) => push(job, `/api/tunnel/iperf3/${job.jobId}/stop`));
  (record.businessJobs || []).forEach((job) => push(job, businessStopPath(job)));
  (record.wireGuardClientsJobs || []).forEach((job) => push(job, `/api/wireguard/clients/${job.jobId}/stop`));
  return out;
}

export function collectPendingStopTargets(records: RunHistoryRecord[]): PendingStopTarget[] {
  return records.filter(recordHasPendingJobs).flatMap(collectRecordStopTargets);
}

// 按任务去重后的挂起任务列表（一个任务在历史里可能同时以 jobs/businessJobs 出现）。
export function summarizePendingTargets(targets: PendingStopTarget[]): Array<{ recordId: string; recordName: string; domain: RunHistoryRecord["domain"]; count: number }> {
  const byRecord = new Map<string, { recordId: string; recordName: string; domain: RunHistoryRecord["domain"]; count: number }>();
  const seen = new Set<string>();
  for (const t of targets) {
    const key = `${t.baseUrl}|${t.jobId}|${t.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const cur = byRecord.get(t.recordId);
    if (cur) cur.count += 1;
    else byRecord.set(t.recordId, { recordId: t.recordId, recordName: t.recordName, domain: t.domain, count: 1 });
  }
  return [...byRecord.values()];
}
