package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func contentSHA256Hex(content string) string {
	sum := sha256.Sum256([]byte(content))
	return hex.EncodeToString(sum[:])
}

func queryCSVInfo(t *testing.T, s *Server, query string) csvInfoResponse {
	t.Helper()
	rec := httptest.NewRecorder()
	s.handleCSVInfo(rec, httptest.NewRequest(http.MethodGet, "/api/csv/info?"+query, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var resp csvInfoResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	return resp
}

func TestPersistSharedCSVIsIdempotentAndRewritesOnChange(t *testing.T) {
	s := &Server{workDir: t.TempDir()}
	pool := "username\nu1\nu2\n"
	first, err := s.persistSharedCSV("users_base_info.csv", pool)
	if err != nil {
		t.Fatalf("persist: %v", err)
	}
	second, err := s.persistSharedCSV("users_base_info.csv", pool)
	if err != nil || second != first {
		t.Fatalf("idempotent persist = %q, %v; want %q", second, err, first)
	}
	changed := "username\nu1\nu2\nu3\n"
	third, err := s.persistSharedCSV("users_base_info.csv", changed)
	if err != nil || third != first {
		t.Fatalf("rewrite persist = %q, %v; want %q", third, err, first)
	}
	got, err := os.ReadFile(third)
	if err != nil {
		t.Fatalf("read cached csv: %v", err)
	}
	if string(got) != changed {
		t.Fatalf("cached content not updated: got %d bytes", len(got))
	}
}

func TestHandleCSVInfoMatchesCacheBySHAWhenPathIsUnknown(t *testing.T) {
	s := &Server{workDir: t.TempDir()}
	pool := "username\nu1\nu2\n"
	cached, err := s.persistSharedCSV("pool.csv", pool)
	if err != nil {
		t.Fatalf("persist: %v", err)
	}
	resp := queryCSVInfo(t, s, "path=samples/pool.csv&sha256="+contentSHA256Hex(pool))
	if !resp.Match || resp.Source != "cache" {
		t.Fatalf("expected cache match, got %+v", resp)
	}
	if resp.Path != cached {
		t.Fatalf("path = %q, want %q", resp.Path, cached)
	}
}

func TestHandleCSVInfoMatchesExactPathAndRejectsOtherContent(t *testing.T) {
	work := t.TempDir()
	s := &Server{workDir: work}
	pool := "username\nu1\n"
	if err := os.WriteFile(filepath.Join(work, "pool.csv"), []byte(pool), 0o644); err != nil {
		t.Fatalf("seed csv: %v", err)
	}
	match := queryCSVInfo(t, s, "path=pool.csv&sha256="+contentSHA256Hex(pool))
	if !match.Match || match.Source != "path" || !match.Exists {
		t.Fatalf("expected path match, got %+v", match)
	}
	mismatch := queryCSVInfo(t, s, "path=pool.csv&sha256="+contentSHA256Hex("username\nother\n"))
	if mismatch.Match {
		t.Fatalf("expected mismatch, got %+v", mismatch)
	}
}
