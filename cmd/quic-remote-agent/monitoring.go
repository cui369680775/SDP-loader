package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/golang/snappy"
	"github.com/prometheus/prometheus/prompb"
)

const (
	monitoringMaxRequestBytes = 8 << 20
	monitoringMaxAlerts       = 100
	monitoringRunRetention    = time.Hour
	monitoringMaxRetainedRuns = 128
	// monitoringSweepInterval is how often finished runs are reaped.
	monitoringSweepInterval    = 5 * time.Minute
	monitoringTimelineMaxBytes = 64 << 20
	monitoringTimelineBackups  = 3
	// The writer may need a short drain period after the process is stopped.
	// The manager must wait for this before archiving the monitor run.
	categrafStopWaitTimeout = 10 * time.Second
	// categrafSweepInterval is how often collectors are checked against the
	// lifecycle of the monitoring run they were started for.
	categrafSweepInterval = 30 * time.Second
	// monitoringMaxPointsPerSeries bounds each (node, metric) series. Without a
	// cap, a long-running monitor run accumulates points indefinitely -- a full
	// (since-less) snapshot of that series is what GUI polling used to fetch on
	// every refresh, and that snapshot is proxied through the reverse command
	// channel, which has its own hard ceiling (reverseMaxResponseBytes = 32 MiB
	// raw in cmd/quic-remote-agent/reverse_session.go, further inflated by
	// base64 in the JSON-encoded command result). 17280 covers a 24h run at the
	// minimum allowed 5s interval (see the IntervalSec validation elsewhere in
	// this file); beyond that, the oldest points are dropped -- the same
	// fixed-window
	// trade-off already used for scheduler runtime timelines elsewhere in this
	// codebase (e.g. cmd/business-loader/unified_runtime.go's 600-entry cap).
	monitoringMaxPointsPerSeries = 17280
	// monitoringSnapshotMaxPointsPerSeries caps how many points a single
	// MonitoringSeries carries in one snapshot response. A first full pull
	// (no `since`) on a long run over many nodes would otherwise ship the whole
	// 17280-point history of every series back through the reverse tunnel in one
	// response -- gigabytes on the WAN, far past the dispatch deadline. Keeping
	// only the most recent window makes the first payload bounded no matter how
	// long the run has been going; incremental polls (with `since`) are already
	// small and unaffected.
	monitoringSnapshotMaxPointsPerSeries = 720
	monitoringMaxRemoteCounters          = 4096

	// maxCategrafArchiveBytes must match maxInlineCategrafArchiveBytes in
	// cmd/quic-agent-manager/monitoring.go.
	maxCategrafArchiveBytes = 64 << 20
	// managedCategrafReleasePrefix names the per-release install directory. The
	// suffix is the first 12 hex chars of the archive SHA-256, which doubles as
	// the version fingerprint reported back to the manager.
	managedCategrafReleasePrefix = "package-"
	// managedCategrafFingerprintLength is how much of the archive SHA-256 hex
	// digest identifies a release directory.
	managedCategrafFingerprintLength = 12
	// categrafJobMetaFile is the sidecar a started collector leaves next to its
	// pid file. The job table itself only lives in memory, so this file is what
	// lets a fresh incarnation of the Agent rebuild it after a restart instead
	// of answering status/stop with "Categraf job not found".
	categrafJobMetaFile = "job.json"
	// categrafStartMaxRequestBytes covers the base64-encoded archive (4/3 of the
	// raw size) plus the surrounding JSON fields, with headroom.
	categrafStartMaxRequestBytes = 96 << 20
)

type MonitoringStartRequest struct {
	TestRunID    string                     `json:"test_run_id,omitempty"`
	MonitorRunID string                     `json:"monitor_run_id,omitempty"`
	Source       string                     `json:"source"`
	IntervalSec  int                        `json:"interval_sec,omitempty"`
	BaselineSec  int                        `json:"baseline_sec,omitempty"`
	TailSec      int                        `json:"tail_sec,omitempty"`
	Prometheus   MonitoringPrometheusConfig `json:"prometheus,omitempty"`
	Nodes        []MonitoringNode           `json:"nodes"`
	ReceiverURL  string                     `json:"receiver_url,omitempty"`
}

type MonitoringPrometheusConfig struct {
	URL         string `json:"url"`
	BearerToken string `json:"bearer_token,omitempty"`
	InsecureTLS bool   `json:"insecure_tls,omitempty"`
}

type MonitoringNode struct {
	NodeID              string  `json:"node_id"`
	DisplayName         string  `json:"display_name,omitempty"`
	NetworkInterface    string  `json:"network_interface,omitempty"`
	NetworkCapacityMbps float64 `json:"network_capacity_mbps,omitempty"`
	Source              string  `json:"source,omitempty"`
	CategrafAgent       string  `json:"categraf_agent_id,omitempty"`
	Selector            string  `json:"selector,omitempty"`
	PrometheusURL       string  `json:"prometheus_url,omitempty"`
	BearerToken         string  `json:"prometheus_bearer_token,omitempty"`
	InsecureTLS         bool    `json:"prometheus_insecure_tls,omitempty"`
	LabelName           string  `json:"label_name,omitempty"`
	LabelValue          string  `json:"label_value,omitempty"`
}

type MonitoringPoint struct {
	At    time.Time `json:"at"`
	Value *float64  `json:"value"`
}

type MonitoringSeries struct {
	NodeID string            `json:"node_id"`
	Metric string            `json:"metric"`
	Unit   string            `json:"unit"`
	Points []MonitoringPoint `json:"points"`
}

type MonitoringGap struct {
	NodeID string    `json:"node_id,omitempty"`
	Metric string    `json:"metric,omitempty"`
	At     time.Time `json:"at"`
	Reason string    `json:"reason"`
}

type MonitoringAlert struct {
	NodeID    string    `json:"node_id"`
	Metric    string    `json:"metric"`
	Threshold float64   `json:"threshold"`
	Value     float64   `json:"value"`
	At        time.Time `json:"at"`
}

type MonitoringCoverage struct {
	Expected  int `json:"expected"`
	Reporting int `json:"reporting"`
}

type MonitoringSnapshot struct {
	MonitorRunID string             `json:"monitor_run_id"`
	TestRunID    string             `json:"test_run_id,omitempty"`
	State        string             `json:"state"`
	Source       string             `json:"source"`
	IntervalSec  int                `json:"interval_sec"`
	StartedAt    time.Time          `json:"started_at"`
	FinishedAt   *time.Time         `json:"finished_at,omitempty"`
	LastSampleAt *time.Time         `json:"last_sample_at,omitempty"`
	Coverage     MonitoringCoverage `json:"coverage"`
	Nodes        []MonitoringNode   `json:"nodes"`
	Series       []MonitoringSeries `json:"series"`
	Gaps         []MonitoringGap    `json:"gaps"`
	Alerts       []MonitoringAlert  `json:"alerts"`
	Error        string             `json:"error,omitempty"`
	Cursor       string             `json:"cursor,omitempty"`
	// Truncated reports that at least one series in this response was capped to
	// monitoringSnapshotMaxPointsPerSeries. The GUI uses it only for
	// diagnostics; the render path is unaffected because the GUI already folds
	// each response into what it holds (see mergeMonitoringSnapshot).
	Truncated bool `json:"truncated,omitempty"`
}

type monitoringRun struct {
	mu         sync.RWMutex
	timelineMu sync.Mutex

	req            MonitoringStartRequest
	id             string
	outputDir      string
	state          string
	startedAt      time.Time
	finishedAt     *time.Time
	lastSample     *time.Time
	errText        string
	writeToken     string
	series         map[string]*MonitoringSeries
	gaps           []MonitoringGap
	alerts         []MonitoringAlert
	remoteCounters map[string]remoteCounter
	promClients    map[string]*http.Client
	cancel         context.CancelFunc
	done           chan struct{}
}

type remoteCounter struct {
	at    time.Time
	value float64
}

type monitoringManager struct {
	workDir string
	mu      sync.RWMutex
	runs    map[string]*monitoringRun
}

type ManagedCategrafRequest struct {
	MonitorRunID  string `json:"monitor_run_id"`
	NodeID        string `json:"node_id"`
	ReceiverURL   string `json:"receiver_url"`
	ConfigTOML    string `json:"config_toml"`
	BinaryPath    string `json:"binary_path,omitempty"`
	InstallDir    string `json:"install_dir,omitempty"`
	ArchiveBase64 string `json:"archive_base64,omitempty"`
	ArchiveSHA256 string `json:"archive_sha256,omitempty"`
	// ArchivePath is the Manager route the archive is pulled from instead of
	// receiving it inline (see downloadCategrafArchive). Older Managers only
	// send ArchiveBase64; newer Managers only send ArchivePath, except for the
	// 409 inline fallback aimed at older Agents.
	ArchivePath string `json:"archive_path,omitempty"`
	// HostsRun tells this Agent whether the monitoring run the collector feeds
	// lives here (the Manager knows: it starts the run on the coordinator and
	// only deploys collectors to targets). When omitted the Agent falls back to
	// its own run table, which is correct only if the run was started first.
	HostsRun *bool `json:"hosts_run,omitempty"`
}

// categrafJobMeta is the on-disk record behind categrafJobMetaFile.
type categrafJobMeta struct {
	MonitorRunID string `json:"monitor_run_id"`
	NodeID       string `json:"node_id,omitempty"`
	// HostsRun marks a collector whose run is hosted by THIS Agent. Only such
	// jobs may be judged from the local run table: on a collector-only Agent
	// the run is absent locally by design, and that absence must not be read as
	// a terminal run (it used to stop every remote collector within one sweep).
	HostsRun bool `json:"hosts_run"`
}

type managedCategraf struct {
	ID           string    `json:"id"`
	MonitorRunID string    `json:"monitor_run_id"`
	NodeID       string    `json:"node_id"`
	RemoteDir    string    `json:"remote_dir"`
	BinaryPath   string    `json:"binary_path"`
	PID          int       `json:"pid"`
	Status       string    `json:"status"`
	StartedAt    time.Time `json:"started_at"`
	HostsRun     bool      `json:"hosts_run"`
	Error        string    `json:"error,omitempty"`
	LogTail      string    `json:"log_tail,omitempty"`
	Command      *exec.Cmd `json:"-"`
	done         chan struct{}
}

func (s *Server) handleCategrafStart(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req ManagedCategrafRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, categrafStartMaxRequestBytes)).Decode(&req); err != nil {
		if _, ok := err.(*http.MaxBytesError); ok {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "Categraf request exceeds the maximum size"})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if strings.TrimSpace(req.MonitorRunID) == "" || strings.TrimSpace(req.ConfigTOML) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "monitor_run_id and config_toml are required"})
		return
	}
	// binary_path comes from the manager's cached health snapshot and can be
	// stale, so every candidate is stat-checked before use and the archive stays
	// the last resort. Trusting the reported path blindly would turn a stale
	// snapshot into a hard failure even when a usable binary is available.
	binaryPath := ""
	for _, candidate := range []string{strings.TrimSpace(req.BinaryPath), firstNonEmptyCategrafPath(s.resolveCategraf())} {
		if candidate == "" {
			continue
		}
		if _, err := os.Stat(candidate); err == nil {
			binaryPath = candidate
			break
		}
	}
	if binaryPath == "" && strings.TrimSpace(req.ArchiveBase64) != "" {
		installed, installErr := installManagedCategrafArchive(s.workDir, req.InstallDir, req.ArchiveBase64, req.ArchiveSHA256)
		if installErr != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": installErr.Error()})
			return
		}
		binaryPath = installed
		s.categrafBin = installed
	}
	if binaryPath == "" && strings.TrimSpace(req.ArchivePath) != "" {
		// Pull mode: the ~55 MiB archive arrives on this Agent's own HTTP
		// connection, not inside a reverse poll response, so the poll heartbeat
		// (and every other queued monitoring command) stays responsive while a
		// slow link chews through the download. A download failure is a 502 so
		// the Manager can tell "route unavailable" apart from its own 409
		// legacy-inline trigger.
		archiveData, downloadErr := s.downloadCategrafArchive(req.ArchivePath, req.ArchiveSHA256)
		if downloadErr != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": downloadErr.Error()})
			return
		}
		installed, installErr := installCategrafArchiveBytes(s.workDir, req.InstallDir, archiveData, req.ArchiveSHA256)
		if installErr != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": installErr.Error()})
			return
		}
		binaryPath = installed
		s.categrafBin = installed
	}
	if binaryPath == "" {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Categraf binary is not installed on this Agent; redeploy with the bundled archive"})
		return
	}
	id := fmt.Sprintf("categraf-%s-%d", safeMonitoringFileName(req.MonitorRunID), time.Now().UnixNano())
	dir := filepath.Join(s.workDir, "categraf", id)
	if err := os.MkdirAll(filepath.Join(dir, "conf"), 0o750); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	hostsRun := false
	if req.HostsRun != nil {
		hostsRun = *req.HostsRun
	} else if s.monitoring != nil {
		if _, err := s.monitoring.get(req.MonitorRunID); err == nil {
			hostsRun = true
		}
	}
	configTOML, err := s.managedCategrafConfig(req, hostsRun)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if err := writeCategrafJobMeta(dir, categrafJobMeta{MonitorRunID: req.MonitorRunID, NodeID: req.NodeID, HostsRun: hostsRun}); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": fmt.Sprintf("write Categraf job metadata: %v", err)})
		return
	}
	if err := copyManagedCategrafConfig(binaryPath, filepath.Join(dir, "conf")); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	configPath := filepath.Join(dir, "conf", "config.toml")
	if err := os.WriteFile(configPath, []byte(configTOML), 0o600); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	if err := writeCategrafKernelInputs(filepath.Join(dir, "conf")); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	command := exec.Command(binaryPath, "-configs", filepath.Join(dir, "conf"))
	applyHiddenProcess(command)
	logFile, err := os.OpenFile(filepath.Join(dir, "categraf.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	command.Stdout, command.Stderr = logFile, logFile
	if err := command.Start(); err != nil {
		_ = logFile.Close()
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	_ = logFile.Close()
	if err := os.WriteFile(filepath.Join(dir, "pid"), []byte(strconv.Itoa(command.Process.Pid)+"\n"), 0o600); err != nil {
		_ = command.Process.Kill()
		_, _ = command.Process.Wait()
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": fmt.Sprintf("write Categraf pid file: %v", err)})
		return
	}
	item := &managedCategraf{ID: id, MonitorRunID: req.MonitorRunID, NodeID: req.NodeID, RemoteDir: dir, BinaryPath: binaryPath, PID: command.Process.Pid, Status: "running", StartedAt: time.Now(), HostsRun: hostsRun, Command: command, done: make(chan struct{})}
	s.mu.Lock()
	if s.categrafJobs == nil {
		s.categrafJobs = map[string]*managedCategraf{}
	}
	s.categrafJobs[id] = item
	s.mu.Unlock()
	go func() {
		err := command.Wait()
		s.mu.Lock()
		if current := s.categrafJobs[id]; current != nil {
			if err != nil && current.Status == "running" {
				current.Status, current.Error = "failed", err.Error()
				current.LogTail = readCategrafLogTail(current.RemoteDir)
			} else if current.Status == "running" {
				current.Status = "stopped"
				current.Error = "采集进程已退出（退出码 0，非正常停止）"
				current.LogTail = readCategrafLogTail(current.RemoteDir)
			}
			close(current.done)
		}
		s.mu.Unlock()
		_ = os.Remove(filepath.Join(item.RemoteDir, "pid"))
	}()
	writeJSON(w, http.StatusOK, item)
}

func (s *Server) managedCategrafConfig(req ManagedCategrafRequest, hostsRun bool) (string, error) {
	if !hostsRun || strings.TrimSpace(s.listen) == "" {
		return req.ConfigTOML, nil
	}
	if s.monitoring == nil {
		return "", fmt.Errorf("local monitoring manager is unavailable")
	}
	run, err := s.monitoring.get(req.MonitorRunID)
	if err != nil {
		return "", err
	}
	host, port, err := net.SplitHostPort(strings.TrimSpace(s.listen))
	if err != nil {
		return "", fmt.Errorf("invalid Agent listen address for local Categraf receiver: %w", err)
	}
	portNumber, err := strconv.Atoi(port)
	if err != nil || portNumber < 1 || portNumber > 65535 {
		return "", fmt.Errorf("invalid Agent listen port for local Categraf receiver")
	}
	switch host {
	case "", "0.0.0.0":
		host = "127.0.0.1"
	case "::":
		host = "::1"
	}
	return buildCategrafRemoteWriteConfig(run, "http://"+net.JoinHostPort(host, port), req.NodeID)
}

func writeCategrafKernelInputs(confDir string) error {
	cpuDir := filepath.Join(confDir, "input.cpu")
	connDir := filepath.Join(confDir, "input.conntrack")
	if err := os.MkdirAll(cpuDir, 0o750); err != nil {
		return err
	}
	if err := os.MkdirAll(connDir, 0o750); err != nil {
		return err
	}
	cpu := "[[inputs.cpu]]\ncollect_per_cpu = true\n"
	conn := "[[inputs.conntrack]]\nfiles = [\"nf_conntrack_count\", \"nf_conntrack_max\"]\ndirs = [\"/proc/sys/net/netfilter\", \"/proc/sys/net/ipv4/netfilter\"]\nquiet = true\n"
	if err := os.WriteFile(filepath.Join(cpuDir, "cpu.toml"), []byte(cpu), 0o600); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(connDir, "conntrack.toml"), []byte(conn), 0o600)
}

func copyManagedCategrafConfig(binaryPath, targetDir string) error {
	binaryPath = filepath.Clean(strings.TrimSpace(binaryPath))
	targetDir = filepath.Clean(strings.TrimSpace(targetDir))
	if binaryPath == "." || targetDir == "." {
		return fmt.Errorf("Categraf binary and config directory are required")
	}
	candidates := []string{
		filepath.Join(filepath.Dir(binaryPath), "conf"),
		filepath.Join(filepath.Dir(filepath.Dir(binaryPath)), "conf"),
		filepath.Join(string(filepath.Separator), "etc", "categraf"),
	}
	var sourceDir string
	for _, candidate := range candidates {
		info, err := os.Stat(candidate)
		if err == nil && info.IsDir() {
			sourceDir = candidate
			break
		}
	}
	if sourceDir == "" {
		return fmt.Errorf("Categraf config directory not found next to %s", binaryPath)
	}
	return filepath.Walk(sourceDir, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(sourceDir, path)
		if err != nil {
			return err
		}
		if rel == "." {
			return os.MkdirAll(targetDir, 0o750)
		}
		if filepath.Clean(rel) == "config.toml" {
			return nil
		}
		destination := filepath.Join(targetDir, rel)
		if info.IsDir() {
			return os.MkdirAll(destination, info.Mode().Perm())
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		contents, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if err := os.MkdirAll(filepath.Dir(destination), 0o750); err != nil {
			return err
		}
		mode := info.Mode().Perm()
		if mode == 0 {
			mode = 0o600
		}
		return os.WriteFile(destination, contents, mode)
	})
}

func installManagedCategrafArchive(workDir, installDir, encodedArchive, expectedSHA256 string) (string, error) {
	archiveData, err := base64.StdEncoding.DecodeString(strings.TrimSpace(encodedArchive))
	if err != nil {
		return "", fmt.Errorf("decode Categraf archive: %w", err)
	}
	return installCategrafArchiveBytes(workDir, installDir, archiveData, expectedSHA256)
}

// installCategrafArchiveBytes unpacks a verified Categraf archive into the
// managed release directory. It is shared by the inline (base64) and pull
// (archive_path) paths so both enforce the same size cap, SHA-256 check and
// extraction rules.
func installCategrafArchiveBytes(workDir, installDir string, archiveData []byte, expectedSHA256 string) (string, error) {
	if len(archiveData) == 0 || len(archiveData) > maxCategrafArchiveBytes {
		return "", fmt.Errorf("Categraf archive must be between 1 byte and %d MiB", maxCategrafArchiveBytes>>20)
	}
	digest := sha256.Sum256(archiveData)
	actualSHA256 := hex.EncodeToString(digest[:])
	expectedSHA256 = strings.TrimPrefix(strings.ToLower(strings.TrimSpace(expectedSHA256)), "sha256:")
	if expectedSHA256 == "" || actualSHA256 != expectedSHA256 {
		return "", fmt.Errorf("Categraf archive SHA-256 mismatch")
	}

	baseDir, err := managedCategrafInstallDir(workDir, installDir)
	if err != nil {
		return "", err
	}
	releaseDir := filepath.Join(baseDir, managedCategrafReleasePrefix+actualSHA256[:managedCategrafFingerprintLength])
	if existing := findManagedCategrafBinary(releaseDir); existing != "" {
		return existing, nil
	}
	if err := os.MkdirAll(releaseDir, 0o750); err != nil {
		return "", fmt.Errorf("create Categraf install directory: %w", err)
	}

	gzipReader, err := gzip.NewReader(bytes.NewReader(archiveData))
	if err != nil {
		return "", fmt.Errorf("open Categraf archive: %w", err)
	}
	defer gzipReader.Close()
	tarReader := tar.NewReader(gzipReader)
	var extractedBytes int64
	var binaryPath string
	for {
		header, nextErr := tarReader.Next()
		if nextErr == io.EOF {
			break
		}
		if nextErr != nil {
			return "", fmt.Errorf("read Categraf archive: %w", nextErr)
		}
		cleanName := filepath.Clean(filepath.FromSlash(header.Name))
		if cleanName == "." || filepath.IsAbs(cleanName) || cleanName == ".." || strings.HasPrefix(cleanName, ".."+string(filepath.Separator)) {
			return "", fmt.Errorf("unsafe Categraf archive path %q", header.Name)
		}
		targetPath := filepath.Join(releaseDir, cleanName)
		switch header.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(targetPath, 0o750); err != nil {
				return "", err
			}
		case tar.TypeReg, tar.TypeRegA:
			extractedBytes += header.Size
			if header.Size < 0 || extractedBytes > 256<<20 {
				return "", fmt.Errorf("Categraf archive expands beyond 256 MiB")
			}
			if err := os.MkdirAll(filepath.Dir(targetPath), 0o750); err != nil {
				return "", err
			}
			file, openErr := os.OpenFile(targetPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o640)
			if openErr != nil {
				return "", openErr
			}
			_, copyErr := io.CopyN(file, tarReader, header.Size)
			closeErr := file.Close()
			if copyErr != nil {
				return "", copyErr
			}
			if closeErr != nil {
				return "", closeErr
			}
			if filepath.Base(targetPath) == "categraf" {
				binaryPath = targetPath
			}
		}
	}
	if binaryPath == "" {
		return "", fmt.Errorf("Categraf archive does not contain the categraf executable")
	}
	if err := os.Chmod(binaryPath, 0o750); err != nil {
		return "", err
	}
	return binaryPath, nil
}

func managedCategrafInstallDir(workDir, configured string) (string, error) {
	configured = strings.TrimSpace(configured)
	if configured == "" {
		return filepath.Join(workDir, "categraf-managed"), nil
	}
	if configured == "~" || strings.HasPrefix(configured, "~/") || strings.HasPrefix(configured, `~\`) {
		homeDir, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		if configured == "~" {
			return homeDir, nil
		}
		return filepath.Join(homeDir, configured[2:]), nil
	}
	if filepath.IsAbs(configured) {
		return filepath.Clean(configured), nil
	}
	return filepath.Join(workDir, configured), nil
}

func findManagedCategrafBinary(root string) string {
	var found string
	_ = filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err == nil && !info.IsDir() && info.Name() == "categraf" {
			found = path
			return filepath.SkipAll
		}
		return nil
	})
	return found
}

// firstNonEmptyCategrafPath discards the resolve error so a lookup miss simply
// contributes no candidate to the probe order.
func firstNonEmptyCategrafPath(path string, _ error) string {
	return strings.TrimSpace(path)
}

// managedCategrafFingerprint reports the archive fingerprint of the Categraf
// release already installed under the managed directory, derived from the
// "package-<sha256[:12]>" release directory written by
// installManagedCategrafArchive. The empty string means no managed release was
// found, so the manager must ship the archive.
//
// This is what lets a restarted Agent recognise an existing install instead of
// forcing the manager to resend the whole archive.
func (s *Server) managedCategrafFingerprint() (binaryPath string, fingerprint string) {
	baseDir, err := managedCategrafInstallDir(s.workDir, "")
	if err != nil {
		return "", ""
	}
	entries, err := os.ReadDir(baseDir)
	if err != nil {
		return "", ""
	}
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), managedCategrafReleasePrefix) {
			continue
		}
		releaseDir := filepath.Join(baseDir, entry.Name())
		binary := findManagedCategrafBinary(releaseDir)
		if binary == "" {
			continue
		}
		return binary, strings.TrimPrefix(entry.Name(), managedCategrafReleasePrefix)
	}
	return "", ""
}

func (s *Server) handleCategrafStop(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		ID      string `json:"id"`
		Cleanup bool   `json:"cleanup"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	item, ok := s.stopCategrafJob(req.ID, req.Cleanup)
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Categraf job not found"})
		return
	}
	writeJSON(w, http.StatusOK, item)
}

// writeCategrafJobMeta persists the sidecar that lets a later incarnation of
// this Agent rebuild the job table from the collector's directory.
func writeCategrafJobMeta(dir string, meta categrafJobMeta) error {
	data, err := json.Marshal(meta)
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, categrafJobMetaFile), data, 0o600)
}

// readCategrafJobMeta returns the sidecar of a collector directory. A missing
// sidecar yields a zero value, which marks a job written by an Agent version
// that predates it: such a job is kept (never reaped) because whether it feeds
// a local run cannot be established after the fact.
func readCategrafJobMeta(dir string) categrafJobMeta {
	var meta categrafJobMeta
	data, err := os.ReadFile(filepath.Join(dir, categrafJobMetaFile))
	if err != nil {
		return meta
	}
	_ = json.Unmarshal(data, &meta)
	return meta
}

// safeCategrafJobID keeps ids arriving on the query string or in a stop body
// out of any path built from them.
func safeCategrafJobID(id string) bool {
	if id == "" || len(id) > 128 || id == "." || id == ".." {
		return false
	}
	if strings.ContainsAny(id, `/\`) || strings.Contains(id, "..") {
		return false
	}
	return filepath.Base(id) == id
}

// adoptCategrafJob rebuilds a job from the per-run directory a previous
// incarnation of this Agent created. Status and stop both fall back to it, so
// an Agent restart no longer turns a live collector into "Categraf job not
// found" -- a 404 the Manager reported as a failed collector on every poll and
// the GUI treated as a fatal refresh error.
//
// The process is only claimed when its pid can be tied back to the job
// directory (Linux /proc cmdline). Elsewhere a pid file is neither adopted nor
// signalled, matching the rule of never touching what cannot be identified.
func (s *Server) adoptCategrafJob(id string) (*managedCategraf, bool) {
	if !safeCategrafJobID(id) {
		return nil, false
	}
	s.mu.Lock()
	if existing := s.categrafJobs[id]; existing != nil {
		s.mu.Unlock()
		return existing, true
	}
	s.mu.Unlock()

	dir := filepath.Join(s.workDir, "categraf", id)
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		return nil, false
	}
	item := &managedCategraf{
		ID:        id,
		RemoteDir: dir,
		Status:    "stopped",
		StartedAt: info.ModTime(),
	}
	if meta := readCategrafJobMeta(dir); meta.MonitorRunID != "" || meta.HostsRun {
		item.MonitorRunID = meta.MonitorRunID
		item.NodeID = meta.NodeID
		item.HostsRun = meta.HostsRun
	}
	if pidData, pidErr := os.ReadFile(filepath.Join(dir, "pid")); pidErr == nil {
		if pid, convErr := strconv.Atoi(strings.TrimSpace(string(pidData))); convErr == nil && pid > 1 {
			if runtime.GOOS != "linux" {
				return nil, false
			}
			if categrafProcessMatchesDir(pid, dir) {
				item.PID = pid
				item.Status = "running"
			}
		}
	}
	s.mu.Lock()
	if existing := s.categrafJobs[id]; existing != nil {
		s.mu.Unlock()
		return existing, true
	}
	s.categrafJobs[id] = item
	s.mu.Unlock()
	log.Printf("categraf: re-adopted job %s from %s with status %q", id, dir, item.Status)
	return item, true
}

// lookupCategrafJob resolves a job id, rebuilding it from disk when this
// incarnation of the Agent does not know it yet.
func (s *Server) lookupCategrafJob(id string) *managedCategraf {
	id = strings.TrimSpace(id)
	if id == "" {
		return nil
	}
	s.mu.Lock()
	item := s.categrafJobs[id]
	s.mu.Unlock()
	if item != nil {
		return item
	}
	item, _ = s.adoptCategrafJob(id)
	return item
}

// refreshCategrafJobState re-checks the pid file of a job adopted from disk.
// Such a job has no *exec.Cmd to Wait on, so a collector that exits on its own
// would otherwise report "running" forever. Caller must hold s.mu.
func refreshCategrafJobState(item *managedCategraf) {
	if item.Command != nil || item.PID <= 0 || item.Status != "running" {
		return
	}
	if alive, verified := categrafCollectorAlive(item.PID, item.RemoteDir); verified && !alive {
		item.Status = "stopped"
		if strings.TrimSpace(item.Error) == "" {
			item.Error = "采集进程已不存在（Agent 重启后回收或进程异常退出）"
		}
	}
}

// categrafCollectorAlive reports whether pid still belongs to dir's collector.
// verified is false on platforms with no way to tie a pid to a directory, in
// which case the caller must not signal that pid.
func categrafCollectorAlive(pid int, dir string) (alive bool, verified bool) {
	if pid <= 1 {
		return false, true
	}
	if runtime.GOOS != "linux" {
		return false, false
	}
	return categrafProcessMatchesDir(pid, dir), true
}

// signalAdoptedCategraf stops a collector this process did not spawn (adopted
// after a restart). There is no *exec.Cmd to interrupt, so the pid file does
// the work -- and only after the pid is positively identified as this job's
// collector, otherwise the stop is reported as a failure instead of risking a
// pid-reuse mis-kill.
func (s *Server) signalAdoptedCategraf(item *managedCategraf) {
	alive, verified := categrafCollectorAlive(item.PID, item.RemoteDir)
	if !verified {
		s.mu.Lock()
		if current := s.categrafJobs[item.ID]; current != nil {
			current.Status = "failed"
			current.Error = "当前平台无法校验采集进程归属（缺少 /proc），已跳过停止信号以免误杀"
			current.LogTail = readCategrafLogTail(current.RemoteDir)
		}
		s.mu.Unlock()
		return
	}
	if !alive {
		return
	}
	if err := terminateProcess(item.PID); err != nil {
		log.Printf("categraf: adopted collector pid %d for %s not stopped: %v", item.PID, item.RemoteDir, err)
	}
}

// stopCategrafJob stops a managed Categraf job and reports whether the job was
// known. It is shared by the explicit stop API and the sweeper so both paths
// drain the writer, update the status identically and (optionally) remove the
// per-run directory.
func (s *Server) stopCategrafJob(id string, cleanup bool) (*managedCategraf, bool) {
	item := s.lookupCategrafJob(id)
	if item == nil {
		return nil, false
	}
	s.mu.Lock()
	if item.Status == "running" {
		item.Status = "stopping"
	}
	stopping := item.Status == "stopping"
	s.mu.Unlock()
	if stopping {
		if item.Command != nil && item.Command.Process != nil {
			// Let Categraf handle its normal interrupt path first so the writer can
			// flush the final batch. Kill is only the bounded fallback below.
			if err := item.Command.Process.Signal(os.Interrupt); err != nil {
				_ = item.Command.Process.Kill()
			}
		} else {
			s.signalAdoptedCategraf(item)
		}
	}
	if item.done != nil {
		select {
		case <-item.done:
		case <-time.After(categrafStopWaitTimeout):
			if item.Command != nil && item.Command.Process != nil {
				_ = item.Command.Process.Kill()
			}
			s.mu.Lock()
			if current := s.categrafJobs[item.ID]; current != nil {
				current.Status = "failed"
				current.Error = fmt.Sprintf("Categraf did not exit within %s after stop", categrafStopWaitTimeout)
				current.LogTail = readCategrafLogTail(current.RemoteDir)
				item = current
			}
			s.mu.Unlock()
		}
	}
	s.mu.Lock()
	if current := s.categrafJobs[item.ID]; current != nil {
		item = current
		if item.Status == "stopping" {
			item.Status = "stopped"
		}
		item.LogTail = readCategrafLogTail(item.RemoteDir)
	}
	s.mu.Unlock()
	if cleanup {
		if item.Status == "stopped" || item.Status == "failed" {
			_ = os.RemoveAll(item.RemoteDir)
		}
	}
	return item, true
}

func (s *Server) handleCategrafStatus(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	item := s.lookupCategrafJob(r.URL.Query().Get("id"))
	if item == nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Categraf job not found"})
		return
	}
	tail := readCategrafLogTail(item.RemoteDir)
	s.mu.Lock()
	refreshCategrafJobState(item)
	report := *item
	report.Command = nil
	report.LogTail = tail
	s.mu.Unlock()
	writeJSON(w, http.StatusOK, report)
}

func readCategrafLogTail(remoteDir string) string {
	data, err := os.ReadFile(filepath.Join(remoteDir, "categraf.log"))
	if err != nil {
		return ""
	}
	const maxBytes = 16 << 10
	if len(data) > maxBytes {
		data = data[len(data)-maxBytes:]
	}
	return strings.TrimSpace(string(data))
}

// startCategrafSweeper reattaches and reaps managed Categraf collectors that
// outlived the monitoring run they were started for. Two leaks are covered:
//
//  1. The run reached a terminal state without the Manager's stop-by-run call
//     (GUI closed, an API-only stop, or the run finishing on its own).
//  2. This Agent restarted: the in-memory job table is empty, so the collector
//     is re-adopted from its directory first (status/stop must keep reaching
//     it), and only then reaped if the run it fed is over.
//
// Left alone, such a collector keeps burning CPU and pushing samples to a run
// that no longer accepts them.
func (s *Server) startCategrafSweeper() {
	runGuarded("categraf-sweeper", func() {
		s.sweepOrphanCategrafJobs()
		ticker := time.NewTicker(categrafSweepInterval)
		defer ticker.Stop()
		for range ticker.C {
			s.sweepOrphanCategrafJobs()
			s.sweepCategrafJobsForRuns()
		}
	})
}

// sweepCategrafJobsForRuns stops every running collector whose monitoring run
// is terminal or no longer registered (pruned runs are terminal by
// construction, see pruneRunsLocked). Only jobs this Agent hosts are judged
// from the local run table: a collector-only Agent has no local run at all,
// and treating that absence as terminal used to stop every remote collector
// within one sweep interval. Those jobs belong to the Manager's deployment
// sweeper instead.
func (s *Server) sweepCategrafJobsForRuns() {
	if s.monitoring == nil {
		return
	}
	s.mu.Lock()
	var candidates []string
	for id, item := range s.categrafJobs {
		if item.Status == "running" && item.HostsRun {
			candidates = append(candidates, id)
		}
	}
	s.mu.Unlock()
	for _, id := range candidates {
		s.mu.Lock()
		item := s.categrafJobs[id]
		s.mu.Unlock()
		if item == nil || item.Status != "running" || !s.monitoringRunTerminal(item.MonitorRunID) {
			continue
		}
		log.Printf("categraf sweeper: stopping %s bound to terminal monitoring run %s", id, item.MonitorRunID)
		// The GUI keeps authority over directory cleanup, so the safety net only
		// stops the process and leaves the per-run directory for inspection.
		if _, ok := s.stopCategrafJob(id, false); !ok {
			log.Printf("categraf sweeper: job %s vanished while stopping", id)
		}
	}
}

func (s *Server) monitoringRunTerminal(runID string) bool {
	if s.monitoring == nil || strings.TrimSpace(runID) == "" {
		return false
	}
	run, err := s.monitoring.get(runID)
	if err != nil {
		return true
	}
	run.mu.RLock()
	defer run.mu.RUnlock()
	return isMonitoringTerminal(run.state)
}

// sweepOrphanCategrafJobs reconciles the collector directories left behind by
// a previous incarnation of this Agent. Every job that can be positively
// identified is re-adopted first, so status and stop keep reaching a collector
// that survived the restart instead of reporting "Categraf job not found";
// only the ones whose run THIS Agent hosted but no longer has are then reaped.
// A collector feeding a run on another Agent must survive: its node would
// otherwise stop reporting for the rest of the test. Adoption and signalling
// stay behind /proc cmdline verification, which rules out pid reuse; on
// platforms without /proc nothing is adopted or killed. Returns how many
// collectors were reaped.
func (s *Server) sweepOrphanCategrafJobs() int {
	root := filepath.Join(s.workDir, "categraf")
	entries, err := os.ReadDir(root)
	if err != nil {
		return 0
	}
	reaped := 0
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "categraf-") {
			continue
		}
		s.mu.Lock()
		tracked := s.categrafJobs[entry.Name()]
		s.mu.Unlock()
		if tracked != nil {
			// Owned by this process; the stop API or the terminal-run sweep
			// decides its fate.
			continue
		}
		dir := filepath.Join(root, entry.Name())
		if pidData, readErr := os.ReadFile(filepath.Join(dir, "pid")); readErr == nil {
			if _, convErr := strconv.Atoi(strings.TrimSpace(string(pidData))); convErr != nil {
				_ = os.Remove(filepath.Join(dir, "pid"))
			}
		}
		item, ok := s.adoptCategrafJob(entry.Name())
		if !ok || item.Status != "running" {
			// Nothing identifiable is running under this directory: the
			// collector already exited, the pid was reused, or the platform
			// offers no way to verify ownership.
			continue
		}
		if !item.HostsRun {
			// Collector-only Agent: the run lives on another Agent, so its
			// absence from the local run table says nothing about the run.
			continue
		}
		if !s.monitoringRunTerminal(item.MonitorRunID) {
			continue
		}
		log.Printf("categraf sweeper: stopping %s bound to terminal monitoring run %s", item.ID, item.MonitorRunID)
		if _, ok := s.stopCategrafJob(item.ID, false); !ok {
			log.Printf("categraf sweeper: job %s vanished while stopping", item.ID)
		}
		reaped++
	}
	return reaped
}

func categrafProcessMatchesDir(pid int, dir string) bool {
	if runtime.GOOS != "linux" {
		return false
	}
	cmdline, err := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid))
	if err != nil {
		return false
	}
	return strings.Contains(strings.ReplaceAll(string(cmdline), "\x00", " "), filepath.Clean(dir))
}

func terminateProcess(pid int) error {
	process, err := os.FindProcess(pid)
	if err != nil {
		return err
	}
	// SIGINT first so Categraf can flush its final batch, then a bounded wait
	// before the hard kill -- the same drain the explicit stop API performs.
	_ = process.Signal(os.Interrupt)
	deadline := time.Now().Add(categrafStopWaitTimeout)
	for time.Now().Before(deadline) {
		if !categrafProcessAlive(pid) {
			return nil
		}
		time.Sleep(200 * time.Millisecond)
	}
	return process.Kill()
}

func categrafProcessAlive(pid int) bool {
	if runtime.GOOS != "linux" {
		return false
	}
	_, err := os.Stat(fmt.Sprintf("/proc/%d", pid))
	return err == nil
}

func newMonitoringManager(workDir string) *monitoringManager {
	manager := &monitoringManager{workDir: workDir, runs: map[string]*monitoringRun{}}
	// Retention used to be enforced only from start(), so a manager that never
	// started another run kept every finished run (and its in-memory points)
	// for the lifetime of the process. A single sweeper covers both cases.
	go manager.sweepFinishedRuns()
	return manager
}

func (m *monitoringManager) sweepFinishedRuns() {
	ticker := time.NewTicker(monitoringSweepInterval)
	defer ticker.Stop()
	for range ticker.C {
		m.mu.Lock()
		m.pruneRunsLocked(time.Now())
		m.mu.Unlock()
	}
}

func monitoringHasSource(nodes []MonitoringNode, source string) bool {
	for _, node := range nodes {
		if node.Source == source {
			return true
		}
	}
	return false
}

func (m *monitoringManager) start(req MonitoringStartRequest) (*monitoringRun, error) {
	req.Source = strings.ToLower(strings.TrimSpace(req.Source))
	if req.Source != "prometheus" && req.Source != "categraf" && req.Source != "mixed" {
		return nil, fmt.Errorf("source must be prometheus, categraf, or mixed")
	}
	if len(req.Nodes) == 0 {
		return nil, fmt.Errorf("at least one monitoring node is required")
	}
	if req.IntervalSec <= 0 {
		req.IntervalSec = 10
	}
	if req.IntervalSec < 5 || req.IntervalSec > 120 {
		return nil, fmt.Errorf("interval_sec must be between 5 and 120")
	}
	if req.BaselineSec < 0 || req.TailSec < 0 {
		return nil, fmt.Errorf("baseline_sec and tail_sec cannot be negative")
	}
	hasPrometheus := false
	hasCategraf := false
	for i := range req.Nodes {
		node := &req.Nodes[i]
		node.NodeID = strings.TrimSpace(node.NodeID)
		if node.NodeID == "" {
			return nil, fmt.Errorf("node_id is required")
		}
		if node.DisplayName == "" {
			node.DisplayName = node.NodeID
		}
		if node.LabelName == "" {
			node.LabelName = "instance"
		}
		node.Source = strings.ToLower(strings.TrimSpace(node.Source))
		if node.Source == "" {
			node.Source = req.Source
			if node.Source == "mixed" {
				node.Source = "prometheus"
			}
		}
		if node.Source != "prometheus" && node.Source != "categraf" {
			return nil, fmt.Errorf("node %s source must be prometheus or categraf", node.NodeID)
		}
		if node.Source == "prometheus" {
			hasPrometheus = true
		} else {
			hasCategraf = true
		}
	}
	if hasPrometheus && strings.TrimSpace(req.Prometheus.URL) == "" {
		for _, node := range req.Nodes {
			if node.Source == "prometheus" && strings.TrimSpace(node.PrometheusURL) == "" {
				return nil, fmt.Errorf("prometheus.url is required for Prometheus node %s", node.NodeID)
			}
		}
	}
	if hasPrometheus && hasCategraf {
		req.Source = "mixed"
	} else if hasCategraf {
		req.Source = "categraf"
	} else {
		req.Source = "prometheus"
	}
	if req.MonitorRunID == "" {
		req.MonitorRunID = newMonitoringID()
	}
	if !safeMonitoringID(req.MonitorRunID) {
		return nil, fmt.Errorf("invalid monitor_run_id")
	}
	outputDir := filepath.Join(m.workDir, req.MonitorRunID, "output")
	if err := os.MkdirAll(outputDir, 0o755); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	run := &monitoringRun{
		req:            req,
		id:             req.MonitorRunID,
		outputDir:      outputDir,
		state:          "ready",
		startedAt:      time.Now(),
		writeToken:     newMonitoringToken(),
		series:         map[string]*MonitoringSeries{},
		remoteCounters: map[string]remoteCounter{},
		promClients:    map[string]*http.Client{},
		cancel:         cancel,
		done:           make(chan struct{}),
	}
	m.mu.Lock()
	m.pruneRunsLocked(time.Now())
	if m.runs[run.id] != nil {
		m.mu.Unlock()
		cancel()
		return nil, fmt.Errorf("monitor run already exists")
	}
	m.runs[run.id] = run
	m.mu.Unlock()
	writeMonitoringJSON(filepath.Join(outputDir, "resource_metadata.json"), monitoringMetadata(run))
	if hasPrometheus {
		run.state = "collecting"
		go m.collectPrometheus(ctx, run)
	} else {
		run.state = "collecting"
		go func() {
			<-ctx.Done()
			close(run.done)
		}()
	}
	return run, nil
}

func (m *monitoringManager) stop(id string) (*monitoringRun, error) {
	run, err := m.get(id)
	if err != nil {
		return nil, err
	}
	run.mu.Lock()
	if isMonitoringTerminal(run.state) {
		run.mu.Unlock()
		return run, nil
	}
	run.state = "finalizing"
	cancel := run.cancel
	tail := run.req.TailSec
	run.mu.Unlock()
	if tail > 0 && monitoringHasSource(run.req.Nodes, "prometheus") {
		time.Sleep(time.Duration(tail) * time.Second)
	}
	cancel()
	<-run.done
	run.mu.Lock()
	if run.state == "finalizing" || run.state == "collecting" || run.state == "ready" {
		run.state = monitoringFinalState(run)
	}
	now := time.Now()
	run.finishedAt = &now
	run.mu.Unlock()
	m.persist(run)
	return run, nil
}

func (m *monitoringManager) get(id string) (*monitoringRun, error) {
	m.mu.RLock()
	run := m.runs[strings.TrimSpace(id)]
	m.mu.RUnlock()
	if run == nil {
		return nil, fmt.Errorf("monitor run not found")
	}
	return run, nil
}

// list returns run-level summaries for recovery and operational inspection.
// Full series stay behind the per-run snapshot endpoint so listing tasks does
// not pull all retained samples through the Manager proxy.
func (m *monitoringManager) list() []MonitoringSnapshot {
	m.mu.RLock()
	runs := make([]*monitoringRun, 0, len(m.runs))
	for _, run := range m.runs {
		runs = append(runs, run)
	}
	m.mu.RUnlock()

	result := make([]MonitoringSnapshot, 0, len(runs))
	for _, run := range runs {
		run.mu.RLock()
		reporting := map[string]struct{}{}
		for _, series := range run.series {
			if len(series.Points) > 0 {
				reporting[series.NodeID] = struct{}{}
			}
		}
		result = append(result, MonitoringSnapshot{
			MonitorRunID: run.id,
			TestRunID:    run.req.TestRunID,
			State:        run.state,
			Source:       run.req.Source,
			IntervalSec:  run.req.IntervalSec,
			StartedAt:    run.startedAt,
			FinishedAt:   run.finishedAt,
			LastSampleAt: run.lastSample,
			Coverage:     MonitoringCoverage{Expected: len(run.req.Nodes), Reporting: len(reporting)},
			Nodes:        publicMonitoringNodes(run.req.Nodes),
			Error:        run.errText,
		})
		run.mu.RUnlock()
	}
	sort.Slice(result, func(i, j int) bool { return result[i].StartedAt.After(result[j].StartedAt) })
	return result
}

func (m *monitoringManager) pruneRunsLocked(now time.Time) {
	type terminalRun struct {
		id       string
		finished time.Time
	}
	terminal := make([]terminalRun, 0, len(m.runs))
	for id, run := range m.runs {
		run.mu.RLock()
		state := run.state
		finishedAt := run.finishedAt
		run.mu.RUnlock()
		if !isMonitoringTerminal(state) || finishedAt == nil {
			continue
		}
		if now.Sub(*finishedAt) >= monitoringRunRetention {
			delete(m.runs, id)
			continue
		}
		terminal = append(terminal, terminalRun{id: id, finished: *finishedAt})
	}
	if len(m.runs) < monitoringMaxRetainedRuns {
		return
	}
	sort.Slice(terminal, func(i, j int) bool { return terminal[i].finished.Before(terminal[j].finished) })
	for _, item := range terminal {
		if len(m.runs) < monitoringMaxRetainedRuns {
			break
		}
		delete(m.runs, item.id)
	}
}

func (m *monitoringManager) collectPrometheus(ctx context.Context, run *monitoringRun) {
	defer close(run.done)
	collect := func() { m.collectPrometheusOnce(ctx, run) }
	collect()
	ticker := time.NewTicker(time.Duration(run.req.IntervalSec) * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			collect()
		}
	}
}

func (m *monitoringManager) collectPrometheusOnce(ctx context.Context, run *monitoringRun) {
	now := time.Now()
	for _, node := range run.req.Nodes {
		if node.Source != "prometheus" {
			continue
		}
		cfg := run.req.Prometheus
		if strings.TrimSpace(node.PrometheusURL) != "" {
			cfg.URL = node.PrometheusURL
		}
		if strings.TrimSpace(node.BearerToken) != "" {
			cfg.BearerToken = node.BearerToken
		}
		cfg.InsecureTLS = node.InsecureTLS || cfg.InsecureTLS
		client := run.promClients[node.NodeID]
		if client == nil {
			client = newPrometheusHTTPClient(cfg)
			run.promClients[node.NodeID] = client
		}
		for _, metric := range monitoringMetricDefinitions {
			querySelector := node.Selector
			if (metric.name == "network_rx_bps" || metric.name == "network_tx_bps") && strings.TrimSpace(node.NetworkInterface) != "" {
				// 网络资源验收按配置网卡采样，避免把多块网卡的总流量误当成目标链路利用率。
				querySelector = appendPrometheusDeviceMatcher(querySelector, node.NetworkInterface)
			}
			query := metric.query(querySelector)
			points, err := queryPrometheusInstant(ctx, client, cfg, node, query, now)
			if err != nil {
				if ctx.Err() != nil {
					return
				}
				m.recordGap(run, MonitoringGap{NodeID: node.NodeID, Metric: metric.name, At: now, Reason: err.Error()})
				continue
			}
			if len(points) == 0 {
				m.recordGap(run, MonitoringGap{NodeID: node.NodeID, Metric: metric.name, At: now, Reason: "Prometheus returned no matching samples"})
				continue
			}
			for _, point := range points {
				m.addPoint(run, node.NodeID, metric.name, metric.unit, point)
			}
		}
		m.collectPerCPUSoftirq(ctx, client, cfg, node, run, now)
	}
}

type monitoringMetricDefinition struct {
	name  string
	unit  string
	query func(string) string
}

func promMatcher(selector string) string {
	selector = strings.TrimSpace(strings.Trim(selector, "{}"))
	if selector == "" {
		return ""
	}
	return "," + selector
}

// appendPrometheusDeviceMatcher 为网络查询追加安全转义后的 device 标签。
func appendPrometheusDeviceMatcher(selector, device string) string {
	device = strings.TrimSpace(device)
	if device == "" {
		return selector
	}
	selector = strings.TrimSpace(strings.Trim(selector, "{}"))
	if selector == "" {
		return "device=" + strconv.Quote(device)
	}
	return selector + ",device=" + strconv.Quote(device)
}

var monitoringMetricDefinitions = []monitoringMetricDefinition{
	{"cpu_usage_pct", "percent", func(s string) string {
		return fmt.Sprintf(`100 * (1 - avg(irate(node_cpu_seconds_total{mode="idle"%s}[3m])))`, promMatcher(s))
	}},
	{"cpu_user_pct", "percent", func(s string) string {
		return fmt.Sprintf(`100 * avg(irate(node_cpu_seconds_total{mode="user"%s}[3m]))`, promMatcher(s))
	}},
	{"cpu_system_pct", "percent", func(s string) string {
		return fmt.Sprintf(`100 * avg(irate(node_cpu_seconds_total{mode="system"%s}[3m]))`, promMatcher(s))
	}},
	{"cpu_iowait_pct", "percent", func(s string) string {
		return fmt.Sprintf(`100 * avg(irate(node_cpu_seconds_total{mode="iowait"%s}[3m]))`, promMatcher(s))
	}},
	{"load_1", "count", func(s string) string {
		return fmt.Sprintf(`max(node_load1{%s})`, strings.TrimPrefix(promMatcher(s), ","))
	}},
	{"load_5", "count", func(s string) string {
		return fmt.Sprintf(`max(node_load5{%s})`, strings.TrimPrefix(promMatcher(s), ","))
	}},
	{"cpu_cores", "count", func(s string) string {
		return fmt.Sprintf(`count(count by (cpu) (node_cpu_seconds_total{mode="idle"%s}))`, promMatcher(s))
	}},
	{"memory_used_pct", "percent", func(s string) string {
		return fmt.Sprintf(`100 * (1 - (node_memory_MemAvailable_bytes{%s} / node_memory_MemTotal_bytes{%s}))`, strings.TrimPrefix(promMatcher(s), ","), strings.TrimPrefix(promMatcher(s), ","))
	}},
	{"memory_available_bytes", "bytes", func(s string) string {
		return fmt.Sprintf(`max(node_memory_MemAvailable_bytes{%s})`, strings.TrimPrefix(promMatcher(s), ","))
	}},
	{"memory_swap_used_pct", "percent", func(s string) string {
		return fmt.Sprintf(`100 * (1 - (node_memory_SwapFree_bytes{%s} / clamp_min(node_memory_SwapTotal_bytes{%s}, 1)))`, strings.TrimPrefix(promMatcher(s), ","), strings.TrimPrefix(promMatcher(s), ","))
	}},
	{"filesystem_used_pct", "percent", func(s string) string {
		return fmt.Sprintf(`max(100 * (1 - (node_filesystem_avail_bytes{fstype!~"tmpfs|overlay"%s} / node_filesystem_size_bytes{fstype!~"tmpfs|overlay"%s})))`, promMatcher(s), promMatcher(s))
	}},
	{"disk_io_util_pct", "percent", func(s string) string {
		return fmt.Sprintf(`max(irate(node_disk_io_time_seconds_total{device!~"^(loop|ram|fd|sr|dm-).*"%s}[3m])) * 100`, promMatcher(s))
	}},
	{"disk_io_queue_depth", "count", func(s string) string {
		return fmt.Sprintf(`max(node_disk_io_now{device!~"^(loop|ram|fd|sr|dm-).*"%s})`, promMatcher(s))
	}},
	{"disk_read_latency_ms", "ms", func(s string) string {
		return fmt.Sprintf(`1000 * max(irate(node_disk_read_time_seconds_total{device!~"^(loop|ram|fd|sr|dm-).*"%s}[3m]) / clamp_min(irate(node_disk_reads_completed_total{device!~"^(loop|ram|fd|sr|dm-).*"%s}[3m]), 0.001))`, promMatcher(s), promMatcher(s))
	}},
	{"disk_write_latency_ms", "ms", func(s string) string {
		return fmt.Sprintf(`1000 * max(irate(node_disk_write_time_seconds_total{device!~"^(loop|ram|fd|sr|dm-).*"%s}[3m]) / clamp_min(irate(node_disk_writes_completed_total{device!~"^(loop|ram|fd|sr|dm-).*"%s}[3m]), 0.001))`, promMatcher(s), promMatcher(s))
	}},
	{"disk_read_MBps", "MBps", func(s string) string {
		return fmt.Sprintf(`sum(irate(node_disk_read_bytes_total{device!~"^(loop|ram|fd|sr|dm-).*"%s}[3m])) / 1024 / 1024`, promMatcher(s))
	}},
	{"disk_write_MBps", "MBps", func(s string) string {
		return fmt.Sprintf(`sum(irate(node_disk_written_bytes_total{device!~"^(loop|ram|fd|sr|dm-).*"%s}[3m])) / 1024 / 1024`, promMatcher(s))
	}},
	{"disk_read_iops", "iops", func(s string) string {
		return fmt.Sprintf(`sum(irate(node_disk_reads_completed_total{device!~"^(loop|ram|fd|sr|dm-).*"%s}[3m]))`, promMatcher(s))
	}},
	{"disk_write_iops", "iops", func(s string) string {
		return fmt.Sprintf(`sum(irate(node_disk_writes_completed_total{device!~"^(loop|ram|fd|sr|dm-).*"%s}[3m]))`, promMatcher(s))
	}},
	{"network_rx_bps", "bps", func(s string) string {
		return fmt.Sprintf(`sum(irate(node_network_receive_bytes_total{device!~"lo"%s}[3m])) * 8`, promMatcher(s))
	}},
	{"network_tx_bps", "bps", func(s string) string {
		return fmt.Sprintf(`sum(irate(node_network_transmit_bytes_total{device!~"lo"%s}[3m])) * 8`, promMatcher(s))
	}},
	{"tcp_established", "count", func(s string) string {
		return fmt.Sprintf(`sum(node_netstat_Tcp_CurrEstab{%s})`, strings.TrimPrefix(promMatcher(s), ","))
	}},
	{"cpu_softirq_pct", "percent", func(s string) string {
		return fmt.Sprintf(`100 * max(irate(node_cpu_seconds_total{mode="softirq"%s}[3m]))`, promMatcher(s))
	}},
	{"nf_conntrack_count", "count", func(s string) string {
		return fmt.Sprintf(`max(node_nf_conntrack_entries{%s})`, strings.TrimPrefix(promMatcher(s), ","))
	}},
}

type prometheusQueryResponse struct {
	Status string `json:"status"`
	Error  string `json:"error,omitempty"`
	Data   struct {
		ResultType string `json:"resultType"`
		Result     []struct {
			Metric map[string]string `json:"metric"`
			Values [][]any           `json:"values"`
			Value  []any             `json:"value"`
		} `json:"result"`
	} `json:"data"`
}

func (m *monitoringManager) collectPerCPUSoftirq(ctx context.Context, client *http.Client, cfg MonitoringPrometheusConfig, node MonitoringNode, run *monitoringRun, now time.Time) {
	query := fmt.Sprintf(`100 * irate(node_cpu_seconds_total{mode="softirq"%s}[3m])`, promMatcher(node.Selector))
	series, err := queryPrometheusByLabel(ctx, client, cfg, node, query, now, "cpu")
	if err != nil || len(series) == 0 {
		return
	}
	for cpu, point := range series {
		if cpu == "" {
			continue
		}
		m.addPoint(run, node.NodeID, "cpu_softirq_pct_"+sanitizeMetricLabel(cpu), "percent", point)
	}
}

func queryPrometheusByLabel(ctx context.Context, client *http.Client, cfg MonitoringPrometheusConfig, node MonitoringNode, query string, at time.Time, label string) (map[string]MonitoringPoint, error) {
	base := strings.TrimRight(firstNonEmptyString(node.PrometheusURL, cfg.URL), "/")
	u, err := url.Parse(base + "/api/v1/query")
	if err != nil {
		return nil, err
	}
	q := u.Query()
	q.Set("query", query)
	q.Set("time", strconv.FormatFloat(float64(at.UnixMilli())/1000, 'f', 3, 64))
	u.RawQuery = q.Encode()
	if client == nil {
		client = newPrometheusHTTPClient(cfg)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	if token := strings.TrimSpace(cfg.BearerToken); token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, monitoringMaxRequestBytes))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("Prometheus query HTTP %d", resp.StatusCode)
	}
	var parsed prometheusQueryResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, err
	}
	if parsed.Status != "success" {
		return nil, fmt.Errorf("Prometheus query error: %s", firstNonEmptyString(parsed.Error, parsed.Status))
	}
	out := map[string]MonitoringPoint{}
	for _, result := range parsed.Data.Result {
		value := result.Value
		if len(value) != 2 {
			continue
		}
		ts, ok := floatFromAny(value[0])
		if !ok {
			continue
		}
		metricValue, ok := floatFromAny(value[1])
		if !ok || math.IsNaN(metricValue) || math.IsInf(metricValue, 0) {
			continue
		}
		copied := metricValue
		out[result.Metric[label]] = MonitoringPoint{At: time.UnixMilli(int64(ts * 1000)), Value: &copied}
	}
	return out, nil
}

func newPrometheusHTTPClient(cfg MonitoringPrometheusConfig) *http.Client {
	return &http.Client{Timeout: 15 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: cfg.InsecureTLS}}} // #nosec G402: explicit per-run user setting
}

func queryPrometheusInstant(ctx context.Context, client *http.Client, cfg MonitoringPrometheusConfig, node MonitoringNode, query string, at time.Time) ([]MonitoringPoint, error) {
	base := strings.TrimRight(firstNonEmptyString(node.PrometheusURL, cfg.URL), "/")
	u, err := url.Parse(base + "/api/v1/query")
	if err != nil {
		return nil, fmt.Errorf("invalid prometheus url: %w", err)
	}
	q := u.Query()
	q.Set("query", query)
	q.Set("time", strconv.FormatFloat(float64(at.UnixMilli())/1000, 'f', 3, 64))
	u.RawQuery = q.Encode()
	if client == nil {
		client = newPrometheusHTTPClient(cfg)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	if token := strings.TrimSpace(cfg.BearerToken); token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("Prometheus query failed: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, monitoringMaxRequestBytes))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("Prometheus query HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var parsed prometheusQueryResponse
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, fmt.Errorf("decode Prometheus response: %w", err)
	}
	if parsed.Status != "success" {
		return nil, fmt.Errorf("Prometheus query error: %s", firstNonEmptyString(parsed.Error, parsed.Status))
	}
	seen := map[int64]float64{}
	for _, result := range parsed.Data.Result {
		values := result.Values
		if len(result.Value) == 2 {
			values = [][]any{result.Value}
		}
		for _, value := range values {
			if len(value) != 2 {
				continue
			}
			ts, ok := floatFromAny(value[0])
			if !ok {
				continue
			}
			metricValue, ok := floatFromAny(value[1])
			if !ok || math.IsNaN(metricValue) || math.IsInf(metricValue, 0) {
				continue
			}
			seen[int64(ts*1000)] = metricValue
		}
	}
	points := make([]MonitoringPoint, 0, len(seen))
	for millis, value := range seen {
		v := value
		points = append(points, MonitoringPoint{At: time.UnixMilli(millis), Value: &v})
	}
	sort.Slice(points, func(i, j int) bool { return points[i].At.Before(points[j].At) })
	return points, nil
}

func floatFromAny(v any) (float64, bool) {
	switch value := v.(type) {
	case float64:
		return value, true
	case string:
		n, err := strconv.ParseFloat(value, 64)
		return n, err == nil
	case json.Number:
		n, err := value.Float64()
		return n, err == nil
	default:
		return 0, false
	}
}

func (m *monitoringManager) addPoint(run *monitoringRun, nodeID, metric, unit string, point MonitoringPoint) {
	run.mu.Lock()
	key := nodeID + "\x00" + metric
	series := run.series[key]
	if series == nil {
		series = &MonitoringSeries{NodeID: nodeID, Metric: metric, Unit: unit}
		run.series[key] = series
	}
	// The points of a series are kept sorted, so the tail comparison below
	// settles both the duplicate and the out-of-order case in O(1). Scanning
	// the whole slice and re-sorting on every point made a 24h run cost
	// billions of comparisons under the write lock, which also blocked every
	// concurrent snapshot read.
	last := len(series.Points) - 1
	if last >= 0 && !series.Points[last].At.Before(point.At) {
		dropped := 0
		for i := last; i >= 0; i-- {
			if series.Points[i].At.Equal(point.At) {
				dropped = 1
				break
			}
			if series.Points[i].At.Before(point.At) {
				break
			}
		}
		if dropped > 0 {
			run.mu.Unlock()
			return
		}
		// Late arrival: insert in place. Rare (clock skew, replayed batch), so
		// paying for a full sort here is acceptable.
		index := sort.Search(len(series.Points), func(i int) bool { return point.At.Before(series.Points[i].At) })
		series.Points = append(series.Points, MonitoringPoint{})
		copy(series.Points[index+1:], series.Points[index:])
		series.Points[index] = point
	} else {
		series.Points = append(series.Points, point)
	}
	if len(series.Points) > monitoringMaxPointsPerSeries {
		series.Points = series.Points[len(series.Points)-monitoringMaxPointsPerSeries:]
	}
	now := time.Now()
	run.lastSample = &now
	if point.Value != nil {
		if threshold, ok := monitoringThresholds[metric]; ok && *point.Value >= threshold && len(run.alerts) < monitoringMaxAlerts {
			run.alerts = append(run.alerts, MonitoringAlert{NodeID: nodeID, Metric: metric, Threshold: threshold, Value: *point.Value, At: point.At})
		}
	}
	run.mu.Unlock()
	m.appendTimeline(run, nodeID, metric, unit, point)
}

var monitoringThresholds = map[string]float64{"cpu_usage_pct": 85, "memory_used_pct": 85, "filesystem_used_pct": 85, "disk_io_util_pct": 85}

func (m *monitoringManager) recordGap(run *monitoringRun, gap MonitoringGap) {
	run.mu.Lock()
	if len(run.gaps) < monitoringMaxAlerts {
		run.gaps = append(run.gaps, gap)
	}
	run.mu.Unlock()
}

func (m *monitoringManager) appendTimeline(run *monitoringRun, nodeID, metric, unit string, point MonitoringPoint) {
	run.timelineMu.Lock()
	defer run.timelineMu.Unlock()
	_ = appendRotatingJSONLine(
		filepath.Join(run.outputDir, "resource_timeline.jsonl"),
		map[string]any{"node_id": nodeID, "metric": metric, "unit": unit, "at": point.At, "value": point.Value},
		monitoringTimelineMaxBytes,
		monitoringTimelineBackups,
	)
}

func appendRotatingJSONLine(filePath string, value any, maxBytes int64, backups int) error {
	line, err := json.Marshal(value)
	if err != nil {
		return err
	}
	line = append(line, '\n')
	if info, statErr := os.Stat(filePath); statErr == nil && maxBytes > 0 && info.Size()+int64(len(line)) > maxBytes {
		if err := rotateFileBackups(filePath, backups); err != nil {
			return err
		}
	}
	file, err := os.OpenFile(filePath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	_, writeErr := file.Write(line)
	closeErr := file.Close()
	if writeErr != nil {
		return writeErr
	}
	return closeErr
}

func rotateFileBackups(filePath string, backups int) error {
	if backups <= 0 {
		return os.Remove(filePath)
	}
	_ = os.Remove(fmt.Sprintf("%s.%d", filePath, backups))
	for index := backups - 1; index >= 1; index-- {
		from := fmt.Sprintf("%s.%d", filePath, index)
		to := fmt.Sprintf("%s.%d", filePath, index+1)
		if err := os.Rename(from, to); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	if err := os.Rename(filePath, filePath+".1"); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

func (m *monitoringManager) snapshot(run *monitoringRun, since time.Time) MonitoringSnapshot {
	run.mu.RLock()
	defer run.mu.RUnlock()
	series := make([]MonitoringSeries, 0, len(run.series))
	// reportingEver counts every node that has EVER produced a point in this
	// run, independent of the since filter below. Coverage is meant to answer
	// "how many of the expected nodes are reporting at all" -- if it were
	// computed only from the since-filtered points, an incremental poll (small
	// or empty window) would make Coverage.Reporting collapse toward zero even
	// though every node is healthy and simply had no new sample in that window.
	// verifyMonitoringConfiguration in the GUI polls exactly this field to
	// decide whether every configured node has been observed at least once.
	reportingEver := map[string]bool{}
	// cursorAt tracks the latest point timestamp actually returned in this
	// response (not time.Now()). See the Cursor field comment below for why.
	var cursorAt time.Time
	for _, item := range run.series {
		if len(item.Points) > 0 {
			reportingEver[item.NodeID] = true
		}
		clone := MonitoringSeries{NodeID: item.NodeID, Metric: item.Metric, Unit: item.Unit}
		for _, point := range item.Points {
			if since.IsZero() || point.At.After(since) {
				clone.Points = append(clone.Points, point)
				if point.At.After(cursorAt) {
					cursorAt = point.At
				}
			}
		}
		if len(clone.Points) > 0 {
			series = append(series, clone)
		}
	}
	sort.Slice(series, func(i, j int) bool { return series[i].NodeID+series[i].Metric < series[j].NodeID+series[j].Metric })
	gaps := append([]MonitoringGap(nil), run.gaps...)
	alerts := append([]MonitoringAlert(nil), run.alerts...)
	// Cursor used to be strconv.FormatInt(time.Now().UnixMilli(), 10) -- the
	// Manager/Agent's own wall clock. A caller that passes the returned Cursor
	// back as the next request's `since` is filtering by point.At (the
	// collector-reported sample timestamp, see collectPrometheusOnce and the
	// categraf remote-write path), which can run on a different, and possibly
	// skewed or lagging, clock. If the sample source's clock is behind this
	// process's clock, every sample between the two clocks' readings would be
	// silently and permanently filtered out by `point.At.After(since)` above on
	// the very next poll. Using the max point.At actually returned keeps the
	// cursor on the same clock as the data it is a cursor over.
	cursor := ""
	if !cursorAt.IsZero() {
		cursor = strconv.FormatInt(cursorAt.UnixMilli(), 10)
	} else if !since.IsZero() {
		// No new points this round; hold the cursor steady rather than resetting
		// it to empty (which would make the next poll ask for a full/from-zero
		// snapshot again).
		cursor = strconv.FormatInt(since.UnixMilli(), 10)
	}
	return MonitoringSnapshot{MonitorRunID: run.id, TestRunID: run.req.TestRunID, State: run.state, Source: run.req.Source, IntervalSec: run.req.IntervalSec, StartedAt: run.startedAt, FinishedAt: run.finishedAt, LastSampleAt: run.lastSample, Coverage: MonitoringCoverage{Expected: len(run.req.Nodes), Reporting: len(reportingEver)}, Nodes: publicMonitoringNodes(run.req.Nodes), Series: series, Gaps: gaps, Alerts: alerts, Error: run.errText, Cursor: cursor}
}

// trimSnapshotForResponse caps every series to the most recent
// monitoringSnapshotMaxPointsPerSeries points before the snapshot is written to
// an HTTP response.
//
// It runs only on the response path, never inside snapshot(), because persist()
// uses snapshot() to write the run's full history to resource_summary.json and
// the report export explicitly points readers at that file for the complete raw
// samples. Truncating in snapshot() would silently shrink that offline artifact
// too.
//
// Incremental polls (with `since`) already return only the newest handful of
// points, so this cap only bites on a full pull, and it keeps that payload
// bounded instead of growing with the length of the run. Dropping the oldest
// points costs nothing: the cursor already advanced to the newest point actually
// returned, so the next incremental poll continues from exactly where this one
// ended and the GUI keeps folding new points into what it already holds.
func trimSnapshotForResponse(snapshot MonitoringSnapshot) MonitoringSnapshot {
	truncated := false
	for i := range snapshot.Series {
		points := snapshot.Series[i].Points
		if len(points) > monitoringSnapshotMaxPointsPerSeries {
			snapshot.Series[i].Points = points[len(points)-monitoringSnapshotMaxPointsPerSeries:]
			truncated = true
		}
	}
	snapshot.Truncated = truncated
	return snapshot
}

func (m *monitoringManager) persist(run *monitoringRun) {
	snapshot := m.snapshot(run, time.Time{})
	writeMonitoringJSON(filepath.Join(run.outputDir, "resource_summary.json"), snapshot)
	writeMonitoringJSON(filepath.Join(run.outputDir, "resource_metadata.json"), monitoringMetadata(run))
}

func monitoringMetadata(run *monitoringRun) map[string]any {
	return map[string]any{"monitor_run_id": run.id, "test_run_id": run.req.TestRunID, "source": run.req.Source, "interval_sec": run.req.IntervalSec, "baseline_sec": run.req.BaselineSec, "tail_sec": run.req.TailSec, "nodes": publicMonitoringNodes(run.req.Nodes), "started_at": run.startedAt, "output_dir": run.outputDir}
}

func publicMonitoringNodes(nodes []MonitoringNode) []MonitoringNode {
	result := append([]MonitoringNode(nil), nodes...)
	for i := range result {
		result[i].BearerToken = ""
	}
	return result
}

func writeMonitoringJSON(path string, value any) {
	data, err := json.MarshalIndent(value, "", "  ")
	if err == nil {
		writeFileAtomic(path, data, 0o644)
	}
}

func monitoringFinalState(run *monitoringRun) string {
	if run.errText != "" || len(run.gaps) > 0 || len(run.series) == 0 {
		return "partial"
	}
	return "completed"
}

func isMonitoringTerminal(state string) bool {
	return state == "completed" || state == "partial" || state == "failed"
}

func newMonitoringID() string {
	return "monitor-" + time.Now().Format("20060102-150405") + "-" + randomHex(4)
}
func newMonitoringToken() string { return randomHex(24) }
func randomHex(bytesLen int) string {
	buf := make([]byte, bytesLen)
	if _, err := rand.Read(buf); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 36)
	}
	return hex.EncodeToString(buf)
}
func safeMonitoringID(value string) bool {
	if value == "" || len(value) > 96 {
		return false
	}
	for _, r := range value {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_') {
			return false
		}
	}
	return true
}

func safeMonitoringNodeID(value string) bool {
	if value == "" || len(value) > 96 {
		return false
	}
	for _, r := range value {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_' || r == '.') {
			return false
		}
	}
	return strings.Count(value, ".") <= 3
}

func safeMonitoringFileName(value string) string {
	if safeMonitoringID(value) {
		return value
	}
	return "monitor-run"
}

func (s *Server) handleMonitoringStart(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req MonitoringStartRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, monitoringMaxRequestBytes)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
		return
	}
	run, err := s.monitoring.start(req)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	snapshot := s.monitoring.snapshot(run, time.Time{})
	if req.Source == "categraf" {
		// The short-lived Remote Write token is deliberately retained only by the
		// Agent/Manager deployment path. Do not return it through the GUI proxy.
		writeJSON(w, http.StatusOK, map[string]any{"snapshot": snapshot, "deployment_required": true})
		return
	}
	writeJSON(w, http.StatusOK, snapshot)
}

func (s *Server) handleMonitoringRuns(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"runs": s.monitoring.list()})
}

// buildCategrafRemoteWriteConfig overlays the official package configuration.
// Each deployed collector gets one stable node_id, while the write token stays
// between the coordinator Agent and Manager and is never returned to the GUI.
func buildCategrafRemoteWriteConfig(run *monitoringRun, receiverURL, nodeID string) (string, error) {
	receiverURL = strings.TrimRight(strings.TrimSpace(receiverURL), "/")
	parsed, err := url.Parse(receiverURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return "", fmt.Errorf("receiver_url must be an absolute http(s) URL")
	}
	if !safeMonitoringNodeID(nodeID) {
		return "", fmt.Errorf("invalid node_id")
	}
	remoteURL := fmt.Sprintf("%s/api/monitor/runs/%s/remote-write", receiverURL, run.id)
	return strings.Join([]string{
		"[global]",
		fmt.Sprintf("interval = %d", run.req.IntervalSec),
		fmt.Sprintf("hostname = %q", nodeID),
		"",
		"[global.labels]",
		fmt.Sprintf("node_id = %q", nodeID),
		fmt.Sprintf("test_run_hint = %q", run.req.TestRunID),
		"",
		"[writer_opt]",
		"batch = 200",
		"chan_size = 10000",
		"",
		"[[writers]]",
		fmt.Sprintf("url = %q", remoteURL),
		fmt.Sprintf("headers = [\"X-Monitor-Token\", %q]", run.writeToken),
		"timeout = 5000",
	}, "\n") + "\n", nil
}

func (s *Server) handleMonitoringRun(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	parts := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/monitor/runs/"), "/"), "/")
	if len(parts) != 2 || !safeMonitoringID(parts[0]) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
		return
	}
	id, action := parts[0], parts[1]
	if action == "remote-write" {
		s.handleMonitoringRemoteWrite(w, r, id)
		return
	}
	if token := s.currentAuthToken(); token != "" && r.Header.Get("X-Agent-Token") != token {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "agent token required or invalid"})
		return
	}
	run, err := s.monitoring.get(id)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
		return
	}
	switch action {
	case "categraf-config":
		if r.Method != http.MethodPost || !monitoringHasSource(run.req.Nodes, "categraf") {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "categraf deployment configuration is unavailable"})
			return
		}
		var req struct {
			ReceiverURL string `json:"receiver_url"`
			NodeID      string `json:"node_id"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, monitoringMaxRequestBytes)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json"})
			return
		}
		config, err := buildCategrafRemoteWriteConfig(run, req.ReceiverURL, req.NodeID)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"config_toml": config})
	case "status":
		if r.Method != http.MethodGet {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		writeJSON(w, http.StatusOK, trimSnapshotForResponse(s.monitoring.snapshot(run, time.Time{})))
	case "snapshot":
		if r.Method != http.MethodGet {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		since := time.Time{}
		if raw := r.URL.Query().Get("since"); raw != "" {
			if millis, err := strconv.ParseInt(raw, 10, 64); err == nil {
				since = time.UnixMilli(millis)
			}
		}
		writeJSON(w, http.StatusOK, trimSnapshotForResponse(s.monitoring.snapshot(run, since)))
	case "stop":
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
			return
		}
		stopped, err := s.monitoring.stop(id)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, trimSnapshotForResponse(s.monitoring.snapshot(stopped, time.Time{})))
	default:
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
	}
}

func (s *Server) handleMonitoringRemoteWrite(w http.ResponseWriter, r *http.Request, id string) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	run, err := s.monitoring.get(id)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
		return
	}
	run.mu.RLock()
	token := run.writeToken
	source := run.req.Source
	run.mu.RUnlock()
	if (source != "categraf" && source != "mixed") || r.Header.Get("X-Monitor-Token") != token {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid monitor write token"})
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, monitoringMaxRequestBytes))
	if err != nil {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "invalid remote write body"})
		return
	}
	decoded, err := snappy.Decode(nil, body)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "remote write must use snappy compression"})
		return
	}
	var request prompb.WriteRequest
	if err := request.Unmarshal(decoded); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid remote write protobuf"})
		return
	}
	accepted := 0
	aggregatedRates := map[string]struct {
		nodeID, metric, unit string
		at                   time.Time
		value                float64
	}{}
	// 某个设备这一拍算不出速率时，同拍的汇总就成了「少了这个设备」的假低值
	// （网络带宽看起来掉到 0、iops 骤降），比缺一个点更容易被误判。这里按
	// (node, metric, timestamp) 记下原因，汇总阶段直接不发这个点并记一条缺口。
	incompleteRates := map[string]string{}
	for _, item := range request.Timeseries {
		labels := map[string]string{}
		metricName := ""
		for _, label := range item.Labels {
			if label.Name == "__name__" {
				metricName = label.Value
			} else {
				labels[label.Name] = label.Value
			}
		}
		metric, unit, ok := normalizeRemoteMetric(metricName, labels)
		if !ok {
			continue
		}
		nodeID := monitoringNodeForLabels(run.req.Nodes, labels)
		if nodeID == "" {
			continue
		}
		for _, sample := range item.Samples {
			if math.IsNaN(sample.Value) || math.IsInf(sample.Value, 0) {
				continue
			}
			if remoteRateMetric(metric) {
				counterKey := nodeID + "\x00" + metric + "\x00" + firstNonEmptyString(labels["interface"], labels["name"], labels["device"])
				rateKey := nodeID + "\x00" + metric + "\x00" + strconv.FormatInt(sample.Timestamp, 10)
				run.mu.Lock()
				if _, exists := run.remoteCounters[counterKey]; !exists && len(run.remoteCounters) >= monitoringMaxRemoteCounters {
					pruneOldestRemoteCounterLocked(run.remoteCounters)
				}
				previous, exists := run.remoteCounters[counterKey]
				run.remoteCounters[counterKey] = remoteCounter{at: time.UnixMilli(sample.Timestamp), value: sample.Value}
				run.mu.Unlock()
				switch {
				case !exists:
					incompleteRates[rateKey] = "设备首次出现，缺少上一拍计数器"
				case sample.Timestamp <= previous.at.UnixMilli():
					incompleteRates[rateKey] = "设备计数器样本乱序或重复"
				case sample.Value < previous.value:
					incompleteRates[rateKey] = "设备计数器重置"
				default:
					rate := (sample.Value - previous.value) * 1000 / float64(sample.Timestamp-previous.at.UnixMilli()) * remoteRateFactor(metric)
					key := rateKey
					entry := aggregatedRates[key]
					entry.nodeID, entry.metric, entry.unit, entry.at = nodeID, metric, unit, time.UnixMilli(sample.Timestamp)
					entry.value += rate
					aggregatedRates[key] = entry
				}
				continue
			}
			value := sample.Value
			s.monitoring.addPoint(run, nodeID, metric, unit, MonitoringPoint{At: time.UnixMilli(sample.Timestamp), Value: &value})
			accepted++
		}
	}
	for key, entry := range aggregatedRates {
		if reason, incomplete := incompleteRates[key]; incomplete {
			// 有设备这一拍没算出速率：发出的汇总会比真实值偏低，看起来像
			// 「带宽掉到 0」「iops 骤降」，会直接污染后评估结论。宁可缺一个点
			// 并记一条缺口，也不发假低值。
			s.monitoring.recordGap(run, MonitoringGap{
				NodeID: entry.nodeID,
				Metric: entry.metric,
				At:     entry.at,
				Reason: reason + "，本拍不汇总",
			})
			continue
		}
		value := entry.value
		s.monitoring.addPoint(run, entry.nodeID, entry.metric, entry.unit, MonitoringPoint{At: entry.at, Value: &value})
		accepted++
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"accepted_samples": accepted})
}

func pruneOldestRemoteCounterLocked(counters map[string]remoteCounter) {
	oldestKey := ""
	var oldest time.Time
	for key, counter := range counters {
		if oldestKey == "" || counter.at.Before(oldest) {
			oldestKey, oldest = key, counter.at
		}
	}
	if oldestKey != "" {
		delete(counters, oldestKey)
	}
}

func remoteRateMetric(metric string) bool {
	switch metric {
	case "network_rx_bps", "network_tx_bps", "disk_read_MBps", "disk_write_MBps", "disk_read_iops", "disk_write_iops":
		return true
	default:
		return false
	}
}

func remoteRateFactor(metric string) float64 {
	if metric == "disk_read_MBps" || metric == "disk_write_MBps" {
		// NOTE: `1 / (1024 * 1024)` would be untyped *integer* constant
		// division in Go and truncate to 0, silently zeroing every disk
		// bandwidth point (regression-tested by
		// TestMonitoringRemoteWriteDiskBandwidthComputesMegabytesPerSecond).
		return 1.0 / (1024 * 1024)
	}
	return 1
}

func aggregateCPUSample(labels map[string]string) bool {
	return labels["cpu"] == "" || labels["cpu"] == "cpu-total"
}

func sanitizeMetricLabel(value string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(value) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('_')
	}
	if b.Len() == 0 {
		return "unknown"
	}
	return b.String()
}

func physicalDiskSample(labels map[string]string) bool {
	device := firstNonEmptyString(labels["name"], labels["device"])
	return device == "" || !strings.HasPrefix(device, "loop") && !strings.HasPrefix(device, "ram") && !strings.HasPrefix(device, "fd") && !strings.HasPrefix(device, "sr") && !strings.HasPrefix(device, "dm-")
}

func normalizeRemoteMetric(name string, labels map[string]string) (string, string, bool) {
	switch name {
	case "cpu_usage_pct", "quic_monitor_cpu_usage_pct", "cpu_usage_active":
		if name == "cpu_usage_active" && !aggregateCPUSample(labels) {
			return "", "", false
		}
		return "cpu_usage_pct", "percent", true
	case "cpu_user_pct", "quic_monitor_cpu_user_pct", "cpu_usage_user":
		if !aggregateCPUSample(labels) {
			return "", "", false
		}
		return "cpu_user_pct", "percent", true
	case "cpu_system_pct", "quic_monitor_cpu_system_pct", "cpu_usage_system":
		if !aggregateCPUSample(labels) {
			return "", "", false
		}
		return "cpu_system_pct", "percent", true
	case "cpu_iowait_pct", "quic_monitor_cpu_iowait_pct", "cpu_usage_iowait":
		if !aggregateCPUSample(labels) {
			return "", "", false
		}
		return "cpu_iowait_pct", "percent", true
	case "memory_used_pct", "quic_monitor_memory_used_pct", "mem_used_percent":
		return "memory_used_pct", "percent", true
	case "memory_available_bytes", "quic_monitor_memory_available_bytes", "mem_available", "memavailable", "mem_available_bytes", "node_memory_MemAvailable_bytes":
		return "memory_available_bytes", "bytes", true
	case "mem_free", "quic_monitor_memory_free", "node_memory_MemFree_bytes":
		// MemFree 与 MemAvailable 是两个不同的量，Categraf 一次上报会把两者都
		// 推上来。把 MemFree 也别名到 memory_available_bytes，会让同一时间戳上
		// 出现两个值，addPoint 只保留先到的那条，可用内存曲线因此在「MemAvailable
		// （反推出的总内存恒为 13.32G）」和「MemFree（1~2G）」之间来回跳。
		return "memory_free_bytes", "bytes", true
	case "memory_swap_used_pct", "quic_monitor_memory_swap_used_pct", "mem_swap_used_percent":
		return "memory_swap_used_pct", "percent", true
	case "load_1", "quic_monitor_load_1", "system_load1":
		return "load_1", "count", true
	case "load_5", "quic_monitor_load_5", "system_load5":
		return "load_5", "count", true
	case "filesystem_used_pct", "quic_monitor_filesystem_used_pct", "disk_used_percent":
		if name == "disk_used_percent" && labels["path"] != "" && labels["path"] != "/" {
			return "", "", false
		}
		return "filesystem_used_pct", "percent", true
	case "disk_io_util_pct", "quic_monitor_disk_io_util_pct", "disk_io_util", "disk_io_utilization", "diskio_io_util":
		if !physicalDiskSample(labels) {
			return "", "", false
		}
		return "disk_io_util_pct", "percent", true
	case "disk_io_queue_depth", "quic_monitor_disk_io_queue_depth", "diskio_iops_in_progress":
		if !physicalDiskSample(labels) {
			return "", "", false
		}
		return "disk_io_queue_depth", "count", true
	case "disk_io_await_ms", "quic_monitor_disk_io_await_ms", "diskio_io_await":
		if !physicalDiskSample(labels) {
			return "", "", false
		}
		return "disk_io_await_ms", "ms", true
	case "disk_read_MBps", "quic_monitor_disk_read_MBps", "diskio_read_bytes":
		if !physicalDiskSample(labels) {
			return "", "", false
		}
		return "disk_read_MBps", "MBps", true
	case "disk_write_MBps", "quic_monitor_disk_write_MBps", "diskio_write_bytes":
		if !physicalDiskSample(labels) {
			return "", "", false
		}
		return "disk_write_MBps", "MBps", true
	case "disk_read_iops", "quic_monitor_disk_read_iops", "diskio_reads":
		if !physicalDiskSample(labels) {
			return "", "", false
		}
		return "disk_read_iops", "iops", true
	case "disk_write_iops", "quic_monitor_disk_write_iops", "diskio_writes":
		if !physicalDiskSample(labels) {
			return "", "", false
		}
		return "disk_write_iops", "iops", true
	case "network_rx_bps", "quic_monitor_network_rx_bps", "net_bits_recv":
		return "network_rx_bps", "bps", true
	case "network_tx_bps", "quic_monitor_network_tx_bps", "net_bits_sent":
		return "network_tx_bps", "bps", true
	case "tcp_established", "quic_monitor_tcp_established", "netstat_tcp_established":
		return "tcp_established", "count", true
	case "cpu_softirq_pct", "cpu_usage_softirq":
		cpu := strings.TrimSpace(labels["cpu"])
		if cpu == "" || cpu == "cpu-total" {
			return "cpu_softirq_pct", "percent", true
		}
		return "cpu_softirq_pct_" + sanitizeMetricLabel(cpu), "percent", true
	case "nf_conntrack_count", "netfilter_conntrack_count", "conntrack_ip_conntrack_count", "conntrack_nf_conntrack_count":
		return "nf_conntrack_count", "count", true
	default:
		return "", "", false
	}
}

func monitoringNodeForLabels(nodes []MonitoringNode, labels map[string]string) string {
	for _, node := range nodes {
		if node.Source != "categraf" {
			continue
		}
		if labels["node_id"] == node.NodeID {
			return node.NodeID
		}
		if node.LabelValue != "" && labels[firstNonEmptyString(node.LabelName, "instance")] == node.LabelValue {
			return node.NodeID
		}
	}
	return ""
}
