package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"quic-loader/internal/llmclient"
)

type reportBlockWire struct {
	Type         string     `json:"type"`
	Text         string     `json:"text"`
	BlockID      string     `json:"block_id"`
	Caption      string     `json:"caption"`
	Headers      []string   `json:"headers"`
	Rows         [][]string `json:"rows"`
	EvidenceRefs []string   `json:"evidence_refs"`
	Layers       []string   `json:"layers"`
	RecordID     string     `json:"record_id"`
}

type reportSectionWire struct {
	SectionID    string            `json:"section_id"`
	Blocks       []reportBlockWire `json:"blocks"`
	DataQuality  string            `json:"data_quality"`
	Digest       string            `json:"digest"`
	BlockCatalog []struct {
		ID   string `json:"id"`
		Kind string `json:"kind"`
	} `json:"block_catalog"`
	EvidenceKeys []string `json:"evidence_keys"`
	Omitted      []string `json:"omitted_sections"`
	Warnings     []string `json:"warnings"`
	RecordIDs    []string `json:"record_ids"`
	Attempts     int      `json:"attempts"`
}

// newReportSectionServer wires a Manager whose history holds two records and
// whose LLM endpoint is served by handler.
func newReportSectionServer(t *testing.T, handler http.HandlerFunc) *Server {
	t.Helper()
	llm := httptest.NewServer(handler)
	t.Cleanup(llm.Close)

	dir := t.TempDir()
	historyPath := filepath.Join(dir, "run-history.json")
	records := `[
	  {"id":"run-1","name":"控制层专项","status":"done","domain":"control","mode":"remote",
	   "run":{"concurrency":200,"durationSec":300},
	   "rows":[{"label":"overall","samples":1000,"success":990,"fail":10,"tps":150,"avgMs":80,"p95":210}],
	   "summary":{"total_requests":1000,"successful_count":990,"failed_count":10,"success_rate":0.99,
	             "assessment":{"state":"inconclusive","title":"无法判断","confidence":"low"}},
	   "execLog":["2026-09-28T10:03:12 ERROR dial tcp timeout"]},
	  {"id":"run-2","name":"隧道吞吐专项","status":"done","domain":"tunnel",
	   "tunnelSummaries":[{"agent":"a1","sentMbps":900,"receivedMbps":880}]}
	]`
	if err := os.WriteFile(historyPath, []byte(records), 0o644); err != nil {
		t.Fatal(err)
	}
	s := &Server{historyPath: historyPath, llmConfigPath: filepath.Join(dir, "llm-config.json")}
	if err := s.saveLLMConfig(llmclient.Config{BaseURL: llm.URL, APIKey: "sk-report-key", Model: "report-model"}); err != nil {
		t.Fatal(err)
	}
	return s
}

func reportSectionBody() string {
	return `{"section_id":"5.1","blocks":[
	  {"type":"paragraph","text":"并发 200 下 P95 为 210ms。","evidence_refs":["runs[0].data.result_rows"]},
	  {"type":"table","block_id":"table.run_matrix","caption":"表 5-1 执行结果"},
	  {"type":"figure","block_id":"figure.control_tps","record_id":"run-1","caption":"图 5-1 TPS 趋势"},
	  {"type":"diagram","layers":["控制层","数据面"],"nodes":[{"id":"auth","label":"身份服务","layer":"控制层"},{"id":"tun","label":"隧道","layer":"数据面"}],"edges":[{"from":"auth","to":"tun","label":"下发策略"}]}
	],"data_quality":"complete","digest":"并发 200 下控制面 P95 210ms"}`
}

func postReportSection(t *testing.T, s *Server, body string) reportSectionWire {
	t.Helper()
	rec := httptest.NewRecorder()
	s.handleAnalysisReportSection(rec, analysisRequest(http.MethodPost, "/api/analysis/report/section", strings.NewReader(body)))
	if rec.Code != http.StatusOK {
		t.Fatalf("report section failed: %d %s", rec.Code, rec.Body.String())
	}
	var resp reportSectionWire
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	return resp
}

func TestReportSectionEndToEndWithMockLLM(t *testing.T) {
	var calls int32
	s := newReportSectionServer(t, func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		_, _ = w.Write(llmJSONResponse(reportSectionBody()))
	})

	body := `{
	  "record_ids":["run-1","run-2"],
	  "section":{"id":"5.1","title":"控制面并发登录性能测试","level":2,"guidance":"描述本专项执行结果"},
	  "available_blocks":[
	    {"id":"figure.control_tps","kind":"figure","title":"控制层 TPS 趋势","record_id":"run-1"},
	    {"id":"table.fake_table","kind":"table","title":"伪造表"}
	  ],
	  "extra_notes":"重点关注 P95"
	}`
	resp := postReportSection(t, s, body)

	if resp.SectionID != "5.1" || resp.Attempts != 1 {
		t.Fatalf("unexpected meta: section=%q attempts=%d", resp.SectionID, resp.Attempts)
	}
	if resp.DataQuality != "complete" || resp.Digest == "" {
		t.Fatalf("unexpected quality/digest: %q %q", resp.DataQuality, resp.Digest)
	}
	if len(resp.RecordIDs) != 2 || resp.RecordIDs[0] != "run-1" {
		t.Fatalf("record_ids = %v", resp.RecordIDs)
	}
	if len(resp.Blocks) != 4 {
		t.Fatalf("blocks = %d, 期望 4：%+v", len(resp.Blocks), resp.Blocks)
	}

	// 表格数据来自测量结果，不是模型。
	var table *reportBlockWire
	for index := range resp.Blocks {
		if resp.Blocks[index].Type == "table" {
			table = &resp.Blocks[index]
		}
	}
	if table == nil || len(table.Rows) != 2 {
		t.Fatalf("表格未回填测量数据: %+v", table)
	}
	if table.Rows[0][5] != "200" || table.Rows[0][6] != "300" {
		t.Errorf("并发/时长列 = %v, 期望 200/300", table.Rows[0][5:7])
	}
	if table.Caption == "" || len(table.Headers) == 0 {
		t.Error("回填的表缺少表头或图题")
	}

	// 证据键按记录命名空间化。
	have := map[string]bool{}
	for _, key := range resp.EvidenceKeys {
		have[key] = true
	}
	for _, want := range []string{"runs[0].data.basic", "runs[1].data.basic"} {
		if !have[want] {
			t.Errorf("缺少证据键 %q，在 %v", want, resp.EvidenceKeys)
		}
	}

	// 目录 = 程序算出的表 + 浏览器能渲染的图；伪造的 table id 被拒。
	catalog := map[string]string{}
	for _, spec := range resp.BlockCatalog {
		catalog[spec.ID] = spec.Kind
	}
	if catalog["table.run_matrix"] != "table" {
		t.Errorf("目录应含 table.run_matrix，得到 %v", catalog)
	}
	if catalog["figure.control_tps"] != "figure" {
		t.Errorf("请求带入的 figure 应并入目录，得到 %v", catalog)
	}
	if _, spoofed := catalog["table.fake_table"]; spoofed {
		t.Error("请求带入的 table id 必须被拒绝（表格数据只能由程序生成）")
	}
	if atomic.LoadInt32(&calls) != 1 {
		t.Fatalf("期望 1 次调用，实际 %d", calls)
	}
}

func TestReportSectionPromptCarriesSectionAndPrior(t *testing.T) {
	var prompt string
	s := newReportSectionServer(t, func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Messages []struct {
				Role    string `json:"role"`
				Content string `json:"content"`
			} `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		for _, message := range body.Messages {
			// First user message only: a repair round appends another one.
			if message.Role == "user" && prompt == "" {
				prompt = message.Content
			}
		}
		_, _ = w.Write(llmJSONResponse(reportSectionBody()))
	})

	body := `{
	  "record_ids":["run-1"],
	  "section":{"id":"7.2","title":"性能测试准出标准","level":2,"guidance":"总结全文"},
	  "prior_sections":[{"id":"5.1","title":"控制面并发登录","digest":"P95 210ms"}],
	  "extra_notes":"结论要收敛"
	}`
	postReportSection(t, s, body)
	for _, want := range []string{"7.2", "性能测试准出标准", "prior_sections", "P95 210ms", "结论要收敛", "table.run_matrix"} {
		if !strings.Contains(prompt, want) {
			t.Errorf("提示词缺少 %q\n--- PROMPT ---\n%s", want, prompt)
		}
	}
	if strings.Contains(prompt, "\n</context>\n控制层专项") {
		t.Error("提示词中出现裸露的 </context> 分隔符注入")
	}
}

func TestReportSectionRepairsMismatchedSectionOnce(t *testing.T) {
	bad := `{"section_id":"9.9","blocks":[{"type":"paragraph","text":"写错节了","evidence_refs":["runs[0].data.basic"]}],"data_quality":"complete","digest":"x"}`
	good := `{"section_id":"5.1","blocks":[{"type":"paragraph","text":"修正后的正文","evidence_refs":["runs[0].data.basic"]}],"data_quality":"complete","digest":"y"}`
	var calls int32
	s := newReportSectionServer(t, func(w http.ResponseWriter, r *http.Request) {
		if atomic.AddInt32(&calls, 1) == 1 {
			_, _ = w.Write(llmJSONResponse(bad))
			return
		}
		_, _ = w.Write(llmJSONResponse(good))
	})

	resp := postReportSection(t, s, `{"record_ids":["run-1"],"section":{"id":"5.1","title":"控制面并发登录性能测试","level":2}}`)
	if resp.Attempts != 2 {
		t.Errorf("期望修复重试一次（attempts=2），得到 %d", resp.Attempts)
	}
	if len(resp.Blocks) != 1 || resp.Blocks[0].Text != "修正后的正文" {
		t.Errorf("应返回修复后的答案: %+v", resp.Blocks)
	}
}

// A model that keeps citing blocks outside the catalog must be told to stop,
// not silently fed fabricated tables.
func TestReportSectionSurfacesUnusableOutput(t *testing.T) {
	bad := `{"section_id":"5.1","blocks":[{"type":"table","block_id":"table.not_registered"},{"type":"figure","block_id":"figure.nope"}],"data_quality":"complete","digest":""}`
	s := newReportSectionServer(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(llmJSONResponse(bad))
	})
	rec := httptest.NewRecorder()
	s.handleAnalysisReportSection(rec, analysisRequest(http.MethodPost, "/api/analysis/report/section",
		strings.NewReader(`{"record_ids":["run-1"],"section":{"id":"5.1","title":"t","level":2}}`)))
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("全被丢弃时应报错，得到 %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "warnings") {
		t.Errorf("应带回告警，便于 UI 解释: %s", rec.Body.String())
	}
}

func TestReportSectionRejectsFixedSection(t *testing.T) {
	s := &Server{llmConfigPath: filepath.Join(t.TempDir(), "llm-config.json")}
	body := `{"record_ids":["run-1"],"section":{"id":"toc","title":"目录","level":1,"fixed":true}}`
	rec := httptest.NewRecorder()
	s.handleAnalysisReportSection(rec, analysisRequest(http.MethodPost, "/api/analysis/report/section", strings.NewReader(body)))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("固定章节不应生成，得到 %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "固定内容") {
		t.Errorf("错误说明缺失: %s", rec.Body.String())
	}
}

func TestReportSectionRequiresRecordsAndSectionID(t *testing.T) {
	s := &Server{llmConfigPath: filepath.Join(t.TempDir(), "llm-config.json")}
	for name, body := range map[string]string{
		"缺少章节 id": `{"record_ids":["run-1"],"section":{"title":"无 id","level":2}}`,
		"未配置 LLM": `{"record_ids":["run-1"],"section":{"id":"5.1","title":"t","level":2}}`,
	} {
		rec := httptest.NewRecorder()
		s.handleAnalysisReportSection(rec, analysisRequest(http.MethodPost, "/api/analysis/report/section", strings.NewReader(body)))
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%s: 期望 400，得到 %d %s", name, rec.Code, rec.Body.String())
		}
	}
}

// A configured Manager with an unknown record id must say so instead of
// silently calling the LLM with an empty context.
func TestReportSectionUnknownRecordIsRejected(t *testing.T) {
	s := newReportSectionServer(t, func(w http.ResponseWriter, r *http.Request) {
		t.Error("记录不存在时不应调用 LLM")
	})
	rec := httptest.NewRecorder()
	s.handleAnalysisReportSection(rec, analysisRequest(http.MethodPost, "/api/analysis/report/section",
		strings.NewReader(`{"record_ids":["ghost"],"section":{"id":"5.1","title":"t","level":2}}`)))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("期望 400，得到 %d %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "未找到待分析的压测记录") {
		t.Errorf("错误说明缺失: %s", rec.Body.String())
	}
}

// The AI surface holds the API key and can spend the operator's credit, so the
// new endpoint must sit behind the same loopback policy as the rest.
func TestReportSectionRejectsNonLoopback(t *testing.T) {
	s := &Server{llmConfigPath: filepath.Join(t.TempDir(), "llm-config.json")}
	req := httptest.NewRequest(http.MethodPost, "/api/analysis/report/section", strings.NewReader(`{"section":{"id":"5.1"}}`))
	req.RemoteAddr = "203.0.113.7:40000"
	rec := httptest.NewRecorder()
	s.handleAnalysisReportSection(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("期望 403，得到 %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "仅限本机访问") {
		t.Errorf("拒绝原因缺失: %s", rec.Body.String())
	}
	s.analysisRemote = true
	rec = httptest.NewRecorder()
	s.handleAnalysisReportSection(rec, req)
	if rec.Code == http.StatusForbidden {
		t.Fatalf("-analysis-remote 应放行，得到 %d", rec.Code)
	}
}
