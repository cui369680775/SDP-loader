package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestMatrixPlanDefaultsToContractOrder(t *testing.T) {
	order, err := matrixPlan(nil)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"103", "104", "27"}
	if strings.Join(order, ",") != strings.Join(want, ",") {
		t.Fatalf("order %v, want %v", order, want)
	}
}

func TestMatrixPlanNormalisesToContractOrder(t *testing.T) {
	// A caller typing 27 first must not change the comparison order.
	order, err := matrixPlan([]string{"27", "103", "104"})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(order, ",") != "103,104,27" {
		t.Fatalf("order not normalised: %v", order)
	}
}

func TestMatrixPlanRejectsUnknownEnvironment(t *testing.T) {
	if _, err := matrixPlan([]string{"103", "105"}); err == nil {
		t.Fatal("unknown environment accepted")
	}
}

func TestMatrixPlanRejectsDuplicateEnvironment(t *testing.T) {
	if _, err := matrixPlan([]string{"103", "103"}); err == nil {
		t.Fatal("duplicate environment accepted: it would press the same device twice")
	}
}

func TestCooldownHasAMinimum(t *testing.T) {
	if got := normaliseCooldown(0); got != 120 {
		t.Fatalf("default cooldown %d, want 120", got)
	}
	if got := normaliseCooldown(5); got != 30 {
		t.Fatalf("cooldown below minimum accepted: %d", got)
	}
	if got := normaliseCooldown(300); got != 300 {
		t.Fatalf("explicit cooldown overridden: %d", got)
	}
}

func TestMatrixRunIDIsStableAndDistinct(t *testing.T) {
	first := matrixRunID("matrix-a", "103")
	second := matrixRunID("matrix-a", "103")
	other := matrixRunID("matrix-a", "104")
	if first != second {
		t.Fatal("run id is not stable: a retry would start a second load")
	}
	if first == other {
		t.Fatal("environments share a run id")
	}
}

func TestMatrixCreateRejectsInvalidSpec(t *testing.T) {
	workDir := t.TempDir()
	server := &Server{matrices: NewMatrixStore(workDir), runs: NewRunStore(workDir), localWorkDir: workDir}
	body := `{"spec":{"apiVersion":"sdp-perf/v1","kind":"TestRun"}}`
	request := httptest.NewRequest(http.MethodPost, "/api/matrices", strings.NewReader(body))
	response := httptest.NewRecorder()
	server.handleMatrixCreate(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("want 400, got %d: %s", response.Code, response.Body.String())
	}
}

func TestMatrixCreateIsIdempotent(t *testing.T) {
	workDir := t.TempDir()
	server := &Server{matrices: NewMatrixStore(workDir), runs: NewRunStore(workDir), localWorkDir: workDir}
	spec := map[string]any{
		"apiVersion": "sdp-perf/v1",
		"kind":       "TestRun",
		"metadata":   map[string]any{"name": "matrix-spec"},
		"spec": map[string]any{
			"environmentRef": "103",
			"specialty":      "max_online_users",
			"workload":       map[string]any{"targetOnlineUsers": 400, "rampUpSec": 30, "holdSec": 60},
		},
	}
	payload, _ := json.Marshal(map[string]any{"spec": spec, "title": "对比", "matrix_id": "mx-1"})
	for attempt := 0; attempt < 2; attempt++ {
		request := httptest.NewRequest(http.MethodPost, "/api/matrices", strings.NewReader(string(payload)))
		response := httptest.NewRecorder()
		server.handleMatrixCreate(response, request)
		if response.Code != http.StatusOK {
			t.Fatalf("attempt %d: status %d: %s", attempt, response.Code, response.Body.String())
		}
		var decoded map[string]any
		if err := json.Unmarshal(response.Body.Bytes(), &decoded); err != nil {
			t.Fatal(err)
		}
		if attempt == 1 && decoded["duplicate"] != true {
			t.Fatalf("second submit was not idempotent: %v", decoded)
		}
	}
}

func TestMatrixStorePersistsAcrossInstances(t *testing.T) {
	workDir := t.TempDir()
	first := NewMatrixStore(workDir)
	if _, err := first.Create(Matrix{ID: "mx-persist", Environments: []string{"103"}, Runs: map[string]string{}}); err != nil {
		t.Fatal(err)
	}
	second := NewMatrixStore(workDir)
	matrix, err := second.Get("mx-persist")
	if err != nil {
		t.Fatal(err)
	}
	if matrix.ID != "mx-persist" || matrix.State != MatrixCreated {
		t.Fatalf("unexpected matrix: %+v", matrix)
	}
}

func TestMatrixApplyRejectsAlreadyRunning(t *testing.T) {
	workDir := t.TempDir()
	store := NewMatrixStore(workDir)
	if _, err := store.Create(Matrix{ID: "mx-run", Environments: []string{"103"}, Runs: map[string]string{}}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Update("mx-run", func(matrix *Matrix) error {
		matrix.State = MatrixRunning
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	server := &Server{matrices: store, runs: NewRunStore(workDir), localWorkDir: workDir}
	request := httptest.NewRequest(http.MethodPost, "/api/matrices/apply", strings.NewReader(`{"matrix_id":"mx-run"}`))
	response := httptest.NewRecorder()
	server.handleMatrixApply(response, request)
	if response.Code != http.StatusConflict {
		t.Fatalf("want 409, got %d: %s", response.Code, response.Body.String())
	}
}

func TestMatrixStopRequiresReason(t *testing.T) {
	workDir := t.TempDir()
	server := &Server{matrices: NewMatrixStore(workDir), runs: NewRunStore(workDir), localWorkDir: workDir}
	request := httptest.NewRequest(http.MethodPost, "/api/matrices/stop", strings.NewReader(`{"matrix_id":"mx-1"}`))
	response := httptest.NewRecorder()
	server.handleMatrixStop(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("want 400, got %d", response.Code)
	}
	if !strings.Contains(response.Body.String(), "reason") {
		t.Fatalf("reason requirement not explained: %s", response.Body.String())
	}
}

func TestMatrixStopUnknownIsConflict(t *testing.T) {
	workDir := t.TempDir()
	server := &Server{matrices: NewMatrixStore(workDir), runs: NewRunStore(workDir), localWorkDir: workDir}
	if _, err := server.matrices.Create(Matrix{ID: "mx-idle", Environments: []string{"103"}, Runs: map[string]string{}}); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, "/api/matrices/stop", strings.NewReader(`{"matrix_id":"mx-idle","reason":"用户取消"}`))
	response := httptest.NewRecorder()
	server.handleMatrixStop(response, request)
	if response.Code != http.StatusConflict {
		t.Fatalf("want 409, got %d: %s", response.Code, response.Body.String())
	}
}

func TestMatrixStatusListsAndFilters(t *testing.T) {
	workDir := t.TempDir()
	store := NewMatrixStore(workDir)
	if _, err := store.Create(Matrix{ID: "mx-list-1", Environments: []string{"103"}, Runs: map[string]string{}}); err != nil {
		t.Fatal(err)
	}
	server := &Server{matrices: store, runs: NewRunStore(workDir), localWorkDir: workDir}
	request := httptest.NewRequest(http.MethodGet, "/api/matrices/status", nil)
	response := httptest.NewRecorder()
	server.handleMatrixStatus(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status %d", response.Code)
	}
	var payload map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if len(payload["matrices"].([]any)) != 1 {
		t.Fatalf("list wrong: %v", payload)
	}

	missing := httptest.NewRequest(http.MethodGet, "/api/matrices/status?matrix_id=nope", nil)
	missingResponse := httptest.NewRecorder()
	server.handleMatrixStatus(missingResponse, missing)
	if missingResponse.Code != http.StatusNotFound {
		t.Fatalf("want 404, got %d", missingResponse.Code)
	}
}

func TestAwaitRunStopsOnCancellation(t *testing.T) {
	workDir := t.TempDir()
	store := NewRunStore(workDir)
	if _, err := store.Create(Run{ID: "mx-wait", Actor: "tester"}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Update("mx-wait", func(run *Run) error {
		if err := run.ApplyTransition(RunPlanned, "tester", "plan", time.Now()); err != nil {
			return err
		}
		return run.ApplyTransition(RunQueued, "tester", "queued", time.Now())
	}); err != nil {
		t.Fatal(err)
	}
	server := &Server{runs: store, localWorkDir: workDir, leases: NewLeaseStore(workDir + "/leases.json"), agents: map[string]Agent{}}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := server.awaitRun(ctx, "mx-wait"); err == nil {
		t.Fatal("cancelled wait returned success")
	}
}
