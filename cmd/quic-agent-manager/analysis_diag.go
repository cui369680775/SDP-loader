package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"quic-loader/internal/analysis"
	"quic-loader/internal/llmclient"
)

// Phase 4 — authorized deep-dive loop. The LLM may request read-only
// collects on the target Agent; every request is held as
// "pending_authorization" until a human approves or rejects it in the GUI.
// Collected output is redacted (egress policy) before it re-enters the
// conversation, and the whole session expires after 30 minutes.

const (
	diagMaxTurns       = 5
	diagSessionTTL     = 30 * time.Minute
	diagCollectTimeout = 30 * time.Second
	diagResultMaxChars = 16000
	// diagSessionBudget bounds one session end to end, including the time a
	// human spends deciding on a pending collect. Per-turn timeouts alone do
	// not: runDiagTurn builds each context from context.Background(), so after
	// the GUI's own 300s client timeout gives up the loop could keep calling
	// the LLM indefinitely — and every extra turn costs API credit.
	diagSessionBudget = 6 * time.Minute
)

var diagAllowedTools = map[string]bool{
	"system":   true,
	"process":  true,
	"sockets":  true,
	"dmesg":    true,
	"log_grep": true,
}

var diagToolSummaries = map[string]string{
	"system":   "系统负载快照（uptime / free -m / vmstat 1 3）",
	"process":  "进程 CPU/内存快照（pidstat -tur 1 3，缺省回退 top）",
	"sockets":  "连接统计与 ESTABLISHED 列表（ss -s / ss -tnp）",
	"dmesg":    "内核日志最近 100 行（dmesg -T）",
	"log_grep": "白名单日志文件正则检索（grep -E -m N）",
}

const diagRiskText = "只读采集：不修改任何配置/数据/进程；命令为固定白名单（无 shell 注入面）；输出经脱敏后发送给 LLM 分析。"

const diagProtocolPrompt = `

## 深度排查模式（action 协议）
你还可以请求在被测执行端上执行**只读**采集来补充证据。需要时**只输出**以下 JSON（本轮不输出报告字段）：
{"action":{"tool":"<kind>","args":{...},"reason":"为什么需要这份数据"}}

可用工具（每次只能请求一个）：
- "system"：无参数。uptime/free/vmstat 负载快照。
- "process"：无参数。pidstat 或 top 的进程级 CPU/内存。
- "sockets"：无参数。ss 连接统计与 established 列表。
- "dmesg"：无参数。内核日志最近 100 行。
- "log_grep"：参数 {"path":"/home/xindun/sdp/<服务名>/logs/<文件>","pattern":"<正则>","lines":200}。path 仅允许 /home/xindun/sdp/<服务>/logs/* 与 /home/xindun/agw/logs/*；pattern 限 [A-Za-z0-9_.:|(){}^$*+\-[] 与空格]、1-120 字符；lines ≤ 500。

规则：
1. 采集请求必须写 reason（人工授权时会展示给操作者）。
2. 工具执行结果会以「工具执行结果」消息追加；其中出现的新 evidence_ref（diag.N）可在 findings 中引用。
3. 若请求被拒绝，必须基于已有证据继续，不得重复请求同一工具。
4. 采集轮数上限 5；接近上限时优先收敛，用 limitations 说明仍缺的证据。
5. 拿到足够证据后立即输出完整报告 JSON（不带 action 字段）。`

type diagAction struct {
	Tool   string         `json:"tool"`
	Args   map[string]any `json:"args,omitempty"`
	Reason string         `json:"reason"`
}

type diagStartRequest struct {
	RecordID         string                     `json:"record_id"`
	SuspiciousPoints []analysis.SuspiciousPoint `json:"suspicious_points"`
	ExtraNotes       string                     `json:"extra_notes"`
	AgentBaseURL     string                     `json:"agent_base_url,omitempty"`
	IncludeKnowledge *bool                      `json:"include_knowledge"`
}

type diagAuthorizeRequest struct {
	SessionID string `json:"session_id"`
	Approve   bool   `json:"approve"`
}

type diagActionView struct {
	Tool    string         `json:"tool"`
	Summary string         `json:"summary"`
	Command string         `json:"command"`
	Args    map[string]any `json:"args,omitempty"`
	Reason  string         `json:"reason"`
	Risk    string         `json:"risk"`
	Target  string         `json:"target"`
	// ReadOnly 显式告诉前端"这次采集没有任何增删改"：白名单工具恒为 true，
	// 前端据此在用户首次确认后对本轮后续只读采集免弹框（只记日志）；一旦
	// 将来加入会改动系统状态的工具，这里置 false，前端继续逐条询问。
	ReadOnly bool `json:"read_only"`
}

type diagResponse struct {
	Status        string           `json:"status"`
	SessionID     string           `json:"session_id,omitempty"`
	Action        *diagActionView  `json:"action,omitempty"`
	Iterations    int              `json:"iterations"`
	RecordID      string           `json:"record_id,omitempty"`
	Report        *analysis.Report `json:"report,omitempty"`
	Model         string           `json:"model,omitempty"`
	EvidenceKeys  []string         `json:"evidence_keys,omitempty"`
	Omitted       []string         `json:"omitted_sections,omitempty"`
	KnowledgeDocs []string         `json:"knowledge_docs,omitempty"`
	Truncated     bool             `json:"truncated,omitempty"`
	Warnings      []string         `json:"warnings,omitempty"`
	Usage         llmclient.Usage  `json:"usage,omitempty"`
	AnalyzedAt    string           `json:"analyzed_at,omitempty"`
	Attempts      int              `json:"attempts,omitempty"`
}

type diagSession struct {
	id        string
	recordID  string
	messages  []llmclient.Message
	built     analysis.BuiltContext
	cfg       llmclient.Config
	agentBase string
	notes     string
	turns     int
	collected int
	lastUsed  time.Time
	// deadline bounds the whole session (see diagSessionBudget); set at
	// creation and enforced at the top of every turn.
	deadline time.Time
	// pendingAction is the collect awaiting human authorization; consumed by
	// executeDiagCollect after approval.
	pendingAction *diagAction
	// mu guards every field above. One authorize turn owns it for its whole
	// duration (TryLock, never blocking), so two concurrent approvals of the
	// same session can no longer append to session.messages at once — a real
	// data race on the backing array. diagMu is always released before this
	// lock is taken, so the two never wait on each other.
	mu sync.Mutex
}

// handleAnalysisDiagStart opens (or immediately completes) one deep-dive
// session. Returns pending_authorization when the model asked for a collect.
func (s *Server) handleAnalysisDiagStart(w http.ResponseWriter, r *http.Request) {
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
	var req diagStartRequest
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
	record := s.findHistoryRecord(req.RecordID)
	if record == nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "未找到待分析的压测记录"})
		return
	}
	includeKnowledge := req.IncludeKnowledge == nil || *req.IncludeKnowledge
	var knowledgeDocs []analysis.KnowledgeDoc
	if includeKnowledge {
		knowledgeDocs = s.loadKnowledgeDocs()
	}
	built := analysis.BuildContextWithOptions(record, req.SuspiciousPoints, analysis.Options{
		Knowledge:        knowledgeDocs,
		IncludeKnowledge: includeKnowledge,
		KeepSensitive:    cfg.KeepSensitive,
		ExcludeLogs:      cfg.HideLogs,
	})
	system := analysis.SystemPrompt() + diagProtocolPrompt
	messages := analysis.BuildMessagesWithSystem(system, built, strings.TrimSpace(req.ExtraNotes))

	agentBase := strings.TrimSpace(req.AgentBaseURL)
	if agentBase == "" {
		agentBase = recordAgentBaseURL(record)
	}
	sweepDiagSessions(s)
	session := &diagSession{
		id:        randomReverseID("diag"),
		recordID:  req.RecordID,
		messages:  messages,
		built:     built,
		cfg:       cfg,
		agentBase: agentBase,
		notes:     strings.TrimSpace(req.ExtraNotes),
		lastUsed:  time.Now(),
		deadline:  time.Now().Add(diagSessionBudget),
	}
	// 发布前就占住会话锁：会话一旦进 map，authorize 就可能找到它，若与首个
	// 回合并发会同时改写 session.messages。
	session.mu.Lock()
	defer session.mu.Unlock()

	s.diagMu.Lock()
	if s.diagSessions == nil {
		s.diagSessions = map[string]*diagSession{}
	}
	s.diagSessions[session.id] = session
	s.diagMu.Unlock()

	resp, err := s.runDiagTurn(session)
	if err != nil {
		s.dropDiagSession(session.id)
		w.WriteHeader(http.StatusBadGateway)
		writeJSON(w, map[string]any{"error": err.Error(), "iterations": session.turns})
		return
	}
	if resp.Status == "done" {
		s.dropDiagSession(session.id)
	}
	writeJSON(w, resp)
}

// handleAnalysisDiagAuthorize continues a held session after the human
// decision on the pending collect.
func (s *Server) handleAnalysisDiagAuthorize(w http.ResponseWriter, r *http.Request) {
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
	var req diagAuthorizeRequest
	if err := decodeJSON(w, r, &req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": err.Error()})
		return
	}
	s.diagMu.Lock()
	session := s.diagSessions[strings.TrimSpace(req.SessionID)]
	if session != nil {
		session.lastUsed = time.Now()
	}
	s.diagMu.Unlock()
	if session == nil {
		w.WriteHeader(http.StatusNotFound)
		writeJSON(w, map[string]string{"error": "排查会话不存在或已过期，请重新开始"})
		return
	}
	// 一轮 authorize 拿走整个会话的锁直到本轮回合结束。用 TryLock：同一个会话
	// 的第二次批准不该排队等 LLM 调用，直接报“正在处理”即可；diagMu 已先释放，
	// 两把锁不会互相卡住。
	if !session.mu.TryLock() {
		w.WriteHeader(http.StatusConflict)
		writeJSON(w, map[string]string{"error": "该排查会话正在处理上一次授权，请稍候"})
		return
	}
	defer session.mu.Unlock()

	if !req.Approve {
		session.pendingAction = nil
		session.messages = append(session.messages, llmclient.Message{
			Role:    "user",
			Content: "用户拒绝了本次采集请求。请基于已有证据继续：能下结论就输出完整报告 JSON（不带 action）；证据不足则在报告的 limitations 中说明还缺什么，不要重复请求同一工具。",
		})
	} else {
		result, collected := s.executeDiagCollect(session)
		session.pendingAction = nil
		if !collected {
			// 没采到数据就不产生证据键：否则 diag.N 会指向一次失败采集，
			// 模型可以拿它把「证据缺失」写成「有证据」。
			session.messages = append(session.messages, llmclient.Message{
				Role:    "user",
				Content: "工具执行结果（未取得有效数据，不产生新的 evidence_ref）：\n" + result,
			})
		} else {
			session.collected++
			diagKey := fmt.Sprintf("diag.%d", session.collected)
			session.built.EvidenceKeys = append(session.built.EvidenceKeys, diagKey)
			session.messages = append(session.messages, llmclient.Message{
				Role:    "user",
				Content: fmt.Sprintf("工具执行结果（%s，新增可用 evidence_ref: %s）：\n%s", diagKey, diagKey, result),
			})
		}
	}

	resp, err := s.runDiagTurn(session)
	if err != nil {
		s.dropDiagSession(session.id)
		w.WriteHeader(http.StatusBadGateway)
		writeJSON(w, map[string]any{"error": err.Error(), "iterations": session.turns})
		return
	}
	if resp.Status == "done" {
		s.dropDiagSession(session.id)
	}
	writeJSON(w, resp)
}

// runDiagTurn performs one LLM call and classifies the answer as either a
// pending collect request or the final report.
func (s *Server) runDiagTurn(session *diagSession) (diagResponse, error) {
	// Total-session budget first: each turn otherwise builds its own context
	// from context.Background(), so a runaway recursion would outlive both the
	// GUI's client timeout and any single turn's limit.
	remaining := time.Until(session.deadline)
	if remaining <= 0 {
		return diagResponse{}, fmt.Errorf("排查会话已超出 %s 总时长上限（含人工批准等待），请重新开始一次排查", diagSessionBudget)
	}
	turnBudget := time.Duration(session.cfg.TimeoutSec)*time.Second + 30*time.Second
	if remaining < turnBudget {
		turnBudget = remaining
	}
	ctx, cancel := context.WithTimeout(context.Background(), turnBudget)
	defer cancel()
	client := llmclient.New(session.cfg)
	session.turns++
	content, usage, err := client.Complete(ctx, session.messages)
	if err != nil {
		return diagResponse{}, fmt.Errorf("LLM 调用失败: %w", err)
	}
	session.messages = append(session.messages, llmclient.Message{Role: "assistant", Content: content})
	base := diagResponse{
		Iterations:    session.turns,
		RecordID:      session.recordID,
		Model:         session.cfg.Model,
		EvidenceKeys:  session.built.EvidenceKeys,
		Omitted:       session.built.Omitted,
		KnowledgeDocs: session.built.Knowledge,
		Truncated:     session.built.Truncated,
		Usage:         usage,
	}

	var parsed struct {
		Action *diagAction `json:"action"`
	}
	_ = json.Unmarshal([]byte(extractJSONFragment(content)), &parsed)

	if parsed.Action != nil && parsed.Action.Tool != "" {
		if !diagAllowedTools[parsed.Action.Tool] {
			session.messages = append(session.messages, llmclient.Message{
				Role:    "user",
				Content: fmt.Sprintf("工具 %q 不在白名单内，已拒绝。可用: system/process/sockets/dmesg/log_grep。请重新选择或直接输出报告 JSON。", parsed.Action.Tool),
			})
			if session.turns >= diagMaxTurns+2 {
				return diagResponse{}, fmt.Errorf("模型持续输出非法工具调用，会话终止")
			}
			return s.runDiagTurn(session)
		}
		// 轮数上限：不再授权，强制收敛。
		if session.turns > diagMaxTurns {
			session.messages = append(session.messages, llmclient.Message{
				Role:    "user",
				Content: fmt.Sprintf("已达到最大采集轮数（%d），不再执行新的采集。请立即基于现有证据输出完整报告 JSON（不带 action）。", diagMaxTurns),
			})
			return s.runDiagTurn(session)
		}
		action := parsed.Action
		session.pendingAction = action
		view := &diagActionView{
			Tool:     action.Tool,
			Summary:  diagToolSummaries[action.Tool],
			Command:  diagCommandPreview(action),
			Args:     action.Args,
			Reason:   clipDiagText(action.Reason, 600),
			Risk:     diagRiskText,
			Target:   session.agentBase,
			ReadOnly: diagAllowedTools[action.Tool],
		}
		if view.Target == "" {
			view.Target = "（未识别到目标执行端，批准后将尝试从记录中解析）"
		}
		base.Status = "pending_authorization"
		base.SessionID = session.id
		base.Action = view
		return base, nil
	}

	// Final report — validate & sanitize with the same contract as Phase 1.
	report, parseErr := analysis.ParseReport(content)
	if parseErr != nil {
		if session.turns < diagMaxTurns+2 {
			session.messages = append(session.messages, llmclient.Message{
				Role:    "user",
				Content: "上一条输出无法解析为报告 JSON（" + parseErr.Error() + "）。请只输出符合 schema 的完整 JSON 对象。",
			})
			return s.runDiagTurn(session)
		}
		return diagResponse{}, fmt.Errorf("LLM 输出无法解析: %w", parseErr)
	}
	result := analysis.SanitizeReport(&report, session.built)
	warnings := result.Warnings
	if result.NeedsRepair() && session.turns < diagMaxTurns+2 {
		session.messages = append(session.messages, llmclient.Message{
			Role:    "user",
			Content: "上一条输出未通过校验：- " + strings.Join(result.Structural, "\n- ") + "\n请重新输出完整、合规的 JSON 对象（只输出 JSON）。",
		})
		return s.runDiagTurn(session)
	}
	if result.NeedsRepair() {
		warnings = append(warnings, "经重试仍有未通过校验的结论: "+strings.Join(result.Structural, "; "))
	}
	base.Status = "done"
	base.Report = &report
	base.Warnings = warnings
	base.AnalyzedAt = time.Now().UTC().Format(time.RFC3339)
	base.Attempts = session.turns
	log.Printf("[analysis] diag finished (record=%s session=%s turns=%d collected=%d findings=%d)",
		session.recordID, session.id, session.turns, session.collected, len(report.Findings))
	return base, nil
}

// executeDiagCollect dispatches the approved collect to the target Agent and
// returns a conversation-ready, egress-redacted summary. The second result
// reports whether the Agent actually produced data; only then does the caller
// mint a diag.N evidence key.
func (s *Server) executeDiagCollect(session *diagSession) (string, bool) {
	agent, ok := s.resolveDiagAgent(session)
	if !ok {
		return "采集失败：无法解析目标执行端（Agent），请改用其他证据或直接给出结论。", false
	}
	action := session.pendingAction
	if action == nil {
		return "采集失败：内部状态缺失，请重新开始排查会话。", false
	}
	body := map[string]any{"kind": action.Tool}
	for key, value := range action.Args {
		switch key {
		case "path", "pattern":
			body[key] = fmt.Sprintf("%v", value)
		case "lines":
			if number, ok := toInt(value); ok {
				body[key] = number
			}
		}
	}
	raw, _ := json.Marshal(body)
	resp, err := s.dispatchAgentRequest(agent, http.MethodPost, "/api/diag/collect", nil, raw, diagCollectTimeout)
	if err != nil {
		return "采集执行失败: " + err.Error(), false
	}
	if resp.StatusCode != http.StatusOK {
		return fmt.Sprintf("采集被拒绝（HTTP %d）: %s", resp.StatusCode, clipDiagText(string(resp.Body), 800)), false
	}
	var out struct {
		Command    string `json:"command"`
		ExitCode   int    `json:"exit_code"`
		Output     string `json:"output"`
		Truncated  bool   `json:"truncated"`
		DurationMs int64  `json:"duration_ms"`
		Error      string `json:"error"`
	}
	if err := json.Unmarshal(resp.Body, &out); err != nil {
		return "采集响应无法解析: " + err.Error(), false
	}
	text := fmt.Sprintf("command: %s\nexit_code: %d (%dms)%s\noutput:\n%s",
		out.Command, out.ExitCode, out.DurationMs,
		map[bool]string{true: " [truncated]", false: ""}[out.Truncated],
		out.Output)
	if out.Error != "" {
		text += "\nerror: " + out.Error
	}
	// Byte slicing here would split a multi-byte rune and emit invalid UTF-8
	// into the conversation; cut on rune boundaries instead.
	if runes := []rune(text); len(runes) > diagResultMaxChars {
		text = string(runes[:diagResultMaxChars]) + "\n...[manager truncated]"
	}
	// Egress redaction: collected logs may carry tokens just like run logs.
	// Agent-reported errors mean the tool run failed, so the caller must not
	// mint an evidence key for it.
	return analysis.RedactText(text), out.Error == ""
}

func (s *Server) resolveDiagAgent(session *diagSession) (Agent, bool) {
	base := strings.TrimSpace(session.agentBase)
	if base == "" {
		return Agent{}, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	normalized := strings.TrimRight(base, "/")
	for _, agent := range s.agents {
		if strings.TrimRight(agent.BaseURL, "/") == normalized {
			return agent, true
		}
	}
	return Agent{}, false
}

type diagPendingHolder interface{}

func sweepDiagSessions(s *Server) {
	s.diagMu.Lock()
	defer s.diagMu.Unlock()
	for id, session := range s.diagSessions {
		if time.Since(session.lastUsed) > diagSessionTTL {
			delete(s.diagSessions, id)
		}
	}
}

func (s *Server) dropDiagSession(id string) {
	s.diagMu.Lock()
	delete(s.diagSessions, id)
	s.diagMu.Unlock()
}

func (s *Server) findHistoryRecord(recordID string) map[string]any {
	trimmed := strings.TrimSpace(recordID)
	if trimmed == "" {
		return nil
	}
	for _, item := range s.readHistoryRecords() {
		if strings.TrimSpace(fmt.Sprintf("%v", item["id"])) == trimmed {
			return item
		}
	}
	return nil
}

func recordAgentBaseURL(record map[string]any) string {
	for _, field := range []string{"jobs", "businessJobs", "tunnelJobs", "wireGuardClientsJobs"} {
		list, ok := record[field].([]any)
		if !ok {
			continue
		}
		for _, raw := range list {
			job, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			if base := strings.TrimSpace(fmt.Sprintf("%v", job["baseUrl"])); base != "" {
				return base
			}
			if base := strings.TrimSpace(fmt.Sprintf("%v", job["base_url"])); base != "" {
				return base
			}
		}
	}
	return ""
}

func diagCommandPreview(action *diagAction) string {
	if action.Tool == "log_grep" {
		path := fmt.Sprintf("%v", action.Args["path"])
		pattern := fmt.Sprintf("%v", action.Args["pattern"])
		lines := 200
		if number, ok := toInt(action.Args["lines"]); ok {
			lines = number
		}
		return fmt.Sprintf("grep -E -m %d -- %q %s", lines, pattern, path)
	}
	return diagToolSummaries[action.Tool]
}

func toInt(value any) (int, bool) {
	switch typed := value.(type) {
	case float64:
		return int(typed), true
	case int:
		return typed, true
	case json.Number:
		parsed, err := typed.Int64()
		return int(parsed), err == nil
	default:
		return 0, false
	}
}

func clipDiagText(text string, max int) string {
	runes := []rune(strings.TrimSpace(text))
	if len(runes) <= max {
		return string(runes)
	}
	return string(runes[:max]) + "…"
}

// extractJSONFragment returns the first balanced JSON object in model output.
func extractJSONFragment(content string) string {
	start := strings.Index(content, "{")
	if start < 0 {
		return content
	}
	depth := 0
	inString := false
	escaped := false
	for index := start; index < len(content); index++ {
		char := content[index]
		if inString {
			if escaped {
				escaped = false
			} else if char == '\\' {
				escaped = true
			} else if char == '"' {
				inString = false
			}
			continue
		}
		switch char {
		case '"':
			inString = true
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return content[start : index+1]
			}
		}
	}
	return content[start:]
}
