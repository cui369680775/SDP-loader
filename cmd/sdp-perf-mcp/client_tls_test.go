package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestManagerClientTrustsLoopbackSelfSignedHTTPS(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	}))
	defer server.Close()

	client := NewManagerClient(server.URL)
	var out map[string]any
	if err := client.Get(context.Background(), "/api/health", nil, &out); err != nil {
		t.Fatalf("loopback TLS server should be accepted: %v", err)
	}
	if out["status"] != "ok" {
		t.Fatalf("unexpected response: %#v", out)
	}
}
