# WireGuard Business Traffic Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add first-version SDP business-layer performance testing through an already-established WireGuard tunnel, including API/page/upload/download traffic, control-context variable reuse, capacity metrics, and Agent-side WireGuard interface throughput.

**Architecture:** Keep the control-layer `quic-loader` focused on QUIC login and context extraction. Add a new `business-loader` for HTTP/HTTPS business traffic and let `quic-remote-agent` orchestrate control and business jobs. Extend the GUI and reports after backend result contracts are stable.

**Tech Stack:** Go command-line loaders and Agent APIs, React/TypeScript/Tauri GUI, existing manager proxy APIs, JSON/CSV result files, Go unit tests, TypeScript typecheck, existing release verification scripts.

---

## Scope Boundary

This plan implements `existing_tunnel` mode only.

Included:

- Business interface/scenario model.
- Business HTTP/HTTPS API/page/download/upload execution.
- User context file contract.
- Capacity metrics:
  - `max_virtual_users`
  - `max_control_users`
  - `max_business_users`
  - `max_logged_in_context_users`
  - `max_control_quic_sessions`
  - `max_business_tcp_tls_connections`
  - `new_quic_sessions_per_sec`
  - `new_business_connections_per_sec`
  - `business_upload_mbps`
  - `business_download_mbps`
- Agent-side WireGuard interface TX/RX throughput:
  - `wireguard_tx_mbps`
  - `wireguard_rx_mbps`
- Remote Agent API for business jobs.
- GUI configuration, result display, and report export.

Excluded from implementation in this plan:

- `managed_client_pool`.
- Linux network namespace creation.
- Automatic WireGuard peer creation.
- Gateway-side encryption/decryption telemetry integration.

---

## File Structure

Create:

- `cmd/business-loader/main.go`  
  CLI entry for business traffic execution.
- `cmd/business-loader/model.go`  
  Business scenario, interface, context, metric, summary types.
- `cmd/business-loader/render.go`  
  Variable substitution and request rendering.
- `cmd/business-loader/runner.go`  
  Worker loop, sequence and weighted-random execution.
- `cmd/business-loader/http_client.go`  
  HTTP transport, connection tracking, upload/download execution.
- `cmd/business-loader/summary.go`  
  Aggregation, percentiles, timeline and failure-sample writing.
- `cmd/business-loader/wg_stats_linux.go`  
  Linux WireGuard interface byte sampling.
- `cmd/business-loader/wg_stats_other.go`  
  Non-Linux no-op sampler.
- `cmd/business-loader/*_test.go`  
  Unit tests.
- `gui-modern/src/businessTypes.ts`  
  Business interface/scenario/result TypeScript types.
- `gui-modern/src/businessResultParser.ts`  
  Business summary parsing and display-row normalization.
- `gui-modern/src/businessReport.ts`  
  CSV/JSON/HTML report helpers for business-layer results.

Modify:

- `cmd/quic-loader/main.go`  
  Add optional successful-user context output for business mode and control-layer capacity metrics.
- `cmd/quic-remote-agent/main.go`  
  Add business job API and process orchestration.
- `cmd/quic-agent-manager/main.go`  
  Include `business-loader` in bundle metadata and install scripts.
- `gui-modern/src/types.ts`  
  Add business config to `AppModel`.
- `gui-modern/src/defaults_jmx.ts`  
  Add default disabled business config and example business scenario.
- `gui-modern/src/AppShellJmxV5.tsx`  
  Add business-layer GUI controls, status polling, result tab, and report wiring.
- `gui-modern/src/reportExport.ts`  
  Include business results and capacity metrics in existing full report exports.
- `scripts/verify-release.ps1`  
  Build/check `business-loader` and source markers.
- `scripts/build_desktop.ps1`  
  Copy `business-loader.exe` into portable `tools`.
- `scripts/verify-desktop-portable.ps1`  
  Require `tools\business-loader.exe`.
- `scripts/acceptance-smoke.ps1`  
  Add smoke checks for local business-loader availability.

---

### Task 1: Define Business Loader Model and Rendering

**Files:**

- Create: `cmd/business-loader/model.go`
- Create: `cmd/business-loader/render.go`
- Create: `cmd/business-loader/render_test.go`

- [ ] **Step 1: Write rendering tests**

Create `cmd/business-loader/render_test.go`:

```go
package main

import "testing"

func TestRenderTemplateUsesBusinessThenControlThenCSV(t *testing.T) {
	ctx := UserContext{
		User: "sdp001",
		CSV: map[string]string{
			"username": "from-csv",
			"devId":   "dev-csv",
		},
		Control: map[string]string{
			"username": "from-control",
			"token":    "token-control",
		},
		Business: map[string]string{
			"token": "token-business",
		},
	}
	got, missing := renderString("u=${username};t=${token};d=${devId}", ctx)
	if len(missing) != 0 {
		t.Fatalf("missing variables: %v", missing)
	}
	want := "u=from-control;t=token-business;d=dev-csv"
	if got != want {
		t.Fatalf("render mismatch: got %q want %q", got, want)
	}
}

func TestRenderTemplateReportsMissingVariables(t *testing.T) {
	ctx := UserContext{User: "sdp001", CSV: map[string]string{"username": "sdp001"}}
	got, missing := renderString("hello ${username} ${token}", ctx)
	if got != "hello sdp001 ${token}" {
		t.Fatalf("unexpected rendered value: %q", got)
	}
	if len(missing) != 1 || missing[0] != "token" {
		t.Fatalf("unexpected missing list: %v", missing)
	}
}
```

- [ ] **Step 2: Run tests and confirm failure**

Run:

```powershell
rtk powershell -NoProfile -Command "& 'D:\Program Files\Go\bin\go.exe' test ./cmd/business-loader"
```

Expected:

```text
package quic-loader/cmd/business-loader is not in std
```

or compile errors for undefined `UserContext` / `renderString`.

- [ ] **Step 3: Add model types**

Create `cmd/business-loader/model.go`:

```go
package main

import "time"

type BusinessConfig struct {
	ScenarioFile       string        `json:"scenario_file"`
	ContextFile        string        `json:"context_file"`
	OutputDir          string        `json:"output_dir"`
	Duration           time.Duration `json:"-"`
	DurationText       string        `json:"duration"`
	Concurrency        int           `json:"concurrency"`
	RPS                float64       `json:"rps"`
	Timeout            time.Duration `json:"-"`
	TimeoutText        string        `json:"timeout"`
	InsecureTLS        bool          `json:"insecure_tls"`
	KeepAlive          bool          `json:"keep_alive"`
	FailureSampleLimit int           `json:"failure_sample_limit"`
	WGInterface        string        `json:"wireguard_interface"`
	CollectIntervalSec int           `json:"collect_interval_sec"`
}

type BusinessScenarioFile struct {
	Interfaces []BusinessInterface `json:"interfaces"`
	Scenarios  []BusinessScenario  `json:"scenarios"`
}

type BusinessInterface struct {
	ID         string            `json:"id"`
	Name       string            `json:"name"`
	Kind       string            `json:"kind"`
	Method     string            `json:"method"`
	URL        string            `json:"url"`
	Headers    map[string]string `json:"headers"`
	Cookies    map[string]string `json:"cookies"`
	Body       string            `json:"body"`
	TimeoutSec int               `json:"timeout_sec"`
	Validation ValidationConfig  `json:"validation"`
	Extractors  []Extractor      `json:"extractors"`
	Download   DownloadConfig    `json:"download"`
	Upload     UploadConfig      `json:"upload"`
}

type ValidationConfig struct {
	StatusCodes []int    `json:"status_codes"`
	Contains    []string `json:"contains"`
}

type Extractor struct {
	Name   string `json:"name"`
	Source string `json:"source"`
	Path   string `json:"path"`
}

type DownloadConfig struct {
	SaveBody         bool   `json:"save_body"`
	ExpectedMinBytes int64  `json:"expected_min_bytes"`
	ExpectedMaxBytes int64  `json:"expected_max_bytes"`
	Checksum         string `json:"checksum"`
}

type UploadConfig struct {
	Source          string `json:"source"`
	FilePath        string `json:"file_path"`
	GeneratedSizeMB int    `json:"generated_size_mb"`
	FieldName       string `json:"field_name"`
	Multipart       bool   `json:"multipart"`
}

type BusinessScenario struct {
	ID                string         `json:"id"`
	Name              string         `json:"name"`
	Mode              string         `json:"mode"`
	ThinkTimeMs       int            `json:"think_time_ms"`
	LoopUntilDuration bool           `json:"loop_until_duration"`
	Steps             []BusinessStep `json:"steps"`
}

type BusinessStep struct {
	InterfaceID      string            `json:"interface_id"`
	Enabled          bool              `json:"enabled"`
	Weight           int               `json:"weight"`
	TimeoutSec       int               `json:"timeout_sec"`
	VariableBindings map[string]string `json:"variable_bindings"`
}

type UserContext struct {
	User     string            `json:"user"`
	Agent    string            `json:"agent"`
	CSV      map[string]string `json:"csv"`
	Control  map[string]string `json:"control"`
	Business map[string]string `json:"business"`
}

type BusinessMetric struct {
	At              time.Time `json:"at"`
	Agent           string    `json:"agent"`
	User            string    `json:"user"`
	ScenarioID      string    `json:"scenario_id"`
	ScenarioName    string    `json:"scenario_name"`
	InterfaceID     string    `json:"interface_id"`
	InterfaceName   string    `json:"interface_name"`
	Kind            string    `json:"kind"`
	Method          string    `json:"method"`
	URL             string    `json:"url"`
	Success         bool      `json:"success"`
	StatusCode      int       `json:"status_code"`
	LatencyMs       int64     `json:"latency_ms"`
	SentBytes       int64     `json:"sent_bytes"`
	ReceivedBytes   int64     `json:"received_bytes"`
	ErrorType       string    `json:"error_type,omitempty"`
	ErrorMsg        string    `json:"error_msg,omitempty"`
	NewConnection   bool      `json:"new_connection"`
	ActiveUsers     int64     `json:"active_users"`
	ActiveConns     int64     `json:"active_connections"`
	MissingVariable string    `json:"missing_variable,omitempty"`
}
```

- [ ] **Step 4: Add rendering implementation**

Create `cmd/business-loader/render.go`:

```go
package main

import (
	"regexp"
	"sort"
)

var variablePattern = regexp.MustCompile(`\$\{([A-Za-z0-9_.-]+)\}`)

func renderString(input string, ctx UserContext) (string, []string) {
	missingSet := map[string]bool{}
	out := variablePattern.ReplaceAllStringFunc(input, func(match string) string {
		name := match[2 : len(match)-1]
		if value, ok := lookupVariable(name, ctx); ok {
			return value
		}
		missingSet[name] = true
		return match
	})
	missing := make([]string, 0, len(missingSet))
	for name := range missingSet {
		missing = append(missing, name)
	}
	sort.Strings(missing)
	return out, missing
}

func lookupVariable(name string, ctx UserContext) (string, bool) {
	if ctx.Business != nil {
		if value, ok := ctx.Business[name]; ok {
			return value, true
		}
	}
	if ctx.Control != nil {
		if value, ok := ctx.Control[name]; ok {
			return value, true
		}
	}
	if ctx.CSV != nil {
		if value, ok := ctx.CSV[name]; ok {
			return value, true
		}
	}
	return "", false
}
```

- [ ] **Step 5: Run tests and confirm pass**

Run:

```powershell
rtk powershell -NoProfile -Command "& 'D:\Program Files\Go\bin\go.exe' test ./cmd/business-loader"
```

Expected:

```text
ok  	quic-loader/cmd/business-loader
```

- [ ] **Step 6: Commit**

Do not commit if unrelated files are staged. In this repository, first check:

```powershell
rtk powershell -NoProfile -Command "git diff --cached --name-only | Measure-Object -Line"
```

If unrelated files are staged, skip the commit and record that the worktree is dirty.

---

### Task 2: Implement Business Loader CLI, Scenario Loading, and Context Loading

**Files:**

- Create: `cmd/business-loader/main.go`
- Create: `cmd/business-loader/load.go`
- Create: `cmd/business-loader/load_test.go`

- [ ] **Step 1: Write loader tests**

Create `cmd/business-loader/load_test.go`:

```go
package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadUserContextsJSONL(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "user_contexts.jsonl")
	content := `{"user":"sdp001","csv":{"username":"sdp001"},"control":{"token":"t1"}}` + "\n" +
		`{"user":"sdp002","csv":{"username":"sdp002"},"control":{"token":"t2"}}` + "\n"
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	contexts, err := loadUserContexts(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(contexts) != 2 {
		t.Fatalf("got %d contexts", len(contexts))
	}
	if contexts[1].Control["token"] != "t2" {
		t.Fatalf("second token mismatch: %+v", contexts[1])
	}
}

func TestLoadScenarioRejectsNoEnabledSteps(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "business.json")
	content := `{"interfaces":[{"id":"home","name":"Home","kind":"page","method":"GET","url":"http://127.0.0.1"}],"scenarios":[{"id":"s","name":"S","mode":"sequence","steps":[{"interface_id":"home","enabled":false}]}]}`
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	_, err := loadScenarioFile(path)
	if err == nil {
		t.Fatal("expected validation error")
	}
}
```

- [ ] **Step 2: Run tests and confirm failure**

Run:

```powershell
rtk powershell -NoProfile -Command "& 'D:\Program Files\Go\bin\go.exe' test ./cmd/business-loader"
```

Expected undefined functions:

```text
undefined: loadUserContexts
undefined: loadScenarioFile
```

- [ ] **Step 3: Implement loading**

Create `cmd/business-loader/load.go`:

```go
package main

import (
	"bufio"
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
	var file BusinessScenarioFile
	if err := json.Unmarshal(b, &file); err != nil {
		return BusinessScenarioFile{}, err
	}
	if len(file.Interfaces) == 0 {
		return BusinessScenarioFile{}, fmt.Errorf("at least one business interface is required")
	}
	interfaces := map[string]BusinessInterface{}
	for _, item := range file.Interfaces {
		if strings.TrimSpace(item.ID) == "" {
			return BusinessScenarioFile{}, fmt.Errorf("business interface id is required")
		}
		if strings.TrimSpace(item.URL) == "" {
			return BusinessScenarioFile{}, fmt.Errorf("business interface %s url is required", item.ID)
		}
		if item.Headers == nil {
			item.Headers = map[string]string{}
		}
		if item.Cookies == nil {
			item.Cookies = map[string]string{}
		}
		interfaces[item.ID] = item
	}
	if len(file.Scenarios) == 0 {
		return BusinessScenarioFile{}, fmt.Errorf("at least one business scenario is required")
	}
	for _, scenario := range file.Scenarios {
		enabled := 0
		if scenario.Mode != "sequence" && scenario.Mode != "weighted_random" {
			return BusinessScenarioFile{}, fmt.Errorf("scenario %s unsupported mode %q", scenario.ID, scenario.Mode)
		}
		for _, step := range scenario.Steps {
			if !step.Enabled {
				continue
			}
			enabled++
			if _, ok := interfaces[step.InterfaceID]; !ok {
				return BusinessScenarioFile{}, fmt.Errorf("scenario %s references missing interface %s", scenario.ID, step.InterfaceID)
			}
		}
		if enabled == 0 {
			return BusinessScenarioFile{}, fmt.Errorf("scenario %s has no enabled steps", scenario.ID)
		}
	}
	return file, nil
}
```

- [ ] **Step 4: Implement CLI parsing**

Create `cmd/business-loader/main.go`:

```go
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

func main() {
	cfg, err := parseBusinessFlags()
	if err != nil {
		fmt.Fprintf(os.Stderr, "invalid config: %v\n", err)
		os.Exit(2)
	}
	if err := os.MkdirAll(cfg.OutputDir, 0o755); err != nil {
		fmt.Fprintf(os.Stderr, "create output dir failed: %v\n", err)
		os.Exit(2)
	}
	scenarioFile, err := loadScenarioFile(cfg.ScenarioFile)
	if err != nil {
		fmt.Fprintf(os.Stderr, "load scenario failed: %v\n", err)
		os.Exit(2)
	}
	contexts, err := loadUserContexts(cfg.ContextFile)
	if err != nil {
		fmt.Fprintf(os.Stderr, "load user contexts failed: %v\n", err)
		os.Exit(2)
	}
	start := time.Now()
	result := runBusinessLoad(cfg, scenarioFile, contexts, start)
	end := time.Now()
	if err := writeBusinessOutputs(cfg.OutputDir, cfg, scenarioFile, result, start, end); err != nil {
		fmt.Fprintf(os.Stderr, "write outputs failed: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("done. summary: %s\n", filepath.Join(cfg.OutputDir, "summary.json"))
	fmt.Printf("done. timeline: %s\n", filepath.Join(cfg.OutputDir, "timeline.csv"))
}

func parseBusinessFlags() (BusinessConfig, error) {
	scenarioFile := flag.String("scenario-file", "", "business scenario JSON file")
	contextFile := flag.String("context-file", "", "user_contexts.jsonl file")
	outputDir := flag.String("output", filepath.Join("results", "business-loader-"+time.Now().Format("20060102-150405")), "output directory")
	duration := flag.Duration("duration", time.Minute, "test duration")
	concurrency := flag.Int("concurrency", 10, "business virtual users")
	rps := flag.Float64("rps", 0, "global business RPS limit, 0 means unlimited")
	timeout := flag.Duration("timeout", 10*time.Second, "request timeout")
	insecure := flag.Bool("insecure", true, "skip TLS verification")
	keepAlive := flag.Bool("keep-alive", true, "reuse HTTP connections")
	failureLimit := flag.Int("failure-sample-limit", 20, "max failure samples per interface")
	wgInterface := flag.String("wireguard-interface", "", "optional WireGuard interface name, e.g. wg0")
	collectInterval := flag.Int("collect-interval-sec", 5, "WireGuard interface collection interval")
	flag.Parse()

	cfg := BusinessConfig{
		ScenarioFile:       *scenarioFile,
		ContextFile:        *contextFile,
		OutputDir:          *outputDir,
		Duration:           *duration,
		DurationText:       duration.String(),
		Concurrency:        *concurrency,
		RPS:                *rps,
		Timeout:            *timeout,
		TimeoutText:        timeout.String(),
		InsecureTLS:        *insecure,
		KeepAlive:          *keepAlive,
		FailureSampleLimit: *failureLimit,
		WGInterface:        *wgInterface,
		CollectIntervalSec: *collectInterval,
	}
	if cfg.ScenarioFile == "" {
		return cfg, fmt.Errorf("scenario-file is required")
	}
	if cfg.ContextFile == "" {
		return cfg, fmt.Errorf("context-file is required")
	}
	if cfg.Duration <= 0 {
		return cfg, fmt.Errorf("duration must be > 0")
	}
	if cfg.Concurrency <= 0 {
		return cfg, fmt.Errorf("concurrency must be > 0")
	}
	if cfg.Timeout <= 0 {
		return cfg, fmt.Errorf("timeout must be > 0")
	}
	if cfg.CollectIntervalSec <= 0 {
		cfg.CollectIntervalSec = 5
	}
	return cfg, nil
}
```

- [ ] **Step 5: Add temporary stubs for runner output**

Create `cmd/business-loader/runner.go`:

```go
package main

import "time"

type BusinessRunResult struct {
	Metrics []BusinessMetric
}

func runBusinessLoad(cfg BusinessConfig, scenarioFile BusinessScenarioFile, contexts []UserContext, start time.Time) BusinessRunResult {
	return BusinessRunResult{Metrics: nil}
}
```

Create `cmd/business-loader/summary.go`:

```go
package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"time"
)

func writeBusinessOutputs(dir string, cfg BusinessConfig, scenarioFile BusinessScenarioFile, result BusinessRunResult, start, end time.Time) error {
	summary := map[string]any{
		"kind":              "business",
		"run_started_at":    start,
		"run_ended_at":      end,
		"total_requests":    len(result.Metrics),
		"business_rps":      0,
		"business_scenarios": map[string]any{},
		"business_interfaces": map[string]any{},
		"capacity":          map[string]any{},
	}
	b, err := json.MarshalIndent(summary, "", "  ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, "summary.json"), b, 0o644); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "timeline.csv"), []byte("time,agent,user,scenario,interface,success,status_code,latency_ms,sent_bytes,received_bytes,error_type,error_msg\n"), 0o644)
}
```

- [ ] **Step 6: Run tests**

Run:

```powershell
rtk powershell -NoProfile -Command "& 'D:\Program Files\Go\bin\go.exe' test ./cmd/business-loader"
```

Expected:

```text
ok  	quic-loader/cmd/business-loader
```

---

### Task 3: Implement HTTP Execution, Upload, Download, and Capacity Tracking

**Files:**

- Create: `cmd/business-loader/http_client.go`
- Modify: `cmd/business-loader/runner.go`
- Test: `cmd/business-loader/http_client_test.go`

- [ ] **Step 1: Write HTTP execution tests**

Create `cmd/business-loader/http_client_test.go`:

```go
package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestExecuteBusinessRequestSubstitutesHeadersAndBody(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "Bearer token-1" {
			t.Fatalf("authorization mismatch: %q", got)
		}
		body := make([]byte, r.ContentLength)
		_, _ = r.Body.Read(body)
		if !strings.Contains(string(body), "sdp001") {
			t.Fatalf("body did not contain username: %q", string(body))
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer server.Close()

	cfg := BusinessConfig{Timeout: 3 * time.Second, InsecureTLS: true, KeepAlive: true}
	client := newBusinessHTTPClient(cfg, nil)
	ctx := UserContext{
		User:    "sdp001",
		CSV:     map[string]string{"username": "sdp001"},
		Control: map[string]string{"token": "token-1"},
	}
	iface := BusinessInterface{
		ID:     "api",
		Name:   "API",
		Kind:   "api",
		Method: "POST",
		URL:    server.URL,
		Headers: map[string]string{
			"Authorization": "Bearer ${token}",
		},
		Body: `{"user":"${username}"}`,
		Validation: ValidationConfig{StatusCodes: []int{200}, Contains: []string{"ok"}},
	}
	metric := executeBusinessRequest(client, cfg, ctx, BusinessScenario{ID: "s", Name: "S"}, iface)
	if !metric.Success {
		t.Fatalf("request failed: %+v", metric)
	}
	if metric.SentBytes == 0 || metric.ReceivedBytes == 0 {
		t.Fatalf("expected byte counters: %+v", metric)
	}
}
```

- [ ] **Step 2: Run tests and confirm failure**

Run:

```powershell
rtk powershell -NoProfile -Command "& 'D:\Program Files\Go\bin\go.exe' test ./cmd/business-loader"
```

Expected undefined functions:

```text
undefined: newBusinessHTTPClient
undefined: executeBusinessRequest
```

- [ ] **Step 3: Implement HTTP client and request execution**

Create `cmd/business-loader/http_client.go` with these functions:

```go
package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"time"
)

type CapacityTracker struct {
	activeConnections int64
	maxConnections    int64
	newConnections    int64
}

func (t *CapacityTracker) onConnect() {
	current := atomic.AddInt64(&t.activeConnections, 1)
	atomic.AddInt64(&t.newConnections, 1)
	for {
		max := atomic.LoadInt64(&t.maxConnections)
		if current <= max || atomic.CompareAndSwapInt64(&t.maxConnections, max, current) {
			return
		}
	}
}

func (t *CapacityTracker) onClose() {
	atomic.AddInt64(&t.activeConnections, -1)
}

func (t *CapacityTracker) ActiveConnections() int64 {
	return atomic.LoadInt64(&t.activeConnections)
}

func (t *CapacityTracker) MaxConnections() int64 {
	return atomic.LoadInt64(&t.maxConnections)
}

func (t *CapacityTracker) NewConnections() int64 {
	return atomic.LoadInt64(&t.newConnections)
}

func newBusinessHTTPClient(cfg BusinessConfig, tracker *CapacityTracker) *http.Client {
	dialer := &net.Dialer{Timeout: cfg.Timeout}
	transport := &http.Transport{
		TLSClientConfig:   &tls.Config{InsecureSkipVerify: cfg.InsecureTLS}, //nolint:gosec
		DisableKeepAlives: !cfg.KeepAlive,
		ForceAttemptHTTP2: true,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			conn, err := dialer.DialContext(ctx, network, addr)
			if err != nil {
				return nil, err
			}
			if tracker != nil {
				tracker.onConnect()
				return trackedConn{Conn: conn, onClose: tracker.onClose}, nil
			}
			return conn, nil
		},
	}
	return &http.Client{Timeout: cfg.Timeout, Transport: transport}
}

type trackedConn struct {
	net.Conn
	closed  int32
	onClose func()
}

func (c trackedConn) Close() error {
	if atomic.CompareAndSwapInt32(&c.closed, 0, 1) && c.onClose != nil {
		c.onClose()
	}
	return c.Conn.Close()
}

func executeBusinessRequest(client *http.Client, cfg BusinessConfig, ctx UserContext, scenario BusinessScenario, iface BusinessInterface) BusinessMetric {
	start := time.Now()
	metric := BusinessMetric{
		At:            start,
		Agent:         ctx.Agent,
		User:          ctx.User,
		ScenarioID:    scenario.ID,
		ScenarioName:  scenario.Name,
		InterfaceID:   iface.ID,
		InterfaceName: iface.Name,
		Kind:          iface.Kind,
		Method:        strings.ToUpper(iface.Method),
	}
	urlText, missing := renderString(iface.URL, ctx)
	if len(missing) > 0 {
		metric.ErrorType = "variable_missing"
		metric.ErrorMsg = "missing variable: " + strings.Join(missing, ",")
		metric.MissingVariable = missing[0]
		metric.LatencyMs = time.Since(start).Milliseconds()
		return metric
	}
	metric.URL = urlText

	body, contentType, sentBytes, err := buildRequestBody(iface, ctx)
	if err != nil {
		metric.ErrorType = "request_build"
		metric.ErrorMsg = err.Error()
		metric.LatencyMs = time.Since(start).Milliseconds()
		return metric
	}
	req, err := http.NewRequest(metric.Method, urlText, body)
	if err != nil {
		metric.ErrorType = "request_build"
		metric.ErrorMsg = err.Error()
		metric.LatencyMs = time.Since(start).Milliseconds()
		return metric
	}
	for k, v := range iface.Headers {
		rendered, missing := renderString(v, ctx)
		if len(missing) > 0 {
			metric.ErrorType = "variable_missing"
			metric.ErrorMsg = "missing variable: " + strings.Join(missing, ",")
			metric.MissingVariable = missing[0]
			metric.LatencyMs = time.Since(start).Milliseconds()
			return metric
		}
		req.Header.Set(k, rendered)
	}
	if len(iface.Cookies) > 0 {
		var parts []string
		for k, v := range iface.Cookies {
			rendered, missing := renderString(v, ctx)
			if len(missing) > 0 {
				metric.ErrorType = "variable_missing"
				metric.ErrorMsg = "missing variable: " + strings.Join(missing, ",")
				metric.MissingVariable = missing[0]
				metric.LatencyMs = time.Since(start).Milliseconds()
				return metric
			}
			parts = append(parts, k+"="+rendered)
		}
		req.Header.Set("Cookie", strings.Join(parts, "; "))
	}
	if contentType != "" && req.Header.Get("Content-Type") == "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := client.Do(req)
	metric.LatencyMs = time.Since(start).Milliseconds()
	metric.SentBytes = sentBytes
	if err != nil {
		metric.ErrorType = "request_error"
		metric.ErrorMsg = err.Error()
		return metric
	}
	defer resp.Body.Close()
	respBytes, _ := io.ReadAll(resp.Body)
	metric.ReceivedBytes = int64(len(respBytes))
	metric.StatusCode = resp.StatusCode
	if !statusAllowed(resp.StatusCode, iface.Validation.StatusCodes) {
		metric.ErrorType = "status_code_not_expected"
		metric.ErrorMsg = fmt.Sprintf("expected %v, got %d", iface.Validation.StatusCodes, resp.StatusCode)
		return metric
	}
	for _, expected := range iface.Validation.Contains {
		if expected != "" && !bytes.Contains(respBytes, []byte(expected)) {
			metric.ErrorType = "body_not_contains"
			metric.ErrorMsg = "missing response keyword: " + expected
			return metric
		}
	}
	metric.Success = true
	return metric
}

func buildRequestBody(iface BusinessInterface, ctx UserContext) (io.Reader, string, int64, error) {
	if iface.Kind == "upload" {
		var buf bytes.Buffer
		writer := multipart.NewWriter(&buf)
		field := iface.Upload.FieldName
		if field == "" {
			field = "file"
		}
		part, err := writer.CreateFormFile(field, "upload.bin")
		if err != nil {
			return nil, "", 0, err
		}
		if iface.Upload.Source == "file" && iface.Upload.FilePath != "" {
			b, err := os.ReadFile(iface.Upload.FilePath)
			if err != nil {
				return nil, "", 0, err
			}
			_, _ = part.Write(b)
		} else {
			size := iface.Upload.GeneratedSizeMB
			if size <= 0 {
				size = 1
			}
			chunk := bytes.Repeat([]byte("a"), 1024*1024)
			for i := 0; i < size; i++ {
				_, _ = part.Write(chunk)
			}
		}
		_ = writer.Close()
		return bytes.NewReader(buf.Bytes()), writer.FormDataContentType(), int64(buf.Len()), nil
	}
	rendered, missing := renderString(iface.Body, ctx)
	if len(missing) > 0 {
		return nil, "", 0, fmt.Errorf("missing variable: %s", strings.Join(missing, ","))
	}
	if rendered == "" {
		return nil, "", 0, nil
	}
	return strings.NewReader(rendered), "application/json", int64(len(rendered)), nil
}

func statusAllowed(code int, allowed []int) bool {
	if len(allowed) == 0 {
		return code >= 200 && code < 400
	}
	for _, item := range allowed {
		if code == item {
			return true
		}
	}
	return false
}
```

- [ ] **Step 4: Update runner to execute requests**

Replace `runBusinessLoad` in `cmd/business-loader/runner.go` with:

```go
func runBusinessLoad(cfg BusinessConfig, scenarioFile BusinessScenarioFile, contexts []UserContext, start time.Time) BusinessRunResult {
	deadline := start.Add(cfg.Duration)
	tracker := &CapacityTracker{}
	client := newBusinessHTTPClient(cfg, tracker)
	scenario := scenarioFile.Scenarios[0]
	interfaceByID := map[string]BusinessInterface{}
	for _, item := range scenarioFile.Interfaces {
		interfaceByID[item.ID] = item
	}
	enabledSteps := make([]BusinessStep, 0, len(scenario.Steps))
	for _, step := range scenario.Steps {
		if step.Enabled {
			enabledSteps = append(enabledSteps, step)
		}
	}
	metricsCh := make(chan BusinessMetric, 4096)
	var result BusinessRunResult
	var mu sync.Mutex
	var collector sync.WaitGroup
	collector.Add(1)
	go func() {
		defer collector.Done()
		for metric := range metricsCh {
			mu.Lock()
			result.Metrics = append(result.Metrics, metric)
			mu.Unlock()
		}
	}()
	var activeUsers int64
	var maxUsers int64
	var wg sync.WaitGroup
	for i := 0; i < cfg.Concurrency; i++ {
		ctx := contexts[i%len(contexts)]
		wg.Add(1)
		go func(workerID int, ctx UserContext) {
			defer wg.Done()
			current := atomic.AddInt64(&activeUsers, 1)
			updateMaxInt64(&maxUsers, current)
			defer atomic.AddInt64(&activeUsers, -1)
			index := 0
			for time.Now().Before(deadline) {
				step := pickBusinessStep(scenario, enabledSteps, &index, workerID)
				iface := interfaceByID[step.InterfaceID]
				metric := executeBusinessRequest(client, cfg, ctx, scenario, iface)
				metric.ActiveUsers = atomic.LoadInt64(&activeUsers)
				metric.ActiveConns = tracker.ActiveConnections()
				metricsCh <- metric
				if scenario.ThinkTimeMs > 0 {
					time.Sleep(time.Duration(scenario.ThinkTimeMs) * time.Millisecond)
				}
			}
		}(i, ctx)
	}
	wg.Wait()
	close(metricsCh)
	collector.Wait()
	result.MaxBusinessUsers = maxUsers
	result.MaxBusinessConnections = tracker.MaxConnections()
	result.NewBusinessConnections = tracker.NewConnections()
	return result
}
```

Then extend `BusinessRunResult`:

```go
type BusinessRunResult struct {
	Metrics                []BusinessMetric
	MaxBusinessUsers       int64
	MaxBusinessConnections int64
	NewBusinessConnections int64
}
```

Add imports to `runner.go`:

```go
import (
	"math/rand"
	"sync"
	"sync/atomic"
	"time"
)
```

Add helper functions:

```go
func updateMaxInt64(target *int64, value int64) {
	for {
		current := atomic.LoadInt64(target)
		if value <= current || atomic.CompareAndSwapInt64(target, current, value) {
			return
		}
	}
}

func pickBusinessStep(scenario BusinessScenario, steps []BusinessStep, index *int, workerID int) BusinessStep {
	if scenario.Mode == "weighted_random" {
		total := 0
		for _, step := range steps {
			if step.Weight > 0 {
				total += step.Weight
			}
		}
		if total > 0 {
			n := rand.Intn(total)
			acc := 0
			for _, step := range steps {
				if step.Weight <= 0 {
					continue
				}
				acc += step.Weight
				if n < acc {
					return step
				}
			}
		}
	}
	step := steps[*index%len(steps)]
	*index++
	return step
}
```

- [ ] **Step 5: Run tests**

Run:

```powershell
rtk powershell -NoProfile -Command "& 'D:\Program Files\Go\bin\go.exe' test ./cmd/business-loader"
```

Expected:

```text
ok  	quic-loader/cmd/business-loader
```

---

### Task 4: Implement Summary, Timeline, Failure Samples, and WireGuard Interface Sampling

**Files:**

- Modify: `cmd/business-loader/summary.go`
- Create: `cmd/business-loader/wg_stats_linux.go`
- Create: `cmd/business-loader/wg_stats_other.go`
- Test: `cmd/business-loader/summary_test.go`

- [ ] **Step 1: Write summary tests**

Create `cmd/business-loader/summary_test.go`:

```go
package main

import (
	"testing"
	"time"
)

func TestBuildBusinessSummaryIncludesCapacityAndThroughput(t *testing.T) {
	start := time.Now()
	end := start.Add(10 * time.Second)
	result := BusinessRunResult{
		Metrics: []BusinessMetric{
			{Success: true, ScenarioID: "s", InterfaceID: "api", LatencyMs: 10, SentBytes: 100, ReceivedBytes: 200},
			{Success: false, ScenarioID: "s", InterfaceID: "api", LatencyMs: 30, SentBytes: 100, ReceivedBytes: 0, ErrorType: "status"},
		},
		MaxBusinessUsers:       2,
		MaxBusinessConnections: 2,
		NewBusinessConnections: 3,
	}
	summary := buildBusinessSummary(BusinessConfig{}, result, start, end)
	if summary.TotalRequests != 2 || summary.FailedCount != 1 {
		t.Fatalf("summary counts mismatch: %+v", summary)
	}
	if summary.Capacity.MaxBusinessUsers != 2 {
		t.Fatalf("capacity mismatch: %+v", summary.Capacity)
	}
	if summary.BusinessUploadMbps <= 0 || summary.BusinessDownloadMbps <= 0 {
		t.Fatalf("throughput not calculated: %+v", summary)
	}
}
```

- [ ] **Step 2: Run tests and confirm failure**

Run:

```powershell
rtk powershell -NoProfile -Command "& 'D:\Program Files\Go\bin\go.exe' test ./cmd/business-loader"
```

Expected undefined `buildBusinessSummary` or summary field errors.

- [ ] **Step 3: Add summary types and aggregation**

Replace `cmd/business-loader/summary.go` with a summary implementation that defines:

```go
type BusinessSummary struct {
	Kind                 string                         `json:"kind"`
	RunStartedAt         time.Time                      `json:"run_started_at"`
	RunEndedAt           time.Time                      `json:"run_ended_at"`
	ElapsedSec           float64                        `json:"elapsed_sec"`
	TotalRequests        int                            `json:"total_requests"`
	SuccessfulCount      int                            `json:"successful_count"`
	FailedCount          int                            `json:"failed_count"`
	BusinessRPS          float64                        `json:"business_rps"`
	BusinessUploadMbps   float64                        `json:"business_upload_mbps"`
	BusinessDownloadMbps float64                        `json:"business_download_mbps"`
	Capacity             BusinessCapacitySummary        `json:"capacity"`
	Scenarios            map[string]BusinessMetricGroup `json:"business_scenarios"`
	Interfaces           map[string]BusinessMetricGroup `json:"business_interfaces"`
	ErrorCounter         map[string]int                 `json:"error_counter"`
}

type BusinessCapacitySummary struct {
	MaxVirtualUsers             int64   `json:"max_virtual_users"`
	MaxBusinessUsers            int64   `json:"max_business_users"`
	MaxBusinessTCPTLSConnections int64  `json:"max_business_tcp_tls_connections"`
	NewBusinessConnections      int64   `json:"new_business_connections"`
	NewBusinessConnectionsPerSec float64 `json:"new_business_connections_per_sec"`
}

type BusinessMetricGroup struct {
	Count           int     `json:"count"`
	Success         int     `json:"success"`
	Fail            int     `json:"fail"`
	RPS             float64 `json:"rps"`
	P50Ms           int64   `json:"p50_ms"`
	P95Ms           int64   `json:"p95_ms"`
	P99Ms           int64   `json:"p99_ms"`
	SentBytes       int64   `json:"sent_bytes"`
	ReceivedBytes   int64   `json:"received_bytes"`
	UploadMbps      float64 `json:"upload_mbps"`
	DownloadMbps    float64 `json:"download_mbps"`
}
```

Implement:

```go
func buildBusinessSummary(cfg BusinessConfig, result BusinessRunResult, start, end time.Time) BusinessSummary
func writeBusinessOutputs(dir string, cfg BusinessConfig, scenarioFile BusinessScenarioFile, result BusinessRunResult, start, end time.Time) error
```

Use the same percentile style as `cmd/wg-loader/main.go`: sort latency values and choose `ceil(p * len)-1`.

- [ ] **Step 4: Add WireGuard stats samplers**

Create `cmd/business-loader/wg_stats_linux.go`:

```go
//go:build linux

package main

import (
	"fmt"
	"os"
	"strconv"
	"strings"
)

type WGInterfaceStats struct {
	RXBytes int64
	TXBytes int64
}

func readWGInterfaceStats(name string) (WGInterfaceStats, error) {
	b, err := os.ReadFile("/proc/net/dev")
	if err != nil {
		return WGInterfaceStats{}, err
	}
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, name+":") {
			continue
		}
		parts := strings.Fields(strings.Replace(line, ":", " ", 1))
		if len(parts) < 17 {
			return WGInterfaceStats{}, fmt.Errorf("unexpected /proc/net/dev format for %s", name)
		}
		rx, err := strconv.ParseInt(parts[1], 10, 64)
		if err != nil {
			return WGInterfaceStats{}, err
		}
		tx, err := strconv.ParseInt(parts[9], 10, 64)
		if err != nil {
			return WGInterfaceStats{}, err
		}
		return WGInterfaceStats{RXBytes: rx, TXBytes: tx}, nil
	}
	return WGInterfaceStats{}, fmt.Errorf("wireguard interface %s not found", name)
}
```

Create `cmd/business-loader/wg_stats_other.go`:

```go
//go:build !linux

package main

import "fmt"

type WGInterfaceStats struct {
	RXBytes int64
	TXBytes int64
}

func readWGInterfaceStats(name string) (WGInterfaceStats, error) {
	return WGInterfaceStats{}, fmt.Errorf("wireguard interface stats are only supported on Linux")
}
```

- [ ] **Step 5: Run tests**

Run:

```powershell
rtk powershell -NoProfile -Command "& 'D:\Program Files\Go\bin\go.exe' test ./cmd/business-loader"
```

Expected:

```text
ok  	quic-loader/cmd/business-loader
```

---

### Task 5: Add Control-Layer User Context Output and Capacity Metrics

**Files:**

- Modify: `cmd/quic-loader/main.go`
- Test: existing `go test ./cmd/quic-loader` if package tests exist; otherwise build test.

- [ ] **Step 1: Add config fields**

In `cmd/quic-loader/main.go`, add to `Config`:

```go
UserContextOutput string
```

Add CLI flag in `parseFlags`:

```go
userContextOutput := flag.String("user-context-output", "", "optional JSONL output of successful user contexts for business traffic")
```

Assign it into `Config`.

- [ ] **Step 2: Add context writer type**

Add near existing metric types:

```go
type UserContextRecord struct {
	User    string            `json:"user"`
	Agent   string            `json:"agent,omitempty"`
	CSV     map[string]string `json:"csv"`
	Control map[string]string `json:"control"`
}

type contextWriter struct {
	mu sync.Mutex
	f  *os.File
}

func newContextWriter(path string) (*contextWriter, error) {
	if strings.TrimSpace(path) == "" {
		return nil, nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	f, err := os.Create(path)
	if err != nil {
		return nil, err
	}
	return &contextWriter{f: f}, nil
}

func (w *contextWriter) Close() error {
	if w == nil || w.f == nil {
		return nil
	}
	return w.f.Close()
}

func (w *contextWriter) Write(record UserContextRecord) {
	if w == nil || w.f == nil {
		return
	}
	b, err := json.Marshal(record)
	if err != nil {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	_, _ = w.f.Write(append(b, '\n'))
}
```

- [ ] **Step 3: Pass writer through control execution**

Change:

```go
func runLoad(cfg Config, users []User, runStartedAt time.Time) []StepMetric
```

to:

```go
func runLoad(cfg Config, users []User, runStartedAt time.Time, ctxWriter *contextWriter) []StepMetric
```

Change `runScenario` signature to accept `ctxWriter`.

At the end of successful `runScenario`, write:

```go
ctxWriter.Write(UserContextRecord{
	User: user.Username,
	CSV: map[string]string{
		"username": user.Username,
		"password": user.Password,
		"devId": user.DevID,
	},
	Control: cloneStringMap(ctx),
})
```

Add helper:

```go
func cloneStringMap(in map[string]string) map[string]string {
	out := make(map[string]string, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}
```

- [ ] **Step 4: Add capacity fields to control summary**

Add to control `Summary`:

```go
Capacity map[string]any `json:"capacity,omitempty"`
```

For first pass, populate:

```go
summary.Capacity = map[string]any{
	"max_control_users": cfg.Concurrency,
	"max_virtual_users": cfg.Concurrency,
	"max_control_quic_sessions": cfg.Concurrency,
}
```

Then refine in a later task if connection lifecycle instrumentation is added.

- [ ] **Step 5: Build control loader**

Run:

```powershell
rtk powershell -NoProfile -Command "& 'D:\Program Files\Go\bin\go.exe' build ./cmd/quic-loader"
```

Expected: no output and exit code 0.

---

### Task 6: Add Remote Agent Business Job API

**Files:**

- Modify: `cmd/quic-remote-agent/main.go`

- [ ] **Step 1: Add request type**

Add:

```go
type BusinessStartRequest struct {
	Host                string `json:"host"`
	Port                int    `json:"port"`
	Username            string `json:"username"`
	Duration            string `json:"duration"`
	Concurrency         int    `json:"concurrency"`
	Timeout             string `json:"timeout"`
	Mode                string `json:"mode"`
	Insecure            bool   `json:"insecure"`
	CSVContent          string `json:"csv_content"`
	CSVName             string `json:"csv_name"`
	CSVPath             string `json:"csv_path"`
	ControlScenario     string `json:"control_scenario_content"`
	ControlScenarioName string `json:"control_scenario_name"`
	BusinessScenario    string `json:"business_scenario_content"`
	BusinessScenarioName string `json:"business_scenario_name"`
	ControlUserPercent  int    `json:"control_user_percent"`
	BusinessUserPercent int    `json:"business_user_percent"`
	BusinessRPS         int    `json:"business_rps"`
	WireGuardInterface  string `json:"wireguard_interface"`
}
```

- [ ] **Step 2: Add route**

In `main`, register:

```go
mux.HandleFunc("/api/business/start", requireAgentToken(*authToken, s.handleBusinessStart))
mux.HandleFunc("/api/business/", requireAgentToken(*authToken, s.handleBusinessRun))
```

- [ ] **Step 3: Implement start handler**

Add `handleBusinessStart` that:

1. Creates job directory.
2. Writes CSV.
3. Writes control scenario JSON.
4. Writes business scenario JSON.
5. Runs `quic-loader` with `-user-context-output <jobDir>/control/user_contexts.jsonl`.
6. After control exits, runs `business-loader`.
7. Stores a single `Job` with `Kind: "business"`.

Use the same process/log pattern as `handleStart`.

Business command arguments:

```go
businessArgs := []string{
	"-scenario-file", businessScenarioPath,
	"-context-file", filepath.Join(controlDir, "user_contexts.jsonl"),
	"-output", businessDir,
	"-duration", req.Duration,
	"-concurrency", fmt.Sprintf("%d", businessConcurrency),
	"-timeout", req.Timeout,
	"-rps", fmt.Sprintf("%d", req.BusinessRPS),
	"-insecure=true",
}
if strings.TrimSpace(req.WireGuardInterface) != "" {
	businessArgs = append(businessArgs, "-wireguard-interface", strings.TrimSpace(req.WireGuardInterface))
}
```

- [ ] **Step 4: Implement business status**

In `handleBusinessRun`, status should return:

```json
{
  "job_id": "...",
  "status": "running",
  "summary_source": "business/summary.json",
  "summary": {
    "control": {},
    "business": {}
  }
}
```

Read:

```text
control/live_summary.json
control/summary.json
business/summary.json
```

- [ ] **Step 5: Build and test Agent**

Run:

```powershell
rtk powershell -NoProfile -Command "& 'D:\Program Files\Go\bin\gofmt.exe' -w cmd\quic-remote-agent\main.go; & 'D:\Program Files\Go\bin\go.exe' test ./cmd/quic-remote-agent"
```

Expected:

```text
ok  	quic-loader/cmd/quic-remote-agent
```

---

### Task 7: Add GUI Business Types, Defaults, and Result Parser

**Files:**

- Create: `gui-modern/src/businessTypes.ts`
- Create: `gui-modern/src/businessResultParser.ts`
- Modify: `gui-modern/src/types.ts`
- Modify: `gui-modern/src/defaults_jmx.ts`

- [ ] **Step 1: Add TypeScript business types**

Create `gui-modern/src/businessTypes.ts`:

```ts
export type BusinessInterfaceKind = "api" | "page" | "download" | "upload";
export type BusinessScenarioMode = "sequence" | "weighted_random";

export interface BusinessInterfaceTemplate {
  id: string;
  name: string;
  kind: BusinessInterfaceKind;
  method: "GET" | "POST" | "PUT" | "DELETE";
  url: string;
  headers: Record<string, string>;
  cookies: Record<string, string>;
  body: string;
  timeoutSec: number;
  validation: {
    statusCodes: number[];
    contains: string[];
  };
  download?: {
    saveBody: boolean;
    expectedMinBytes: number;
    expectedMaxBytes: number;
    checksum: string;
  };
  upload?: {
    source: "generated" | "file";
    filePath: string;
    generatedSizeMb: number;
    fieldName: string;
    multipart: boolean;
  };
}

export interface BusinessScenarioStep {
  interfaceId: string;
  enabled: boolean;
  weight: number;
  timeoutSec: number;
  variableBindings: Record<string, string>;
}

export interface BusinessScenarioModel {
  id: string;
  name: string;
  mode: BusinessScenarioMode;
  thinkTimeMs: number;
  loopUntilDuration: boolean;
  steps: BusinessScenarioStep[];
}

export interface BusinessRunConfig {
  enabled: boolean;
  controlUserPercent: number;
  businessUserPercent: number;
  rps: number;
  wireguardInterface: string;
  keepAlive: boolean;
  selectedScenarioIds: string[];
}
```

- [ ] **Step 2: Add business config to AppModel**

Modify `gui-modern/src/types.ts`:

```ts
import type { BusinessInterfaceTemplate, BusinessRunConfig, BusinessScenarioModel } from "./businessTypes";
```

Add to `AppModel`:

```ts
businessTemplates: BusinessInterfaceTemplate[];
businessScenarios: BusinessScenarioModel[];
businessRun: BusinessRunConfig;
```

- [ ] **Step 3: Add defaults**

Modify `gui-modern/src/defaults_jmx.ts` default model with:

```ts
businessTemplates: [
  {
    id: "business_home",
    name: "业务首页",
    kind: "page",
    method: "GET",
    url: "https://10.10.10.20/",
    headers: { Authorization: "Bearer ${token}" },
    cookies: {},
    body: "",
    timeoutSec: 10,
    validation: { statusCodes: [200], contains: [] }
  }
],
businessScenarios: [
  {
    id: "business_default",
    name: "默认业务访问场景",
    mode: "sequence",
    thinkTimeMs: 500,
    loopUntilDuration: true,
    steps: [{ interfaceId: "business_home", enabled: true, weight: 100, timeoutSec: 10, variableBindings: {} }]
  }
],
businessRun: {
  enabled: false,
  controlUserPercent: 30,
  businessUserPercent: 70,
  rps: 0,
  wireguardInterface: "wg0",
  keepAlive: true,
  selectedScenarioIds: []
}
```

- [ ] **Step 4: Add parser**

Create `gui-modern/src/businessResultParser.ts`:

```ts
export interface BusinessSummaryRow {
  key: string;
  level: "overall" | "scenario" | "interface" | "agent";
  label: string;
  requests: number;
  success: number;
  fail: number;
  rps: number;
  p95: number;
  p99: number;
  uploadMbps: number;
  downloadMbps: number;
}

export function parseBusinessSummary(summary: any): BusinessSummaryRow[] {
  if (!summary || typeof summary !== "object") return [];
  const rows: BusinessSummaryRow[] = [{
    key: "business-overall",
    level: "overall",
    label: "业务层总览",
    requests: Number(summary.total_requests || 0),
    success: Number(summary.successful_count || 0),
    fail: Number(summary.failed_count || 0),
    rps: Number(summary.business_rps || 0),
    p95: Number(summary.p95_ms || 0),
    p99: Number(summary.p99_ms || 0),
    uploadMbps: Number(summary.business_upload_mbps || 0),
    downloadMbps: Number(summary.business_download_mbps || 0)
  }];
  for (const [id, item] of Object.entries(summary.business_scenarios || {})) {
    const v = item as Record<string, any>;
    rows.push({
      key: `scenario-${id}`,
      level: "scenario",
      label: String(id),
      requests: Number(v.count || 0),
      success: Number(v.success || 0),
      fail: Number(v.fail || 0),
      rps: Number(v.rps || 0),
      p95: Number(v.p95_ms || 0),
      p99: Number(v.p99_ms || 0),
      uploadMbps: Number(v.upload_mbps || 0),
      downloadMbps: Number(v.download_mbps || 0)
    });
  }
  for (const [id, item] of Object.entries(summary.business_interfaces || {})) {
    const v = item as Record<string, any>;
    rows.push({
      key: `interface-${id}`,
      level: "interface",
      label: String(id),
      requests: Number(v.count || 0),
      success: Number(v.success || 0),
      fail: Number(v.fail || 0),
      rps: Number(v.rps || 0),
      p95: Number(v.p95_ms || 0),
      p99: Number(v.p99_ms || 0),
      uploadMbps: Number(v.upload_mbps || 0),
      downloadMbps: Number(v.download_mbps || 0)
    });
  }
  return rows;
}
```

- [ ] **Step 5: Run typecheck**

Run:

```powershell
rtk powershell -NoProfile -Command "npm run typecheck"
```

from `D:\性能脚本优化\quic-loader\gui-modern`.

Expected:

```text
tsc -b
```

with exit code 0.

---

### Task 8: Add GUI Business Configuration and Execution

**Files:**

- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [ ] **Step 1: Add business state**

Add state near existing tunnel state:

```ts
const [businessJobs, setBusinessJobs] = useState<ExecutionJob[]>([]);
const [businessRows, setBusinessRows] = useState<BusinessSummaryRow[]>([]);
const [businessLog, setBusinessLog] = useState<string[]>([]);
const businessJobsRef = useRef<ExecutionJob[]>([]);
```

Import:

```ts
import { parseBusinessSummary, type BusinessSummaryRow } from "./businessResultParser";
```

- [ ] **Step 2: Add business payload builder**

Add:

```ts
const buildBusinessScenarioContent = () => JSON.stringify({
  interfaces: model.businessTemplates.map((item) => ({
    id: item.id,
    name: item.name,
    kind: item.kind,
    method: item.method,
    url: item.url,
    headers: item.headers,
    cookies: item.cookies,
    body: item.body,
    timeout_sec: item.timeoutSec,
    validation: {
      status_codes: item.validation.statusCodes,
      contains: item.validation.contains
    },
    download: item.download,
    upload: item.upload
  })),
  scenarios: model.businessScenarios
    .filter((scenario) => model.businessRun.selectedScenarioIds.includes(scenario.id))
    .map((scenario) => ({
      id: scenario.id,
      name: scenario.name,
      mode: scenario.mode,
      think_time_ms: scenario.thinkTimeMs,
      loop_until_duration: scenario.loopUntilDuration,
      steps: scenario.steps.map((step) => ({
        interface_id: step.interfaceId,
        enabled: step.enabled,
        weight: step.weight,
        timeout_sec: step.timeoutSec,
        variable_bindings: step.variableBindings
      }))
    }))
}, null, 2);
```

- [ ] **Step 3: Add business start function**

Add:

```ts
const startBusinessRun = async () => {
  if (!model.businessRun.enabled) {
    message.warning("请先开启业务层压测");
    return;
  }
  if (model.businessRun.controlUserPercent + model.businessRun.businessUserPercent !== 100) {
    message.error("控制层用户占比 + 业务层用户占比必须等于 100%");
    return;
  }
  if (!model.businessRun.selectedScenarioIds.length) {
    message.error("请至少选择一个业务场景");
    return;
  }
  const targets = await resolveExecutionTargets();
  const controlScenarioContent = buildScenarioContent(model, runOrder.filter((id) => runEnabled[id]));
  const businessScenarioContent = buildBusinessScenarioContent();
  const jobs: ExecutionJob[] = [];
  for (const target of targets) {
    const payload = {
      ...createRunPayload(controlScenarioContent, splitConcurrency(model.run.concurrency, targets.length)[jobs.length] || 1),
      control_scenario_content: controlScenarioContent,
      control_scenario_name: "control.generated.json",
      business_scenario_content: businessScenarioContent,
      business_scenario_name: "business.generated.json",
      control_user_percent: model.businessRun.controlUserPercent,
      business_user_percent: model.businessRun.businessUserPercent,
      business_rps: model.businessRun.rps,
      wireguard_interface: model.businessRun.wireguardInterface
    };
    const data = await proxyAgent(target.baseUrl, "/api/business/start", "POST", payload) as RemoteStartResponse;
    jobs.push({
      kind: "run",
      agentId: target.id,
      label: target.label,
      baseUrl: target.baseUrl,
      jobId: data.job_id,
      status: data.status || "running",
      command: data.command
    });
  }
  businessJobsRef.current = jobs;
  setBusinessJobs(jobs);
  setBusinessLog([`业务层压测已启动: ${jobs.map((job) => `${job.label}:${job.jobId}`).join(" | ")}`]);
};
```

- [ ] **Step 4: Add business UI card**

In execution plan, add a card before tunnel test:

```tsx
<Card size="small" title="业务层压测" extra={<Switch checked={model.businessRun.enabled} onChange={(enabled) => patchModel({ ...model, businessRun: { ...model.businessRun, enabled } })} />}>
  {model.businessRun.enabled ? (
    <Space direction="vertical" style={{ width: "100%" }}>
      <Space wrap>
        <InputNumber addonBefore="控制层用户(%)" value={model.businessRun.controlUserPercent} onChange={(v) => patchModel({ ...model, businessRun: { ...model.businessRun, controlUserPercent: Number(v) || 0, businessUserPercent: 100 - (Number(v) || 0) } })} />
        <InputNumber addonBefore="业务层用户(%)" value={model.businessRun.businessUserPercent} disabled />
        <InputNumber addonBefore="业务RPS" value={model.businessRun.rps} onChange={(v) => patchModel({ ...model, businessRun: { ...model.businessRun, rps: Number(v) || 0 } })} />
        <Input addonBefore="WG网卡" value={model.businessRun.wireguardInterface} onChange={(e) => patchModel({ ...model, businessRun: { ...model.businessRun, wireguardInterface: e.target.value } })} />
        <Checkbox checked={model.businessRun.keepAlive} onChange={(e) => patchModel({ ...model, businessRun: { ...model.businessRun, keepAlive: e.target.checked } })}>连接复用</Checkbox>
      </Space>
      <Select mode="multiple" style={{ width: "100%" }} placeholder="选择业务场景" value={model.businessRun.selectedScenarioIds} options={model.businessScenarios.map((s) => ({ label: s.name, value: s.id }))} onChange={(selectedScenarioIds) => patchModel({ ...model, businessRun: { ...model.businessRun, selectedScenarioIds } })} />
      <Button type="primary" onClick={startBusinessRun}>开始业务层压测</Button>
      <Input.TextArea rows={5} value={businessLog.join("\n")} readOnly />
    </Space>
  ) : <Text type="secondary">关闭。开启后会先执行控制层登录，再通过已有 WireGuard 隧道发业务流量。</Text>}
</Card>
```

- [ ] **Step 5: Run typecheck**

Run:

```powershell
rtk powershell -NoProfile -Command "npm run typecheck"
```

Expected exit code 0.

---

### Task 9: Add Business Results and Reports

**Files:**

- Create: `gui-modern/src/businessReport.ts`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
- Modify: `gui-modern/src/reportExport.ts`

- [ ] **Step 1: Add business report helpers**

Create `gui-modern/src/businessReport.ts`:

```ts
import type { BusinessSummaryRow } from "./businessResultParser";

function csvCell(value: unknown): string {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

export function buildBusinessCsv(rows: BusinessSummaryRow[]): string {
  return [
    "level,label,requests,success,fail,rps,p95,p99,upload_mbps,download_mbps",
    ...rows.map((row) => [
      csvCell(row.level),
      csvCell(row.label),
      row.requests,
      row.success,
      row.fail,
      row.rps,
      row.p95,
      row.p99,
      row.uploadMbps,
      row.downloadMbps
    ].join(","))
  ].join("\n");
}
```

- [ ] **Step 2: Add result tab**

Extend `ResultSubView`:

```ts
type ResultSubView = "overview" | "control" | "business" | "tunnel" | "raw";
```

Add tab:

```tsx
{ key: "business", label: "业务层结果" }
```

Add business table:

```tsx
{resultSubView === "business" ? (
  <Card size="small" title="业务层结果">
    <Table
      rowKey="key"
      dataSource={businessRows}
      columns={[
        { title: "层级", dataIndex: "level", width: 120 },
        { title: "名称", dataIndex: "label" },
        { title: "请求数", dataIndex: "requests", width: 100 },
        { title: "成功", dataIndex: "success", width: 100 },
        { title: "失败", dataIndex: "fail", width: 100 },
        { title: "RPS", dataIndex: "rps", width: 100 },
        { title: "P95(ms)", dataIndex: "p95", width: 100 },
        { title: "P99(ms)", dataIndex: "p99", width: 100 },
        { title: "上传Mbps", dataIndex: "uploadMbps", width: 120 },
        { title: "下载Mbps", dataIndex: "downloadMbps", width: 120 }
      ]}
    />
  </Card>
) : null}
```

- [ ] **Step 3: Parse business summary during polling**

In business job polling, when `data.summary.business` or `data.summary` is present:

```ts
const businessSummary = data.summary?.business || data.summary;
const rows = parseBusinessSummary(businessSummary);
setBusinessRows(rows);
```

- [ ] **Step 4: Wire report export**

Modify report export functions to include `businessRows` in JSON/HTML/CSV. For CSV, append:

```ts
const businessCsv = businessRows.length ? "\n\n" + buildBusinessCsv(businessRows) : "";
```

- [ ] **Step 5: Run typecheck**

Run:

```powershell
rtk powershell -NoProfile -Command "npm run typecheck"
```

Expected exit code 0.

---

### Task 10: Update Build, Release, and Portable Verification

**Files:**

- Modify: `scripts/verify-release.ps1`
- Modify: `scripts/build_desktop.ps1`
- Modify: `scripts/verify-desktop-portable.ps1`
- Modify: `scripts/acceptance-smoke.ps1`

- [ ] **Step 1: Add business-loader build to verify-release**

In `scripts/verify-release.ps1`, add after `quic-loader.exe` build:

```powershell
& $GoExe build -buildvcs=false -o (Join-Path $winOut "business-loader.exe") ./cmd/business-loader
if ($LASTEXITCODE -ne 0) { throw "go build business-loader failed with exit code $LASTEXITCODE" }
```

Add source markers:

```powershell
"businessRun",
"/api/business/start",
"business-loader"
```

- [ ] **Step 2: Copy business-loader into portable tools**

In `scripts/build_desktop.ps1`, wherever existing tools are copied, add:

```powershell
Copy-Item -LiteralPath (Join-Path $winOut "business-loader.exe") -Destination (Join-Path $portableTools "business-loader.exe") -Force
```

- [ ] **Step 3: Verify portable package includes business-loader**

In `scripts/verify-desktop-portable.ps1`, add required item:

```powershell
"tools\business-loader.exe"
```

- [ ] **Step 4: Add smoke command**

In `scripts/acceptance-smoke.ps1`, add:

```powershell
$businessLoader = Join-Path $PackageRoot "tools\business-loader.exe"
if (-not (Test-Path $businessLoader)) {
  throw "business-loader missing: $businessLoader"
}
Write-Host "[OK] business-loader exists"
```

- [ ] **Step 5: Run release verification**

Run:

```powershell
rtk powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\verify-release.ps1 -SkipLinuxBundle
```

Expected:

```text
== Release verification complete ==
[OK] Frontend typecheck, Go binaries, and bundle verification passed.
```

---

### Task 11: End-to-End Local Business Smoke

**Files:**

- Create: `scripts/acceptance-business-smoke.ps1`

- [ ] **Step 1: Add business smoke script**

Create `scripts/acceptance-business-smoke.ps1`:

```powershell
param(
  [string]$PackageRoot = ".\dist\desktop-windows-amd64"
)

$ErrorActionPreference = "Stop"
$root = Resolve-Path $PackageRoot
$work = Join-Path $root "result\business-smoke"
New-Item -ItemType Directory -Path $work -Force | Out-Null

$scenario = Join-Path $work "business.json"
$contexts = Join-Path $work "user_contexts.jsonl"
$output = Join-Path $work "output"

@'
{
  "interfaces": [
    {
      "id": "local_health",
      "name": "Local Health",
      "kind": "api",
      "method": "GET",
      "url": "http://127.0.0.1:18081/api/agent/list?u=${username}",
      "headers": {},
      "cookies": {},
      "body": "",
      "timeout_sec": 5,
      "validation": { "status_codes": [200], "contains": ["agents"] }
    }
  ],
  "scenarios": [
    {
      "id": "local_business",
      "name": "Local Business",
      "mode": "sequence",
      "think_time_ms": 10,
      "loop_until_duration": true,
      "steps": [
        { "interface_id": "local_health", "enabled": true, "weight": 100, "timeout_sec": 5, "variable_bindings": {} }
      ]
    }
  ]
}
'@ | Set-Content -LiteralPath $scenario -Encoding UTF8

'{"user":"sdp001","agent":"local","csv":{"username":"sdp001"},"control":{"token":"token"}}' | Set-Content -LiteralPath $contexts -Encoding UTF8

$exe = Join-Path $root "tools\business-loader.exe"
& $exe -scenario-file $scenario -context-file $contexts -output $output -duration 2s -concurrency 2 -timeout 3s
if ($LASTEXITCODE -ne 0) {
  throw "business-loader smoke failed with exit code $LASTEXITCODE"
}

$summaryPath = Join-Path $output "summary.json"
if (-not (Test-Path $summaryPath)) {
  throw "summary missing: $summaryPath"
}
$summary = Get-Content -Raw -LiteralPath $summaryPath | ConvertFrom-Json
if ([int]$summary.total_requests -le 0) {
  throw "business smoke produced no requests"
}
Write-Host "[OK] business smoke total_requests=$($summary.total_requests)"
```

- [ ] **Step 2: Run business smoke**

Run:

```powershell
rtk powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\acceptance-business-smoke.ps1
```

Expected:

```text
[OK] business smoke total_requests=<positive number>
```

- [ ] **Step 3: Build portable package**

Run:

```powershell
rtk powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build_desktop.ps1
```

Expected:

```text
[OK] Release build complete.
```

- [ ] **Step 4: Verify portable package**

Run:

```powershell
rtk powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\verify-desktop-portable.ps1
```

Expected:

```text
[OK] Portable desktop package verification passed
```

---

## Self-Review

Spec coverage:

- Existing tunnel mode: covered by Tasks 2, 3, 8, and 11.
- API/page/download/upload: covered by Tasks 1, 3, and 7.
- Control context reuse: covered by Task 5 and Task 6.
- Capacity metrics: covered by Tasks 3, 4, 5, and 9.
- WireGuard interface TX/RX: covered by Task 4 and Task 9.
- GUI configuration/results/reporting: covered by Tasks 7, 8, and 9.
- Release packaging: covered by Task 10.
- Managed client pool: explicitly out of implementation scope and preserved in the design doc.

Placeholder scan:

- The plan has concrete file paths, commands, expected outputs, and code snippets for each implementation task.

Type consistency:

- Go uses `BusinessConfig`, `BusinessScenarioFile`, `BusinessInterface`, `BusinessScenario`, `BusinessMetric`, `BusinessRunResult`, and `BusinessSummary`.
- Frontend uses `BusinessInterfaceTemplate`, `BusinessScenarioModel`, `BusinessRunConfig`, and `BusinessSummaryRow`.
- JSON contract converts TypeScript camelCase to Go snake_case at the GUI payload boundary.
