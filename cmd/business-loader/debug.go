package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

func runBusinessDebug(cfg BusinessConfig, file BusinessScenarioFile, contexts []UserContext) (BusinessDebugSummary, error) {
	started := time.Now()
	summary := BusinessDebugSummary{
		Kind:              "business_debug",
		DebugScenarioID:   cfg.DebugScenarioID,
		DebugInterfaceID:  cfg.DebugInterfaceID,
		StartedAt:         started,
		Success:           false,
		FinalBusinessVars: map[string]string{},
	}
	if len(contexts) == 0 {
		summary.EndedAt = time.Now()
		return summary, fmt.Errorf("no user contexts found")
	}
	ctx := cloneUserContext(contexts[0])
	summary.User = ctx.User

	scenario, err := selectDebugScenario(file, cfg.DebugScenarioID, cfg.DebugInterfaceID)
	if err != nil {
		summary.EndedAt = time.Now()
		return summary, err
	}
	summary.DebugScenarioID = scenario.ID

	ifaces := interfaceIndex(file)
	stats := &runtimeStats{failureLimit: cfg.FailureSampleLimit, failureSamples: make(chan BusinessFailureSample, maxInt(1, cfg.FailureSampleLimit))}
	client := newBusinessHTTPClient(cfg, stats)

	for _, step := range scenario.Steps {
		iface, ok := ifaces[step.InterfaceID]
		if !ok {
			summary.EndedAt = time.Now()
			return summary, fmt.Errorf("scenario %s references missing interface %s", scenario.ID, step.InterfaceID)
		}
		debugStep := runBusinessDebugStep(client, ctx, scenario, iface)
		summary.Steps = append(summary.Steps, debugStep)
		if !debugStep.Success {
			summary.EndedAt = time.Now()
			summary.Context = cloneUserContext(ctx)
			summary.FinalBusinessVars = cloneMap(ctx.Business)
			return summary, nil
		}
		if iface.ID == cfg.DebugInterfaceID {
			summary.Success = true
			summary.EndedAt = time.Now()
			summary.Context = cloneUserContext(ctx)
			summary.FinalBusinessVars = cloneMap(ctx.Business)
			return summary, nil
		}
	}

	summary.EndedAt = time.Now()
	summary.Context = cloneUserContext(ctx)
	summary.FinalBusinessVars = cloneMap(ctx.Business)
	return summary, fmt.Errorf("interface %s not found in debug scenario %s", cfg.DebugInterfaceID, scenario.ID)
}

func selectDebugScenario(file BusinessScenarioFile, scenarioID, interfaceID string) (BusinessScenario, error) {
	scenarioID = strings.TrimSpace(scenarioID)
	interfaceID = strings.TrimSpace(interfaceID)
	if interfaceID == "" {
		return BusinessScenario{}, fmt.Errorf("debug interface id is required")
	}
	if scenarioID != "" {
		for _, scenario := range file.Scenarios {
			if scenario.Disabled || scenario.ID != scenarioID {
				continue
			}
			if scenarioHasInterface(scenario, interfaceID) {
				return scenario, nil
			}
			return BusinessScenario{}, fmt.Errorf("scenario %s does not contain interface %s", scenarioID, interfaceID)
		}
		return BusinessScenario{}, fmt.Errorf("debug scenario %s not found", scenarioID)
	}
	for _, scenario := range file.Scenarios {
		if scenario.Disabled {
			continue
		}
		if scenarioHasInterface(scenario, interfaceID) {
			return scenario, nil
		}
	}
	return BusinessScenario{}, fmt.Errorf("no enabled scenario contains interface %s", interfaceID)
}

func scenarioHasInterface(scenario BusinessScenario, interfaceID string) bool {
	for _, step := range scenario.Steps {
		if step.InterfaceID == interfaceID {
			return true
		}
	}
	return false
}

func runBusinessDebugStep(client *businessHTTPClient, ctx UserContext, scenario BusinessScenario, iface BusinessInterface) BusinessDebugStep {
	start := time.Now()
	step := BusinessDebugStep{
		ScenarioID:  scenario.ID,
		Scenario:    scenario.Name,
		InterfaceID: iface.ID,
		Interface:   iface.Name,
		Method:      strings.ToUpper(strings.TrimSpace(iface.Method)),
		URL:         iface.URL,
		Success:     false,
	}
	req, requestPreview, missing, _, err := buildHTTPRequest(ctx, iface)
	step.Request = trimLong(requestPreview, 10000)
	step.MissingVars = missing
	if err != nil {
		step.ErrorType = "request_build"
		step.ErrorMsg = err.Error()
		step.LatencyMs = time.Since(start).Milliseconds()
		return step
	}
	if len(missing) > 0 {
		step.ErrorType = "missing_variable"
		step.ErrorMsg = "missing variables: " + strings.Join(missing, ",")
		step.LatencyMs = time.Since(start).Milliseconds()
		return step
	}

	resp, err := client.client.Do(req)
	step.LatencyMs = time.Since(start).Milliseconds()
	if err != nil {
		step.ErrorType = "transport"
		step.ErrorMsg = err.Error()
		return step
	}
	defer resp.Body.Close()

	body, readErr := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
	step.StatusCode = resp.StatusCode
	step.Response = trimLong(debugResponsePreview(resp, body), 20000)
	if readErr != nil {
		step.ErrorType = "response_read"
		step.ErrorMsg = readErr.Error()
		return step
	}
	if err := validateResponse(resp.StatusCode, body, iface.Validation); err != nil {
		step.ErrorType = "validation"
		step.ErrorMsg = err.Error()
		return step
	}
	before := cloneMap(ctx.Business)
	applyBusinessExtractors(ctx, iface.Extractors, resp.Header, body)
	step.Extracted = diffStringMap(before, ctx.Business)
	step.Success = true
	return step
}

func debugResponsePreview(resp *http.Response, body []byte) string {
	payload := map[string]any{
		"status":  resp.StatusCode,
		"headers": resp.Header,
		"body":    string(body),
	}
	b, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return string(body)
	}
	return string(b)
}

func diffStringMap(before, after map[string]string) map[string]string {
	out := map[string]string{}
	for key, value := range after {
		if before[key] != value {
			out[key] = value
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}
