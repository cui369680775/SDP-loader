package analysis

import (
	"encoding/json"
	"strings"
	"testing"
)

func testDocs() []KnowledgeDoc {
	return []KnowledgeDoc{
		{Name: "sdp-产品架构.md", Content: "# 架构\nAGW 端口 12345；identity 60044。"},
		{Name: "sdp-环境拓扑.md", Content: "# 环境\n243 单机；204/205/206 三节点。"},
	}
}

func TestBuildContextInjectsKnowledge(t *testing.T) {
	built := BuildContextWithOptions(fixtureRecord(), nil, Options{
		Knowledge:        testDocs(),
		IncludeKnowledge: true,
	})
	if len(built.Knowledge) != 2 {
		t.Fatalf("expected 2 knowledge docs, got %v", built.Knowledge)
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(built.JSON), &payload); err != nil {
		t.Fatal(err)
	}
	docs, ok := payload["knowledge"].([]any)
	if !ok || len(docs) != 2 {
		t.Fatalf("knowledge chapter missing: %v", payload)
	}
	have := map[string]bool{}
	for _, key := range built.EvidenceKeys {
		have[key] = true
	}
	for _, key := range []string{"data.knowledge", "knowledge.sdp-产品架构", "knowledge.sdp-环境拓扑", "data.basic"} {
		if !have[key] {
			t.Errorf("missing evidence key %q", key)
		}
	}
	if !strings.Contains(built.JSON, "AGW 端口 12345") {
		t.Fatal("knowledge content must reach the payload")
	}
}

func TestBuildContextOmitsKnowledgeWhenDisabled(t *testing.T) {
	built := BuildContextWithOptions(fixtureRecord(), nil, Options{
		Knowledge:        testDocs(),
		IncludeKnowledge: false,
	})
	if len(built.Knowledge) != 0 {
		t.Fatalf("knowledge must be excluded: %v", built.Knowledge)
	}
	for _, key := range built.EvidenceKeys {
		if key == "data.knowledge" || strings.HasPrefix(key, "knowledge.") {
			t.Fatalf("knowledge evidence key leaked: %s", key)
		}
	}
	if strings.Contains(built.JSON, `"knowledge"`) {
		t.Fatal("knowledge chapter leaked into payload")
	}
}

func TestBuildKnowledgeBudget(t *testing.T) {
	docs := make([]KnowledgeDoc, 0, 10)
	for index := 0; index < 10; index++ {
		docs = append(docs, KnowledgeDoc{
			Name:    "sdp-doc-" + string(rune('a'+index)) + ".md",
			Content: strings.Repeat("背", 9000),
		})
	}
	chapter := buildKnowledge(docs)
	if len(chapter.Docs) == 0 || len(chapter.Docs) >= 10 {
		t.Fatalf("expected budget-limited docs, got %d (truncated=%v)", len(chapter.Docs), chapter.Truncated)
	}
	if !chapter.Truncated {
		t.Fatal("overflow must be flagged truncated")
	}
	total := 0
	for _, doc := range chapter.Docs {
		content := doc["content"].(string)
		if len([]rune(content)) > knowledgePerDocMaxChars {
			t.Errorf("per-doc cap exceeded: %d", len([]rune(content)))
		}
		total += len(content)
	}
	if total > knowledgeTotalMaxChars+knowledgePerDocMaxChars {
		t.Fatalf("total budget exceeded: %d", total)
	}
}

func TestKnowledgeSurvivesBudgetPressureBeforeRunEvidence(t *testing.T) {
	record := fixtureRecord()
	big := make([]any, 0, 2000)
	for index := 0; index < 2000; index++ {
		big = append(big, "2026-09-28T10:03:12 ERROR dial tcp timeout "+strings.Repeat("x", 200))
	}
	record["execLog"] = big
	built := BuildContextWithOptions(record, nil, Options{
		MaxChars:         8000,
		Knowledge:        []KnowledgeDoc{{Name: "sdp-产品架构.md", Content: strings.Repeat("构", 1500)}},
		IncludeKnowledge: true,
	})
	omitted := map[string]bool{}
	for _, name := range built.Omitted {
		omitted[name] = true
	}
	if omitted["knowledge"] {
		t.Fatal("knowledge (highest priority) must survive before run-evidence sections are evicted")
	}
	if !omitted["logs"] {
		t.Fatalf("logs should be evicted first under pressure, omitted=%v", built.Omitted)
	}
	if built.JSON == "" || len(built.JSON) > 8000 {
		t.Fatalf("payload must fit budget: %d", len(built.JSON))
	}
	have := map[string]bool{}
	for _, key := range built.EvidenceKeys {
		have[key] = true
	}
	if !have["knowledge.sdp-产品架构"] || !have["data.basic"] {
		t.Fatalf("keys lost unexpectedly: %v", built.EvidenceKeys)
	}
}
