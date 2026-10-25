package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"quic-loader/internal/testspec"
)

type matrixCreateRequest struct {
	Spec         json.RawMessage `json:"spec"`
	Environments []string        `json:"environments"`
	CooldownSec  int             `json:"cooldown_sec"`
	Title        string          `json:"title"`
	Actor        string          `json:"actor"`
	MatrixID     string          `json:"matrix_id"`
}

type matrixActionRequest struct {
	MatrixID string `json:"matrix_id"`
	Actor    string `json:"actor"`
	Reason   string `json:"reason"`
}

// handleMatrixCreate registers a comparison walk. It validates everything up
// front — spec, environments, specialty — so a mistake surfaces here instead of
// after the first environment has already been pressed.
func (s *Server) handleMatrixCreate(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var request matrixCreateRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 32<<20)).Decode(&request); err != nil {
		http.Error(w, "invalid JSON body: "+err.Error(), http.StatusBadRequest)
		return
	}
	if len(request.Spec) == 0 {
		http.Error(w, "spec is required", http.StatusBadRequest)
		return
	}
	document, err := testspec.Parse(request.Spec, false)
	if err != nil {
		http.Error(w, "invalid spec: "+err.Error(), http.StatusBadRequest)
		return
	}
	environments, err := matrixPlan(request.Environments)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	matrixID := strings.TrimSpace(request.MatrixID)
	if matrixID == "" {
		sum := sha256.Sum256(append(request.Spec, []byte(strings.Join(environments, ",")+"\x00"+document.Spec.Specialty)...))
		matrixID = "matrix-" + hex.EncodeToString(sum[:])[:14]
	}
	if existing, err := s.matrices.Get(matrixID); err == nil {
		writeJSON(w, map[string]any{"matrix": existing, "duplicate": true})
		return
	}
	matrix, err := s.matrices.Create(Matrix{
		ID:           matrixID,
		Environments: environments,
		Runs:         map[string]string{},
		CooldownSec:  normaliseCooldown(request.CooldownSec),
		Actor:        request.Actor,
		Spec:         request.Spec,
		Title:        request.Title,
	})
	if err != nil {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	writeJSON(w, map[string]any{"matrix": matrix})
}

// normaliseCooldown keeps a minimum gap between environments: client pools and
// TIME_WAIT sockets need time to drain, and an immediate switch would make the
// next environment inherit the previous one's residue.
func normaliseCooldown(seconds int) int {
	if seconds <= 0 {
		return 120
	}
	if seconds < 30 {
		return 30
	}
	return seconds
}

func (s *Server) handleMatrixApply(w http.ResponseWriter, r *http.Request) {
	if !requirePostJSON(w, r) {
		return
	}
	request, err := decodeMatrixAction(r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	matrix, err := s.matrices.Get(request.MatrixID)
	if err != nil {
		writeJSONStatus(w, http.StatusNotFound, map[string]any{"error": "MATRIX_NOT_FOUND", "message": err.Error()})
		return
	}
	if matrix.State != MatrixCreated {
		http.Error(w, fmt.Sprintf("matrix %s is %s; only a created matrix can be started", matrix.ID, matrix.State), http.StatusConflict)
		return
	}
	if err := s.startMatrix(matrix); err != nil {
		http.Error(w, err.Error(), http.StatusConflict)
		return
	}
	writeJSON(w, map[string]any{"ok": true, "matrix_id": matrix.ID, "environments": matrix.Environments})
}

func (s *Server) handleMatrixStatus(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	matrixID := strings.TrimSpace(r.URL.Query().Get("matrix_id"))
	if matrixID == "" {
		matrices, err := s.matrices.List(50)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, map[string]any{"matrices": matrices})
		return
	}
	matrix, err := s.matrices.Get(matrixID)
	if err != nil {
		writeJSONStatus(w, http.StatusNotFound, map[string]any{"error": "MATRIX_NOT_FOUND", "message": err.Error()})
		return
	}
	writeJSON(w, map[string]any{"matrix": matrix})
}

func (s *Server) handleMatrixStop(w http.ResponseWriter, r *http.Request) {
	if !requirePostJSON(w, r) {
		return
	}
	request, err := decodeMatrixAction(r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if strings.TrimSpace(request.Reason) == "" {
		http.Error(w, "stop requires a reason", http.StatusBadRequest)
		return
	}
	if !s.matrixRunner().cancel(request.MatrixID) {
		http.Error(w, fmt.Sprintf("matrix %s is not running", request.MatrixID), http.StatusConflict)
		return
	}
	now := time.Now()
	matrix, err := s.matrices.Update(request.MatrixID, func(item *Matrix) error {
		item.State = MatrixStopped
		item.Error = request.Reason
		item.Current = ""
		item.FinishedAt = &now
		return nil
	})
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	writeJSON(w, map[string]any{"matrix": matrix})
}

func decodeMatrixAction(r *http.Request) (matrixActionRequest, error) {
	var request matrixActionRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&request); err != nil {
		return request, err
	}
	request.MatrixID = strings.TrimSpace(request.MatrixID)
	if request.MatrixID == "" {
		return request, fmt.Errorf("matrix_id is required")
	}
	return request, nil
}
