package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"quic-loader/internal/analysis"
	"quic-loader/internal/llmclient"
	"quic-loader/internal/knowledge"
)

// analysisLLMRequest identifies one history record to diagnose. The record
// itself is read from the Manager history store when record_id is given;
// an inline record is accepted as a fallback for local-only records.
type analysisLLMRequest struct {
	RecordID         string                     `json:"record_id"`
	Record           map[string]any             `json:"record"`
	SuspiciousPoints []analysis.SuspiciousPoint `json:"suspicious_points"`
	MaxChars         int                        `json:"max_chars"`
	ExtraNotes       string                     `json:"extra_notes"`
	// IncludeKnowledge defaults to true; false skips the product-background
	// chapter (smaller prompt, no architecture grounding).
	IncludeKnowledge *bool `json:"include_knowledge"`
}

type analysisLLMResponse struct {
	Report        analysis.Report `json:"report"`
	RecordID      string          `json:"record_id"`
	Model         string          `json:"model"`
	EvidenceKeys  []string        `json:"evidence_keys"`
	Omitted       []string        `json:"omitted_sections"`
	KnowledgeDocs []string        `json:"knowledge_docs"`
	Truncated     bool            `json:"truncated"`
	Warnings      []string        `json:"warnings"`
	Usage         llmclient.Usage `json:"usage"`
	AnalyzedAt    string          `json:"analyzed_at"`
	Attempts      int             `json:"attempts"`
}

// rejectRemoteAnalysis applies the host policy to the AI egress surface
// (/api/analysis/*). By default only loopback callers may read the stored
// configuration or trigger a call: these endpoints hold the API key, can
// repoint base_url at any server, and can spend the operator's credit.
// -analysis-remote lifts the policy for deployments that deliberately drive
// the Manager over the network. Returns true when the request was rejected.
func (s *Server) rejectRemoteAnalysis(w http.ResponseWriter, r *http.Request) bool {
	if s.analysisRemote || isLoopbackPeer(r.RemoteAddr) {
		return false
	}
	w.WriteHeader(http.StatusForbidden)
	writeJSON(w, map[string]string{"error": "AI智能评估接口仅限本机访问；如确需远程调用，请以 -analysis-remote 启动 Manager"})
	return true
}

func isLoopbackPeer(remote string) bool {
	host, _, err := net.SplitHostPort(strings.TrimSpace(remote))
	if err != nil {
		host = strings.TrimSpace(remote)
	}
	ip := net.ParseIP(strings.Trim(host, "[]"))
	return ip != nil && ip.IsLoopback()
}

// handleAnalysisLLM runs the evidence-grounded LLM diagnosis for one run.
// The API key never leaves this process: it is loaded from llm-config.json,
// used for the outbound call, and only ever returned to the UI masked.
func (s *Server) handleAnalysisLLM(w http.ResponseWriter, r *http.Request) {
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
	var req analysisLLMRequest
	if err := decodeJSON(w, r, &req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": err.Error()})
		return
	}
	cfg := s.loadLLMConfig()
	if !cfg.Usable() {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "LLM 未配置：请先在「AI智能评估」页填写 base_url 与 model"})
		return
	}

	record := req.Record
	recordID := strings.TrimSpace(req.RecordID)
	if len(record) == 0 && recordID != "" {
		for _, item := range s.readHistoryRecords() {
			if strings.TrimSpace(fmt.Sprintf("%v", item["id"])) == recordID {
				record = item
				break
			}
		}
	}
	if len(record) == 0 {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "未找到待分析的压测记录"})
		return
	}
	if recordID == "" {
		recordID = fmt.Sprintf("%v", record["id"])
	}

	includeKnowledge := req.IncludeKnowledge == nil || *req.IncludeKnowledge
	var knowledgeDocs []analysis.KnowledgeDoc
	if includeKnowledge {
		knowledgeDocs = s.loadKnowledgeDocs()
	}
	// Egress policy comes from the saved LLM config: redact unless the
	// operator explicitly opted into raw egress, and drop logs entirely
	// when configured to withhold them.
	built := analysis.BuildContextWithOptions(record, req.SuspiciousPoints, analysis.Options{
		MaxChars:         req.MaxChars,
		Knowledge:        knowledgeDocs,
		IncludeKnowledge: includeKnowledge,
		KeepSensitive:    cfg.KeepSensitive,
		ExcludeLogs:      cfg.HideLogs,
	})
	messages := analysis.BuildMessages(built, req.ExtraNotes)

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
		writeAnalysisEvent(w, "progress", analysisProgress{Stage: "上下文已整理，正在请求模型"})
	}
	var report analysis.Report
	var usage llmclient.Usage
	var warnings []string
	attempts := 0
	for attempt := 0; attempt < 2; attempt++ {
		attempts++
		var content string
		var attemptUsage llmclient.Usage
		var err error
		if streaming {
			writeAnalysisEvent(w, "progress", analysisProgress{Stage: fmt.Sprintf("模型生成中（第 %d 次）", attempts)})
			generated := 0
			content, _, attemptUsage, err = client.StreamWithTools(ctx, messages, nil, func(delta string) {
				generated += len([]rune(delta))
				writeAnalysisEvent(w, "progress", analysisProgress{Stage: "模型生成中", Chars: generated})
			})
		} else {
			content, attemptUsage, err = client.Complete(ctx, messages)
		}
		if err != nil {
			log.Printf("[analysis] llm call failed (record=%s model=%s attempt=%d): %v", recordID, cfg.Model, attempt+1, err)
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
			writeAnalysisEvent(w, "progress", analysisProgress{Stage: "正在校验结构与证据引用"})
		}
		parsed, parseErr := analysis.ParseReport(content)
		if parseErr != nil {
			if attempt == 0 {
				messages = analysis.BuildRepairMessages(built, req.ExtraNotes, []string{parseErr.Error()})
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
		result := analysis.SanitizeReport(&parsed, built)
		// 每轮重置：repair 后最终返回的只是最后一轮的报告，把首轮被丢弃的
		// finding 的告警一并带回，会让 UI 显示报告里并不存在的问题。
		warnings = result.Warnings
		if result.NeedsRepair() && attempt == 0 {
			messages = analysis.BuildRepairMessages(built, req.ExtraNotes, result.Structural)
			continue
		}
		if result.NeedsRepair() {
			warnings = append(warnings, "经重试仍有未通过校验的结论: "+strings.Join(result.Structural, "; "))
		}
		report = parsed
		break
	}
	if report.Summary == "" && len(report.Findings) == 0 {
		if streaming {
			writeAnalysisEvent(w, "error", map[string]any{"error": "LLM 未返回可用结论", "attempts": attempts, "warnings": warnings})
			return
		}
		w.WriteHeader(http.StatusBadGateway)
		writeJSON(w, map[string]any{"error": "LLM 未返回可用结论", "attempts": attempts, "warnings": warnings})
		return
	}

	log.Printf("[analysis] completed (record=%s model=%s attempts=%d findings=%d warnings=%d knowledge=%d)",
		recordID, cfg.Model, attempts, len(report.Findings), len(warnings), len(built.Knowledge))
	response := analysisLLMResponse{
		Report:        report,
		RecordID:      recordID,
		Model:         cfg.Model,
		EvidenceKeys:  built.EvidenceKeys,
		Omitted:       built.Omitted,
		KnowledgeDocs: built.Knowledge,
		Truncated:     built.Truncated,
		Warnings:      warnings,
		Usage:         usage,
		AnalyzedAt:    time.Now().UTC().Format(time.RFC3339),
		Attempts:      attempts,
	}
	if streaming {
		writeAnalysisEvent(w, "result", response)
		return
	}
	writeJSON(w, response)
}

// handleAnalysisConfig reads/writes the LLM endpoint configuration. The key
// is stored in llm-config.json (0600) and returned to clients only masked;
// posting an empty api_key keeps the stored one.
func (s *Server) handleAnalysisConfig(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if s.rejectRemoteAnalysis(w, r) {
		return
	}
	switch r.Method {
	case http.MethodGet:
		cfg := s.loadLLMConfig()
		writeJSON(w, map[string]any{
			"config":      cfg.Masked(),
			"api_key_set": cfg.APIKey != "",
			"configured":  cfg.Usable(),
		})
	case http.MethodPost:
		var incoming llmclient.Config
		if err := decodeJSON(w, r, &incoming); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			writeJSON(w, map[string]string{"error": err.Error()})
			return
		}
		existing := s.loadLLMConfig()
		// 远程可达（-analysis-remote）时，改base_url 但沿用已保存的密钥等于把
		// 密钥发送到新地址。不阻断合法换网关/代理的场景，但必须让用户看见。
		warning := ""
		if s.analysisRemote && strings.TrimSpace(incoming.APIKey) == "" && existing.APIKey != "" &&
			strings.TrimRight(strings.TrimSpace(incoming.BaseURL), "/") != strings.TrimRight(strings.TrimSpace(existing.BaseURL), "/") {
			warning = "当前 Manager 以 -analysis-remote 运行：更换 Base URL 时沿用了已保存的 API Key，该 Key 将被发送到新地址。请确认新地址可信。"
			log.Printf("[analysis] WARNING: %s", warning)
		}
		if strings.TrimSpace(incoming.APIKey) == "" {
			incoming.APIKey = existing.APIKey
		}
		cfg := incoming.WithDefaults()
		if err := s.saveLLMConfig(cfg); err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			writeJSON(w, map[string]string{"error": "配置保存失败: " + err.Error()})
			return
		}
		log.Printf("[analysis] config saved (base_url=%s model=%s api_key=%s)", cfg.BaseURL, cfg.Model, map[bool]string{true: "updated", false: "empty"}[cfg.APIKey != ""])
		response := map[string]any{
			"ok":          true,
			"config":      cfg.Masked(),
			"api_key_set": cfg.APIKey != "",
			"configured":  cfg.Usable(),
		}
		if warning != "" {
			response["warning"] = warning
		}
		writeJSON(w, response)
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
		writeJSON(w, map[string]string{"error": "method not allowed"})
	}
}

// handleAnalysisTest verifies the configured LLM endpoint without running an
// analysis, so the UI can confirm connectivity before a long report run.
func (s *Server) handleAnalysisTest(w http.ResponseWriter, r *http.Request) {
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
	// 请求体可选：携带 config 时按表单里还没保存的值测试（不落盘），
	// 测错的 Key/地址不会污染已保存的可用配置；不携带则沿用已保存配置。
	// 无论哪条路径都不会写盘——只有「保存配置」才会持久化。
	var incoming llmclient.Config
	if raw, readErr := io.ReadAll(io.LimitReader(r.Body, 64<<10)); readErr == nil && len(bytes.TrimSpace(raw)) > 0 {
		if err := json.Unmarshal(raw, &incoming); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			writeJSON(w, map[string]string{"error": "请求体不是合法 JSON: " + err.Error()})
			return
		}
	}
	cfg := s.loadLLMConfig()
	if strings.TrimSpace(incoming.BaseURL) != "" {
		cfg.BaseURL = incoming.BaseURL
	}
	if strings.TrimSpace(incoming.APIKey) != "" {
		cfg.APIKey = incoming.APIKey
	}
	if strings.TrimSpace(incoming.Model) != "" {
		cfg.Model = incoming.Model
	}
	cfg = cfg.WithDefaults()
	// 模型名可以为空：配好 base_url + key 就能先测连通性并拿到可用模型列表，
	// 由 GUI 下拉选择；只有真的跑分析/生成时才强制要有模型。
	if strings.TrimSpace(cfg.BaseURL) == "" {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "LLM 未配置：请先填写 base_url"})
		return
	}
	// 先拉取可用模型列表（GET /models）：这一步不需要模型名，成功即说明
	// 端点与密钥可用；端点不支持该接口时退回对话探测。
	models := []string{}
	listCtx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	ids, listErr := llmclient.New(cfg).ListModels(listCtx)
	note := ""
	switch {
	case listErr == nil:
		models = ids
		note = fmt.Sprintf("连通正常（/models 返回 %d 个可用模型）", len(models))
	case cfg.Model != "":
		connected, err := llmclient.New(cfg).TestConnection(r.Context())
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			writeJSON(w, map[string]string{"error": err.Error()})
			return
		}
		note = connected
	default:
		// 没有模型列表、也没有默认模型名。先分辨是"端点不支持 /models"还是
		// "地址/密钥不对"：前者能连上（哪怕只是 401），说明 base_url 本身没错，
		// 应该提示"可连通但需要填模型"，而不是把 404 当成配置错误甩给用户。
		reachable, probeErr := llmclient.New(cfg).ProbeReachable(r.Context())
		if probeErr != nil {
			w.WriteHeader(http.StatusBadGateway)
			writeJSON(w, map[string]string{"error": probeErr.Error()})
			return
		}
		note = reachable
	}
	writeJSON(w, map[string]any{"ok": true, "message": note, "model": cfg.Model, "models": models})
}

// loadKnowledgeDocs resolves the product-background documents for one
// analysis: an explicit -knowledge-dir (when readable and non-empty) replaces
// the embedded set, otherwise the binary's built-in knowledge package is used.
func (s *Server) loadKnowledgeDocs() []analysis.KnowledgeDoc {
	if s.knowledgeDir != "" {
		entries, err := os.ReadDir(s.knowledgeDir)
		if err == nil {
			docs := make([]analysis.KnowledgeDoc, 0, len(entries))
			for _, entry := range entries {
				if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".md") {
					continue
				}
				raw, err := os.ReadFile(filepath.Join(s.knowledgeDir, entry.Name()))
				if err != nil {
					log.Printf("[analysis] knowledge file unreadable (%s): %v", entry.Name(), err)
					continue
				}
				docs = append(docs, analysis.KnowledgeDoc{Name: entry.Name(), Content: string(raw)})
			}
			if len(docs) > 0 {
				return docs
			}
		}
		log.Printf("[analysis] knowledge dir %q unavailable or empty, falling back to embedded documents", s.knowledgeDir)
	}
	embedded := knowledge.Docs()
	docs := make([]analysis.KnowledgeDoc, 0, len(embedded))
	for _, doc := range embedded {
		docs = append(docs, analysis.KnowledgeDoc{Name: doc.Name, Content: doc.Content})
	}
	return docs
}

// resolveLLMConfigPath keeps the API key next to the rest of the Manager's
// state. The flag used to default to "./manager-data/llm-config.json", which
// only agrees with -work-dir when nobody passes -work-dir. The packaged desktop
// does pass it (to %LOCALAPPDATA%\SDPPerfLoad\manager-data), so the GUI saved
// the key to one directory while the reader looked in another — the page kept
// saying "LLM 未配置" right after a successful save.
func resolveLLMConfigPath(configured, workDir string) string {
	if value := strings.TrimSpace(configured); value != "" {
		return value
	}
	base := strings.TrimSpace(workDir)
	if base == "" {
		base = "./manager-data"
	}
	return filepath.Join(base, "llm-config.json")
}

func (s *Server) loadLLMConfig() llmclient.Config {
	if s.llmConfigPath == "" {
		return llmclient.Config{}.WithDefaults()
	}
	data, err := os.ReadFile(s.llmConfigPath)
	if err != nil {
		if !os.IsNotExist(err) {
			log.Printf("[analysis] llm config unreadable (%s): %v", s.llmConfigPath, err)
		}
		return llmclient.Config{}.WithDefaults()
	}
	var cfg llmclient.Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		log.Printf("[analysis] llm config corrupt (%s): %v", s.llmConfigPath, err)
		return llmclient.Config{}.WithDefaults()
	}
	return cfg.WithDefaults()
}

func (s *Server) saveLLMConfig(cfg llmclient.Config) error {
	if s.llmConfigPath == "" {
		return fmt.Errorf("llm config path is not configured")
	}
	if dir := filepath.Dir(s.llmConfigPath); dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(s.llmConfigPath, data, 0o600)
}
