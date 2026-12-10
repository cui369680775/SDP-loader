package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

const (
	// categrafArchiveDownloadAttempts bounds retries across all Manager URLs.
	categrafArchiveDownloadAttempts = 2
	// categrafArchiveDownloadTimeout bounds a single archive GET. It pairs with
	// the Manager's categrafArchiveShipTimeout (15 min): two 7 minute attempts
	// must fit inside the dispatch window the Manager waits on.
	categrafArchiveDownloadTimeout = 7 * time.Minute
)

// downloadCategrafArchive pulls the bundled archive from the Manager over the
// Agent's own HTTP client (archive_path in the start command). The reverse
// poll channel only carries the small command itself; moving the ~55 MiB
// payload onto a normal GET with its own timeout and retries keeps the poll
// heartbeat -- and every other queued monitoring command -- responsive while a
// slow link works through the download.
func (s *Server) downloadCategrafArchive(path, expectedSHA256 string) ([]byte, error) {
	expectedSHA256 = strings.TrimPrefix(strings.ToLower(strings.TrimSpace(expectedSHA256)), "sha256:")
	if expectedSHA256 == "" {
		return nil, fmt.Errorf("download Categraf archive: archive_sha256 is required")
	}
	relPath := strings.TrimSpace(path)
	if !strings.HasPrefix(relPath, "/") {
		relPath = "/" + relPath
	}
	seen := map[string]struct{}{}
	bases := make([]string, 0, len(s.managerURLs)+1)
	for _, base := range append(append([]string{}, s.managerURLs...), s.managerURL) {
		base = strings.TrimRight(strings.TrimSpace(base), "/")
		if base == "" {
			continue
		}
		if _, duplicate := seen[base]; duplicate {
			continue
		}
		seen[base] = struct{}{}
		bases = append(bases, base)
	}
	if len(bases) == 0 {
		return nil, fmt.Errorf("download Categraf archive: no manager URL configured")
	}
	var lastErr error
	for attempt := 1; attempt <= categrafArchiveDownloadAttempts; attempt++ {
		for _, base := range bases {
			target := base + relPath
			data, err := s.fetchCategrafArchive(target)
			if err != nil {
				lastErr = err
				continue
			}
			digest := sha256.Sum256(data)
			if hex.EncodeToString(digest[:]) != expectedSHA256 {
				lastErr = fmt.Errorf("download Categraf archive from %s: SHA-256 mismatch", target)
				continue
			}
			return data, nil
		}
		if attempt < categrafArchiveDownloadAttempts {
			time.Sleep(2 * time.Second)
		}
	}
	return nil, lastErr
}

// fetchCategrafArchive performs one archive GET, bounded by size and timeout.
func (s *Server) fetchCategrafArchive(target string) ([]byte, error) {
	request, err := http.NewRequest(http.MethodGet, target, nil)
	if err != nil {
		return nil, fmt.Errorf("download Categraf archive from %s: %w", target, err)
	}
	request.Header.Set("X-Agent-ID", s.agentID)
	if token := s.currentAuthToken(); token != "" {
		request.Header.Set("X-Agent-Token", token)
	}
	client := newManagerHTTPClient(categrafArchiveDownloadTimeout, s.managerInsecureSkipVerify)
	response, err := client.Do(request)
	if err != nil {
		return nil, fmt.Errorf("download Categraf archive from %s: %w", target, err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
		return nil, fmt.Errorf("download Categraf archive from %s: HTTP %d: %s", target, response.StatusCode, strings.TrimSpace(string(body)))
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, maxCategrafArchiveBytes+1))
	if err != nil {
		return nil, fmt.Errorf("download Categraf archive from %s: %w", target, err)
	}
	if len(data) > maxCategrafArchiveBytes {
		return nil, fmt.Errorf("download Categraf archive from %s: exceeds %d MiB", target, maxCategrafArchiveBytes>>20)
	}
	return data, nil
}
