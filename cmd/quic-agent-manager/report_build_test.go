package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"quic-loader/internal/contract"
)

func storeRunWithEvidence(t *testing.T, store *RunStore, workDir, runID, environment, specialty, verdict string, valid bool) Run {
	t.Helper()
	if _, err := store.Create(Run{ID: runID, Actor: "tester"}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Update(runID, func(run *Run) error {
		if err := run.ApplyTransition(RunPlanned, "tester", "plan", time.Now()); err != nil {
			return err
		}
		if err := run.ApplyTransition(RunQueued, "tester", "queued", time.Now()); err != nil {
			return err
		}
		if err := run.ApplyTransition(RunRunning, "tester", "dispatched", time.Now()); err != nil {
			return err
		}
		if err := run.ApplyTransition(RunStopping, "tester", "red line", time.Now()); err != nil {
			return err
		}
		if err := run.ApplyTransition(RunStopped, "tester", "stopped", time.Now()); err != nil {
			return err
		}
		if err := run.ApplyTransition(RunFinalized, "tester", "finalized", time.Now()); err != nil {
			return err
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	env, _ := contract.FindEnvironment(environment)
	evidence := Evidence{
		RunID:       runID,
		SpecHash:    "sha256:test",
		ContractVer: contract.Version,
		Environment: EnvRef{ID: env.ID, Host: env.Host, CPU: env.CPU, Mem: env.Mem},
		Agents:      []AgentRef{{Host: contract.LoadAgents()[0], Role: "load"}},
		Specialty:   specialty,
		Ports:       EvidencePorts{Iperf: contract.IperfPort, Mock: contract.MockPort},
		Window:      EvidenceWindow{Start: time.Now().Add(-time.Minute), End: time.Now(), DurationSec: 60},
		Metrics: map[string]float64{
			"target": 450, "cpu_avg_pct": 37.7, "cpu_max_pct": 60,
			"mem_avg_pct": 40, "mem_max_pct": 45, "error_rate_pct": 0.83,
		},
		DataQuality: DataQuality{SampleCount: 60, ExpectedSamples: 60, Valid: valid},
		Stop:        StopRecord{Reason: "阶梯到顶", Detail: "450 档错误率 0.83%"},
		Verdict:     verdict,
		VerdictWhy:  "达到判据",
	}
	if specialty == contract.SpecialtyTunnel {
		evidence.Metrics["throughput_mbps"] = 612.9
	}
	if specialty == contract.SpecialtyMaxOnline {
		evidence.Metrics["max_online_users"] = 414
	}
	if specialty == contract.SpecialtyControlOnline {
		evidence.Metrics["refresh_per_sec"] = 244.9
	}
	if !valid {
		evidence.Verdict = VerdictUndetermined
		evidence.VerdictWhy = "样本缺口"
	}
	if _, err := WriteEvidence(workDir, evidence); err != nil {
		t.Fatal(err)
	}
	run, err := store.Get(runID)
	if err != nil {
		t.Fatal(err)
	}
	return run
}

func readDocxText(t *testing.T, blob []byte) string {
	t.Helper()
	reader, err := zip.NewReader(bytes.NewReader(blob), int64(len(blob)))
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range reader.File {
		if file.Name != "word/document.xml" {
			continue
		}
		rc, err := file.Open()
		if err != nil {
			t.Fatal(err)
		}
		defer rc.Close()
		data, err := io.ReadAll(rc)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	t.Fatal("document.xml missing")
	return ""
}

func TestBuildReportDocxContainsAllEnvironments(t *testing.T) {
	workDir := t.TempDir()
	store := NewRunStore(workDir)
	runs := []reportRun{
		{Run: storeRunWithEvidence(t, store, workDir, "r103", "103", contract.SpecialtyTunnel, VerdictPass, true)},
		{Run: storeRunWithEvidence(t, store, workDir, "r104", "104", contract.SpecialtyTunnel, VerdictPass, true)},
		{Run: storeRunWithEvidence(t, store, workDir, "r27", "27", contract.SpecialtyTunnel, VerdictPass, true)},
	}
	// Fix the evidence environment IDs, which the helper sets correctly, and
	// reload so Run and Evidence agree.
	for index := range runs {
		runs[index].Evidence, _ = ReadEvidence(workDir, runs[index].Run.ID)
	}

	blob, summary, err := buildReportDocx("三环境吞吐对比", runs)
	if err != nil {
		t.Fatal(err)
	}
	text := readDocxText(t, blob)
	for _, want := range []string{"103", "104", "27", "612.9", "最大隧道吞吐", contract.Version} {
		if !strings.Contains(text, want) {
			t.Fatalf("report missing %q", want)
		}
	}
	if summary["runs"] != 3 {
		t.Fatalf("summary wrong: %v", summary)
	}
}

func TestMissingMetricReadsUndeterminedNotZero(t *testing.T) {
	workDir := t.TempDir()
	store := NewRunStore(workDir)
	run := storeRunWithEvidence(t, store, workDir, "r-no-metric", "103", contract.SpecialtyTunnel, VerdictPass, true)
	evidence, err := ReadEvidence(workDir, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	delete(evidence.Metrics, "throughput_mbps")
	if _, err := WriteEvidence(workDir, evidence); err != nil {
		t.Fatal(err)
	}
	blob, _, err := buildReportDocx("缺指标", []reportRun{{Run: run, Evidence: evidence}})
	if err != nil {
		t.Fatal(err)
	}
	text := readDocxText(t, blob)
	if !strings.Contains(text, "undetermined") {
		t.Fatalf("missing metric must not read as 0: %s", text)
	}
}

func TestInvalidDataCannotProducePass(t *testing.T) {
	workDir := t.TempDir()
	store := NewRunStore(workDir)
	run := storeRunWithEvidence(t, store, workDir, "r-bad", "103", contract.SpecialtyTunnel, VerdictPass, false)
	evidence, err := ReadEvidence(workDir, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	blob, _, err := buildReportDocx("无效数据", []reportRun{{Run: run, Evidence: evidence}})
	if err != nil {
		t.Fatal(err)
	}
	text := readDocxText(t, blob)
	if strings.Contains(text, ">pass<") {
		t.Fatal("invalid data was reported as pass")
	}
	if evidence.EffectiveVerdict() != VerdictUndetermined {
		t.Fatalf("verdict not downgraded: %s", evidence.EffectiveVerdict())
	}
}

func TestReportRejectsDirtyRun(t *testing.T) {
	workDir := t.TempDir()
	store := NewRunStore(workDir)
	if _, err := store.Create(Run{ID: "dirty-run", Actor: "tester"}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Update("dirty-run", func(run *Run) error {
		if err := run.ApplyTransition(RunPlanned, "tester", "plan", time.Now()); err != nil {
			return err
		}
		if err := run.ApplyTransition(RunQueued, "tester", "queued", time.Now()); err != nil {
			return err
		}
		if err := run.ApplyTransition(RunRunning, "tester", "dispatched", time.Now()); err != nil {
			return err
		}
		if err := run.ApplyTransition(RunStopping, "tester", "stop", time.Now()); err != nil {
			return err
		}
		return run.ApplyTransition(RunStopped, "tester", "stopped", time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	server := &Server{runs: store, localWorkDir: workDir}
	body := `{"run_ids":["dirty-run"]}`
	request := httptest.NewRequest(http.MethodPost, "/api/reports/build", strings.NewReader(body))
	response := httptest.NewRecorder()
	server.handleReportBuild(response, request)
	if response.Code != http.StatusConflict {
		t.Fatalf("want 409, got %d: %s", response.Code, response.Body.String())
	}
	var payload map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload["error"] != "RUN_NOT_FINALIZED" {
		t.Fatalf("wrong error: %v", payload)
	}
}

func TestReportRejectsMissingEvidence(t *testing.T) {
	workDir := t.TempDir()
	store := NewRunStore(workDir)
	if _, err := store.Create(Run{ID: "no-evidence"}); err != nil {
		t.Fatal(err)
	}
	server := &Server{runs: store, localWorkDir: workDir}
	request := httptest.NewRequest(http.MethodPost, "/api/reports/build", strings.NewReader(`{"run_ids":["no-evidence"]}`))
	response := httptest.NewRecorder()
	server.handleReportBuild(response, request)
	if response.Code != http.StatusNotFound {
		t.Fatalf("want 404, got %d", response.Code)
	}
}

func TestReportFileNameCannotEscape(t *testing.T) {
	cases := map[string]string{
		"../../etc/passwd": "etc-passwd",
		"":                 "report.docx",
		"...":              "report.docx",
		"报告_v1.docx":       "报告_v1.docx",
	}
	for input, want := range cases {
		if got := sanitizeReportFileName(input); got != want {
			t.Fatalf("sanitize(%q)=%q, want %q", input, got, want)
		}
	}
}

func TestSpecialtyTitlesAreDistinctAndStable(t *testing.T) {
	seen := map[string]bool{}
	for _, specialty := range contract.Specialties {
		title := specialtyTitle(specialty)
		if seen[title] {
			t.Fatalf("duplicate title %q", title)
		}
		seen[title] = true
		key, label := primaryMetric(specialty)
		if key == "" || label == "" {
			t.Fatalf("%s has no primary metric", specialty)
		}
	}
}

func TestMetricLabelsAreHumanReadable(t *testing.T) {
	// A delivered document must not leak internal keys like max_online_users.
	for _, key := range []string{"max_online_users", "throughput_mbps", "cpu_avg_pct", "refresh_per_sec", "chains_per_sec"} {
		if label := metricLabel(key); label == key {
			t.Fatalf("%s has no display label", key)
		}
	}
	if got := metricLabel("custom_metric"); got != "custom_metric" {
		t.Fatalf("unknown key should pass through, got %q", got)
	}
}

func TestNumberFormattingIsConsistent(t *testing.T) {
	cases := map[float64]string{
		87:    "87",
		51.5:  "51.5",
		37.7:  "37.7",
		0.83:  "0.83",
		612.9: "612.9",
		1500:  "1500",
	}
	for input, want := range cases {
		if got := trimFloat(input); got != want {
			t.Fatalf("trimFloat(%v)=%q, want %q", input, got, want)
		}
	}
}

func TestStopReasonCodesGainChineseLabels(t *testing.T) {
	cases := map[string]string{
		"CONTROL_ERROR":             "控制层错误率超限",
		"CONTROL_ERROR 0.83%":       "控制层错误率超限",
		"AGENT_CPU>=99 (2 samples)": "施压机 CPU 达上限",
		"ENV_MEM>=90.2":             "被测端内存达上限",
		"POOL_INCOMPLETE alive=651": "客户端池未全部就绪",
		"":                          "-",
		"SOMETHING_UNMAPPED":        "SOMETHING_UNMAPPED",
	}
	for input, want := range cases {
		if got := stopReasonLabel(input); got != want {
			t.Fatalf("stopReasonLabel(%q)=%q, want %q", input, got, want)
		}
	}
}

func TestBuildWritesReportToDisk(t *testing.T) {
	workDir := t.TempDir()
	store := NewRunStore(workDir)
	run := storeRunWithEvidence(t, store, workDir, "r-write", "103", contract.SpecialtyTunnel, VerdictPass, true)
	server := &Server{runs: store, localWorkDir: workDir}
	body := `{"run_ids":["r-write"],"title":"落盘验证","file_name":"验证报告"}`
	request := httptest.NewRequest(http.MethodPost, "/api/reports/build", strings.NewReader(body))
	response := httptest.NewRecorder()
	server.handleReportBuild(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status %d: %s", response.Code, response.Body.String())
	}
	var payload map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	path, _ := payload["path"].(string)
	if !strings.HasSuffix(path, "验证报告.docx") {
		t.Fatalf("unexpected path: %s", path)
	}
	if payload["bytes"].(float64) <= 0 {
		t.Fatalf("empty report: %v", payload)
	}
	if run.ID != "r-write" {
		t.Fatalf("unexpected run id: %s", run.ID)
	}
}
