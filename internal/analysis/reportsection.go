package analysis

import (
	"encoding/json"
	"fmt"
	"strings"
)

// 模板化报告的块协议：LLM 只产出叙述与块引用，表格/图表数据由程序从测量结果
// 直接生成（防幻觉 + 验收红线），详见 SanitizeSectionAnswer。

// Block kinds a report section may contain.
const (
	BlockKindParagraph = "paragraph"
	BlockKindTable     = "table"
	BlockKindFigure    = "figure"
	BlockKindDiagram   = "diagram"
)

// ReportSection 是模板骨架里的一节（前端解析 .docx 得到）。
type ReportSection struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Level int    `json:"level"`
	// Guidance 携带模板该节已有的占位正文，让模型知道模板原本要它写什么。
	Guidance string `json:"guidance,omitempty"`
	// Fixed 标记该节是模板固定内容（封面/目录/术语等），不参与生成。
	Fixed bool `json:"fixed,omitempty"`
}

type DiagramNode struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Layer string `json:"layer"`
	Note  string `json:"note,omitempty"`
}

type DiagramEdge struct {
	From  string `json:"from"`
	To    string `json:"to"`
	Label string `json:"label,omitempty"`
}

// ReportBlock 是模型（或程序）产出的一个内容块。table/figure 的数据字段
// 由后端在模型只给出 block_id 之后回填，永远不经过模型。
type ReportBlock struct {
	Type         string   `json:"type"`
	Text         string   `json:"text,omitempty"`
	Caption      string   `json:"caption,omitempty"`
	EvidenceRefs []string `json:"evidence_refs,omitempty"`
	// BlockID 引用 block_catalog 中的条目（table.* / figure.*）。
	BlockID  string `json:"block_id,omitempty"`
	RecordID string `json:"record_id,omitempty"`
	// 表格内容：由程序回填。
	Headers []string   `json:"headers,omitempty"`
	Rows    [][]string `json:"rows,omitempty"`
	// 结构化框图：节点/边由模型给出，样式与布局由前端渲染。
	Layers []string      `json:"layers,omitempty"`
	Nodes  []DiagramNode `json:"nodes,omitempty"`
	Edges  []DiagramEdge `json:"edges,omitempty"`
}

// BlockSpec 是可被模型引用的数据块清单项。
type BlockSpec struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"`
	Title    string `json:"title"`
	RecordID string `json:"record_id,omitempty"`
}

// PriorSection 把前面已生成章节的摘要带给模型，供总结类章节收敛全文。
type PriorSection struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Digest string `json:"digest"`
}

// SectionAnswer 是模型的原始契约。
type SectionAnswer struct {
	SectionID   string        `json:"section_id"`
	Blocks      []ReportBlock `json:"blocks"`
	DataQuality string        `json:"data_quality"`
	Digest      string        `json:"digest"`
}

// ReportRunInput 是一条待聚合的历史记录及其预检可疑点。
type ReportRunInput struct {
	RecordID string
	Record   map[string]any
	Points   []SuspiciousPoint
}

// ReportContextOptions 与 Options 字段一一对应（单记录上下文的构建选项）。
type ReportContextOptions struct {
	MaxChars         int
	Knowledge        []KnowledgeDoc
	IncludeKnowledge bool
	KeepSensitive    bool
	ExcludeLogs      bool
}

func (o ReportContextOptions) perRunOptions(maxChars int) Options {
	return Options{
		MaxChars:         maxChars,
		Knowledge:        o.Knowledge,
		IncludeKnowledge: o.IncludeKnowledge,
		KeepSensitive:    o.KeepSensitive,
		ExcludeLogs:      o.ExcludeLogs,
	}
}

// minReportRunChars 是单条记录的上下文地板。分片预算在记录条数多时会小到
// 只剩 basic 章节，宁可整体超出目标预算也不给模型一具空壳证据。
const minReportRunChars = 16000

// BuildReportContext 把多条记录合成一份证据上下文：
//   - 每条记录仍走 buildContextCore，章节与证据键的裁剪规则完全复用单记录实现；
//   - 证据键按 runs[i]. 前缀命名空间化，避免多条记录的 data.basic 互相覆盖；
//   - 脱敏在合并后的整份 payload 上做一次，保证出去的永远是合法 JSON；
//   - 知识库只挂在第一条记录上（同一份背景文档重复发送没有收益）。
func BuildReportContext(runs []ReportRunInput, catalog []BlockSpec, opts ReportContextOptions) BuiltContext {
	built := BuiltContext{}
	if len(runs) == 0 {
		return built
	}
	total := resolveMaxChars(opts.MaxChars)
	perRun := total / len(runs)
	if perRun < minReportRunChars {
		perRun = minReportRunChars
	}

	payloads := make([]json.RawMessage, 0, len(runs))
	for index, run := range runs {
		runOpts := opts.perRunOptions(perRun)
		if index > 0 {
			runOpts.Knowledge = nil
			runOpts.IncludeKnowledge = false
		}
		one := buildContextCore(run.Record, run.Points, runOpts)
		built.EvidenceKeys = append(built.EvidenceKeys, prefixEvidenceKeys(one.EvidenceKeys, index)...)
		for _, sectionName := range one.Omitted {
			built.Omitted = append(built.Omitted, fmt.Sprintf("runs[%d]:%s", index, sectionName))
		}
		if one.Truncated {
			built.Truncated = true
		}
		if built.Knowledge == nil && len(one.Knowledge) > 0 {
			built.Knowledge = one.Knowledge
		}
		body := strings.TrimSpace(one.JSON)
		if body == "" {
			body = "{}"
		}
		payloads = append(payloads, json.RawMessage(body))
	}

	catalogJSON, err := json.Marshal(catalog)
	if err != nil || catalog == nil {
		// json.Marshal(nil slice) is "null"; the prompt must see an array.
		catalogJSON = []byte("[]")
	}
	// The catalog is sent as its own labelled list in the prompt (not inside
	// <context>), so the model sees it as "what you may cite" rather than as
	// measured data — and it stays outside the redaction pass.
	built.CatalogJSON = string(catalogJSON)
	var builder strings.Builder
	builder.WriteString(`{"campaign":`)
	if campaign, err := marshalPayload(buildCampaignSummary(runs)); err == nil {
		builder.Write(campaign)
	} else {
		builder.WriteString("{}")
	}
	builder.WriteString(`,"runs":[`)
	for index, payload := range payloads {
		if index > 0 {
			builder.WriteString(",")
		}
		builder.Write(payload)
	}
	builder.WriteString("]}")

	if opts.KeepSensitive {
		built.JSON = builder.String()
	} else {
		built.JSON = redactContextJSON(builder.String())
	}
	return built
}

// buildCampaignSummary 给模型一份"这次测试做了什么"的总览：单看某一条记录
// 无法判断一个专项是否根本没跑，聚合视图让缺项也能被如实写进报告。
func buildCampaignSummary(runs []ReportRunInput) map[string]any {
	records := make([]map[string]any, 0, len(runs))
	domains := map[string]int{}
	from, to := "", ""
	for _, run := range runs {
		entry := map[string]any{}
		for _, field := range []string{"id", "name", "status", "mode", "domain", "startedAt", "finishedAt"} {
			if value, ok := run.Record[field]; ok && value != nil {
				entry[field] = clip(fmt.Sprintf("%v", value), 200)
			}
		}
		records = append(records, entry)
		domain := fmt.Sprintf("%v", run.Record["domain"])
		if domain == "" || domain == "<nil>" {
			domain = "control"
		}
		domains[domain]++
		started := fmt.Sprintf("%v", run.Record["startedAt"])
		if started != "" && started != "<nil>" {
			if from == "" || started < from {
				from = started
			}
			if started > to {
				to = started
			}
		}
	}
	return map[string]any{
		"run_count":    len(runs),
		"domains":      domains,
		"records":      records,
		"started_from": from,
		"started_to":   to,
	}
}

// prefixEvidenceKeys namespaces per-run keys so two records' "data.basic" do
// not collide. Knowledge keys are deliberately left alone: the background
// chapter is injected once at campaign level, and the prompt tells the model
// to cite it as knowledge.<文档名>.
func prefixEvidenceKeys(keys []string, index int) []string {
	prefix := fmt.Sprintf("runs[%d].", index)
	out := make([]string, 0, len(keys))
	for _, key := range keys {
		if strings.HasPrefix(key, "knowledge.") {
			out = append(out, key)
			continue
		}
		out = append(out, prefix+key)
	}
	return out
}

// ---------------------------------------------------------------- catalog

// catalog 表格 ID。全部由程序从记录数据算出，模型只能引用不能造数。
const (
	BlockRunMatrix    = "table.run_matrix"
	BlockAcceptance   = "table.acceptance"
	BlockResultRows   = "table.result_rows"
	BlockErrorRanking = "table.error_ranking"
	BlockMonitorStats = "table.monitoring_stats"
	BlockSuspicious   = "table.suspicious_points"
)

var tableBlockTitles = map[string]string{
	BlockRunMatrix:    "各专项执行结果汇总",
	BlockAcceptance:   "规则引擎评估结论",
	BlockResultRows:   "分步骤测试结果明细",
	BlockErrorRanking: "错误分布统计",
	BlockMonitorStats: "资源监控指标统计",
	BlockSuspicious:   "可疑点标记明细",
}

// BuildBlockCatalog 只登记真实存在数据的表：目录里没有的 id 模型无从引用，
// 引用了也会被 SanitizeSectionAnswer 丢掉。
func BuildBlockCatalog(runs []ReportRunInput) []BlockSpec {
	specs := make([]BlockSpec, 0, len(tableBlockTitles))
	for _, blockID := range []string{BlockRunMatrix, BlockAcceptance, BlockResultRows, BlockErrorRanking, BlockMonitorStats, BlockSuspicious} {
		block, ok := ResolveTableBlock(blockID, runs)
		if !ok || len(block.Rows) == 0 {
			continue
		}
		specs = append(specs, BlockSpec{
			ID:    blockID,
			Kind:  BlockKindTable,
			Title: tableBlockTitles[blockID],
		})
	}
	return specs
}

// ResolveTableBlock 把 table.* 引用还原成带真实数据的表格块。
func ResolveTableBlock(blockID string, runs []ReportRunInput) (ReportBlock, bool) {
	block := ReportBlock{Type: BlockKindTable, BlockID: blockID, Caption: tableBlockTitles[blockID]}
	switch blockID {
	case BlockRunMatrix:
		block.Headers = []string{"任务ID", "任务名称", "专项", "状态", "模式", "并发", "时长(秒)", "样本", "成功", "失败", "成功率", "TPS", "平均耗时(ms)"}
		block.Rows = runMatrixRows(runs)
	case BlockAcceptance:
		block.Headers = []string{"任务名称", "状态", "结论", "置信度", "限制条件", "下一步建议"}
		block.Rows = acceptanceRows(runs)
	case BlockResultRows:
		block.Headers = []string{"任务名称", "步骤", "样本", "成功", "失败", "TPS", "平均(ms)", "P95(ms)", "P99(ms)"}
		block.Rows = resultRows(runs)
	case BlockErrorRanking:
		block.Headers = []string{"任务名称", "错误类型", "错误信息", "次数"}
		block.Rows = errorRankingRows(runs)
	case BlockMonitorStats:
		block.Headers = []string{"任务名称", "节点", "指标", "单位", "样本", "最小", "平均", "最大", "P95", "峰值时间"}
		block.Rows = monitorStatsRows(runs)
	case BlockSuspicious:
		block.Headers = []string{"任务名称", "指标", "节点", "级别", "峰值", "开始", "结束", "原因"}
		block.Rows = suspiciousRows(runs)
	default:
		return ReportBlock{}, false
	}
	return block, len(block.Rows) > 0
}

func runMatrixRows(runs []ReportRunInput) [][]string {
	rows := make([][]string, 0, len(runs))
	for _, run := range runs {
		summary := mapValue(run.Record["summary"])
		runCfg := mapValue(run.Record["run"])
		rate := numberOf(summary["success_rate"])
		if rate > 0 && rate <= 1 {
			rate *= 100
		}
		rows = append(rows, []string{
			stringOf(run.Record["id"]),
			stringOf(run.Record["name"]),
			stringOf(run.Record["domain"]),
			stringOf(run.Record["status"]),
			stringOf(firstNonEmpty(stringOf(run.Record["mode"]), stringOf(runCfg["mode"]))),
			stringOf(runCfg["concurrency"]),
			stringOf(runCfg["durationSec"]),
			stringOf(summary["total_requests"]),
			stringOf(summary["successful_count"]),
			stringOf(summary["failed_count"]),
			fmt.Sprintf("%.2f%%", rate),
			fmt.Sprintf("%.2f", numberOf(firstNonEmpty(stringOf(summary["business_rps"]), stringOf(summary["tps"])))),

			fmt.Sprintf("%.2f", numberOf(summary["avg_response_ms"])),
		})
	}
	return rows
}

func acceptanceRows(runs []ReportRunInput) [][]string {
	rows := make([][]string, 0, len(runs))
	for _, run := range runs {
		assessment := assessmentOf(run.Record)
		if assessment == nil {
			continue
		}
		rows = append(rows, []string{
			stringOf(run.Record["name"]),
			stringOf(assessment["state"]),
			stringOf(assessment["title"]),
			stringOf(assessment["confidence"]),
			strings.Join(stringList(assessment["limitations"]), "；"),
			strings.Join(stringList(assessment["recommendations"]), "；"),
		})
	}
	return rows
}

func resultRows(runs []ReportRunInput) [][]string {
	rows := make([][]string, 0, 40)
	for _, run := range runs {
		list, ok := run.Record["rows"].([]any)
		if !ok {
			continue
		}
		name := stringOf(run.Record["name"])
		for _, raw := range list {
			row := mapValue(raw)
			if row == nil {
				continue
			}
			rows = append(rows, []string{
				name,
				stringOf(row["label"]),
				stringOf(row["samples"]),
				stringOf(row["success"]),
				stringOf(row["fail"]),
				fmt.Sprintf("%.2f", numberOf(row["tps"])),
				fmt.Sprintf("%.2f", numberOf(row["avgMs"])),
				fmt.Sprintf("%.2f", numberOf(row["p95"])),
				fmt.Sprintf("%.2f", numberOf(row["p99"])),
			})
			if len(rows) >= 60 {
				return rows
			}
		}
	}
	return rows
}

func errorRankingRows(runs []ReportRunInput) [][]string {
	rows := make([][]string, 0, 40)
	for _, run := range runs {
		summary := mapValue(run.Record["summary"])
		if summary == nil {
			continue
		}
		perStep := mapValue(summary["per_step_errors"])
		if perStep == nil {
			continue
		}
		name := stringOf(run.Record["name"])
		type entry struct {
			kind string
			msg  string
			sum  float64
		}
		counts := map[string]*entry{}
		for step, typeMap := range perStep {
			for errorType, count := range mapValue(typeMap) {
				key := errorType + "|" + step
				if counts[key] == nil {
					counts[key] = &entry{kind: errorType, msg: step}
				}
				counts[key].sum += numberOf(count)
			}
		}
		for _, item := range counts {
			rows = append(rows, []string{name, item.kind, item.msg, fmt.Sprintf("%.0f", item.sum)})
		}
	}
	return rows
}

func monitorStatsRows(runs []ReportRunInput) [][]string {
	rows := make([][]string, 0, 40)
	for _, run := range runs {
		snapshot := mapValue(run.Record["monitoringSnapshot"])
		if snapshot == nil {
			continue
		}
		series, ok := snapshot["series"].([]any)
		if !ok {
			continue
		}
		name := stringOf(run.Record["name"])
		for _, raw := range series {
			stat := summarizeSeries(mapValue(raw))
			if stat == nil {
				continue
			}
			peakAt := ""
			switch list := stat["peaks"].(type) {
			case []map[string]any:
				if len(list) > 0 {
					peakAt = stringOf(list[0]["at"])
				}
			case []any:
				if len(list) > 0 {
					peakAt = stringOf(mapValue(list[0])["at"])
				}
			}
			rows = append(rows, []string{
				name,
				stringOf(stat["node_id"]),
				stringOf(stat["metric"]),
				stringOf(stat["unit"]),
				stringOf(stat["samples"]),
				stringOf(stat["min"]),
				stringOf(stat["avg"]),
				stringOf(stat["max"]),
				stringOf(stat["p95"]),
				peakAt,
			})
			if len(rows) >= 60 {
				return rows
			}
		}
	}
	return rows
}

func suspiciousRows(runs []ReportRunInput) [][]string {
	rows := make([][]string, 0, 30)
	for _, run := range runs {
		name := stringOf(run.Record["name"])
		for _, point := range run.Points {
			rows = append(rows, []string{
				name,
				point.Metric,
				point.NodeID,
				point.Severity,
				fmt.Sprintf("%.2f", point.PeakValue),
				point.StartAt,
				point.EndAt,
				clip(point.Reason, 200),
			})
		}
	}
	return rows
}

// -------------------------------------------------------------- helpers

func mapValue(value any) map[string]any {
	if typed, ok := value.(map[string]any); ok {
		return typed
	}
	return nil
}

func numberOf(value any) float64 {
	if number, ok := toFloat(value); ok {
		return number
	}
	return 0
}

func stringOf(value any) string {
	if value == nil {
		return "-"
	}
	if text, ok := value.(string); ok {
		if strings.TrimSpace(text) == "" {
			return "-"
		}
		return clip(text, 200)
	}
	return clip(fmt.Sprintf("%v", value), 200)
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" && value != "-" {
			return value
		}
	}
	return ""
}

func stringList(value any) []string {
	list, ok := value.([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(list))
	for _, item := range list {
		if text := strings.TrimSpace(fmt.Sprintf("%v", item)); text != "" {
			out = append(out, clip(text, 300))
		}
	}
	return out
}

func assessmentOf(record map[string]any) map[string]any {
	if summary, ok := record["summary"].(map[string]any); ok {
		if inner, ok := summary["assessment"].(map[string]any); ok {
			return inner
		}
	}
	if inner, ok := record["assessment"].(map[string]any); ok {
		return inner
	}
	return nil
}
