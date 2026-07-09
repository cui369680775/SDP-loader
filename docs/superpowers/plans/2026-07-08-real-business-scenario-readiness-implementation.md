# Real Business Scenario Readiness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make real business scenario results trustworthy by renaming journey concepts to scenario concepts, adding low-overhead tunnel Ready attribution, and presenting scenario-level performance plus credibility conclusions.

**Architecture:** Keep the existing mixed real-business execution path, but add a bounded Ready diagnostic contract around `tunnel_ready`. Agent code emits aggregated readiness and credibility data; GUI consumes it as scenario-level metrics and failure attribution. Formal debug detail remains opt-in so normal pressure tests stay lightweight.

**Tech Stack:** Go remote agent (`cmd/quic-remote-agent`), React/TypeScript GUI (`gui-modern/src`), report export (`gui-modern/src/reportExport.ts`), existing Go tests and `npm run build`.

---

## File Map

- Modify: `gui-modern/src/defaults_jmx.ts`
  - Set default CSV path to `.\users_base_info.csv`.
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
  - Make uploaded CSV immediately effective and allow re-uploading the same file.
- Modify: `scripts/build_desktop.ps1`
  - Copy `users_base_info.csv` into the portable package root and samples directory.
- Modify: `cmd/quic-remote-agent/main.go`
  - Wire Ready diagnostics into `ensureMixedTunnelReady`, `runMixedWireGuardStage`, `waitMixedWireGuardHandshakeReady`, mixed summary generation, and log filtering.
- Create: `cmd/quic-remote-agent/ready_diag.go`
  - Small focused Go module for Ready stages, reason codes, bounded counters, sample limits, and credibility calculation.
- Create: `cmd/quic-remote-agent/ready_diag_test.go`
  - Unit tests for Ready reason classification, bounded samples, and credibility decisions.
- Modify: `cmd/quic-remote-agent/mixed_real_business_test.go`
  - Integration-style tests for mixed summary fields and observation modes.
- Modify: `gui-modern/src/types.ts`
  - Add scenario/readiness/observation mode types.
- Modify: `gui-modern/src/defaults_jmx.ts`
  - Rename visible real-business labels from journey to scenario and add default observation mode.
- Modify: `gui-modern/src/storage.ts`
  - Migrate older saved configs by filling observation mode and preserving existing real-business configs.
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
  - Rename visible copy, send observation mode to Agent, display scenario-level metrics, Ready attribution, and credibility.
- Modify: `gui-modern/src/reportExport.ts`
  - Export scenario credibility and Ready attribution in Markdown/CSV/HTML reports.
- Modify: `gui-modern/src/runHistory.ts`
  - Preserve readiness summaries without storing unbounded debug payloads.
- Create: `docs/REAL_BUSINESS_SCENARIO_READINESS.md`
  - Operator-facing explanation of scenario TPS, Ready attribution, credibility, and observation modes.

---

### Task 0: Default CSV and Upload Reliability

**Files:**
- Modify: `gui-modern/src/defaults_jmx.ts`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
- Modify: `scripts/build_desktop.ps1`

- [ ] **Step 1: Set default CSV path**

In `gui-modern/src/defaults_jmx.ts`, set both `environment.csvPath` and `run.csvPath` to:

```ts
csvPath: ".\\users_base_info.csv",
```

- [ ] **Step 2: Package default CSV**

In `scripts/build_desktop.ps1`, add `users_base_info.csv` to the copied sample list and also copy it to the portable package root:

```powershell
foreach ($sampleName in @("users_base_info.csv", "users-platform-password.csv", "sample-users.csv", "sample-users-password.csv")) {
  $src = Join-Path $rootDir $sampleName
  if (Test-Path $src) {
    Copy-Item -LiteralPath $src -Destination (Join-Path $samplesDir $sampleName) -Force
    if ($sampleName -eq "users_base_info.csv") {
      Copy-Item -LiteralPath $src -Destination (Join-Path $portableDir $sampleName) -Force
    }
  }
}
```

- [ ] **Step 3: Make upload CSV immediately effective**

In `readCsvForRemote`, after caching the file content, update environment/run paths and clear the file input value so selecting the same file again triggers `onChange`:

```ts
if (csvInputRef.current) csvInputRef.current.value = "";
```

- [ ] **Step 4: Run frontend build**

Run:

```powershell
rtk npm run build
```

Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
rtk git add gui-modern/src/defaults_jmx.ts gui-modern/src/AppShellJmxV5.tsx scripts/build_desktop.ps1 docs/superpowers/plans/2026-07-08-real-business-scenario-readiness-implementation.md
rtk git commit -m "fix(gui): use packaged default csv and refresh uploads"
```

---

### Task 1: Add Ready Diagnostic Contract

**Files:**
- Create: `cmd/quic-remote-agent/ready_diag.go`
- Create: `cmd/quic-remote-agent/ready_diag_test.go`

- [ ] **Step 1: Write failing tests for reason codes and sample limits**

Add `cmd/quic-remote-agent/ready_diag_test.go`:

```go
package main

import "testing"

func TestReadyDiagnosticsBoundsSamplesByReason(t *testing.T) {
	d := newReadyDiagnostics("formal", 2)
	d.RecordFailure(ReadyStageAgent, ReadyReasonNamespaceCreateFailed, ReadyFailureSample{User: "u1"})
	d.RecordFailure(ReadyStageAgent, ReadyReasonNamespaceCreateFailed, ReadyFailureSample{User: "u2"})
	d.RecordFailure(ReadyStageAgent, ReadyReasonNamespaceCreateFailed, ReadyFailureSample{User: "u3"})

	out := d.Summary()
	if out.TotalFail != 3 {
		t.Fatalf("TotalFail = %d, want 3", out.TotalFail)
	}
	if len(out.Samples) != 2 {
		t.Fatalf("sample count = %d, want bounded 2", len(out.Samples))
	}
	if out.ReasonTop[0].Reason != string(ReadyReasonNamespaceCreateFailed) || out.ReasonTop[0].Count != 3 {
		t.Fatalf("unexpected top reason: %+v", out.ReasonTop)
	}
}

func TestReadyCredibilityMarksAgentFailuresUntrustworthy(t *testing.T) {
	d := newReadyDiagnostics("formal", 5)
	for i := 0; i < 7; i++ {
		d.RecordFailure(ReadyStageAgent, ReadyReasonNamespaceCreateFailed, ReadyFailureSample{Agent: "201"})
	}
	for i := 0; i < 3; i++ {
		d.RecordSuccess(ReadyStageHandshake, 1200)
	}

	c := d.Credibility()
	if c.Level != ReadyCredibilityUntrusted {
		t.Fatalf("credibility = %+v, want untrusted", c)
	}
	if c.PrimaryDomain != "agent" {
		t.Fatalf("primary domain = %q, want agent", c.PrimaryDomain)
	}
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run:

```powershell
rtk go test ./cmd/quic-remote-agent -run "TestReady" -count=1
```

Expected: FAIL with undefined Ready diagnostic symbols.

- [ ] **Step 3: Implement Ready diagnostic types**

Create `cmd/quic-remote-agent/ready_diag.go`:

```go
package main

import (
	"sort"
	"strings"
)

type ReadyStage string

const (
	ReadyStageContext   ReadyStage = "context"
	ReadyStageAgent     ReadyStage = "agent"
	ReadyStageLocal     ReadyStage = "local_client"
	ReadyStageServer    ReadyStage = "server_peer"
	ReadyStageHandshake ReadyStage = "handshake"
	ReadyStageRoute     ReadyStage = "route_probe"
)

type ReadyReason string

const (
	ReadyReasonContextMissingToken      ReadyReason = "control_context_missing_token"
	ReadyReasonContextMissingVIP4       ReadyReason = "control_context_missing_vip4"
	ReadyReasonContextMissingAllowedIPs ReadyReason = "control_context_missing_allowed_ips"
	ReadyReasonIPCommandMissing         ReadyReason = "agent_ip_command_missing"
	ReadyReasonWGCommandMissing         ReadyReason = "agent_wg_command_missing"
	ReadyReasonNamespaceCreateFailed    ReadyReason = "namespace_create_failed"
	ReadyReasonWGInterfaceCreateFailed  ReadyReason = "wg_interface_create_failed"
	ReadyReasonRouteConfigFailed        ReadyReason = "route_config_failed"
	ReadyReasonEndpointUnreachable      ReadyReason = "endpoint_unreachable"
	ReadyReasonServerPeerNotFound       ReadyReason = "server_peer_not_found"
	ReadyReasonHandshakeTimeout         ReadyReason = "handshake_timeout"
	ReadyReasonTransferZero             ReadyReason = "wg_transfer_zero"
	ReadyReasonBusinessProbeFailed      ReadyReason = "business_route_probe_failed"
	ReadyReasonUnknown                  ReadyReason = "unknown"
)

const (
	ReadyCredibilityTrusted   = "trusted"
	ReadyCredibilityReview    = "review"
	ReadyCredibilityUntrusted = "untrusted"
)

type ReadyFailureSample struct {
	Agent      string `json:"agent,omitempty"`
	User       string `json:"user,omitempty"`
	Namespace  string `json:"namespace,omitempty"`
	VIP4       string `json:"vip4,omitempty"`
	AllowedIPs string `json:"allowed_ips,omitempty"`
	Endpoint   string `json:"endpoint,omitempty"`
	Error      string `json:"error,omitempty"`
}

type ReadyReasonCount struct {
	Stage  string `json:"stage"`
	Reason string `json:"reason"`
	Count  int    `json:"count"`
}

type ReadyCredibilitySummary struct {
	Level         string   `json:"level"`
	PrimaryDomain string   `json:"primary_domain"`
	Reasons       []string `json:"reasons"`
}

type ReadyDiagnosticsSummary struct {
	Mode        string                  `json:"mode"`
	TotalOK     int                     `json:"total_ok"`
	TotalFail   int                     `json:"total_fail"`
	ReasonTop   []ReadyReasonCount      `json:"reason_top"`
	Samples     []ReadyFailureSample    `json:"samples,omitempty"`
	Credibility ReadyCredibilitySummary `json:"credibility"`
}

type readyDiagnostics struct {
	mode        string
	sampleLimit int
	ok          int
	fail        int
	reasons     map[ReadyStage]map[ReadyReason]int
	samples     []ReadyFailureSample
}

func newReadyDiagnostics(mode string, sampleLimit int) *readyDiagnostics {
	mode = strings.TrimSpace(mode)
	if mode == "" {
		mode = "formal"
	}
	if sampleLimit <= 0 {
		sampleLimit = 20
	}
	return &readyDiagnostics{mode: mode, sampleLimit: sampleLimit, reasons: map[ReadyStage]map[ReadyReason]int{}}
}

func (d *readyDiagnostics) RecordSuccess(_ ReadyStage, _ int64) {
	d.ok++
}

func (d *readyDiagnostics) RecordFailure(stage ReadyStage, reason ReadyReason, sample ReadyFailureSample) {
	d.fail++
	if reason == "" {
		reason = ReadyReasonUnknown
	}
	if d.reasons[stage] == nil {
		d.reasons[stage] = map[ReadyReason]int{}
	}
	d.reasons[stage][reason]++
	if len(d.samples) < d.sampleLimit {
		d.samples = append(d.samples, sample)
	}
}

func (d *readyDiagnostics) Summary() ReadyDiagnosticsSummary {
	out := ReadyDiagnosticsSummary{Mode: d.mode, TotalOK: d.ok, TotalFail: d.fail, Samples: append([]ReadyFailureSample(nil), d.samples...), Credibility: d.Credibility()}
	for stage, reasons := range d.reasons {
		for reason, count := range reasons {
			out.ReasonTop = append(out.ReasonTop, ReadyReasonCount{Stage: string(stage), Reason: string(reason), Count: count})
		}
	}
	sort.Slice(out.ReasonTop, func(i, j int) bool {
		if out.ReasonTop[i].Count == out.ReasonTop[j].Count {
			return out.ReasonTop[i].Reason < out.ReasonTop[j].Reason
		}
		return out.ReasonTop[i].Count > out.ReasonTop[j].Count
	})
	if len(out.ReasonTop) > 10 {
		out.ReasonTop = out.ReasonTop[:10]
	}
	return out
}

func (d *readyDiagnostics) Credibility() ReadyCredibilitySummary {
	if d.fail == 0 {
		return ReadyCredibilitySummary{Level: ReadyCredibilityTrusted, PrimaryDomain: "none", Reasons: []string{"ready 阶段无失败"}}
	}
	agentFails := d.stageFailureCount(ReadyStageAgent) + d.stageFailureCount(ReadyStageLocal)
	contextFails := d.stageFailureCount(ReadyStageContext)
	if contextFails > 0 {
		return ReadyCredibilitySummary{Level: ReadyCredibilityUntrusted, PrimaryDomain: "control_context", Reasons: []string{"控制层上下文缺失会污染后续隧道判断"}}
	}
	if agentFails*100/maxInt(1, d.fail) >= 50 {
		return ReadyCredibilitySummary{Level: ReadyCredibilityUntrusted, PrimaryDomain: "agent", Reasons: []string{"Agent 本地创建失败占比过高"}}
	}
	if agentFails > 0 {
		return ReadyCredibilitySummary{Level: ReadyCredibilityReview, PrimaryDomain: "mixed", Reasons: []string{"存在 Agent 本地创建失败，需要复核后再解释产品容量"}}
	}
	return ReadyCredibilitySummary{Level: ReadyCredibilityTrusted, PrimaryDomain: "product_or_network", Reasons: []string{"Ready 失败主要集中在握手、peer、路由或业务探测阶段，可作为产品/环境瓶颈参考"}}
}

func (d *readyDiagnostics) stageFailureCount(stage ReadyStage) int {
	total := 0
	for _, count := range d.reasons[stage] {
		total += count
	}
	return total
}
```

- [ ] **Step 4: Run Ready diagnostic tests**

Run:

```powershell
rtk go test ./cmd/quic-remote-agent -run "TestReady" -count=1
```

Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
rtk git add cmd/quic-remote-agent/ready_diag.go cmd/quic-remote-agent/ready_diag_test.go
rtk git commit -m "feat(agent): add ready diagnostics contract"
```

---

### Task 2: Add Observation Mode to Mixed Requests

**Files:**
- Modify: `cmd/quic-remote-agent/main.go`
- Modify: `cmd/quic-remote-agent/mixed_real_business_test.go`
- Modify: `gui-modern/src/types.ts`
- Modify: `gui-modern/src/defaults_jmx.ts`
- Modify: `gui-modern/src/storage.ts`

- [ ] **Step 1: Add failing Go test for default observation mode**

Append to `cmd/quic-remote-agent/mixed_real_business_test.go`:

```go
func TestMixedObservationModeDefaultsToFormal(t *testing.T) {
	req := MixedStartRequest{RealBusiness: map[string]any{"enabled": true}}
	mode := mixedObservationMode(req)
	if mode != "formal" {
		t.Fatalf("mode = %q, want formal", mode)
	}
}

func TestMixedObservationModeReadsRealBusinessConfig(t *testing.T) {
	req := MixedStartRequest{RealBusiness: map[string]any{"observation_mode": "sampled"}}
	mode := mixedObservationMode(req)
	if mode != "sampled" {
		t.Fatalf("mode = %q, want sampled", mode)
	}
}
```

- [ ] **Step 2: Run test to verify it fails**

Run:

```powershell
rtk go test ./cmd/quic-remote-agent -run "TestMixedObservationMode" -count=1
```

Expected: FAIL with undefined `mixedObservationMode`.

- [ ] **Step 3: Implement request mode helper in Go**

Add near mixed request helpers in `cmd/quic-remote-agent/main.go`:

```go
func mixedObservationMode(req MixedStartRequest) string {
	mode := strings.TrimSpace(strings.ToLower(stringFromAny(req.RealBusiness["observation_mode"])))
	switch mode {
	case "formal", "sampled", "debug":
		return mode
	default:
		return "formal"
	}
}
```

- [ ] **Step 4: Add frontend type fields**

In `gui-modern/src/types.ts`, add:

```ts
export type RealBusinessObservationMode = "formal" | "sampled" | "debug";
```

In `RealBusinessConfig`, add:

```ts
observationMode: RealBusinessObservationMode;
```

- [ ] **Step 5: Set frontend defaults**

In `gui-modern/src/defaults_jmx.ts`, inside `realBusiness`, add:

```ts
observationMode: "formal",
```

- [ ] **Step 6: Add storage migration**

In `gui-modern/src/storage.ts`, when normalizing `realBusiness`, ensure:

```ts
observationMode: ["formal", "sampled", "debug"].includes(parsed.realBusiness?.observationMode)
  ? parsed.realBusiness.observationMode
  : DEFAULT_MODEL.realBusiness.observationMode,
```

- [ ] **Step 7: Pass observation mode to Agent**

In `gui-modern/src/AppShellJmxV5.tsx`, in the mixed start payload `real_business` object, include:

```ts
observation_mode: model.realBusiness.observationMode || "formal",
```

- [ ] **Step 8: Run checks**

Run:

```powershell
rtk go test ./cmd/quic-remote-agent -run "TestMixedObservationMode" -count=1
rtk npm run build
```

Expected: Go test PASS and frontend build PASS.

- [ ] **Step 9: Commit**

```powershell
rtk git add cmd/quic-remote-agent/main.go cmd/quic-remote-agent/mixed_real_business_test.go gui-modern/src/types.ts gui-modern/src/defaults_jmx.ts gui-modern/src/storage.ts gui-modern/src/AppShellJmxV5.tsx
rtk git commit -m "feat(mixed): add observation mode"
```

---

### Task 3: Integrate Ready Diagnostics Into tunnel_ready

**Files:**
- Modify: `cmd/quic-remote-agent/main.go`
- Modify: `cmd/quic-remote-agent/mixed_real_business_test.go`

- [ ] **Step 1: Add failing test for tunnel_ready summary**

Append to `cmd/quic-remote-agent/mixed_real_business_test.go`:

```go
func TestMixedSummaryIncludesReadyDiagnostics(t *testing.T) {
	d := newReadyDiagnostics("formal", 5)
	d.RecordFailure(ReadyStageHandshake, ReadyReasonHandshakeTimeout, ReadyFailureSample{Agent: "201", User: "test1"})
	summary := map[string]any{"stages": map[string]any{}}
	attachReadyDiagnosticsSummary(summary, d)

	ready, ok := summary["ready_diagnostics"].(ReadyDiagnosticsSummary)
	if !ok {
		t.Fatalf("ready_diagnostics missing or wrong type: %#v", summary["ready_diagnostics"])
	}
	if ready.TotalFail != 1 || ready.ReasonTop[0].Reason != string(ReadyReasonHandshakeTimeout) {
		t.Fatalf("unexpected ready summary: %+v", ready)
	}
}
```

- [ ] **Step 2: Run test to verify it fails**

Run:

```powershell
rtk go test ./cmd/quic-remote-agent -run "TestMixedSummaryIncludesReadyDiagnostics" -count=1
```

Expected: FAIL with undefined `attachReadyDiagnosticsSummary`.

- [ ] **Step 3: Implement summary attachment**

Add in `cmd/quic-remote-agent/main.go`:

```go
func attachReadyDiagnosticsSummary(summary map[string]any, d *readyDiagnostics) {
	if summary == nil || d == nil {
		return
	}
	summary["ready_diagnostics"] = d.Summary()
}
```

- [ ] **Step 4: Wire diagnostics into `ensureMixedTunnelReady`**

Modify `ensureMixedTunnelReady(job, req, state, step)`:

```go
diag := newReadyDiagnostics(mixedObservationMode(req), mixedReadySampleLimit(req))
state.readyDiagnostics = diag
```

When context is missing, record:

```go
diag.RecordFailure(ReadyStageContext, ReadyReasonContextMissingVIP4, ReadyFailureSample{Error: "missing vip4"})
```

When `runMixedWireGuardStage` returns an error, classify it:

```go
stage, reason := classifyReadyError(err)
diag.RecordFailure(stage, reason, ReadyFailureSample{Error: err.Error()})
```

When created Ready count is below expected, record:

```go
diag.RecordFailure(ReadyStageHandshake, ReadyReasonHandshakeTimeout, ReadyFailureSample{
	Error: fmt.Sprintf("ready=%d expected=%d", created, maxInt(1, state.controlOK)),
})
```

- [ ] **Step 5: Add helpers**

Add in `cmd/quic-remote-agent/main.go`:

```go
func mixedReadySampleLimit(req MixedStartRequest) int {
	switch mixedObservationMode(req) {
	case "debug":
		return 200
	case "sampled":
		return 50
	default:
		return 20
	}
}

func classifyReadyError(err error) (ReadyStage, ReadyReason) {
	text := strings.ToLower(errorText(err))
	switch {
	case strings.Contains(text, "namespace"):
		return ReadyStageLocal, ReadyReasonNamespaceCreateFailed
	case strings.Contains(text, "wg") || strings.Contains(text, "wireguard"):
		return ReadyStageLocal, ReadyReasonWGInterfaceCreateFailed
	case strings.Contains(text, "route"):
		return ReadyStageLocal, ReadyReasonRouteConfigFailed
	case strings.Contains(text, "endpoint"):
		return ReadyStageServer, ReadyReasonEndpointUnreachable
	case strings.Contains(text, "handshake"):
		return ReadyStageHandshake, ReadyReasonHandshakeTimeout
	default:
		return ReadyStageHandshake, ReadyReasonUnknown
	}
}
```

- [ ] **Step 6: Add diagnostics to mixed summary**

Where mixed summary is created for real-business single scenario and worker iterations, call:

```go
attachReadyDiagnosticsSummary(summary, state.readyDiagnostics)
```

If `mixedStepChainState` does not have this field, add:

```go
readyDiagnostics *readyDiagnostics
```

- [ ] **Step 7: Run tests**

Run:

```powershell
rtk go test ./cmd/quic-remote-agent -run "TestMixedSummaryIncludesReadyDiagnostics|TestReady" -count=1
```

Expected: PASS.

- [ ] **Step 8: Commit**

```powershell
rtk git add cmd/quic-remote-agent/main.go cmd/quic-remote-agent/mixed_real_business_test.go
rtk git commit -m "feat(agent): emit tunnel ready diagnostics"
```

---

### Task 4: Rename Journey Copy to Scenario Copy

**Files:**
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
- Modify: `gui-modern/src/defaults_jmx.ts`
- Modify: `gui-modern/src/storage.ts`
- Modify: `cmd/quic-remote-agent/main.go`
- Modify: `docs/REAL_BUSINESS_SCENARIO_READINESS.md`

- [ ] **Step 1: Search current visible journey copy**

Run:

```powershell
rtk rg -n "旅程|journey" gui-modern/src cmd/quic-remote-agent docs
```

Expected: Find visible copy in GUI/defaults and protocol/debug fields in Agent.

- [ ] **Step 2: Keep protocol fields but rename visible text**

In `gui-modern/src/AppShellJmxV5.tsx`, replace user-facing labels:

```ts
"业务旅程" -> "业务场景"
"旅程分配" -> "场景分配"
"完成旅程" -> "完成场景"
"失败旅程" -> "失败场景"
"累计旅程" -> "累计场景"
```

Do not rename JSON protocol keys such as `journey_debug` in this task.

- [ ] **Step 3: Update defaults visible names**

In `gui-modern/src/defaults_jmx.ts`, replace visible strings:

```ts
name: "登录后访问应用并退出"
```

Keep IDs stable unless they are only labels. Do not rename IDs referenced by saved configs.

- [ ] **Step 4: Update Agent log copy without breaking API fields**

In `cmd/quic-remote-agent/main.go`, change log messages:

```go
"mixed journey" -> "mixed scenario"
"real business journey scheduler" -> "real business scenario scheduler"
"journey completed" -> "scenario completed"
```

Do not rename structs or JSON fields in this task.

- [ ] **Step 5: Run checks**

Run:

```powershell
rtk go test ./cmd/quic-remote-agent -run "TestMixed|TestReady" -count=1
rtk npm run build
```

Expected: PASS.

- [ ] **Step 6: Commit**

```powershell
rtk git add gui-modern/src/AppShellJmxV5.tsx gui-modern/src/defaults_jmx.ts gui-modern/src/storage.ts cmd/quic-remote-agent/main.go
rtk git commit -m "chore: rename real business journey copy to scenario"
```

---

### Task 5: Add Scenario-Level Result Model in GUI

**Files:**
- Modify: `gui-modern/src/types.ts`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [ ] **Step 1: Add TypeScript types**

In `gui-modern/src/types.ts`, add:

```ts
export interface ReadyDiagnosticsSummary {
  mode: "formal" | "sampled" | "debug";
  total_ok: number;
  total_fail: number;
  reason_top: Array<{ stage: string; reason: string; count: number }>;
  samples?: Array<Record<string, unknown>>;
  credibility: {
    level: "trusted" | "review" | "untrusted";
    primary_domain: string;
    reasons: string[];
  };
}

export interface RealBusinessScenarioMetric {
  scenarioId: string;
  scenarioName: string;
  scenarioTps: number;
  completed: number;
  success: number;
  failed: number;
  successRate: number;
  avgMs: number;
  p95Ms: number;
  p99Ms: number;
}
```

- [ ] **Step 2: Build scenario metric helper**

In `gui-modern/src/AppShellJmxV5.tsx`, add:

```ts
function realBusinessScenarioMetrics(summary: any): RealBusinessScenarioMetric[] {
  const metricModel = summary?.metric_model || {};
  const journeys = Array.isArray(metricModel.journey_metrics) ? metricModel.journey_metrics : [];
  return journeys.map((item: any) => {
    const completed = Number(item.completed || 0);
    const failed = Number(item.failed || 0);
    const total = completed + failed;
    return {
      scenarioId: String(item.journeyId || item.scenarioId || item.id || ""),
      scenarioName: String(item.name || item.scenarioName || item.journeyId || "-"),
      scenarioTps: Number(item.tps || item.scenarioTps || 0),
      completed,
      success: completed,
      failed,
      successRate: total > 0 ? completed / total : 0,
      avgMs: Number(item.avgMs || 0),
      p95Ms: Number(item.p95Ms || 0),
      p99Ms: Number(item.p99Ms || 0)
    };
  });
}
```

- [ ] **Step 3: Use scenario metrics as primary result rows**

In the real-business result section, replace primary result tables that emphasize node/stage metrics with:

```tsx
<Card size="small" title="业务场景性能">
  <Table
    rowKey="scenarioId"
    size="small"
    pagination={false}
    dataSource={realBusinessScenarioMetricRows}
    columns={[
      { title: "场景", dataIndex: "scenarioName" },
      { title: "场景TPS", dataIndex: "scenarioTps", width: 120, render: (v: number) => fixedNumber(v) },
      { title: "完成", dataIndex: "completed", width: 100 },
      { title: "失败", dataIndex: "failed", width: 100 },
      { title: "成功率", dataIndex: "successRate", width: 120, render: (v: number) => `${fixedNumber(v * 100)}%` },
      { title: "平均(ms)", dataIndex: "avgMs", width: 120, render: (v: number) => fixedNumber(v) },
      { title: "P95(ms)", dataIndex: "p95Ms", width: 120, render: (v: number) => v > 0 ? fixedNumber(v) : "-" }
    ]}
  />
</Card>
```

- [ ] **Step 4: Rename node section**

Rename node/stage tables to:

```tsx
<Card size="small" title="场景内节点表现">
```

Add help text:

```tsx
help="节点指标只用于解释完整业务场景的瓶颈，不代表该节点单点极限能力。"
```

- [ ] **Step 5: Run build**

Run:

```powershell
rtk npm run build
```

Expected: PASS.

- [ ] **Step 6: Commit**

```powershell
rtk git add gui-modern/src/types.ts gui-modern/src/AppShellJmxV5.tsx
rtk git commit -m "feat(gui): emphasize scenario-level real business metrics"
```

---

### Task 6: Display Ready Attribution and Credibility

**Files:**
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
- Modify: `gui-modern/src/reportExport.ts`

- [ ] **Step 1: Add helper to read diagnostics**

In `gui-modern/src/AppShellJmxV5.tsx`, add:

```ts
function mixedReadyDiagnostics(summary: any): ReadyDiagnosticsSummary | null {
  const direct = summary?.ready_diagnostics;
  const metric = summary?.metric_model?.ready_diagnostics;
  const value = direct || metric;
  return value && typeof value === "object" ? value as ReadyDiagnosticsSummary : null;
}
```

- [ ] **Step 2: Add credibility card**

In real-business results, add:

```tsx
{readyDiagnostics ? (
  <Card size="small" title="场景可信度">
    <Space direction="vertical" style={{ width: "100%" }} size={8}>
      <Tag color={readyDiagnostics.credibility.level === "trusted" ? "green" : readyDiagnostics.credibility.level === "review" ? "orange" : "red"}>
        {readyDiagnostics.credibility.level === "trusted" ? "可信" : readyDiagnostics.credibility.level === "review" ? "需复核" : "不可信"}
      </Tag>
      <Text>主要归因: {readyDiagnostics.credibility.primary_domain || "-"}</Text>
      {(readyDiagnostics.credibility.reasons || []).map((reason) => <Text key={reason} type="secondary">{reason}</Text>)}
    </Space>
  </Card>
) : null}
```

- [ ] **Step 3: Add Ready failure TopN table**

Add:

```tsx
{readyDiagnostics?.reason_top?.length ? (
  <Card size="small" title="隧道 Ready 失败归因">
    <Table
      rowKey={(row) => `${row.stage}-${row.reason}`}
      size="small"
      pagination={false}
      dataSource={readyDiagnostics.reason_top}
      columns={[
        { title: "阶段", dataIndex: "stage", width: 150 },
        { title: "原因", dataIndex: "reason" },
        { title: "次数", dataIndex: "count", width: 100 }
      ]}
    />
  </Card>
) : null}
```

- [ ] **Step 4: Add report export fields**

In `gui-modern/src/reportExport.ts`, add ready diagnostics rows to Markdown:

```ts
const ready = objectValue(meta.realBusinessReadyDiagnostics);
if (ready.reason_top) {
  sections.push(
    "",
    "## 隧道 Ready 失败归因",
    mdTable(["阶段", "原因", "次数"], arrayRows(ready.reason_top).map((row) => [row.stage || "-", row.reason || "-", row.count ?? 0]))
  );
}
```

Add `realBusinessReadyDiagnostics?: unknown` to `ReportMeta`.

- [ ] **Step 5: Pass diagnostics into report meta**

In `buildCurrentReportMeta`, add:

```ts
realBusinessReadyDiagnostics: readyDiagnostics,
```

- [ ] **Step 6: Run build**

Run:

```powershell
rtk npm run build
```

Expected: PASS.

- [ ] **Step 7: Commit**

```powershell
rtk git add gui-modern/src/AppShellJmxV5.tsx gui-modern/src/reportExport.ts
rtk git commit -m "feat(gui): show ready attribution and scenario credibility"
```

---

### Task 7: Add Ready Preflight

**Files:**
- Modify: `cmd/quic-remote-agent/main.go`
- Modify: `cmd/quic-remote-agent/mixed_real_business_test.go`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [ ] **Step 1: Add failing test for preflight request shaping**

Append to `cmd/quic-remote-agent/mixed_real_business_test.go`:

```go
func TestReadyPreflightUsesSmallConcurrency(t *testing.T) {
	req := MixedStartRequest{Concurrency: 500, RealBusiness: map[string]any{"ready_preflight_users": 10}}
	got := mixedReadyPreflightUsers(req)
	if got != 10 {
		t.Fatalf("preflight users = %d, want 10", got)
	}
}
```

- [ ] **Step 2: Implement preflight helper**

Add:

```go
func mixedReadyPreflightUsers(req MixedStartRequest) int {
	n := intFromAny(req.RealBusiness["ready_preflight_users"])
	if n <= 0 {
		return 10
	}
	if n > req.Concurrency && req.Concurrency > 0 {
		return req.Concurrency
	}
	return n
}
```

- [ ] **Step 3: Add GUI control**

In real-business load/status configuration, add:

```tsx
<InputNumber
  addonBefore="Ready预检用户"
  min={1}
  max={model.realBusiness.concurrency || 1}
  value={model.realBusiness.readyPreflightUsers || 10}
  onChange={(v) => patchModel({ ...model, realBusiness: { ...model.realBusiness, readyPreflightUsers: Number(v) || 10 } }) }
/>
```

- [ ] **Step 4: Send preflight config**

In mixed start payload `real_business`, add:

```ts
ready_preflight_users: model.realBusiness.readyPreflightUsers || 10,
```

- [ ] **Step 5: Run checks**

Run:

```powershell
rtk go test ./cmd/quic-remote-agent -run "TestReadyPreflight" -count=1
rtk npm run build
```

Expected: PASS.

- [ ] **Step 6: Commit**

```powershell
rtk git add cmd/quic-remote-agent/main.go cmd/quic-remote-agent/mixed_real_business_test.go gui-modern/src/AppShellJmxV5.tsx
rtk git commit -m "feat(mixed): add ready preflight configuration"
```

---

### Task 8: Add Observation Overhead Guardrails

**Files:**
- Modify: `cmd/quic-remote-agent/ready_diag.go`
- Modify: `cmd/quic-remote-agent/ready_diag_test.go`
- Modify: `cmd/quic-remote-agent/main.go`

- [ ] **Step 1: Add failing test for formal-mode sample cap**

Append to `cmd/quic-remote-agent/ready_diag_test.go`:

```go
func TestFormalModeDoesNotKeepUnboundedSamples(t *testing.T) {
	d := newReadyDiagnostics("formal", 20)
	for i := 0; i < 1000; i++ {
		d.RecordFailure(ReadyStageHandshake, ReadyReasonHandshakeTimeout, ReadyFailureSample{User: "u"})
	}
	if got := len(d.Summary().Samples); got != 20 {
		t.Fatalf("formal sample count = %d, want 20", got)
	}
}
```

- [ ] **Step 2: Run test**

Run:

```powershell
rtk go test ./cmd/quic-remote-agent -run "TestFormalModeDoesNotKeepUnboundedSamples" -count=1
```

Expected: PASS after Task 1 if caps are correct. If it fails, fix `newReadyDiagnostics` or `RecordFailure`.

- [ ] **Step 3: Ensure compact logs do not emit per-user Ready lines**

In `shouldKeepJobLogLine`, keep only summary-style lines for compact mode:

```go
if mode == "compact" && strings.Contains(strings.ToLower(line), "ready detail user=") {
	return false
}
```

- [ ] **Step 4: Add overhead notes to job summary**

In mixed summary, add:

```go
summary["observation"] = map[string]any{
	"mode": mixedObservationMode(req),
	"sample_limit": mixedReadySampleLimit(req),
	"detail_logs": mixedObservationMode(req) == "debug",
}
```

- [ ] **Step 5: Run tests**

Run:

```powershell
rtk go test ./cmd/quic-remote-agent -run "TestFormalMode|TestMixed|TestReady" -count=1
```

Expected: PASS.

- [ ] **Step 6: Commit**

```powershell
rtk git add cmd/quic-remote-agent/ready_diag.go cmd/quic-remote-agent/ready_diag_test.go cmd/quic-remote-agent/main.go
rtk git commit -m "feat(agent): bound readiness observation overhead"
```

---

### Task 9: Documentation and Verification

**Files:**
- Create: `docs/REAL_BUSINESS_SCENARIO_READINESS.md`
- Modify: `docs/REAL_BUSINESS_SIMULATION_MIGRATION_NOTES.md`

- [ ] **Step 1: Create operator documentation**

Create `docs/REAL_BUSINESS_SCENARIO_READINESS.md`:

```markdown
# 真实业务场景 Ready 可信度说明

## 主要结论口径

真实业务场景压测以完整业务场景为目标。场景 TPS 表示单位时间内完成的完整业务场景次数，不等同于场景内某个接口的单点 RPS。

## Ready 失败归因

客户端/隧道未 Ready 会拆分为 context、agent、local_client、server_peer、handshake、route_probe 六类阶段。Agent 或本地创建失败占比过高时，本轮结果不应直接作为产品容量结论。

## 观测模式

- formal：正式压测默认模式，只保留聚合指标和有限失败样本。
- sampled：采样诊断模式，适合定位偶发问题。
- debug：小规模详细诊断模式，不用于容量结论。

## 可信度

- trusted：可作为产品容量参考。
- review：可作为趋势参考，但需要复核环境或 Agent。
- untrusted：不建议作为产品容量结论。
```

- [ ] **Step 2: Update migration notes**

Append to `docs/REAL_BUSINESS_SIMULATION_MIGRATION_NOTES.md`:

```markdown
## 2026-07-08 Ready 可信度设计

- 真实业务场景结果以场景 TPS、场景成功率和场景耗时为主。
- 场景内节点指标只用于瓶颈归因。
- tunnel_ready 拆分为 Ready 诊断状态机。
- 正式压测模式默认低开销，详细诊断必须显式开启。
```

- [ ] **Step 3: Run final checks**

Run:

```powershell
rtk go test ./cmd/quic-remote-agent -run "TestReady|TestMixed" -count=1
rtk npm run build
```

Expected: Go tests PASS, frontend build PASS.

- [ ] **Step 4: Commit**

```powershell
rtk git add docs/REAL_BUSINESS_SCENARIO_READINESS.md docs/REAL_BUSINESS_SIMULATION_MIGRATION_NOTES.md
rtk git commit -m "docs: document real business scenario readiness credibility"
```

---

## Self-Review

- Spec coverage:
  - Scenario naming is covered by Task 4.
  - Scenario TPS and scenario-level results are covered by Task 5.
  - tunnel_ready attribution is covered by Tasks 1, 3, and 6.
  - Ready preflight is covered by Task 7.
  - Observation overhead control is covered by Task 8.
  - Report and documentation are covered by Tasks 6 and 9.
- Placeholder scan:
  - No TBD/TODO placeholders are intentionally left in this plan.
  - All code-oriented steps include concrete snippets or exact commands.
- Type consistency:
  - `ReadyDiagnosticsSummary` mirrors Go `ReadyDiagnosticsSummary`.
  - Observation modes are consistently `formal | sampled | debug`.
  - User-facing language uses “场景”; protocol fields may still contain legacy `journey` names for compatibility.
