package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"quic-loader/internal/analysis"
	"quic-loader/internal/llmclient"
)

// reportSectionRequest asks for the content of exactly one template section.
// The template skeleton itself lives in the browser; only the section being
// written, the records it draws from, and the figure ids the browser can
// actually render travel over the wire.
type reportSectionRequest struct {
	RecordIDs []string `json:"record_ids"`
	// SuspiciousPoints is keyed by record id (the GUI pre-computes these).
	SuspiciousPoints map[string][]analysis.SuspiciousPoint `json:"suspicious_points"`
	Section          analysis.ReportSection                `json:"section"`
	PriorSections    []analysis.PriorSection               `json:"prior_sections"`
	// AvailableBlocks are figure ids the browser can render for the selected
	// records; they are merged into the catalog the model may cite.
	AvailableBlocks []analysis.BlockSpec `json:"available_blocks"`
	MaxChars        int                  `json:"max_chars"`
	ExtraNotes      string               `json:"extra_notes"`
	// IncludeKnowledge defaults to true; false skips the product-background
	// chapter (smaller prompt, no architecture grounding).
	IncludeKnowledge *bool `json:"include_knowledge"`
}

type reportSectionResponse struct {
	SectionID     string                 `json:"section_id"`
	Blocks        []analysis.ReportBlock `json:"blocks"`
	DataQuality   string                 `json:"data_quality"`
	Digest        string                 `json:"digest"`
	BlockCatalog  []analysis.BlockSpec   `json:"block_catalog"`
	EvidenceKeys  []string               `json:"evidence_keys"`
	Omitted       []string               `json:"omitted_sections"`
	KnowledgeDocs []string               `json:"knowledge_docs"`
	Truncated     bool                   `json:"truncated"`
	Warnings      []string               `json:"warnings"`
	Usage         llmclient.Usage        `json:"usage"`
	RecordIDs     []string               `json:"record_ids"`
	AnalyzedAt    string                 `json:"analyzed_at"`
	Attempts      int                    `json:"attempts"`
}

// handleAnalysisReportSection generates one template section. It is stateless
// by design: the browser drives the section loop, so each call stays inside
// the single-request timeout and a failure only costs the one section.
func (s *Server) handleAnalysisReportSection(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if s.rejectRemoteAnalysis(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		writeJSON(w, map[string]string{"error": "method not allowed"})
		return
	}
	var req reportSectionRequest
	if err := decodeJSON(w, r, &req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": err.Error()})
		return
	}
	section := req.Section
	section.ID = strings.TrimSpace(section.ID)
	if section.ID == "" {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "缺少章节 id"})
		return
	}
	if section.Fixed {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "该章节为模板固定内容，无需生成"})
		return
	}
	cfg := s.loadLLMConfig()
	if !cfg.Usable() {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "LLM 未配置：请先在「AI智能评估」页填写 base_url 与 model"})
		return
	}

	runs := s.resolveReportRuns(req.RecordIDs, req.SuspiciousPoints)
	if len(runs) == 0 {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "未找到待分析的压测记录，请先勾选记录"})
		return
	}

	includeKnowledge := req.IncludeKnowledge == nil || *req.IncludeKnowledge
	var knowledgeDocs []analysis.KnowledgeDoc
	if includeKnowledge {
		knowledgeDocs = s.loadKnowledgeDocs()
	}

	// Catalog = tables computed from the records + figures the browser can
	// render. Both sides only ever cite ids that exist here.
	catalog := mergeBlockCatalog(analysis.BuildBlockCatalog(runs), req.AvailableBlocks)
	built := s.reportContextForSection(runs, catalog, analysis.ReportContextOptions{
		MaxChars:         req.MaxChars,
		Knowledge:        knowledgeDocs,
		IncludeKnowledge: includeKnowledge,
		KeepSensitive:    cfg.KeepSensitive,
		ExcludeLogs:      cfg.HideLogs,
	})
	messages := analysis.BuildReportSectionMessages(built, section, req.PriorSections, req.ExtraNotes)

	// Budget headroom for one repair round on top of the per-request timeout.
	timeout := time.Duration(cfg.TimeoutSec)*time.Second + 90*time.Second
	if timeout > 20*time.Minute {
		timeout = 20 * time.Minute
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()

	client := llmclient.New(cfg)
	streaming := wantsAnalysisStream(r) && beginAnalysisStream(w)
	if streaming {
		writeAnalysisEvent(w, "progress", analysisProgress{Stage: "数据上下文已整理，正在请求模型"})
	}
	var answer analysis.SectionAnswer
	var usage llmclient.Usage
	var warnings []string
	attempts := 0
	recordIDs := make([]string, 0, len(runs))
	for _, run := range runs {
		recordIDs = append(recordIDs, run.RecordID)
	}
	for attempt := 0; attempt < 2; attempt++ {
		attempts++
		var content string
		var attemptUsage llmclient.Usage
		var err error
		if streaming {
			writeAnalysisEvent(w, "progress", analysisProgress{Stage: fmt.Sprintf("生成章节内容（第 %d 次）", attempts)})
			generated := 0
			content, _, attemptUsage, err = client.StreamWithTools(ctx, messages, nil, func(delta string) {
				generated += len([]rune(delta))
				writeAnalysisEvent(w, "progress", analysisProgress{Stage: "模型生成章节内容", Chars: generated})
			})
		} else {
			content, attemptUsage, err = client.Complete(ctx, messages)
		}
		if err != nil {
			log.Printf("[analysis] report section llm call failed (section=%s records=%d model=%s attempt=%d): %v",
				section.ID, len(runs), cfg.Model, attempt+1, err)
			if streaming {
				writeAnalysisEvent(w, "error", map[string]any{"error": err.Error(), "attempts": attempts})
				return
			}
			w.WriteHeader(http.StatusBadGateway)
			writeJSON(w, map[string]any{"error": err.Error(), "attempts": attempts, "evidence_keys": built.EvidenceKeys})
			return
		}
		usage = attemptUsage
		if streaming {
			writeAnalysisEvent(w, "progress", analysisProgress{Stage: "正在校验章节结构与证据"})
		}
		parsed, parseErr := analysis.ParseSectionAnswer(content)
		if parseErr != nil {
			if attempt == 0 {
				messages = analysis.BuildReportSectionRepairMessages(built, section, req.PriorSections, req.ExtraNotes, []string{parseErr.Error()})
				continue
			}
			if streaming {
				writeAnalysisEvent(w, "error", map[string]string{"error": "LLM 输出无法解析: " + parseErr.Error()})
				return
			}
			w.WriteHeader(http.StatusBadGateway)
			writeJSON(w, map[string]string{"error": "LLM 输出无法解析: " + parseErr.Error()})
			return
		}
		result := analysis.SanitizeSectionAnswer(&parsed, section, built, catalog, runs)
		// 每轮重置：repair 后最终返回的只是最后一轮的答案，把首轮被丢弃的内容
		// 的告警一并带回，会让 UI 显示报告里并不存在的问题。
		warnings = result.Warnings
		if result.NeedsRepair() && attempt == 0 {
			messages = analysis.BuildReportSectionRepairMessages(built, section, req.PriorSections, req.ExtraNotes, result.Structural)
			continue
		}
		if result.NeedsRepair() {
			warnings = append(warnings, "经重试仍有未通过校验的内容: "+strings.Join(result.Structural, "; "))
		}
		answer = parsed
		break
	}
	if len(answer.Blocks) == 0 {
		if streaming {
			writeAnalysisEvent(w, "error", map[string]any{"error": "LLM 未返回可用内容", "attempts": attempts, "warnings": warnings})
			return
		}
		w.WriteHeader(http.StatusBadGateway)
		writeJSON(w, map[string]any{"error": "LLM 未返回可用内容", "attempts": attempts, "warnings": warnings})
		return
	}
	if answer.DataQuality == analysis.DataQualityPartial || answer.DataQuality == analysis.DataQualityMissing {
		warnings = append(warnings, fmt.Sprintf("本节数据完整性为 %q：上下文经过裁剪或监控覆盖不足", answer.DataQuality))
	}

	log.Printf("[analysis] report section done (section=%s records=%d model=%s attempts=%d blocks=%d warnings=%d)",
		section.ID, len(runs), cfg.Model, attempts, len(answer.Blocks), len(warnings))
	response := reportSectionResponse{
		SectionID:     section.ID,
		Blocks:        answer.Blocks,
		DataQuality:   answer.DataQuality,
		Digest:        answer.Digest,
		BlockCatalog:  catalog,
		EvidenceKeys:  built.EvidenceKeys,
		Omitted:       built.Omitted,
		KnowledgeDocs: built.Knowledge,
		Truncated:     built.Truncated,
		Warnings:      warnings,
		Usage:         usage,
		RecordIDs:     recordIDs,
		AnalyzedAt:    time.Now().UTC().Format(time.RFC3339),
		Attempts:      attempts,
	}
	if streaming {
		writeAnalysisEvent(w, "result", response)
		return
	}
	writeJSON(w, response)
}

// resolveReportRuns loads the requested records in request order and pairs
// each with its pre-computed suspicious points (absent points are fine).
func (s *Server) resolveReportRuns(recordIDs []string, points map[string][]analysis.SuspiciousPoint) []analysis.ReportRunInput {
	wanted := make([]string, 0, len(recordIDs))
	seen := map[string]bool{}
	for _, id := range recordIDs {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		wanted = append(wanted, id)
	}
	if len(wanted) == 0 {
		return nil
	}
	byID := map[string]map[string]any{}
	for _, item := range s.readHistoryRecords() {
		id := strings.TrimSpace(fmt.Sprintf("%v", item["id"]))
		if id != "" {
			byID[id] = item
		}
	}
	runs := make([]analysis.ReportRunInput, 0, len(wanted))
	for _, id := range wanted {
		record, ok := byID[id]
		if !ok {
			log.Printf("[analysis] report section: record %q not found in history store", id)
			continue
		}
		runs = append(runs, analysis.ReportRunInput{
			RecordID: id,
			Record:   record,
			Points:   points[id],
		})
	}
	return runs
}

// mergeBlockCatalog de-duplicates by id, computed tables winning: a table id
// must always resolve to the measured rows, never to a browser-supplied stub.
func mergeBlockCatalog(computed, available []analysis.BlockSpec) []analysis.BlockSpec {
	out := make([]analysis.BlockSpec, 0, len(computed)+len(available))
	seen := map[string]bool{}
	for _, spec := range computed {
		if spec.ID == "" || seen[spec.ID] {
			continue
		}
		seen[spec.ID] = true
		out = append(out, spec)
	}
	for _, spec := range available {
		if spec.ID == "" || seen[spec.ID] {
			continue
		}
		if spec.Kind != analysis.BlockKindFigure && spec.Kind != analysis.BlockKindDiagram {
			continue
		}
		seen[spec.ID] = true
		out = append(out, spec)
	}
	return out
}
