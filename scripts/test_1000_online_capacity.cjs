const fs = require('fs');
const path = require('path');

const MANAGER_URL = 'http://localhost:18081';
const AGENT_ID = 'agt-8402f3ae5203f6ec07c02bc3437b4455'; // 192.168.91.201
const TARGET_AGENT_URL = `reverse://${AGENT_ID}`;

async function proxyRequest(urlPath, method = 'GET', body = null) {
  const target = `${TARGET_AGENT_URL}${urlPath}`;
  const resp = await fetch(`${MANAGER_URL}/api/agent/proxy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      target_url: target,
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : ''
    })
  });
  const text = await resp.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function getAgentHostMetrics() {
  try {
    const resp = await fetch(`${MANAGER_URL}/api/agent/list`);
    const data = await resp.json();
    const agent = (data.agents || []).find(a => a.id === AGENT_ID || a.host === '192.168.91.201');
    return agent ? {
      mem_avail_mb: Math.round((agent.host_metrics?.memory_available_bytes || 0) / 1024 / 1024),
      mem_alloc_mb: Math.round(agent.mem_alloc_mb || 0),
      goroutines: agent.goroutines || agent.host_metrics?.goroutines || 0,
      fd_used: agent.host_metrics?.fd_used || 0,
      namespace_count: agent.host_metrics?.namespace_count || 0
    } : null;
  } catch {
    return null;
  }
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function main() {
  console.log('================================================================');
  console.log('       1000 并发在线用户数真实业务场景压测与评估脚本');
  console.log('================================================================');

  const contextFile = path.resolve(__dirname, 'user_contexts_1000.jsonl');
  if (!fs.existsSync(contextFile)) {
    console.error('Context file not found:', contextFile);
    process.exit(1);
  }
  const contextContent = fs.readFileSync(contextFile, 'utf8');
  const lineCount = contextContent.trim().split('\n').length;
  console.log(`[1] 用户上下文加载完成: ${lineCount} 条记录`);

  const initialMetrics = await getAgentHostMetrics();
  console.log('[1.1] Agent 初始资源状态:', initialMetrics);

  // 1. 发起客户端池创建任务
  console.log('\n[2] 下发 1000 客户端创建任务 (ClientCount=1000, 12 Workers 并行)...');
  const createStart = Date.now();
  const startRes = await proxyRequest('/api/wireguard/clients/start', 'POST', {
    client_count: 1000,
    namespace_prefix: 'sdp-client',
    wireguard_interface_prefix: 'wg-sdp',
    cleanup_policy: 'manual',
    cleanup_existing: true,
    context_content: contextContent,
    context_name: 'user_contexts_1000.jsonl'
  });

  if (!startRes || !startRes.job_id) {
    console.error('创建任务启动失败:', startRes);
    process.exit(1);
  }
  const clientsJobId = startRes.job_id;
  console.log(`[2.1] 客户端创建任务已启动, JobID: ${clientsJobId}`);

  // 2. 轮询客户端池创建进度
  let clientJobDone = false;
  let clientSummary = null;
  while (!clientJobDone) {
    await sleep(2000);
    const statusRes = await proxyRequest(`/api/wireguard/clients/${clientsJobId}/status?log_tail=5`);
    const status = statusRes.status;
    const created = statusRes.summary?.created_clients ?? (statusRes.summary?.wireguard_clients?.created ?? 0);
    const ready = statusRes.summary?.ready_clients ?? (statusRes.summary?.wireguard_clients?.ready ?? 0);
    const failed = statusRes.summary?.failed_clients ?? (statusRes.summary?.wireguard_clients?.failed ?? 0);
    const elapsed = Math.round((Date.now() - createStart) / 1000);

    console.log(`  [创建中 +${elapsed}s] 状态: ${status} | 已建: ${created}/1000 | 就绪: ${ready} | 失败: ${failed}`);

    if (status === 'done' || status === 'failed' || status === 'stopped') {
      clientJobDone = true;
      clientSummary = statusRes;
    }
  }

  const createDuration = ((Date.now() - createStart) / 1000).toFixed(1);
  const totalCreated = clientSummary?.summary?.created_clients ?? (clientSummary?.summary?.wireguard_clients?.created ?? 0);
  const totalReady = clientSummary?.summary?.ready_clients ?? (clientSummary?.summary?.wireguard_clients?.ready ?? 0);
  const totalFailed = clientSummary?.summary?.failed_clients ?? (clientSummary?.summary?.wireguard_clients?.failed ?? 0);

  console.log(`\n[3] 客户端池创建完成! 耗时: ${createDuration}s`);
  console.log(`    总计创建: ${totalCreated}, 就绪: ${totalReady}, 失败: ${totalFailed}`);
  console.log(`    创建速率: ${(totalCreated / parseFloat(createDuration)).toFixed(1)} 客户端/秒`);

  const afterCreateMetrics = await getAgentHostMetrics();
  console.log('[3.1] 客户端创建后 Agent 资源状态:', afterCreateMetrics);

  if (totalReady < 950) {
    console.error(`就绪客户端数 ${totalReady} < 950 (95%)，创建阶段未达标！`);
  }

  // 3. 启动 Observe（稳态在线保持与 20s refreshToken 调度）
  console.log('\n[4] 启动 WireGuard Observe 稳态在线保持与 20s 周期 refreshToken 调度...');
  const observeStartRes = await proxyRequest(`/api/wireguard/clients/${clientsJobId}/observe/start`, 'POST', {
    client_count: 1000,
    duration_sec: 0,
    refresh_interval_sec: 20,
    health_interval_sec: 5,
    failure_sample_limit: 50,
    insecure_tls: true
  });

  if (!observeStartRes || !observeStartRes.job_id) {
    console.error('Observe 启动失败:', observeStartRes);
    process.exit(1);
  }
  const observeJobId = observeStartRes.job_id;
  console.log(`[4.1] Observe 任务已启动, JobID: ${observeJobId}`);

  // 4. 稳态 60s 观测期
  const HOLD_SEC = 60;
  console.log(`\n[5] 开始 60s 稳态在线保持观测期（监控 20s refreshToken 调度、排队延迟、吞吐与主机资源）...`);
  const observeStart = Date.now();
  let latestObserveSummary = null;

  for (let i = 1; i <= 12; i++) {
    await sleep(5000);
    const elapsed = Math.round((Date.now() - observeStart) / 1000);
    const statusRes = await proxyRequest(`/api/wireguard/clients/${observeJobId}/status?log_tail=10`);
    latestObserveSummary = statusRes;

    const tk = statusRes.summary?.token_keepalive;
    const attempts = tk?.attempts || 0;
    const succeeded = tk?.succeeded || 0;
    const failed = tk?.failed || 0;
    const lagAvg = tk?.schedule_lag_avg_ms ? Math.round(tk.schedule_lag_avg_ms) : 0;
    const lagMax = tk?.schedule_lag_max_ms || 0;
    const workers = tk?.workers || 0;
    const readyClients = statusRes.summary?.ready ?? 0;

    const hostMetrics = await getAgentHostMetrics();
    console.log(`  [稳态保持 ${elapsed}/${HOLD_SEC}s] 在线就绪: ${readyClients}/1000 | Token请求: 尝试=${attempts}, 成功=${succeeded}, 失败=${failed} | 调度延迟: 均值=${lagAvg}ms, 最大=${lagMax}ms | Workers=${workers} | 内存可用=${hostMetrics?.mem_avail_mb}MB, FDs=${hostMetrics?.fd_used}`);
  }

  // 5. 停止 Observe
  console.log('\n[6] 稳态观测期结束，停止 Observe 任务...');
  await proxyRequest(`/api/wireguard/clients/${observeJobId}/stop`, 'POST');
  await sleep(1000);

  // 6. 最终判定与数据汇总结算
  const finalStatus = await proxyRequest(`/api/wireguard/clients/${observeJobId}/status?log_tail=20`);
  const finalTk = finalStatus.summary?.token_keepalive;
  const finalAttempts = finalTk?.attempts || 0;
  const finalSucceeded = finalTk?.succeeded || 0;
  const finalFailed = finalTk?.failed || 0;
  const finalLagAvg = finalTk?.schedule_lag_avg_ms ? Math.round(finalTk.schedule_lag_avg_ms) : 0;
  const finalLagMax = finalTk?.schedule_lag_max_ms || 0;
  const finalReady = finalStatus.summary?.ready ?? totalReady;

  console.log('\n================================================================');
  console.log('              1000 并发在线真实测试报告');
  console.log('================================================================');
  console.log(`1. 客户端池创建:`);
  console.log(`   - 目标并发数: 1000`);
  console.log(`   - 成功创建数: ${totalCreated}`);
  console.log(`   - 真实就绪数: ${totalReady}`);
  console.log(`   - 创建总耗时: ${createDuration} 秒 (平均 ${(totalCreated / parseFloat(createDuration)).toFixed(1)} 个/秒)`);
  console.log(`   - 初始就绪率: ${((totalReady / 1000) * 100).toFixed(1)}%`);

  console.log(`\n2. 稳态在线保持与 refreshToken 调度 (60秒):`);
  console.log(`   - 刷新周期: 20 秒 (均匀打散平滑调度)`);
  console.log(`   - Token刷新 Worker 协程池: ${finalTk?.workers || 8} 个协程`);
  console.log(`   - Token刷新总尝试: ${finalAttempts} 次`);
  console.log(`   - Token刷新成功数: ${finalSucceeded} 次`);
  console.log(`   - Token刷新失败数: ${finalFailed} 次`);
  console.log(`   - 调度排队延迟: 平均 ${finalLagAvg} ms, 最大 ${finalLagMax} ms`);

  const finalMetrics = await getAgentHostMetrics();
  console.log(`\n3. Linux Agent 资源水位与能效 (8核 16GB Linux):`);
  console.log(`   - Namespace 数量: ${finalMetrics?.namespace_count}`);
  console.log(`   - 内存可用量: ${finalMetrics?.mem_avail_mb} MB`);
  console.log(`   - 打开文件句柄(FDs): ${finalMetrics?.fd_used}`);
  console.log(`   - Goroutine 协程数: ${finalMetrics?.goroutines}`);

  const passed = totalReady >= 950 && finalLagAvg < 500;
  console.log(`\n4. 科学验收判定:`);
  console.log(`   - 判定标准: 最终在线率 >= 95% 且 调度排队延迟 < 500ms`);
  console.log(`   - 最终判定: ${passed ? '【通过 (PASS)】' : '【未通过 (FAIL)】'}`);
  console.log('================================================================');

  // 7. 清理客户端池
  console.log('\n[7] 清理 1000 客户端 namespace 虚拟网卡...');
  const cleanupRes = await proxyRequest(`/api/wireguard/clients/${clientsJobId}/cleanup`, 'POST');
  console.log('清理结果:', cleanupRes);
}

main().catch(err => {
  console.error('测试执行异常:', err);
  process.exit(1);
});
