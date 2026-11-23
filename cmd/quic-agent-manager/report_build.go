package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"quic-loader/internal/contract"
	"quic-loader/internal/docxbuild"
)

// reportBuildRequest names the runs that make up one comparison.
//
// The request carries run ids, never numbers: a report that accepts caller
// supplied metrics is a document that can be made to say anything, and the
// whole point of the evidence bundle is that the numbers come from disk.
type reportBuildRequest struct {
	Title    string   `json:"title"`
	RunIDs   []string `json:"run_ids"`
	FileName string   `json:"file_name"`
	Actor    string   `json:"actor"`
}

// reportRun couples a loaded run with its validated evidence so every table
// cell can be traced to one bundle.
type reportRun struct {
	Run      Run
	Evidence Evidence
}

func (s *Server) handleReportBuild(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var request reportBuildRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&request); err != nil {
		http.Error(w, "invalid JSON body: "+err.Error(), http.StatusBadRequest)
		return
	}
	if len(request.RunIDs) == 0 {
		http.Error(w, "run_ids is required", http.StatusBadRequest)
		return
	}

	runs := make([]reportRun, 0, len(request.RunIDs))
	for _, runID := range request.RunIDs {
		run, err := s.runs.Get(strings.TrimSpace(runID))
		if err != nil {
			http.Error(w, fmt.Sprintf("run %s: %v", runID, err), http.StatusNotFound)
			return
		}
		// A dirty run may still have client pools on an Agent, so its numbers
		// describe an unknown state. Refusing is the only honest answer.
		if run.IsDirty() {
			writeJSONStatus(w, http.StatusConflict, map[string]any{
				"error":   "RUN_NOT_FINALIZED",
				"message": fmt.Sprintf("run %s is %s; finalize it before reporting", run.ID, run.State),
			})
			return
		}
		evidence, err := ReadEvidence(s.localWorkDir, run.ID)
		if err != nil {
			writeJSONStatus(w, http.StatusNotFound, map[string]any{
				"error":   "EVIDENCE_NOT_FOUND",
				"message": fmt.Sprintf("run %s has no usable evidence: %v", run.ID, err),
			})
			return
		}
		runs = append(runs, reportRun{Run: run, Evidence: evidence})
	}

	blob, summary, err := buildReportDocx(request.Title, runs)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	fileName := strings.TrimSpace(request.FileName)
	if fileName == "" {
		fileName = fmt.Sprintf("SDP性能报告_%s.docx", time.Now().Format("20060102_1504"))
	}
	if !strings.HasSuffix(strings.ToLower(fileName), ".docx") {
		fileName += ".docx"
	}
	// Persist beside the evidence so a report can be re-derived, and so the
	// caller gets a stable path instead of a one-off download.
	reportDir := filepath.Join(s.localWorkDir, "reports")
	if err := os.MkdirAll(reportDir, 0o755); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	path := filepath.Join(reportDir, sanitizeReportFileName(fileName))
	if err := writeFileAtomic(path, blob, 0o644); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	if strings.EqualFold(strings.TrimSpace(r.Header.Get("Accept")), docxContentType) {
		w.Header().Set("Content-Type", docxContentType)
		w.Header().Set("Content-Disposition", "attachment; filename="+filepath.Base(path))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(blob)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "path": path, "file_name": filepath.Base(path), "bytes": len(blob), "summary": summary})
}

// buildReportDocx renders one comparison report.
//
// Layout is fixed: conclusion, contract, per-specialty comparison, per-run
// detail, data quality. Anything that cannot be answered from the bundles is
// printed as "undetermined" rather than omitted, because a missing row reads
// like a zero.
func buildReportDocx(title string, runs []reportRun) ([]byte, map[string]any, error) {
	if len(runs) == 0 {
		return nil, nil, fmt.Errorf("no runs to report")
	}
	if strings.TrimSpace(title) == "" {
		title = "SDP 三环境性能摸底报告"
	}
	doc := docxbuild.New(title)
	doc.Title(title)

	generated := time.Now().Format("2006-01-02 15:04:05")
	doc.Paragraph(fmt.Sprintf("生成时间：%s    契约版本：%s    数据来源：Manager 证据包（runs/<run_id>/evidence.json）", generated, contract.Version))

	doc.Heading(1, "一、结论摘要")
	doc.Paragraph(conclusionSummary(runs))
	doc.TableWidths([]string{"环境", "场景", "结论", "原因"}, conclusionRows(runs), []int{900, 2100, 1100, 4900})

	doc.Heading(1, "二、测量契约")
	doc.Paragraph("以下取值是三个环境的对比前提。任何一项不同，两列数字就不能放在同一张表里比较。")
	doc.TableWidths([]string{"项目", "取值"}, contractRows(), []int{2600, 6400})

	doc.Heading(1, "三、验收指标对比")
	for _, specialty := range orderedSpecialties(runs) {
		doc.Heading(2, specialtyTitle(specialty))
		headers, rows := specialtyTable(specialty, runs)
		doc.TableWidths(headers, rows, []int{800, 1500, 1200, 1500, 1500, 1200, 1300})
		doc.Paragraph(specialtyNote(specialty))
	}

	doc.Heading(1, "四、分环境明细")
	for _, item := range runs {
		doc.Heading(2, fmt.Sprintf("%s 环境（%s）", item.Evidence.Environment.ID, item.Evidence.Environment.Host))
		doc.TableWidths([]string{"项目", "取值"}, runDetailRows(item), []int{2600, 6400})
		if len(item.Evidence.Attempts) > 0 {
			doc.Caption("分级加压记录")
			doc.TableWidths([]string{"档位", "存活", "错误率(%)", "CPU峰值(%)", "内存峰值(%)", "有效"}, attemptRows(item.Evidence.Attempts), []int{1200, 1200, 1600, 1600, 1700, 1700})
		}
	}

	doc.Heading(1, "五、数据质量")
	doc.TableWidths([]string{"环境", "样本数", "应有样本", "最大间隔(s)", "时钟偏差(ms)", "缺失Agent", "可用"}, qualityRows(runs), []int{800, 1100, 1200, 1400, 1500, 2000, 1000})
	doc.Paragraph("说明：data_quality.valid=false 的证据包一律降级为 undetermined，不参与结论；缺口原因见上表“缺失Agent”与原始 run 目录。")

	blob, err := doc.Bytes()
	if err != nil {
		return nil, nil, err
	}
	return blob, reportSummary(runs), nil
}

func conclusionSummary(runs []reportRun) string {
	passed, failed, undetermined := 0, 0, 0
	for _, item := range runs {
		switch item.Evidence.EffectiveVerdict() {
		case VerdictPass:
			passed++
		case VerdictFail:
			failed++
		default:
			undetermined++
		}
	}
	return fmt.Sprintf("本次共纳入 %d 份证据包：%d 项达到验收值，%d 项未达标，%d 项数据不足（undetermined）。"+
		"数据不足不等于通过，需补测后再下结论。", len(runs), passed, failed, undetermined)
}

func conclusionRows(runs []reportRun) [][]string {
	rows := make([][]string, 0, len(runs))
	for _, item := range runs {
		reason := item.Evidence.VerdictWhy
		if strings.TrimSpace(reason) == "" {
			reason = "-"
		}
		rows = append(rows, []string{
			item.Evidence.Environment.ID,
			specialtyTitle(item.Evidence.Specialty),
			item.Evidence.EffectiveVerdict(),
			reason,
		})
	}
	return rows
}

func contractRows() [][]string {
	loadAgents := contract.LoadAgents()
	loadAgentText := strings.Join(loadAgents, ", ")
	if loadAgentText == "" {
		loadAgentText = "未配置"
	}
	return [][]string{
		{"iperf3 端口", strconv.Itoa(contract.IperfPort)},
		{"Mock 端口", strconv.Itoa(contract.MockPort)},
		{"施压 Agent", loadAgentText},
		{"CPU 红线", fmt.Sprintf("%.0f%%", contract.DefaultRedline.CPUPct)},
		{"内存红线", fmt.Sprintf("%.0f%%", contract.DefaultRedline.MemPct)},
		{"磁盘 IO 红线", fmt.Sprintf("%.0f%%", contract.DefaultRedline.DiskIOPct)},
		{"错误率红线", fmt.Sprintf("%.0f%%", contract.DefaultRedline.ErrorRatePct)},
		{"连续超限样本", strconv.Itoa(contract.DefaultRedline.SustainedSample)},
		{"采样周期", fmt.Sprintf("%ds", contract.DefaultRedline.SampleSec)},
	}
}

// orderedSpecialties returns specialties in contract order so two reports of
// the same runs always have the same section order.
func orderedSpecialties(runs []reportRun) []string {
	seen := map[string]bool{}
	ordered := make([]string, 0, len(runs))
	for _, specialty := range contract.Specialties {
		for _, item := range runs {
			if item.Evidence.Specialty == specialty && !seen[specialty] {
				seen[specialty] = true
				ordered = append(ordered, specialty)
			}
		}
	}
	// Unknown specialties still get a section: dropping them would silently
	// hide a run from the report.
	extra := []string{}
	for _, item := range runs {
		if !seen[item.Evidence.Specialty] {
			seen[item.Evidence.Specialty] = true
			extra = append(extra, item.Evidence.Specialty)
		}
	}
	sort.Strings(extra)
	return append(ordered, extra...)
}

func specialtyTitle(specialty string) string {
	switch specialty {
	case contract.SpecialtyTunnel:
		return "最大隧道吞吐"
	case contract.SpecialtyConcurrent:
		return "最大并发连接"
	case contract.SpecialtyCPS:
		return "新建连接数（CPS）"
	case contract.SpecialtyControlLogin:
		return "控制器专项登录并发"
	case contract.SpecialtyControlOnline:
		return "控制层在线用户"
	case contract.SpecialtyMaxOnline:
		return "最大在线用户"
	}
	if strings.TrimSpace(specialty) == "" {
		return "未标注场景"
	}
	return specialty
}

// primaryMetric names the headline number for a specialty. Using one metric
// per row is deliberate: mixing TPS and RPS in a single column is how two
// incomparable numbers ended up side by side in an earlier report.
func primaryMetric(specialty string) (string, string) {
	switch specialty {
	case contract.SpecialtyTunnel:
		return "throughput_mbps", "吞吐量 (Mbps)"
	case contract.SpecialtyConcurrent:
		return "max_concurrent", "最大并发连接"
	case contract.SpecialtyCPS:
		return "cps", "新建连接 (CPS)"
	case contract.SpecialtyControlLogin:
		return "chains_per_sec", "登录链/秒"
	case contract.SpecialtyControlOnline:
		return "refresh_per_sec", "刷新/秒"
	case contract.SpecialtyMaxOnline:
		return "max_online_users", "最大在线用户"
	}
	return "", ""
}

func specialtyTable(specialty string, runs []reportRun) ([]string, [][]string) {
	metricKey, metricLabel := primaryMetric(specialty)
	headers := []string{"环境", metricLabel, "目标/档位", "CPU 均/峰 (%)", "内存 均/峰 (%)", "错误率 (%)", "结论"}
	rows := [][]string{}
	for _, item := range runs {
		if item.Evidence.Specialty != specialty {
			continue
		}
		rows = append(rows, []string{
			item.Evidence.Environment.ID,
			formatMetric(item.Evidence.Metrics, metricKey),
			formatTarget(item.Evidence.Metrics),
			formatPair(item.Evidence.Metrics, "cpu_avg_pct", "cpu_max_pct"),
			formatPair(item.Evidence.Metrics, "mem_avg_pct", "mem_max_pct"),
			formatMetric(item.Evidence.Metrics, "error_rate_pct"),
			item.Evidence.EffectiveVerdict(),
		})
	}
	if len(rows) == 0 {
		rows = append(rows, []string{"-", "undetermined", "-", "-", "-", "-", "undetermined"})
	}
	return headers, rows
}

func specialtyNote(specialty string) string {
	switch specialty {
	case contract.SpecialtyTunnel:
		return "说明：吞吐由单台 Agent 施压，多 Agent 聚合测的是施压机本身；三环境必须使用同一协议（TCP）与同一并行度阶梯，否则不可比。"
	case contract.SpecialtyConcurrent:
		return "说明：并发连接由三台 Agent 加权分担；比较时看同一档位下的存活连接与错误率，不要只看峰值。"
	case contract.SpecialtyCPS:
		return "说明：CPS 只在同一档位、同一连接存活时长下可比；出现单点尖峰时需要复测确认。"
	case contract.SpecialtyControlLogin, contract.SpecialtyControlOnline:
		return "说明：控制层场景关注 CPU、平均响应时长与吞吐量；CPU>90%、平均响应>3s 或吞吐不再随并发增长即判停，单位固定为每秒链路/刷新次数（不是 TPS）。"
	case contract.SpecialtyMaxOnline:
		return "说明：最大在线以“错误率≤1% 且 CPU≤90%”为判据；表中数值为满足判据的最高有效档位，不是压测开启的档位。"
	}
	return ""
}

func runDetailRows(item reportRun) [][]string {
	metrics := item.Evidence.Metrics
	rows := [][]string{
		{"Run ID", item.Run.ID},
		{"场景", specialtyTitle(item.Evidence.Specialty)},
		{"被测端", fmt.Sprintf("%s (%s)", item.Evidence.Environment.ID, item.Evidence.Environment.Host)},
		{"配置", fmt.Sprintf("%s / %s", item.Evidence.Environment.CPU, item.Evidence.Environment.Mem)},
		{"Agent", agentListText(item.Evidence.Agents)},
		{"端口", fmt.Sprintf("iperf=%d mock=%d", item.Evidence.Ports.Iperf, item.Evidence.Ports.Mock)},
		{"窗口", fmt.Sprintf("%s ~ %s（%ds）", item.Evidence.Window.Start.Format("2006-01-02 15:04:05"), item.Evidence.Window.End.Format("15:04:05"), item.Evidence.Window.DurationSec)},
		{"判停原因", stopReasonLabel(item.Evidence.Stop.Reason)},
		{"判停详情", emptyAsDash(item.Evidence.Stop.Detail)},
		{"Spec 哈希", item.Evidence.SpecHash},
		{"证据路径", item.Run.Evidence},
	}
	// Remaining metrics are appended so a specialty-specific number is never
	// silently dropped from the detail section.
	keys := make([]string, 0, len(metrics))
	for key := range metrics {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		rows = append(rows, []string{metricLabel(key), trimFloat(metrics[key])})
	}
	return rows
}

// metricLabel keeps the report readable: a reader should not have to know that
// "max_online_users" means 最大在线用户, and an untranslated key in a delivered
// document reads like leaked internals.
func metricLabel(key string) string {
	labels := map[string]string{
		"target":           "目标档位",
		"max_online_users": "最大在线用户",
		"alive_clients":    "存活客户端",
		"throughput_mbps":  "吞吐量 (Mbps)",
		"max_concurrent":   "最大并发连接",
		"cps":              "新建连接 (CPS)",
		"chains_per_sec":   "登录链路/秒",
		"refresh_per_sec":  "刷新/秒",
		"cpu_avg_pct":      "CPU 均值 (%)",
		"cpu_max_pct":      "CPU 峰值 (%)",
		"mem_avg_pct":      "内存均值 (%)",
		"mem_max_pct":      "内存峰值 (%)",
		"error_rate_pct":   "错误率 (%)",
		"rps":              "请求/秒",
		"tps":              "事务/秒",
	}
	if label, ok := labels[key]; ok {
		return label
	}
	return key
}

func attemptRows(attempts []Attempt) [][]string {
	rows := make([][]string, 0, len(attempts))
	for _, attempt := range attempts {
		valid := "否"
		if attempt.Valid {
			valid = "是"
		}
		if attempt.Superseded {
			valid = "已替代"
		}
		rows = append(rows, []string{
			strconv.Itoa(attempt.Target),
			strconv.Itoa(attempt.Alive),
			trimFloat(attempt.ErrorPct),
			trimFloat(attempt.CPUMax),
			trimFloat(attempt.MemMax),
			valid,
		})
	}
	return rows
}

func qualityRows(runs []reportRun) [][]string {
	rows := make([][]string, 0, len(runs))
	for _, item := range runs {
		quality := item.Evidence.DataQuality
		missing := "-"
		if len(quality.AgentsMissing) > 0 {
			missing = strings.Join(quality.AgentsMissing, ", ")
		}
		valid := "否"
		if quality.Valid {
			valid = "是"
		}
		rows = append(rows, []string{
			item.Evidence.Environment.ID,
			strconv.Itoa(quality.SampleCount),
			strconv.Itoa(quality.ExpectedSamples),
			strconv.Itoa(quality.GapSec),
			strconv.Itoa(quality.ClockSkewMS),
			missing,
			valid,
		})
	}
	return rows
}

func reportSummary(runs []reportRun) map[string]any {
	verdicts := map[string]int{}
	environments := []string{}
	for _, item := range runs {
		verdicts[item.Evidence.EffectiveVerdict()]++
		environments = append(environments, item.Evidence.Environment.ID)
	}
	return map[string]any{
		"runs":         len(runs),
		"environments": environments,
		"verdicts":     verdicts,
		"contract":     contract.Version,
	}
}

func formatMetric(metrics map[string]float64, key string) string {
	if key == "" {
		return "-"
	}
	value, ok := metrics[key]
	if !ok {
		// A missing metric is undetermined, not zero: zero is a measurement.
		return "undetermined"
	}
	return trimFloat(value)
}

func formatPair(metrics map[string]float64, avgKey, maxKey string) string {
	avg, okAvg := metrics[avgKey]
	max, okMax := metrics[maxKey]
	switch {
	case okAvg && okMax:
		return trimFloat(avg) + " / " + trimFloat(max)
	case okMax:
		return "- / " + trimFloat(max)
	case okAvg:
		return trimFloat(avg) + " / -"
	}
	return "undetermined"
}

func formatTarget(metrics map[string]float64) string {
	if target, ok := metrics["target"]; ok {
		return trimFloat(target)
	}
	return "-"
}

func trimFloat(value float64) string {
	if value == float64(int64(value)) {
		return strconv.FormatInt(int64(value), 10)
	}
	// Drop trailing zeros so one column reads consistently: 51.5 not 51.50,
	// 37.7 not 37.70. Round to two decimals first, then trim.
	formatted := strconv.FormatFloat(value, 'f', 2, 64)
	formatted = strings.TrimRight(formatted, "0")
	return strings.TrimRight(formatted, ".")
}

func agentListText(agents []AgentRef) string {
	if len(agents) == 0 {
		return "-"
	}
	parts := make([]string, 0, len(agents))
	for _, agent := range agents {
		parts = append(parts, agent.Host)
	}
	sort.Strings(parts)
	return strings.Join(parts, ", ")
}

func emptyAsDash(value string) string {
	if strings.TrimSpace(value) == "" {
		return "-"
	}
	return value
}

// stopReasonLabel turns the recorded trigger code into the Chinese phrase used
// in the delivered report. The raw code stays in evidence.json untouched: it is
// the machine-readable record, this is only presentation.
func stopReasonLabel(value string) string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return "-"
	}
	labels := map[string]string{
		"CONTROL_ERROR":      "控制层错误率超限",
		"AGENT_CPU":          "施压机 CPU 达上限",
		"AGENT_MEM":          "施压机内存达上限",
		"ENV_CPU":            "被测端 CPU 达上限",
		"ENV_MEM":            "被测端内存达上限",
		"POOL_INCOMPLETE":    "客户端池未全部就绪",
		"THROUGHPUT_PLATEAU": "吞吐不再随并发增长",
		"LATENCY_REDLINE":    "平均响应时长超 3 秒",
	}
	// Match the code only when it is followed by a separator: "ENV_MEM" must
	// not swallow a hypothetical "ENV_MEMORY".
	codes := make([]string, 0, len(labels))
	for code := range labels {
		codes = append(codes, code)
	}
	sort.Sort(sort.Reverse(sort.StringSlice(codes)))
	for _, code := range codes {
		if trimmed == code {
			return labels[code]
		}
		if !strings.HasPrefix(trimmed, code) {
			continue
		}
		next := trimmed[len(code)]
		if !(next >= 'A' && next <= 'Z') && !(next >= 'a' && next <= 'z') && !(next >= '0' && next <= '9') && next != '_' {
			return labels[code]
		}
	}
	return trimmed
}

// sanitizeReportFileName keeps a caller-supplied name inside the reports dir.
func sanitizeReportFileName(name string) string {
	cleaned := strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			return r
		case r == '-', r == '_', r == '.', r >= 0x4e00 && r <= 0x9fff:
			return r
		default:
			return '-'
		}
	}, strings.TrimSpace(name))
	cleaned = strings.Trim(cleaned, ".-")
	if cleaned == "" {
		return "report.docx"
	}
	return cleaned
}
