package jobrunner

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
)

func ReadFileLimited(path string, maxBytes int64) ([]byte, bool, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, false, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, false, err
	}
	if st.Size() <= maxBytes {
		b, err := io.ReadAll(f)
		return b, false, err
	}
	limited := io.LimitReader(f, maxBytes)
	b, err := io.ReadAll(limited)
	return b, true, err
}

func AppendJobLog(job *Job, line string) {
	job.Mu.Lock()
	defer job.Mu.Unlock()
	if !ShouldKeepJobLogLine(job.LogMode, line) {
		return
	}
	job.LogLines = append(job.LogLines, line)
	if len(job.LogLines) > 2000 {
		job.LogLines = job.LogLines[len(job.LogLines)-2000:]
	}
}

func NormalizeJobLogMode(mode string) string {
	mode = strings.ToLower(strings.TrimSpace(mode))
	switch mode {
	case "debug", "detail", "detailed", "verbose", "full":
		return "debug"
	case "quiet", "compact", "summary", "normal", "":
		return "compact"
	default:
		return mode
	}
}

func ShouldKeepJobLogLine(mode, line string) bool {
	if NormalizeJobLogMode(mode) == "debug" {
		return true
	}
	text := strings.TrimSpace(line)
	if text == "" {
		return false
	}
	lower := strings.ToLower(text)
	if strings.Contains(lower, "ready detail user=") {
		return false
	}
	keywords := []string{
		"[err]", "[warn]", "[stop]", " failed", " failure", " timeout", " killed",
		"scheduler started", "job started", "stage ", "summary", "threshold",
		"journey completed", "scenario completed", "configured ready", "handshake timeout",
		"planned duration", "real business", "mixed journey", "mixed scenario",
	}
	for _, keyword := range keywords {
		if strings.Contains(lower, keyword) {
			return true
		}
	}
	return false
}

func StreamLogs(job *Job, r io.Reader, prefix string) {
	// A loader that prints one line longer than the scanner buffer stops this
	// loop silently: the pipe is never drained again, the child blocks on write
	// and the job stays "running" forever with no error anywhere.
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for sc.Scan() {
		job.Mu.Lock()
		job.LogLines = append(job.LogLines, prefix+sc.Text())
		if len(job.LogLines) > 2000 {
			job.LogLines = job.LogLines[len(job.LogLines)-2000:]
		}
		job.Mu.Unlock()
	}
	if err := sc.Err(); err != nil {
		message := fmt.Sprintf("%slog stream aborted: %v", prefix, err)
		job.Mu.Lock()
		job.LogLines = append(job.LogLines, message)
		if len(job.LogLines) > 2000 {
			job.LogLines = job.LogLines[len(job.LogLines)-2000:]
		}
		job.Mu.Unlock()
		log.Printf("[error] job %s log stream aborted: %v", job.ID, err)
	}
}

func JobLogTail(lines []string, r *http.Request) (string, int, int, bool) {
	total := len(lines)
	tail := 200
	if raw := strings.TrimSpace(r.URL.Query().Get("log_tail")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			tail = n
		}
	}
	if tail < 0 {
		tail = 0
	}
	if tail > 2000 {
		tail = 2000
	}
	start := total - tail
	if start < 0 {
		start = 0
	}
	return strings.Join(lines[start:], "\n"), total, tail, start > 0
}

const defaultJSONMapReadLimit = 24 << 20

func ReadJSONMap(path string) (map[string]any, bool) {
	return ReadJSONMapLimited(path, defaultJSONMapReadLimit)
}

// ReadJSONMapLimited refuses to read oversized summaries into memory. Long
// unified runs previously grew summary.json far beyond the reverse-channel
// envelope and caused an allocation spike on every status poll.
func ReadJSONMapLimited(path string, maxBytes int64) (map[string]any, bool) {
	f, err := os.Open(path)
	if err != nil {
		return nil, false
	}
	defer f.Close()
	if st, statErr := f.Stat(); statErr == nil && maxBytes > 0 && st.Size() > maxBytes {
		return nil, false
	}
	b, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil || (maxBytes > 0 && int64(len(b)) > maxBytes) {
		return nil, false
	}
	var out map[string]any
	if err := json.Unmarshal(b, &out); err != nil {
		return nil, false
	}
	return out, true
}

func IsTerminalStatus(status string) bool {
	return status == "done" || status == "failed" || status == "stopped"
}

func ReadTailFile(path string, maxBytes int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if st.Size() <= maxBytes {
		return io.ReadAll(f)
	}
	start := st.Size() - maxBytes
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return nil, err
	}
	b, err := io.ReadAll(f)
	if err != nil {
		return nil, err
	}
	if idx := bytes.IndexByte(b, '\n'); idx >= 0 && idx+1 < len(b) {
		b = b[idx+1:]
	}
	return b, nil
}
