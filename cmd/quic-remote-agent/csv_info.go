package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// The user pool CSV is a large, rarely-changing static file. Inlining
// csv_content on every /api/run/start costs tens of MB per dispatch per Agent,
// which is pure waste once the Agent already holds the same bytes. The GUI
// asks this endpoint "do you have this exact CSV on disk, and where?" before
// deciding to inline or to dispatch by path.

type csvInfoResponse struct {
	Path       string `json:"path"`
	Exists     bool   `json:"exists"`
	Size       int64  `json:"size,omitempty"`
	SHA256     string `json:"sha256,omitempty"`
	// Rows is the number of CSV data rows on disk (header excluded). The GUI
	// uses it to derive a disjoint 0-based window for every Agent when the CSV
	// is dispatched by path (content not available in the browser).
	Rows       int    `json:"rows,omitempty"`
	Match      bool   `json:"match"`
	Source     string `json:"source,omitempty"`
	CachedPath string `json:"cached_path,omitempty"`
	PathError  string `json:"path_error,omitempty"`
}

func (s *Server) handleCSVInfo(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	query := r.URL.Query()
	csvPath := strings.TrimSpace(query.Get("path"))
	wantSHA := strings.ToLower(strings.TrimSpace(query.Get("sha256")))

	resp := csvInfoResponse{}
	resolved, err := resolveCSVPathForJob(csvPath, s.workDir)
	if err == nil {
		resp.Path = resolved
		if info, statErr := os.Stat(resolved); statErr == nil && !info.IsDir() {
			resp.Exists = true
			resp.Size = info.Size()
			if rows, rowsErr := countCSVDataRowsFile(resolved); rowsErr == nil {
				resp.Rows = rows
			}
			if sum, hashErr := fileSHA256(resolved); hashErr == nil {
				resp.SHA256 = sum
				if wantSHA != "" && sum == wantSHA {
					resp.Match = true
					resp.Source = "path"
				}
			}
		}
	} else {
		resp.PathError = err.Error()
	}

	// Content-addressed fallback: the requested path may be empty or stale,
	// but an identical CSV pushed by an earlier inline dispatch sits in the
	// shared cache under a stable name.
	if wantSHA != "" && !resp.Match {
		if cached, ok := findCSVCachedBySHA(s.csvCacheDir(), wantSHA); ok {
			resp.Match = true
			resp.Source = "cache"
			resp.Path = cached
			resp.CachedPath = cached
			resp.SHA256 = wantSHA
			resp.Exists = true
			if info, statErr := os.Stat(cached); statErr == nil {
				resp.Size = info.Size()
			}
			if rows, rowsErr := countCSVDataRowsFile(cached); rowsErr == nil {
				resp.Rows = rows
			}
		}
	}

	writeJSON(w, http.StatusOK, resp)
}

// countCSVDataRowsFile streams the file so a 30k-row / 20MB user pool does not
// have to be loaded into memory just to answer /api/csv/info.
func countCSVDataRowsFile(path string) (int, error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	return countCSVDataRowsReader(f), nil
}

// countCSVDataRowsReader counts non-empty lines after the header. It mirrors
// the loader's own CSV counting so a window never looks valid here and invalid
// in the loader.
func countCSVDataRowsReader(r io.Reader) int {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), 8*1024*1024)
	lines := 0
	for scanner.Scan() {
		if strings.TrimSpace(scanner.Text()) == "" {
			continue
		}
		lines++
	}
	if lines <= 1 {
		return 0
	}
	return lines - 1
}

// applyCSVRowWindow keeps the header and returns the data rows in the 0-based
// inclusive window [startRow, endRow]. It is the single place multi-agent
// dispatches get their disjoint user pool slice, so two Agents can never lease
// the same account.
func applyCSVRowWindow(content []byte, startRow, endRow int) ([]byte, int, error) {
	if startRow < 0 {
		startRow = 0
	}
	normalized := strings.ReplaceAll(string(content), "\r\n", "\n")
	normalized = strings.ReplaceAll(normalized, "\r", "\n")
	lines := strings.Split(normalized, "\n")
	header := ""
	rows := make([]string, 0, len(lines))
	for _, line := range lines {
		if strings.TrimSpace(line) == "" {
			continue
		}
		if header == "" {
			header = line
			continue
		}
		rows = append(rows, line)
	}
	if header == "" {
		return nil, 0, fmt.Errorf("csv window: file has no header row")
	}
	if endRow < startRow {
		endRow = startRow
	}
	if endRow >= len(rows) {
		return nil, 0, fmt.Errorf("csv window [%d..%d] exceeds %d data rows; Agent has a smaller user pool than the dispatch plan", startRow, endRow, len(rows))
	}
	taken := append([]string{header}, rows[startRow:endRow+1]...)
	return []byte(strings.Join(taken, "\n") + "\n"), endRow - startRow + 1, nil
}

// describeCSVRowWindow renders the window for job logs so the shard a run
// actually used is visible without reading the payload back.
func describeCSVRowWindow(startRow, endRow, rows int) string {
	return "csv window rows " + strconv.Itoa(startRow) + "-" + strconv.Itoa(endRow) +
		" (0-based, inclusive), " + strconv.Itoa(rows) + " users"
}

// persistSharedCSV keeps a copy of an inlined csv_content under a stable name
// in the Agent's shared cache so later dispatches can reference it by path or
// hash instead of re-uploading it. Identical content is left untouched.
func (s *Server) persistSharedCSV(name string, content string) (string, error) {
	if strings.TrimSpace(content) == "" {
		return "", nil
	}
	dir := s.csvCacheDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	target := filepath.Join(dir, cleanName(name, "users.csv"))
	sum := sha256.Sum256([]byte(content))
	want := hex.EncodeToString(sum[:])
	if existing, err := fileSHA256(target); err == nil && existing == want {
		return target, nil
	}
	tmp, err := os.CreateTemp(dir, ".csv-*.tmp")
	if err != nil {
		return "", err
	}
	if _, err := tmp.WriteString(content); err != nil {
		tmp.Close()
		os.Remove(tmp.Name())
		return "", err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmp.Name())
		return "", err
	}
	if err := os.Rename(tmp.Name(), target); err != nil {
		os.Remove(tmp.Name())
		return "", err
	}
	return target, nil
}

func (s *Server) csvCacheDir() string {
	return filepath.Join(s.workDir, "csv-cache")
}

func fileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func findCSVCachedBySHA(dir string, wantSHA string) (string, bool) {
	wantSHA = strings.ToLower(strings.TrimSpace(wantSHA))
	if wantSHA == "" {
		return "", false
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "", false
	}
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if strings.HasPrefix(name, ".") || !strings.EqualFold(filepath.Ext(name), ".csv") {
			continue
		}
		full := filepath.Join(dir, name)
		if sum, err := fileSHA256(full); err == nil && sum == wantSHA {
			return full, true
		}
	}
	return "", false
}

func logCSVCachePersist(csvName string, cachedPath string, err error) {
	if err != nil {
		log.Printf("csv cache: persist %s failed: %v", csvName, err)
		return
	}
	if cachedPath != "" {
		log.Printf("csv cache: kept shared copy %s", cachedPath)
	}
}
