package llmclient

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// Reproduces the e2e stub exactly: writeHead with Content-Type, then three
// separate writes with an interval, then a final event. If this passes while
// the e2e run reports no deltas, the difference is in how the Manager wires
// the callbacks, not in the client.
func TestStreamAgainstTimedStubLikeE2E(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["stream"] != true {
			t.Errorf("stub expected stream=true, got %v", body["stream"])
		}
		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.WriteHeader(http.StatusOK)
		fl, ok := w.(http.Flusher)
		if !ok {
			t.Fatal("no flusher")
		}
		pieces := []string{"吞吐 78", "0 Mbps", "，正常。"}
		for _, piece := range pieces {
			fmt.Fprintf(w, "event: delta\ndata: %s\n\n", fmt.Sprintf(`{"choices":[{"delta":{"content":%q}}]}`, piece))
			fl.Flush()
			time.Sleep(20 * time.Millisecond)
		}
		fmt.Fprintf(w, "event: final\ndata: %s\n\n", `{"reply":"吞吐 780 Mbps，正常。"}`)
		fl.Flush()
	}))
	defer server.Close()

	var deltas []string
	text, _, _, err := streamClient(server.URL).StreamWithTools(context.Background(), []Message{{Role: "user", Content: "hi"}}, nil, func(d string) {
		deltas = append(deltas, d)
	})
	if err != nil {
		t.Fatalf("stream: %v", err)
	}
	if len(deltas) != 3 {
		t.Fatalf("expected 3 deltas, got %d (%v)", len(deltas), deltas)
	}
	if text != "吞吐 780 Mbps，正常。" {
		t.Fatalf("text = %q", text)
	}
	if stripped := strings.TrimSpace(text); stripped == "" {
		t.Fatal("empty")
	}
}
