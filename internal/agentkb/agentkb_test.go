package agentkb

import (
	"strings"
	"testing"
)

func corpus() []Doc {
	return []Doc{
		{Name: "sdp-环境拓扑.md", Content: "# 拓扑\n\n## 1. 环境 A\n\n被测端 10.19.174.103 为 16C/31.1G，控制端口 60001，隧道端口 60002。\n\n## 2. 环境 B\n\n被测端 10.19.174.104 为 8C/15.4G，压力测试时内存容易到 80%。\n"},
		{Name: "sdp-压测验收知识.md", Content: "# 验收\n\n## 在线用户\n\n在线用户 = namespace 健康明细中 ready 的数量，不由计划数推算，CPU 超过 90% 应停止加阶梯。\n\n## 吞吐\n\niperf3 隧道吞吐只看接收侧 Mbps，UDP 目标线按 1.25 倍提供。\n"},
	}
}

func TestSplitKeepsHeadings(t *testing.T) {
	chunks := Split(corpus()[1])
	if len(chunks) != 2 {
		t.Fatalf("expected 2 chunks, got %d: %#v", len(chunks), chunks)
	}
	if chunks[0].Title != "在线用户" || chunks[1].Title != "吞吐" {
		t.Fatalf("unexpected titles: %q %q", chunks[0].Title, chunks[1].Title)
	}
}

// The environment id is the strongest signal: asking about 104 must not put
// the 103 paragraph first just because both mention 被测端.
func TestSearchPrefersMatchingEnvironment(t *testing.T) {
	chunks := Search(corpus(), "104 的内存用了多少", DefaultBudget)
	if len(chunks) == 0 {
		t.Fatal("expected results")
	}
	if !strings.Contains(chunks[0].Body, "10.19.174.104") {
		t.Fatalf("first chunk should describe 104, got %q", chunks[0].Body)
	}
}

func TestSearchFindsMetricVocabulary(t *testing.T) {
	chunks := Search(corpus(), "在线用户怎么判定", DefaultBudget)
	if len(chunks) == 0 {
		t.Fatal("expected results")
	}
	if !strings.Contains(chunks[0].Body, "ready") {
		t.Fatalf("first chunk should be the online-user rule, got %q", chunks[0].Body)
	}
}

// A miss must not hand back an empty context: the environment table is the one
// thing every answer needs, so the fallback is the first chunk of each doc.
func TestSearchFallsBackWhenNothingScores(t *testing.T) {
	chunks := Search(corpus(), "zzzz", DefaultBudget)
	if len(chunks) == 0 {
		t.Fatal("fallback must not be empty")
	}
}

// Budget is a hard cap: the chat cannot send 24K of background on every turn.
func TestSearchRespectsBudget(t *testing.T) {
	docs := []Doc{{Name: "big.md", Content: strings.Repeat("在线用户 ready 判定规则。\n\n", 2000)}}
	chunks := Search(docs, "在线用户", 500)
	total := 0
	for _, chunk := range chunks {
		total += len([]rune(chunk.Body))
	}
	if total > 500 {
		t.Fatalf("budget exceeded: %d", total)
	}
	if len(chunks) == 0 {
		t.Fatal("expected at least one chunk")
	}
}

func TestRenderIncludesSource(t *testing.T) {
	chunks := Search(corpus(), "吞吐", DefaultBudget)
	text := Render(chunks)
	if !strings.Contains(text, "sdp-压测验收知识.md") {
		t.Fatalf("rendered text must cite the file: %s", text)
	}
}

func TestScoreMatchesAliases(t *testing.T) {
	if Score("隧道 iperf3 接收侧 780 Mbps", "吞吐多少") <= 0 {
		t.Fatal("alias mapping must let 吞吐 match iperf3 text")
	}
}
