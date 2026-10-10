package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"quic-loader/internal/llmclient"
)

type diagLLMMock struct {
	calls      int32
	secondMsgs []llmclient.Message
	respond    func(call int) string
}

func (m *diagLLMMock) handler(w http.ResponseWriter, r *http.Request) {
	call := int(atomic.AddInt32(&m.calls, 1))
	var body struct {
		Messages []llmclient.Message `json:"messages"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	if call == 2 {
		m.secondMsgs = body.Messages
	}
	_, _ = w.Write(llmJSONResponse(m.respond(call)))
}

func diagTestServer(t *testing.T, llmHandler http.HandlerFunc) (*Server, *httptest.Server) {
	t.Helper()
	llm := httptest.NewServer(llmHandler)
	t.Cleanup(llm.Close)
	dir := t.TempDir()
	s := &Server{
		historyPath:   filepath.Join(dir, "run-history.json"),
		llmConfigPath: filepath.Join(dir, "llm-config.json"),
		agents:        map[string]Agent{},
	}
	if err := os.WriteFile(s.historyPath, []byte(`[{"id":"run-1","status":"done","rows":[{"label":"overall","samples":10,"success":10,"fail":0,"tps":5}]}]`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: llm.URL, Model: "m"}); err != nil {
		t.Fatal(err)
	}
	return s, llm
}

func TestDiagLoopApproveFlow(t *testing.T) {
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/diag/collect" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		// 采集输出携带真实形态的敏感串，必须在进入 LLM 前被脱敏。
		_, _ = w.Write([]byte(`{"command":"pidstat -tur 1 3","exit_code":0,"output":"user root Authorization: TgJb1K2Mdaua4G27FCt75Pzf7OfLC4FN devFp=ftqUf3R846r9793833D5Hmu9Zf652689_45733","duration_ms":12}`))
	}))
	defer agent.Close()

	mock := &diagLLMMock{respond: func(call int) string {
		if call == 1 {
			return `{"action":{"tool":"process","reason":"CPU 尖峰期间需要进程级归因"}}`
		}
		return `{"summary":"CPU 尖峰来自单进程。","confidence":"medium","data_quality":"partial","findings":[{"title":"进程级 CPU","severity":"warning","detail":"pidstat 显示单进程吃满 CPU，且采集输出含已脱敏凭据。","evidence_refs":["diag.1","data.result_rows"]}],"limitations":["仅一轮采集"],"recommendations":["按进程限流"]}`
	}}
	s, _ := diagTestServer(t, mock.handler)
	s.agents["agt-1"] = Agent{ID: "agt-1", BaseURL: agent.URL}

	// start → pending
	rec := httptest.NewRecorder()
	s.handleAnalysisDiagStart(rec, analysisRequest(http.MethodPost, "/api/analysis/diag/start",
		strings.NewReader(`{"record_id":"run-1","agent_base_url":"`+agent.URL+`"}`)))
	if rec.Code != http.StatusOK {
		t.Fatalf("start failed: %d %s", rec.Code, rec.Body.String())
	}
	var pending diagResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &pending); err != nil {
		t.Fatal(err)
	}
	if pending.Status != "pending_authorization" || pending.Action == nil || pending.Action.Tool != "process" {
		t.Fatalf("expected pending process action, got %+v", pending)
	}
	if pending.Action.Reason == "" || pending.Action.Risk == "" {
		t.Fatal("authorization popup needs reason and risk text")
	}
	// 白名单采集必须显式标记只读：前端据此在首次批准后对本轮后续只读采集免弹框。
	if !pending.Action.ReadOnly {
		t.Fatalf("whitelisted collect must be marked read_only: %+v", pending.Action)
	}
	if pending.SessionID == "" {
		t.Fatal("missing session id")
	}

	// authorize → done
	rec2 := httptest.NewRecorder()
	s.handleAnalysisDiagAuthorize(rec2, analysisRequest(http.MethodPost, "/api/analysis/diag/authorize",
		strings.NewReader(`{"session_id":"`+pending.SessionID+`","approve":true}`)))
	if rec2.Code != http.StatusOK {
		t.Fatalf("authorize failed: %d %s", rec2.Code, rec2.Body.String())
	}
	var done diagResponse
	if err := json.Unmarshal(rec2.Body.Bytes(), &done); err != nil {
		t.Fatal(err)
	}
	if done.Status != "done" || done.Report == nil {
		t.Fatalf("expected final report, got %+v", done)
	}
	if len(done.Report.Findings) != 1 || done.Report.Findings[0].EvidenceRefs[0] != "diag.1" {
		t.Fatalf("diag.1 evidence ref must be citable: %+v", done.Report)
	}
	if !slices.Contains(done.EvidenceKeys, "diag.1") {
		t.Fatalf("diag.1 missing from evidence keys: %v", done.EvidenceKeys)
	}

	// 第二次 LLM 调用的消息包含采集结果，但敏感串必须已脱敏
	if len(mock.secondMsgs) == 0 {
		t.Fatal("second LLM call never happened")
	}
	var convo strings.Builder
	for _, message := range mock.secondMsgs {
		convo.WriteString(message.Content)
	}
	joined := convo.String()
	if strings.Contains(joined, "TgJb1K2Mdaua4G27FCt75Pzf7OfLC4FN") {
		t.Fatal("collected output leaked unredacted token to the LLM")
	}
	if !strings.Contains(joined, "[REDACTED]") || !strings.Contains(joined, "pidstat") {
		t.Fatalf("expected redacted collect output in conversation: %s", joined)
	}
	if !strings.Contains(joined, "diag.1") {
		t.Fatal("tool result message must announce the new evidence key")
	}

	// 会话已结束 → 再授权 404
	rec3 := httptest.NewRecorder()
	s.handleAnalysisDiagAuthorize(rec3, analysisRequest(http.MethodPost, "/api/analysis/diag/authorize",
		strings.NewReader(`{"session_id":"`+pending.SessionID+`","approve":true}`)))
	if rec3.Code != http.StatusNotFound {
		t.Fatalf("finished session must 404, got %d", rec3.Code)
	}
}

func TestDiagLoopRejectFlow(t *testing.T) {
	var agentCalls int32
	agent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&agentCalls, 1)
		w.WriteHeader(http.StatusOK)
	}))
	defer agent.Close()

	mock := &diagLLMMock{respond: func(call int) string {
		if call == 1 {
			return `{"action":{"tool":"log_grep","args":{"path":"/home/xindun/sdp/xd-sdp-controller/logs/error.log","pattern":"ERROR|timeout","lines":100},"reason":"需要错误日志上下文"}}`
		}
		return `{"summary":"基于已有证据给出结论。","confidence":"low","data_quality":"partial","findings":[{"title":"证据不足","severity":"info","detail":"日志采集被拒绝，仅基于结果数据判断。","evidence_refs":["data.result_rows"]}],"limitations":["日志未采集"],"recommendations":["补充日志后复测"]}`
	}}
	s, _ := diagTestServer(t, mock.handler)
	s.agents["agt-1"] = Agent{ID: "agt-1", BaseURL: agent.URL}

	rec := httptest.NewRecorder()
	s.handleAnalysisDiagStart(rec, analysisRequest(http.MethodPost, "/api/analysis/diag/start",
		strings.NewReader(`{"record_id":"run-1","agent_base_url":"`+agent.URL+`"}`)))
	var pending diagResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &pending)
	if pending.Status != "pending_authorization" || pending.Action.Tool != "log_grep" {
		t.Fatalf("expected log_grep pending: %+v", pending)
	}
	if !strings.Contains(pending.Action.Command, "grep -E") || !strings.Contains(pending.Action.Command, "/home/xindun/sdp") {
		t.Fatalf("command preview missing: %q", pending.Action.Command)
	}

	rec2 := httptest.NewRecorder()
	s.handleAnalysisDiagAuthorize(rec2, analysisRequest(http.MethodPost, "/api/analysis/diag/authorize",
		strings.NewReader(`{"session_id":"`+pending.SessionID+`","approve":false}`)))
	if rec2.Code != http.StatusOK {
		t.Fatalf("reject failed: %d %s", rec2.Code, rec2.Body.String())
	}
	var done diagResponse
	_ = json.Unmarshal(rec2.Body.Bytes(), &done)
	if done.Status != "done" || done.Report == nil {
		t.Fatalf("expected final report after reject: %+v", done)
	}
	if atomic.LoadInt32(&agentCalls) != 0 {
		t.Fatal("rejected collect must never reach the agent")
	}
}

func TestDiagLoopRejectsUnknownTool(t *testing.T) {
	mock := &diagLLMMock{respond: func(call int) string {
		if call == 1 {
			return `{"action":{"tool":"rm_rf","reason":"oops"}}`
		}
		return `{"summary":"改用已有证据。","confidence":"low","data_quality":"partial","findings":[{"title":"t","severity":"info","detail":"d","evidence_refs":["data.basic"]}],"limitations":[],"recommendations":[]}`
	}}
	s, _ := diagTestServer(t, mock.handler)

	rec := httptest.NewRecorder()
	s.handleAnalysisDiagStart(rec, analysisRequest(http.MethodPost, "/api/analysis/diag/start",
		strings.NewReader(`{"record_id":"run-1"}`)))
	if rec.Code != http.StatusOK {
		t.Fatalf("start failed: %d %s", rec.Code, rec.Body.String())
	}
	var done diagResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &done)
	if done.Status != "done" || done.Report == nil {
		t.Fatalf("unknown tool must fall through to a report, got %+v", done)
	}
	if mock.calls < 2 {
		t.Fatalf("model should be re-prompted after illegal tool, calls=%d", mock.calls)
	}
}

func TestRecordAgentBaseURL(t *testing.T) {
	record := map[string]any{
		"jobs": []any{map[string]any{"baseUrl": "http://10.0.0.5:18080"}},
	}
	if got := recordAgentBaseURL(record); got != "http://10.0.0.5:18080" {
		t.Fatalf("got %q", got)
	}
	if got := recordAgentBaseURL(map[string]any{}); got != "" {
		t.Fatalf("expected empty, got %q", got)
	}
}

// Per-turn timeouts alone would let the loop outlive the GUI's client timeout
// and keep spending API credit, so a session past its total budget must stop
// before any LLM call happens.
func TestDiagTurnStopsAtSessionBudget(t *testing.T) {
	s := &Server{}
	session := &diagSession{
		id:       "diag-expired",
		deadline: time.Now().Add(-time.Second),
	}
	_, err := s.runDiagTurn(session)
	if err == nil || !strings.Contains(err.Error(), "总时长上限") {
		t.Fatalf("expected a session-budget error, got %v", err)
	}
	if session.turns != 0 {
		t.Fatalf("must stop before calling the LLM, turns=%d", session.turns)
	}
}
