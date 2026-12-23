package main

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
)

// businessFailureTransport simulates the SDP controller's "HTTP 200 + business
// error code" failure mode: doRequest treats non-zero code as a step failure.
type businessFailureTransport struct {
	calls int
}

func (t *businessFailureTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	t.calls++
	return &http.Response{
		StatusCode: http.StatusOK,
		Header:     make(http.Header),
		Body:       io.NopCloser(strings.NewReader(`{"code":"1121B6007-1112B0103","msg":"认证失败，请重试"}`)),
		Request:    req,
	}, nil
}

func TestStepFailureErrorKeepsMessageAndIdentity(t *testing.T) {
	inner := errors.New("business code 1121B6007-1112B0103: msg=认证失败，请重试")
	err := &stepFailureError{Step: "login (login)", Err: inner}

	if got, want := err.Error(), "step login (login) failed: business code 1121B6007-1112B0103: msg=认证失败，请重试"; got != want {
		t.Fatalf("stepFailureError.Error() = %q, want %q", got, want)
	}
	if !isStepFailure(err) {
		t.Fatal("isStepFailure() must recognize the typed step failure")
	}
	if !isStepFailure(fmt.Errorf("wrapped: %w", err)) {
		t.Fatal("isStepFailure() must see through wrapping")
	}
	if isStepFailure(inner) {
		t.Fatal("isStepFailure() must not treat an untyped error as a step failure")
	}
}

func TestRunScenarioStepFailureDoesNotDoubleReportFlowError(t *testing.T) {
	transport := &businessFailureTransport{}
	metrics := make(chan StepMetric, 4)
	cfg := Config{
		Host:        "example.test",
		Port:        443,
		ScenarioRef: "flow-case",
		NamedFlows: map[string]map[string]any{"flow-case": {
			"id": "root", "kind": "action", "enabled": true,
			"action": map[string]any{"step": "login (login)"},
		}},
	}
	step := scenarioStep{
		name:   "login (login)",
		method: http.MethodPost,
		path:   "/controller/authn/login",
		body:   func(User, Config, map[string]string) any { return map[string]string{} },
	}

	ok, _ := runScenario(cfg, User{Username: "test17"}, &http.Client{Transport: transport}, []scenarioStep{step}, "test", nil, nil, nil, metrics, false)

	if ok {
		t.Fatal("runScenario() must return false when the only step fails")
	}
	if transport.calls != 1 {
		t.Fatalf("request attempts = %d, want 1", transport.calls)
	}
	close(metrics)
	var got []StepMetric
	for metric := range metrics {
		got = append(got, metric)
	}
	if len(got) != 1 {
		t.Fatalf("metrics = %+v, want exactly one step failure sample", got)
	}
	metric := got[0]
	if metric.Step != "login (login)" || metric.Success || metric.User != "test17" || metric.StatusCode != http.StatusOK {
		t.Fatalf("step metric = %+v, want failed login sample for test17 with HTTP 200", metric)
	}
	if metric.ErrorType == "flow_error" {
		t.Fatalf("step metric = %+v, want the step error type, not the flow-level duplicate", metric)
	}
	if !strings.Contains(metric.ErrorMsg, "business code 1121B6007-1112B0103") {
		t.Fatalf("step metric error = %q, want the business error code", metric.ErrorMsg)
	}
}

func TestRunScenarioFlowExecutionErrorStillReported(t *testing.T) {
	transport := &businessFailureTransport{}
	metrics := make(chan StepMetric, 2)
	cfg := Config{
		Host:        "example.test",
		Port:        443,
		ScenarioRef: "flow-case",
		NamedFlows: map[string]map[string]any{"flow-case": {
			"id": "root", "kind": "action", "enabled": true,
			"action": map[string]any{"step": "missing-step"},
		}},
	}

	ok, _ := runScenario(cfg, User{Username: "test17"}, &http.Client{Transport: transport}, nil, "test", nil, nil, nil, metrics, false)

	if ok {
		t.Fatal("runScenario() must return false when the flow action cannot be resolved")
	}
	if transport.calls != 0 {
		t.Fatalf("request attempts = %d, want 0 for an unresolvable flow action", transport.calls)
	}
	close(metrics)
	var got []StepMetric
	for metric := range metrics {
		got = append(got, metric)
	}
	if len(got) != 1 {
		t.Fatalf("metrics = %+v, want exactly one flow-level failure sample", got)
	}
	metric := got[0]
	if metric.Step != "flow_execute" || metric.Success || metric.ErrorType != "flow_error" {
		t.Fatalf("flow metric = %+v, want flow_execute/flow_error", metric)
	}
	if !strings.Contains(metric.ErrorMsg, "missing-step") {
		t.Fatalf("flow metric error = %q, want the unresolved step reference", metric.ErrorMsg)
	}
}
