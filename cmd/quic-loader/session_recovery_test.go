package main

import (
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestShouldInvalidateSessionOnTokenErrors(t *testing.T) {
	if !shouldInvalidateSessionOnError(errors.New("business code 1121B3044-1112B0103: token无效")) {
		t.Fatal("token invalid should invalidate session")
	}
	if !shouldInvalidateSessionOnError(errors.New("accessPolicy blocked: token_lifecycle")) {
		t.Fatal("token_lifecycle should invalidate session")
	}
	if shouldInvalidateSessionOnError(errors.New("timeout")) {
		t.Fatal("plain timeout should not invalidate session")
	}
}

func TestShouldRetryTransientRequestClassification(t *testing.T) {
	if !shouldRetryTransientRequest(429, errors.New("http status 429")) {
		t.Fatal("429 should be retryable")
	}
	if !shouldRetryTransientRequest(0, errors.New("timeout: no recent network activity")) {
		t.Fatal("transport timeout should be retryable")
	}
	if shouldRetryTransientRequest(200, errors.New("business code 1121S0999-操作失败")) {
		t.Fatal("business error must not be retried")
	}
}

func TestRetryAttemptsForConfig(t *testing.T) {
	if got := retryAttemptsForConfig(Config{}); got != 1 {
		t.Fatalf("attempts=%d want 1", got)
	}
	if got := retryAttemptsForConfig(Config{TransientRetryAttempts: 2}); got != 3 {
		t.Fatalf("attempts=%d want 3", got)
	}
	if got := retryAttemptsForConfig(Config{UserContextOutput: "x.jsonl"}); got != userContextRequestAttempts {
		t.Fatalf("user-context attempts=%d want %d", got, userContextRequestAttempts)
	}
}

type sequenceTransport struct {
	calls int
	fn    func(call int, req *http.Request) (*http.Response, error)
}

func (s *sequenceTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	s.calls++
	return s.fn(s.calls, req)
}

func TestTransientRetryDoesNotRetryBusinessError(t *testing.T) {
	transport := &sequenceTransport{fn: func(_ int, req *http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     make(http.Header),
			Body:       io.NopCloser(strings.NewReader(`{"code":"1121S0999-1112B0103","msg":"操作失败"}`)),
			Request:    req,
		}, nil
	}}
	cfg := Config{Host: "example.test", Port: 443, Timeout: time.Second, TransientRetryAttempts: 2, TransientRetryBackoff: time.Millisecond}
	step := scenarioStep{name: "login", method: http.MethodPost, path: "/controller/authn/login", body: func(User, Config, map[string]string) any { return map[string]any{} }}
	metrics := make(chan StepMetric, 4)
	ok, _ := runScenario(cfg, User{Username: "u1"}, &http.Client{Transport: transport}, []scenarioStep{step}, "test", nil, nil, nil, metrics, false)
	if ok {
		t.Fatal("business failure unexpectedly succeeded")
	}
	if transport.calls != 1 {
		t.Fatalf("business error retried %d times, want 1", transport.calls)
	}
}

func TestTransientRetryRetriesTransportFailure(t *testing.T) {
	transport := &sequenceTransport{fn: func(call int, req *http.Request) (*http.Response, error) {
		if call == 1 {
			return nil, errors.New("context deadline exceeded")
		}
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     make(http.Header),
			Body:       io.NopCloser(strings.NewReader(`{"code":"0","data":{"token":"tok"}}`)),
			Request:    req,
		}, nil
	}}
	cfg := Config{Host: "example.test", Port: 443, Timeout: time.Second, TransientRetryAttempts: 2, TransientRetryBackoff: time.Millisecond}
	step := scenarioStep{name: "login", method: http.MethodPost, path: "/controller/authn/login", body: func(User, Config, map[string]string) any { return map[string]any{} }, after: func(resp APIResponse, ctx map[string]string) {
		ctx["token"] = extractString(resp.Data, "token")
	}}
	metrics := make(chan StepMetric, 4)
	ok, _ := runScenario(cfg, User{Username: "u1"}, &http.Client{Transport: transport}, []scenarioStep{step}, "test", nil, nil, nil, metrics, false)
	if !ok {
		t.Fatal("transport retry did not recover")
	}
	if transport.calls != 2 {
		t.Fatalf("transport attempts=%d want 2", transport.calls)
	}
}

func TestAccessPolicyWithoutValidSessionIsBlockedAndInvalidatesSession(t *testing.T) {
	transport := &sequenceTransport{fn: func(_ int, req *http.Request) (*http.Response, error) {
		t.Fatal("HTTP must not be sent for a blocked token lifecycle")
		return nil, nil
	}}
	cfg := Config{Host: "example.test", Port: 443, Timeout: time.Second}
	step := scenarioStep{name: "accessPolicy", method: http.MethodPost, path: "/controller/strategy/accessPolicy", body: func(User, Config, map[string]string) any { return map[string]any{} }}
	session := &userSession{ready: true, ctx: map[string]string{}}
	metrics := make(chan StepMetric, 4)
	ok, _ := runScenarioWithFlow(cfg, User{Username: "u1"}, &http.Client{Transport: transport}, []scenarioStep{step}, "test", nil, nil, nil, metrics, false, nil, session)
	if ok {
		t.Fatal("accessPolicy without token must fail")
	}
	if session.ready {
		t.Fatal("session should be invalidated")
	}
	metric := <-metrics
	if metric.ErrorType != "token_lifecycle" {
		t.Fatalf("error_type=%q want token_lifecycle", metric.ErrorType)
	}
}
