package main

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestTokenMatchesRequiresExactConfiguredToken(t *testing.T) {
	cases := []struct {
		header string
		want   string
		ok     bool
	}{
		{"Bearer correct-token", "correct-token", true},
		{"correct-token", "correct-token", true},
		{"Bearer wrong-token", "correct-token", false},
		{"Bearer ", "correct-token", false},
		{"", "", false},
	}
	for _, tc := range cases {
		if got := tokenMatches(tc.header, tc.want); got != tc.ok {
			t.Fatalf("tokenMatches(%q, %q) = %t, want %t", tc.header, tc.want, got, tc.ok)
		}
	}
}

func TestHTTPMCPRejectsMissingOrWrongToken(t *testing.T) {
	server := NewServer(NewManagerClient("http://127.0.0.1:1"))
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().String()
	_ = listener.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		_ = serveHTTP(ctx, server, port, "http://127.0.0.1:1", "service-token")
	}()

	endpoint := "http://" + port + "/mcp"
	deadline := time.Now().Add(3 * time.Second)
	for {
		request, _ := http.NewRequest(http.MethodPost, endpoint, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
		response, requestErr := http.DefaultClient.Do(request)
		if requestErr == nil {
			body, _ := io.ReadAll(response.Body)
			_ = response.Body.Close()
			if response.StatusCode != http.StatusUnauthorized {
				t.Fatalf("missing token status = %d, want 401", response.StatusCode)
			}
			if strings.Contains(string(body), "service-token") {
				t.Fatalf("unauthorized response leaked the configured token: %s", body)
			}
			var rpc struct {
				Error struct {
					Code    int    `json:"code"`
					Message string `json:"message"`
				} `json:"error"`
			}
			if err := json.Unmarshal(body, &rpc); err != nil || rpc.Error.Code != -32001 || rpc.Error.Message == "" {
				t.Fatalf("unauthorized response must be a JSON-RPC error: %s, %v", body, err)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("HTTP MCP did not start: %v", requestErr)
		}
		time.Sleep(20 * time.Millisecond)
	}

	request, _ := http.NewRequest(http.MethodPost, endpoint, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
	request.Header.Set("Authorization", "Bearer wrong-token")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(response.Body)
	_ = response.Body.Close()
	if response.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong token status = %d, want 401", response.StatusCode)
	}
	if strings.Contains(string(body), "wrong-token") || strings.Contains(string(body), "service-token") {
		t.Fatalf("unauthorized response leaked token material: %s", body)
	}

	request, _ = http.NewRequest(http.MethodPost, endpoint, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
	request.Header.Set("Authorization", "Bearer service-token")
	response, err = http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, response.Body)
		_ = response.Body.Close()
		t.Fatalf("valid token status = %d, want 200", response.StatusCode)
	}
	_, _ = io.Copy(io.Discard, response.Body)
	_ = response.Body.Close()
}

func TestHTTPMCPRefusesToStartWithoutServiceToken(t *testing.T) {
	server := NewServer(NewManagerClient("http://127.0.0.1:1"))
	err := serveHTTP(context.Background(), server, "127.0.0.1:0", "http://127.0.0.1:1", "")
	if err == nil || !strings.Contains(err.Error(), "SDP_MCP_HTTP_TOKEN") {
		t.Fatalf("missing HTTP service token must fail startup: %v", err)
	}
}
