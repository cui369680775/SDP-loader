# AI 智能评估 技术设计与开发计划

> 首期范围（Phase 1-3）已实现：LLM 接入层、GUI 独立导航页、可疑点标记、历史写回与报告导出。
> **Phase 5（产品知识库）已实现**：`knowledge/` 内嵌文档注入分析上下文（见 §7）。
> Phase 4（授权式 Agent 排查）仅做挂载点预留。

## 1. 功能定位

对一次已完成的压测做**证据驱动的诊断分析**：接入 LLM 消费真实数据资源（结果数据、规则引擎评估、资源监控、业务日志、可疑点标记），产出可追溯的专业结论（诊断 / 归因 / 建议）。

### 红线（与 AGENTS.md 一致）

1. **验收判定不由 LLM 做出**。容量验收始终走 `evaluateCapacityAcceptance` 等纯函数与 `internal/assessment` 规则引擎；AI 结论在 UI 与报告中固定携带免责行："诊断参考，验收判定以规则引擎为准"。
2. **证据约束防幻觉**：每个 finding 必须引用本次上下文中真实给出的 `evidence_refs`，服务端与客户端双重校验，非法引用直接剔除该条并记录 warning。
3. **数据不完整必须降级**：上下文被截断/省略时，`data_quality` 强制从 `complete` 下调为 `partial`。
4. **API Key 只存 Manager 侧**（`manager-data/llm-config.json`，0600），GET 配置返回掩码，日志不打印。

## 2. 总体架构

```
GUI「AI智能评估」页 (AIAssessmentView.tsx)
  ├─ GET/POST /api/analysis/config      LLM 配置（掩码回显）
  ├─ POST     /api/analysis/test        连通性测试
  └─ POST     /api/analysis/llm         发起分析
        Manager (cmd/quic-agent-manager/analysis.go)
          ├─ 读 history store 取单条 RunHistoryRecord
          ├─ internal/analysis.BuildContext  上下文组装 + token 预算裁剪
          ├─ internal/llmclient.Complete     OpenAI 兼容 chat/completions
          │     ├─ ParseReport               容忍代码块/前后缀散文
          │     ├─ SanitizeReport            枚举归一 + 引用过滤 + 质量降级
          │     └─ 未过校验自动重试一次（BuildRepairMessages）
          └─ 返回 AnalysisReport + evidence_keys + warnings
```

- **LLM 代理放 Manager**：密钥不进前端、无 CORS 问题、GUI 与 `sdp-perf` CLI 未来可共用。
- **协议**：OpenAI 兼容（`/chat/completions` + Bearer）。公有云（DeepSeek/Qwen 等）与内网自建（vLLM/Ollama）只需改 `base_url`+`model`；`GET /models` 探测失败自动回退一次最小 chat 探测。

## 3. 代码地图

### 后端 Go

| 位置 | 职责 |
|---|---|
| `internal/llmclient/llmclient.go` | OpenAI 兼容 client：Config/Complete/TestConnection/MaskKey；429/5xx 重试一次；错误信息不含密钥 |
| `internal/analysis/types.go` | `SuspiciousPoint` / `Report{summary,confidence,data_quality,findings,limitations,recommendations}` 及枚举常量 |
| `internal/analysis/context.go` | `BuildContext(record, points, maxChars)`：10 个证据章节按优先级装入预算（默认 96000 字符），产出 `EvidenceKeys`（`data.*` / `assess.*` / `alert.*` / `suspicious.*`）、`Omitted`、`Truncated` |
| `internal/analysis/prompt.go` | system prompt 硬规则（证据约束 / 数据质量 / 验收红线 / 至少 1 条 finding / 只输出 JSON）+ `BuildMessages` / `BuildRepairMessages` |
| `internal/analysis/report.go` | `ParseReport`（去代码围栏、从首个 `{` 解码）、`SanitizeReport`（引用过滤、质量降级、超长裁剪，区分 warnings 与 structural） |
| `cmd/quic-agent-manager/analysis.go` | `handleAnalysisLLM` / `handleAnalysisConfig` / `handleAnalysisTest` + llm-config 读写（`-llm-config` flag，默认 `./manager-data/llm-config.json`）+ 知识库加载（`-knowledge-dir` flag，默认内嵌） |
| `knowledge/`（Go 包） | 内嵌 SDP 产品知识文档（`sdp-*.md`），`knowledge.Docs()` 供注入；维护规则见其 README |

### 前端 gui-modern

| 位置 | 职责 |
|---|---|
| `src/llmClient.ts` | Manager API 封装（配置读写 / 测试 / 分析，分析超时 300s） |
| `src/analysisReport.ts` | 报告类型、`validateAnalysisResponse`（客户端二次校验）、`aiReportSections`/`aiReportToMarkdown` 渲染、中文标签表 |
| `src/suspiciousPoints.ts` | **L2 可疑点标记**：Agent 阈值告警 + 序列尖峰检测（百分比指标 85 绝对阈值/跳变，非百分比相对基线 3×）+ 同节点同指标窗口合并 + 日志时间戳对齐（±5s，含时区偏移） |
| `src/AIAssessmentView.tsx` | 独立导航页：①LLM 配置 ②记录选择（证据徽标/可疑点预览）③执行分析 ④结论展示；完成后 `updateRunHistory` + `upsertManagerHistory` 写回 |
| `src/runHistory.ts` | `RunHistoryRecord.aiAnalysis?: AIStoredAnalysis`（含 `suspicious_points` 快照）；体积小，localStorage 降级第 1 级保留、第 2 级自然丢弃 |
| `src/reportExport.ts` | `ReportMeta.aiAnalysis`；MD/HTML/JSON/CSV 四格式统一输出「AI 智能评估结论」段 + 免责行（`aiAnalysisSections()` 单点实现） |
| `src/AppShellJmxV5Shared.tsx:556` | `ViewKey` 增加 `"aiAssessment"` |
| `src/AppShellJmxV5Layout.tsx` | 导航项「AI智能评估」+ 页面挂载（仿 acceptance 模式） |
| `src/AppShellJmxV5BaseController.tsx` | `view === "history" || "aiAssessment"` 时 `refreshHistory` 保证记录新鲜 |

### API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/analysis/config` | `{config(掩码), api_key_set, configured}` |
| POST | `/api/analysis/config` | 保存；`api_key` 为空表示保持原密钥 |
| POST | `/api/analysis/test` | 连通性探测（`/models` 或最小 chat） |
| POST | `/api/analysis/llm` | `{record_id \| record, suspicious_points?, max_chars?, extra_notes?}` → `{report, evidence_keys, omitted_sections, truncated, warnings, usage, attempts, ...}` |

## 4. 上下文与证据键

章节按 `dropRank` 优先级装入预算（超预算先整段裁剪、再整段丢弃，丢弃即同步移除其 `data.*` 证据键）：

| 章节 | 证据键 | 内容 |
|---|---|---|
| basic | `data.basic` | id/名称/状态/模式/专项/时间/场景/运行配置要点 |
| assessment | `data.assessment` + `assess.<key>` | 规则引擎 `summary.assessment` 全量（state/evidence/limitations/recommendations） |
| monitoring | `data.monitoring` + `alert.<node>.<metric>` | coverage/gaps/alerts + 每序列 min/max/avg/p95/Top3 峰值时间戳 |
| suspicious_points | `data.suspicious_points` + `suspicious.<i>` | GUI 侧 L2 标记（含关联日志行） |
| result_rows / trend_stats | `data.result_rows` / `data.trend_stats` | 结果行 + 趋势统计（tps/p95/p99 极值、成败汇总） |
| run_summary / business_summary | `data.run_summary` / `data.business_summary` | 精简 summary（assessment 去重） |
| logs | `data.logs` | 四类日志的错误关键词命中行（每源≤45 行、无命中回退尾部 4 行） |

## 5. 测试与验证

- Go：`internal/llmclient`（8）、`internal/analysis`（14）、`cmd/quic-agent-manager` 分析端点（6，含 mock LLM 端到端、修复重试、配置掩码）
- 前端 vitest：`analysisReport`(7) / `suspiciousPoints`(6) / `llmClient`(5) / `reportExport` AI 段(2)
- 全量门禁：`rtk go test ./...`、`rtk npm test`、`rtk npm run build`、`rtk git diff --check`

## 6. Phase 4 预留：授权式 Agent 排查（未实现）

- Agent 新增白名单**只读**采集端点 `/api/diag/collect`（pidstat/ss/dmesg/日志 grep/短窗 perf stat），采集结果落盘为 evidence
- Manager 暴露 tool schema → LLM tool-use 循环；每个 tool call 先返回 `pending_authorization{command, target, risk_desc}` → GUI 弹框人工批准/拒绝 → 继续或终止
- 挂载点：`handleAnalysisLLM` 的重试循环结构即为循环骨架；写操作命令永久禁用

## 7. Phase 5：产品知识库（已实现）

- **文档位置**：仓库根 `knowledge/*.md`（文件名 `sdp-` 前缀），由 `knowledge/embed.go`
  `//go:embed sdp-*.md` 编入 Manager 二进制，包含：
  产品架构组件矩阵、环境拓扑（243 单机 / 204-206 三节点 + 扫描现状与已知异常）、
  日志与监控体系、压测验收口径与诊断规则。维护规则见 `knowledge/README.md`
  （**严禁凭据入库**、环境信息注明扫描日期）。
- **注入机制**：`analysis.BuildContextWithOptions(Options{Knowledge, IncludeKnowledge})`
  将文档作为 `knowledge` 章节（dropRank 110，预算压力下最后被剔除）写入上下文；
  证据键 `data.knowledge` + 每文档 `knowledge.<文件名>`；单篇上限 8000 字符、
  知识章节总预算 24000 字符。system prompt 第 7 条约束背景知识不得替代测量证据。
- **配置**：Manager flag `-knowledge-dir <dir>`（默认空 = 内嵌；指定目录读 `*.md`
  替代内嵌，不可用时回退）；请求体 `include_knowledge: false` 可关闭（默认开启）；
  响应 `knowledge_docs` 列出实际注入的文档，UI 显示"知识库 N 篇"。
