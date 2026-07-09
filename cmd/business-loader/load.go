package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"strings"
)

func loadUserContexts(path string) ([]UserContext, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	var out []UserContext
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for lineNo := 1; scanner.Scan(); lineNo++ {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var ctx UserContext
		if err := json.Unmarshal([]byte(line), &ctx); err != nil {
			return nil, fmt.Errorf("context line %d: %w", lineNo, err)
		}
		if strings.TrimSpace(ctx.User) == "" {
			return nil, fmt.Errorf("context line %d: user is required", lineNo)
		}
		if ctx.CSV == nil {
			ctx.CSV = map[string]string{}
		}
		if ctx.Control == nil {
			ctx.Control = map[string]string{}
		}
		if ctx.Business == nil {
			ctx.Business = map[string]string{}
		}
		out = append(out, ctx)
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("no user contexts found")
	}
	return out, nil
}

func loadScenarioFile(path string) (BusinessScenarioFile, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return BusinessScenarioFile{}, err
	}
	b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
	var file BusinessScenarioFile
	if err := json.Unmarshal(b, &file); err != nil {
		return BusinessScenarioFile{}, err
	}
	if len(file.Interfaces) == 0 {
		return BusinessScenarioFile{}, fmt.Errorf("at least one business interface is required")
	}
	interfaces := map[string]BusinessInterface{}
	for i := range file.Interfaces {
		item := &file.Interfaces[i]
		item.ID = strings.TrimSpace(item.ID)
		item.Name = strings.TrimSpace(item.Name)
		item.Kind = normalizeKind(item.Kind)
		item.Method = strings.ToUpper(strings.TrimSpace(item.Method))
		item.URL = strings.TrimSpace(item.URL)
		if item.ID == "" {
			return BusinessScenarioFile{}, fmt.Errorf("business interface id is required")
		}
		if item.Name == "" {
			item.Name = item.ID
		}
		if item.Method == "" {
			item.Method = "GET"
		}
		if item.URL == "" {
			return BusinessScenarioFile{}, fmt.Errorf("business interface %s url is required", item.ID)
		}
		if item.Headers == nil {
			item.Headers = map[string]string{}
		}
		if item.Cookies == nil {
			item.Cookies = map[string]string{}
		}
		if _, exists := interfaces[item.ID]; exists {
			return BusinessScenarioFile{}, fmt.Errorf("duplicate business interface %s", item.ID)
		}
		interfaces[item.ID] = *item
	}
	if len(file.Scenarios) == 0 {
		return BusinessScenarioFile{}, fmt.Errorf("at least one business scenario is required")
	}
	for i := range file.Scenarios {
		scenario := &file.Scenarios[i]
		scenario.ID = strings.TrimSpace(scenario.ID)
		scenario.Name = strings.TrimSpace(scenario.Name)
		scenario.Mode = strings.TrimSpace(scenario.Mode)
		if scenario.ID == "" {
			return BusinessScenarioFile{}, fmt.Errorf("business scenario id is required")
		}
		if scenario.Name == "" {
			scenario.Name = scenario.ID
		}
		if scenario.Mode == "" {
			scenario.Mode = "sequence"
		}
		if scenario.Mode != "sequence" && scenario.Mode != "weighted_random" {
			return BusinessScenarioFile{}, fmt.Errorf("scenario %s unsupported mode %q", scenario.ID, scenario.Mode)
		}
		if scenario.Disabled {
			continue
		}
		enabledSteps := make([]BusinessScenarioStep, 0, len(scenario.Steps))
		for _, step := range scenario.Steps {
			step.InterfaceID = strings.TrimSpace(step.InterfaceID)
			if step.Enabled != nil && !*step.Enabled {
				continue
			}
			if step.InterfaceID == "" {
				return BusinessScenarioFile{}, fmt.Errorf("scenario %s step interface_id is required", scenario.ID)
			}
			if _, ok := interfaces[step.InterfaceID]; !ok {
				return BusinessScenarioFile{}, fmt.Errorf("scenario %s references missing interface %s", scenario.ID, step.InterfaceID)
			}
			if step.Weight <= 0 {
				step.Weight = 1
			}
			enabledSteps = append(enabledSteps, step)
		}
		if len(enabledSteps) == 0 {
			return BusinessScenarioFile{}, fmt.Errorf("scenario %s has no enabled steps", scenario.ID)
		}
		scenario.Steps = enabledSteps
		if scenario.Weight <= 0 {
			scenario.Weight = 1
		}
	}
	return file, nil
}

func normalizeKind(kind string) string {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "api", "page", "download", "upload":
		return strings.ToLower(strings.TrimSpace(kind))
	case "":
		return "api"
	default:
		return strings.ToLower(strings.TrimSpace(kind))
	}
}

func interfaceIndex(file BusinessScenarioFile) map[string]BusinessInterface {
	out := make(map[string]BusinessInterface, len(file.Interfaces))
	for _, item := range file.Interfaces {
		out[item.ID] = item
	}
	return out
}
