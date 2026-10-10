package main

import (
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"quic-loader/internal/analysis"
)

func sampleRuns() []analysis.ReportRunInput {
	return []analysis.ReportRunInput{{
		RecordID: "run-1",
		Record: map[string]any{
			"name":   "控制层专项",
			"status": "done",
			"domain": "control",
			"summary": map[string]any{
				"total_requests": 1000,
				"tps":            150.0,
			},
		},
	}}
}

func TestReportContextCacheReusesAcrossSections(t *testing.T) {
	s := &Server{}
	runs := sampleRuns()
	catalog := analysis.BuildBlockCatalog(runs)
	opts := analysis.ReportContextOptions{}

	first := s.reportContextForSection(runs, catalog, opts)
	second := s.reportContextForSection(runs, catalog, opts)
	if first.JSON != second.JSON || len(second.EvidenceKeys) != len(first.EvidenceKeys) {
		t.Fatal("相同输入必须得到同一份上下文")
	}
	if hits, misses := s.reportCtx.stats(); hits != 1 || misses != 1 {
		t.Fatalf("第二次应命中缓存，hits=%d misses=%d", hits, misses)
	}

	// 记录内容变了一个字节 -> 指纹变化 -> 必须重建，不能用旧上下文。
	runs[0].Record["name"] = "控制层专项(复测)"
	third := s.reportContextForSection(runs, catalog, opts)
	if third.JSON == first.JSON {
		t.Fatal("记录内容变化后不应命中旧上下文")
	}
	if hits, misses := s.reportCtx.stats(); hits != 1 || misses != 2 {
		t.Fatalf("内容变化后应重新构建，hits=%d misses=%d", hits, misses)
	}
}

func TestReportContextCacheEvictsAndExpires(t *testing.T) {
	built := analysis.BuiltContext{JSON: "{}"}
	cache := newReportContextCache(2, time.Minute)
	cache.put("a", built)
	cache.put("b", built)
	if _, ok := cache.get("a"); !ok {
		t.Fatal("a 应命中")
	}
	cache.put("c", built) // 容量 2，淘汰最久未用的 b
	if _, ok := cache.get("b"); ok {
		t.Fatal("b 应被淘汰")
	}
	if _, ok := cache.get("a"); !ok {
		t.Fatal("a 刚被访问过，不应被淘汰")
	}

	expiring := newReportContextCache(2, time.Millisecond)
	expiring.put("x", built)
	time.Sleep(5 * time.Millisecond)
	if _, ok := expiring.get("x"); ok {
		t.Fatal("超过 TTL 的条目必须失效")
	}

	disabled := newReportContextCache(0, 0)
	disabled.put("y", built)
	if _, ok := disabled.get("y"); ok {
		t.Fatal("容量为 0 的缓存不应保留任何条目")
	}
}

// 端到端：两次章节请求（相同记录/目录）只应构建一次上下文。
func TestReportSectionReusesContextAcrossRequests(t *testing.T) {
	var calls int32
	s := newReportSectionServer(t, func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		_, _ = w.Write(llmJSONResponse(reportSectionBody()))
	})
	req := `{"record_ids":["run-1"],"section":{"id":"5.1","title":"压测结果分析","level":2}}` +
		`,"available_blocks":[{"id":"figure.control_tps","kind":"figure","title":"TPS 趋势","record_id":"run-1"}]}`
	postReportSection(t, s, req)
	postReportSection(t, s, req)
	if hits, misses := s.reportCtx.stats(); hits != 1 || misses != 1 {
		t.Fatalf("第二次章节请求应命中上下文缓存，hits=%d misses=%d", hits, misses)
	}
	if atomic.LoadInt32(&calls) != 2 {
		t.Fatalf("每次章节请求仍应各调用一次模型，calls=%d", calls)
	}
}
