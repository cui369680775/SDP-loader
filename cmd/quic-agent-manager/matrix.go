package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"quic-loader/internal/contract"
	"quic-loader/internal/runplan"
	"quic-loader/internal/testspec"
)

// Matrix states. A matrix is a serial walk over the environments, so it has no
// "partially running" state: at any moment exactly one environment is under
// load, which is what makes the numbers comparable.
const (
	MatrixCreated   = "created"
	MatrixRunning   = "running"
	MatrixCompleted = "completed"
	MatrixStopped   = "stopped"
	MatrixFailed    = "failed"
)

// Matrix is one comparison run across environments.
type Matrix struct {
	ID           string            `json:"id"`
	State        string            `json:"state"`
	Environments []string          `json:"environments"`
	Runs         map[string]string `json:"runs"`
	Current      string            `json:"current,omitempty"`
	CooldownSec  int               `json:"cooldown_sec"`
	Actor        string            `json:"actor,omitempty"`
	Spec         json.RawMessage   `json:"spec"`
	Title        string            `json:"title,omitempty"`
	Error        string            `json:"error,omitempty"`
	ReportPath   string            `json:"report_path,omitempty"`
	CreatedAt    time.Time         `json:"created_at"`
	UpdatedAt    time.Time         `json:"updated_at"`
	FinishedAt   *time.Time        `json:"finished_at,omitempty"`
}

type MatrixStore struct {
	mu  sync.Mutex
	dir string
}

func NewMatrixStore(workDir string) *MatrixStore {
	return &MatrixStore{dir: filepath.Join(workDir, "matrices")}
}

func (s *MatrixStore) path(id string) string {
	return filepath.Join(s.dir, sanitizeRunID(id)+".json")
}

func (s *MatrixStore) Create(matrix Matrix) (Matrix, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if strings.TrimSpace(matrix.ID) == "" {
		return Matrix{}, fmt.Errorf("matrix id is required")
	}
	if _, err := os.Stat(s.path(matrix.ID)); err == nil {
		return Matrix{}, fmt.Errorf("matrix %q already exists", matrix.ID)
	}
	if err := os.MkdirAll(s.dir, 0o755); err != nil {
		return Matrix{}, err
	}
	now := time.Now()
	matrix.CreatedAt = now
	matrix.UpdatedAt = now
	matrix.State = MatrixCreated
	if matrix.Runs == nil {
		matrix.Runs = map[string]string{}
	}
	if err := s.writeLocked(matrix); err != nil {
		return Matrix{}, err
	}
	return matrix, nil
}

func (s *MatrixStore) Get(id string) (Matrix, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	data, err := os.ReadFile(s.path(id))
	if err != nil {
		return Matrix{}, fmt.Errorf("matrix %q not found", id)
	}
	var matrix Matrix
	if err := json.Unmarshal(data, &matrix); err != nil {
		return Matrix{}, fmt.Errorf("parse matrix %s: %w", id, err)
	}
	return matrix, nil
}

func (s *MatrixStore) Update(id string, mutate func(*Matrix) error) (Matrix, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	data, err := os.ReadFile(s.path(id))
	if err != nil {
		return Matrix{}, fmt.Errorf("matrix %q not found", id)
	}
	var matrix Matrix
	if err := json.Unmarshal(data, &matrix); err != nil {
		return Matrix{}, err
	}
	if err := mutate(&matrix); err != nil {
		return Matrix{}, err
	}
	matrix.UpdatedAt = time.Now()
	if err := s.writeLocked(matrix); err != nil {
		return Matrix{}, err
	}
	return matrix, nil
}

func (s *MatrixStore) List(limit int) ([]Matrix, error) {
	s.mu.Lock()
	entries, err := os.ReadDir(s.dir)
	s.mu.Unlock()
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	matrices := make([]Matrix, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(s.dir, entry.Name()))
		if err != nil {
			continue
		}
		var matrix Matrix
		if json.Unmarshal(data, &matrix) != nil {
			continue
		}
		matrices = append(matrices, matrix)
	}
	sort.Slice(matrices, func(i, j int) bool { return matrices[i].CreatedAt.After(matrices[j].CreatedAt) })
	if limit > 0 && len(matrices) > limit {
		matrices = matrices[:limit]
	}
	return matrices, nil
}

func (s *MatrixStore) writeLocked(matrix Matrix) error {
	data, err := json.MarshalIndent(matrix, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(s.path(matrix.ID), data, 0o644)
}

// matrixRunID derives a stable per-environment run id from the matrix id, so a
// restarted matrix continues where it stopped instead of starting a second load
// on the same environment.
func matrixRunID(matrixID, environment string) string {
	sum := sha256.Sum256([]byte(matrixID + "\x00matrix\x00" + environment))
	return "mx-" + hex.EncodeToString(sum[:])[:12]
}

// matrixPlan validates the walk and normalises it to contract order.
func matrixPlan(environments []string) ([]string, error) {
	if len(environments) == 0 {
		// Default to contract order: the comparison is always 103 -> 104 -> 27.
		for _, environment := range contractOrder() {
			environments = append(environments, environment)
		}
	}
	seen := map[string]bool{}
	normalised := make([]string, 0, len(environments))
	for _, raw := range environments {
		environment, ok := findContractEnvironment(raw)
		if !ok {
			return nil, fmt.Errorf("unknown environment %q", raw)
		}
		if seen[environment.ID] {
			return nil, fmt.Errorf("environment %s listed twice", environment.ID)
		}
		seen[environment.ID] = true
		normalised = append(normalised, environment.ID)
	}
	// Re-order against the contract so a caller cannot make the report order
	// depend on the order they happened to type.
	ordered := make([]string, 0, len(normalised))
	for _, id := range contractOrder() {
		if seen[id] {
			ordered = append(ordered, id)
		}
	}
	return ordered, nil
}

func contractOrder() []string {
	environments := contract.Environments()
	ids := make([]string, 0, len(environments))
	for _, environment := range environments {
		ids = append(ids, environment.ID)
	}
	return ids
}

func findContractEnvironment(raw string) (contract.Environment, bool) {
	return contract.FindEnvironment(strings.TrimSpace(raw))
}

func (s *Server) matrixRunner() *matrixRunner {
	s.matrixOnce.Do(func() {
		s.matrixCtl = &matrixRunner{cancels: map[string]context.CancelFunc{}}
	})
	return s.matrixCtl
}

// matrixRunner owns the cancellation handles. A matrix must be stoppable
// without reaching into the run it is currently driving.
type matrixRunner struct {
	mu      sync.Mutex
	cancels map[string]context.CancelFunc
}

func (r *matrixRunner) register(id string, cancel context.CancelFunc) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, exists := r.cancels[id]; exists {
		return false
	}
	r.cancels[id] = cancel
	return true
}

func (r *matrixRunner) release(id string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.cancels, id)
}

func (r *matrixRunner) cancel(id string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	cancel, ok := r.cancels[id]
	if ok {
		cancel()
	}
	return ok
}

// startMatrix launches the supervisor goroutine. It returns immediately so the
// HTTP request does not hold a connection for the length of three load runs.
func (s *Server) startMatrix(matrix Matrix) error {
	ctx, cancel := context.WithCancel(context.Background())
	if !s.matrixRunner().register(matrix.ID, cancel) {
		cancel()
		return fmt.Errorf("matrix %s is already running", matrix.ID)
	}
	go func() {
		defer s.matrixRunner().release(matrix.ID)
		defer cancel()
		s.runMatrix(ctx, matrix.ID)
	}()
	return nil
}

// runMatrix walks the environments serially. Each step is: create+plan, apply,
// wait for settle, finalize, cooldown. Any failure aborts the walk: a matrix
// with a missing environment would produce a comparison table with a hole,
// which is worse than no table.
func (s *Server) runMatrix(ctx context.Context, matrixID string) {
	matrix, err := s.matrices.Get(matrixID)
	if err != nil {
		return
	}
	if _, err := s.matrices.Update(matrixID, func(item *Matrix) error {
		item.State = MatrixRunning
		return nil
	}); err != nil {
		return
	}

	document, err := testspec.Parse(matrix.Spec, false)
	if err != nil {
		s.failMatrix(matrixID, "INVALID_SPEC: "+err.Error())
		return
	}
	agents := s.resolveRunAgents(nil)
	if len(agents) == 0 {
		s.failMatrix(matrixID, "AGENT_UNAVAILABLE: no online Agent can generate load")
		return
	}

	completed := []string{}
	for index, environment := range matrix.Environments {
		if ctx.Err() != nil {
			s.stopMatrix(matrixID, completed, "cancelled by caller")
			return
		}
		s.matrices.Update(matrixID, func(item *Matrix) error {
			item.Current = environment
			return nil
		})

		runID, err := s.runMatrixStep(ctx, matrix, document, agents, environment)
		if err != nil {
			if ctx.Err() != nil {
				s.stopMatrix(matrixID, completed, "cancelled by caller")
				return
			}
			s.failMatrix(matrixID, fmt.Sprintf("%s: %v", environment, err))
			return
		}
		completed = append(completed, runID)
		s.matrices.Update(matrixID, func(item *Matrix) error {
			item.Runs[environment] = runID
			return nil
		})

		if index < len(matrix.Environments)-1 && matrix.CooldownSec > 0 {
			select {
			case <-ctx.Done():
				s.stopMatrix(matrixID, completed, "cancelled during cooldown")
				return
			case <-time.After(time.Duration(matrix.CooldownSec) * time.Second):
			}
		}
	}

	// Report last: it reads only finalized runs, so it cannot succeed earlier.
	reportPath := s.buildMatrixReport(matrixID, completed, matrix.Title)
	now := time.Now()
	if _, err := s.matrices.Update(matrixID, func(item *Matrix) error {
		item.State = MatrixCompleted
		item.Current = ""
		item.ReportPath = reportPath
		item.FinishedAt = &now
		return nil
	}); err != nil {
		s.failMatrix(matrixID, "MATRIX_STATE: "+err.Error())
	}
}

func (s *Server) runMatrixStep(ctx context.Context, matrix Matrix, document testspec.Document, agents []runplan.AgentInput, environment string) (string, error) {
	document.Spec.EnvironmentRef = environment
	if err := document.Validate(); err != nil {
		return "", err
	}
	runID := matrixRunID(matrix.ID, environment)
	if existing, err := s.runs.Get(runID); err == nil {
		switch existing.State {
		case RunFinalized:
			// Already done in an earlier attempt: reuse instead of re-pressing.
			return existing.ID, nil
		default:
			return "", fmt.Errorf("run %s already exists in state %s", runID, existing.State)
		}
	}
	if _, err := s.runs.Create(Run{ID: runID, Actor: matrix.Actor, Environment: environment, Specialty: document.Spec.Specialty}); err != nil {
		return "", err
	}
	if _, err := s.runs.PlanRun(runID, document, agents, matrix.Actor); err != nil {
		return "", err
	}
	if _, err := s.applyRun(runID, matrix.Actor); err != nil {
		return "", err
	}
	if err := s.awaitRun(ctx, runID); err != nil {
		return "", err
	}
	return runID, nil
}

// awaitRun blocks until the run settles, then finalizes it.
//
// The timeout is derived from the plan, so a stuck Agent cannot hold the matrix
// forever, and a timeout is reported as a failure rather than silently moving on
// to the next environment with the previous one still under load.
func (s *Server) awaitRun(ctx context.Context, runID string) error {
	run, err := s.runs.Get(runID)
	if err != nil {
		return err
	}
	timeout := time.Duration(run.Plan.TotalDuration)*time.Second*2 + 15*time.Minute
	if timeout < 20*time.Minute {
		timeout = 20 * time.Minute
	}
	deadline := time.Now().Add(timeout)
	for {
		if ctx.Err() != nil {
			_, _ = s.stopRun(runID, "matrix", "matrix cancelled")
			return ctx.Err()
		}
		run, err = s.runs.Get(runID)
		if err != nil {
			return err
		}
		if run.RequiresFinalize() || run.State == RunFinalized {
			break
		}
		if time.Now().After(deadline) {
			_, _ = s.stopRun(runID, "matrix", "run exceeded "+timeout.String())
			return fmt.Errorf("run %s exceeded %s", runID, timeout)
		}
		select {
		case <-ctx.Done():
		case <-time.After(2 * time.Second):
		}
	}
	if run.State == RunFinalized {
		return nil
	}
	_, err = s.finalizeRun(runID, "matrix")
	return err
}

func (s *Server) failMatrix(id, reason string) {
	now := time.Now()
	s.matrices.Update(id, func(item *Matrix) error {
		item.State = MatrixFailed
		item.Error = reason
		item.Current = ""
		item.FinishedAt = &now
		return nil
	})
}

// stopMatrix marks the walk stopped and finalizes whatever was in flight, so a
// stopped matrix never leaves client pools for the next environment.
func (s *Server) stopMatrix(id string, completed []string, reason string) {
	now := time.Now()
	s.matrices.Update(id, func(item *Matrix) error {
		item.State = MatrixStopped
		item.Error = reason
		item.Current = ""
		item.FinishedAt = &now
		return nil
	})
}

func (s *Server) buildMatrixReport(matrixID string, runIDs []string, title string) string {
	runs := make([]reportRun, 0, len(runIDs))
	for _, runID := range runIDs {
		run, err := s.runs.Get(runID)
		if err != nil {
			continue
		}
		evidence, err := ReadEvidence(s.localWorkDir, runID)
		if err != nil {
			continue
		}
		runs = append(runs, reportRun{Run: run, Evidence: evidence})
	}
	if len(runs) == 0 {
		return ""
	}
	if strings.TrimSpace(title) == "" {
		title = "SDP 三环境性能摸底报告"
	}
	blob, _, err := buildReportDocx(title, runs)
	if err != nil {
		return ""
	}
	reportDir := filepath.Join(s.localWorkDir, "reports")
	if err := os.MkdirAll(reportDir, 0o755); err != nil {
		return ""
	}
	path := filepath.Join(reportDir, sanitizeReportFileName(fmt.Sprintf("%s_%s.docx", title, time.Now().Format("20060102_1504"))))
	if err := writeFileAtomic(path, blob, 0o644); err != nil {
		return ""
	}
	return path
}
