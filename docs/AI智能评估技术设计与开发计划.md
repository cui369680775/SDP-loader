# AI 智能评估 技术设计与开发计划

> 首期范围（Phase 1-3）已实现：LLM 接入层、GUI 独立导航页、可疑点标记、历史写回与报告导出。
> **Phase 4（授权式 Agent 排查）与 Phase 5（产品知识库）均已实现**（见 §6、§7）。

## 1. 功能定位

对一次已完成的压测做**证据驱动的诊断分析**：接入 LLM 消费真实数据资源（结果数据、规则引擎评估、资源监控、业务日志、可疑点标记），产出可追溯的专业结论（诊断 / 归因 / 建议）。

### 红线（与 AGENTS.md 一致）

1. **验收判定不由 LLM 做出**。容量验收始终走 `evaluateCapacityAcceptance` 等纯函数与 `internal/assessment` 规则引擎；AI 结论在 UI 与报告中固定携带免责行："诊断参考，验收判定以规则引擎为准"。
   代码层兜底：`SanitizeReport` 用正则扫描 summary / findings / recommendations 中的
   「验收通过 / 达标 / 满足目标」类措辞，命中即写入 `warnings`（GUI「校验提示」可见），
   提示该句不作为验收依据——提示词约束是软的，这条是硬的。
2. **证据约束防幻觉**：每个 finding 必须引用本次上下文中真实给出的 `evidence_refs`，服务端与客户端双重校验，非法引用直接剔除该条并记录 warning。
3. **数据不完整必须降级**：上下文被截断/省略时，`data_quality` 强制从 `complete` 下调为 `partial`。
4. **API Key 只存 Manager 侧**（`manager-data/llm-config.json`，0600），GET 配置返回掩码，日志不打印。
5. **AI 端点默认只听本机**：`/api/analysis/*` 五个端点校验 `RemoteAddr` 为回环地址，
   非本机调用返回 403 与可操作提示；确需远程调用时以 `-analysis-remote` 启动 Manager。
   （回环判定不看 Host/X-Forwarded-For，只看 TCP 对端地址。）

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
| `internal/analysis/context.go` | `BuildContext(record, points, maxChars)`：10 个证据章节按优先级装入预算（默认 96000 字符，`max_chars` 可由请求指定但
  上限 `MaxCharsLimit` 400000——无上界会把超大上下文当默认值直接发出去），产出 `EvidenceKeys`（`data.*` / `assess.*` / `alert.*` / `suspicious.*`）、`Omitted`、`Truncated` |
| `internal/analysis/prompt.go` | system prompt 硬规则（证据约束 / 数据质量 / 验收红线 / 至少 1 条 finding / 只输出 JSON）+ `BuildMessages` / `BuildRepairMessages` |
| `internal/analysis/report.go` | `ParseReport`（去代码围栏、从首个 `{` 解码）、`SanitizeReport`（引用过滤、质量降级、超长裁剪，区分 warnings 与 structural） |
| `cmd/quic-agent-manager/analysis.go` | `handleAnalysisLLM` / `handleAnalysisConfig` / `handleAnalysisTest` + llm-config 读写（`-llm-config` flag，默认 `./manager-data/llm-config.json`）+ 知识库加载（`-knowledge-dir` flag，默认内嵌） |
| `internal/knowledge/`（Go 包） | 内嵌 SDP 产品知识文档（`sdp-*.md`），`knowledge.Docs()` 供注入；维护规则见其 README |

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

- Go：`internal/llmclient`（11）、`internal/analysis`（48，含脱敏/prompt/上下文/红线断言）、
  `cmd/quic-agent-manager` 分析端点（15，含 mock LLM 端到端、修复重试、配置掩码、
  非本机拒绝、排查会话总时长预算）
- 前端 vitest：`analysisReport`(8) / `suspiciousPoints`(7) / `llmClient`(6) / `reportExport` AI 段(2)
- 全量门禁：`rtk go test ./...`、`rtk npm test`、`rtk npm run build`、`rtk git diff --check`

## 6. Phase 4：授权式 Agent 排查（已实现）

- **协议**：采用 prompt 内 `action` 协议（不依赖 function calling，任意 OpenAI 兼容
  端点可用）。深度排查模式下模型输出
  `{"action":{"tool":"<kind>","args":{...},"reason":"..."}}` 请求只读采集；
  Manager 将会话挂起为 `pending_authorization`。
- **人工授权**：GUI「深度排查（逐条授权）」按钮发起 → 弹框展示工具、将执行的命令、
  目标执行端、模型理由、固定风险文案 → 批准/拒绝 → `POST /api/analysis/diag/authorize`
  继续循环；轮次过程显示在页面日志区。
- **执行**：批准后 Manager 经 `dispatchAgentRequest`（支持 direct/reverse 双通道）
  调 Agent `POST /api/diag/collect`；采集输出**先脱敏**再以「工具执行结果」消息回灌
  LLM，并追加 evidence_ref `diag.N`（findings 可引用）；拒绝则提示模型基于已有证据
  继续且不得重复请求。
- **Agent 白名单**（`cmd/quic-remote-agent/diag.go`）：`system/process/sockets/dmesg`
  为固定 argv（sh -c 常量，无用户输入）；`log_grep` 仅允许
  `/home/xindun/sdp/<服务>/logs/*` 与 `/home/xindun/agw/logs/*`，pattern 字符集白名单 +
  禁止前导 `-` + `--` 分隔 + 15s 超时 + 64KB 输出上限；**无 shell 注入面，写操作永久禁用**。
- **循环边界**：采集轮数上限 5（超出强制收敛输出报告）、非法工具自动拒绝并重提示、
  解析/校验失败最多重试至轮数上限、**单次排查会话总时长 6 分钟**
  （`diagSessionBudget`，含人工批准等待——每轮各自 `context.Background()` 超时
  只能约束单轮，会话级预算才能防止循环活过 GUI 客户端 300s 超时继续烧 token）、
  空闲会话 30 分钟 TTL 回收（`Server.diagSessions`）。
- **端点**：`POST /api/analysis/diag/start`、`POST /api/analysis/diag/authorize`。
- 测试：Agent `diag_test.go`（类型白名单/路径逃逸/pattern 注入/HTTP/64KB 截断不切 rune）、
  Manager `analysis_diag_test.go`（批准流含采集脱敏断言/拒绝流/非法工具/会话回收/
  总时长预算在调 LLM 前拦截）。

## 7. Phase 5：产品知识库（已实现）

- **文档位置**：`internal/knowledge/*.md`（文件名 `sdp-` 前缀），由 `internal/knowledge/embed.go`
  `//go:embed sdp-*.md` 编入 Manager 二进制，包含：
  产品架构组件矩阵、环境拓扑（243 单机 / 204-206 三节点 + 扫描现状与已知异常）、
  日志与监控体系、压测验收口径与诊断规则。维护规则见 `internal/knowledge/README.md`
  （**严禁凭据入库**、环境信息注明扫描日期）。
- **注入机制**：`analysis.BuildContextWithOptions(Options{Knowledge, IncludeKnowledge})`
  将文档作为 `knowledge` 章节（dropRank 110，预算压力下最后被剔除）写入上下文；
  证据键 `data.knowledge` + 每文档 `knowledge.<文件名>`；单篇上限 8000 字符、
  知识章节总预算 24000 字符。system prompt 第 7 条约束背景知识不得替代测量证据。
- **配置**：Manager flag `-knowledge-dir <dir>`（默认空 = 内嵌；指定目录读 `*.md`
  替代内嵌，不可用时回退）；请求体 `include_knowledge: false` 可关闭（默认开启）；
  响应 `knowledge_docs` 列出实际注入的文档，UI 显示"知识库 N 篇"。

## 8. 数据出境与脱敏（外发风险防护）

**风险**：SDP 的 access.log 明文含 `Authorization` 头、错误日志含 devFp/userId，
日志切片随上下文发往 LLM（公有云时即出网）。三层防护：

1. **出站脱敏（默认开启）**：`internal/analysis/redact.go` 对整个上下文 JSON 运行
   11 条规则——`<key>[:=][value]` 组合规则兼容三种形态（明文日志 / JSON 字段 /
   日志内嵌转义 JSON），覆盖 Authorization/Token/Password/API Key/JWT/密钥
   （含 WireGuard 44 位 base64）/devFp/Sdp-Device/userId/手机号/邮箱/身份证/长哈希；
   替换符不含引号，保证 payload 仍是合法 JSON；`evidence_keys` 不经过脱敏。
   出站红线样例见 `internal/knowledge/sdp-日志与监控.md`。
2. **出境开关（llm-config）**：`keep_sensitive=true` 关闭脱敏（仅建议内网自建端点）；
   `hide_logs=true` 日志章节与可疑点关联日志**完全不发送**（`ExcludeLogs`，
   `data.logs` 证据键同步移除）。附加说明 `extra_notes` 同样脱敏。
3. **UI 披露**：配置区常驻「数据出境说明」——列出发送内容清单、去向 base_url、
   脱敏覆盖范围、API Key 存放位置（Manager 本地 0600）。
4. **脱敏后复验 JSON**：文本级规则可能把 `"token":{"value":"..."}` 这类**对象值**
   切坏（把 `":{` 当成值吃掉，产出非法 JSON）。`redactContextJSON` 先跑
   `RedactText`，`json.Valid` 不过则回退到 `redactJSONTree`——按 key 在树上整块替换成
   `"[REDACTED]"`/`"[REDACTED-ID]"` 再序列化，保证送出去的永远是合法 JSON。
   敏感 key 白名单见 `sensitiveKeyRe` / `identityKeyRe`。

知识库文档本身零凭据（`internal/knowledge/README.md` 维护规则），随二进制内嵌分发。
测试：`internal/analysis/redact_test.go`（规则用例 / JSON 保形 / 默认脱敏 /
keep_sensitive / exclude_logs）、`cmd/quic-agent-manager` 出境策略端到端。

## 9. 模板化性能测试报告（已实现）

在「AI智能评估」页新增第 5 节：**上传公司 .docx 报告模板 → 按模板章节逐节生成 →
导出可直接交付的 .docx**，人工只需最后一遍审核。

### 9.1 设计取舍

| 决策 | 结论与理由 |
|---|---|
| 模板与输出 | 上传 `.docx`，在**原文件副本**上回填：标题层级、编号、样式、页眉页脚、logo 全部原样保留。重新生成一份 docx 复刻不了公司模板。 |
| 长报告 | **逐节多次调用**，不是一次生成：`max_tokens` 默认 4096，整份报告一次必然截断；逐节还能给出进度、失败只影响单节。浏览器侧驱动循环（每个请求各自独立，不引入服务端会话）。 |
| 表格与图 | 数据块走**目录制**：服务端只登记真实存在数据的 `table.*`，浏览器登记自己能渲染的 `figure.*`，模型只能引用 id；表格行列由服务端从测量结果**回填**，模型碰不到数字。 |
| 架构图 | 模型只出结构化 `layers/nodes/edges`，前端自绘分层框图 SVG → 光栅化 PNG。不引入 mermaid。 |
| 曲线图 | 复用 `reportExport.ts` 的 SVG 图表引擎（`buildReportFigures`），与「专项报告」里的图同源；预览内联 SVG，导出时才转 PNG。 |
| 章节↔数据 | 按 `record.domain` 对章节标题做**打分匹配**自动映射，面板可逐节改选；读不出专项的章节回退到全部记录。 |
| 模板占位正文 | 每节可选「替换占位正文 / 追加到末尾 / 保留模板正文」；封面、目录、术语等固定章节不参与生成。 |

### 9.2 数据流

```
上传 .docx → docxTemplate.parse（w:outlineLvl / 样式名解析标题层级，按 body 下标建章节树）
勾选 N 条记录 → 按专项自动映射到各章节
逐节 POST /api/analysis/report/section
  Manager：逐条 BuildContext（分预算、脱敏、知识库只挂第一条）→ 合并成
           {campaign, runs[]}，证据键按 runs[i]. 前缀命名空间化
        → BuildBlockCatalog（表格）∪ 请求带入的 figure 目录
        → 报告专用 system prompt → LLM 一次 + 一次修复重试
        → SanitizeSectionAnswer：引用过滤 / 目录白名单 / 验收措辞告警 / 质量降级
  ← {blocks[], data_quality, digest, warnings, evidence_keys, attempts}
逐节结果 → 图题表题按章重编号（`captionWithNumbers`，预览与导出同源）
        → 图/框图光栅化 PNG → docxTemplate.fill（替换/追加正文 + 插表 + 插图）
        → 下载（Tauri 走 save_download_file_base64，二进制不能走 String 直写）
```

### 9.3 代码地图

| 位置 | 职责 |
|---|---|
| `internal/analysis/reportsection.go` | 块协议（`ReportBlock`/`BlockSpec`/`SectionAnswer`）、`BuildReportContext` 多记录聚合、`BuildBlockCatalog` 与 `ResolveTableBlock`（表格数据回填） |
| `internal/analysis/reportsection_sanitize.go` | `ParseSectionAnswer` / `SanitizeSectionAnswer`：证据引用过滤、目录白名单、框图边清理、验收措辞告警、data_quality 降级 |
| `internal/analysis/reportprompt.go` | 报告专用 system prompt（9 条硬规则）+ 分节消息 / 修复消息 |
| `cmd/quic-agent-manager/analysis_report.go` | `handleAnalysisReportSection` + `resolveReportRuns` + `mergeBlockCatalog`（表格 id 只能来自计算结果，浏览器带入的 table id 一律拒绝） |
| `internal/analysis/context.go` | `BuiltContext.CatalogJSON`（块目录随提示词走，不混进 `<context>`） |
| `gui-modern/src/docxTemplate.ts` | jszip 读写：骨架解析（标题层级/固定章节/正文样式取值）、DOM 级回填（段落/表格/图片 + `[Content_Types]` 与 `document.xml.rels`）、`w:sectPr` 保持末位 |
| `gui-modern/src/reportBlocks.ts` | 段落协议 TS 类型、专项映射打分、`captionWithNumbers` 图表编号 |
| `gui-modern/src/reportDiagram.ts` | 结构化节点/边 → 分层框图 SVG（纯字符串，可单测） |
| `gui-modern/src/reportFigures.ts` | 图片块 id（按记录命名空间化 `figure:<recordId>:<base>`）、SVG→PNG 光栅化 |
| `gui-modern/src/reportExport.ts` | `buildReportFigures`：把既有图表引擎的图按 `{id,title,svg}` 暴露（`buildCharts` 输出不变） |
| `gui-modern/src/llmClient.ts` | `runReportSection`（300s 超时 + `AbortSignal` 支持取消） |
| `gui-modern/src/AIAssessmentView.tsx` | 第 5 节：模板上传、记录多选、逐节表格、进度与取消、预览、生成 Word |
| `gui-modern/src/download.ts` / `src-tauri/src/main.rs` | `downloadBlob` + `save_download_file_base64`（与文本导出共用保存对话框） |

### 9.4 红线落点

1. **验收判定不由 LLM 做**：`table.acceptance` 由规则引擎 `assessment` 直接生成，
   `SanitizeSectionAnswer` 扫描 `acceptanceVerdictRe`，命中写 `warnings` 并在 UI 展示。
2. **数字不经过模型**：`ResolveTableBlock` 从记录回填行列，模型自带的行会被丢弃。
3. **引用白名单**：段落 `evidence_refs` 过滤到实际提供的键；未知 `block_id` 直接丢弃。
4. **脱敏/回环**：沿用 `redactContextJSON`、`keep_sensitive`、`hide_logs`、`rejectRemoteAnalysis`。
5. **模板外章节禁止生成**：模型不返回 section 结构，`section_id` 不匹配即判为结构性失败触发修复轮。

### 9.5 测试与验证

- Go：`internal/analysis/reportsection_test.go`（上下文命名空间/知识库单次注入/脱敏保形/
  目录只登记有数据的表/表格回填/引用过滤/验收告警/质量降级/框图清理/修复消息）；
  `cmd/quic-agent-manager/analysis_report_test.go`（mock LLM 端到端、提示词含章节与目录、
  伪造 table id 被拒、修复重试、全丢弃报错、固定章节 400、未知记录 400、非本机 403）。
- 前端 vitest：`docxTemplate`(11，jsdom) / `reportDiagram`(6) / `reportBlocks`(11) /
  `reportFigures`(5)，另有既有 `reportExport` 四格式回归保证 HTML 输出逐字节不变。
- 全量门禁：`rtk go test ./...`、`rtk npm test`、`rtk npm run build`、`rtk git diff --check`；
  Tauri 侧 `cargo check --offline`（新增 `base64` 依赖）。
- 手工：上传 `【安全网关】【v1.1.0】性能测试方案.docx` 试跑（编号 Heading1/2 + 表格，与报告模板同构），
  导出后在 Word 中核对样式/编号/页眉页脚保留、正文被替换、表格与图正常，并按提示
  `Ctrl+A → F9` 更新目录域。
