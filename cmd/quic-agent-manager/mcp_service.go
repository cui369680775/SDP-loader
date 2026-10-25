package main

// MCP service lifecycle for the "AI 智能诊断" page.
//
// The page controls exactly one thing: whether the MCP endpoint is reachable
// from other machines. The port is fixed by contract (RBAC only allows
// 10021/10022 for iperf/mock; the MCP port is deliberately separate and
// stable), so there is nothing to choose there.
//
// The process lives under the Manager, not the GUI. A GUI-owned child would
// die when the window closes while external agents are still connected, and
// those agents have no way to restart it. Manager ownership also means the
// health probe and the spawn path use the same loopback the MCP uses to reach
// /api/agent/proxy.

import (
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// mcpDefaultPort is fixed: the接入指南 documents it and firewall rules are
// written against it. Making it configurable would silently invalidate both.
const mcpDefaultPort = 18089

type mcpService struct {
	mu      sync.Mutex
	binPath string
	manager string
	port    int
	proc    *os.Process
	// expose is the only operator-visible setting. False binds loopback only,
	// so the endpoint is usable by local tools but unreachable from the LAN.
	expose    bool
	startedAt time.Time
	lastError string
	// restored records that expose was reloaded from disk, so a restart does
	// not silently drop the operator's choice. It is advisory: the bind address
	// above is still the single source of truth for what actually happens.
	restored bool
	// exited flips when the child we started has terminated. It is atomic
	// because the reaper goroutine cannot take m.mu while start() holds it.
	exited atomic.Bool
	// generation identifies the current child, so a reaper from a previous
	// start cannot mark a freshly started child as dead. Reading m.proc from
	// the goroutine would race with start()/stop().
	generation atomic.Int64
}

func newMCPService(binPath, managerURL string, port int) *mcpService {
	if port == 0 {
		port = mcpDefaultPort
	}
	return &mcpService{binPath: resolveMCPBinary(binPath), manager: managerURL, port: port}
}

// resolveMCPBinary finds the adapter in the layouts we actually ship.
//
// The default "-mcp-bin ./sdp-perf-mcp.exe" is right for a dev tree, but the
// packaged desktop runs Manager from the release root while every binary sits
// in tools/. Without this fallback the page reports binary_present=false and
// the operator has to guess a flag — a packaging detail leaking into the UI.
// An explicit -mcp-bin that exists always wins, so the override still works.
func resolveMCPBinary(configured string) string {
	candidates := []string{
		configured,
		filepath.Join("tools", filepath.Base(configured)),
	}
	for _, candidate := range candidates {
		if candidate == "" {
			continue
		}
		if _, err := os.Stat(candidate); err == nil {
			absolute, absErr := filepath.Abs(candidate)
			if absErr == nil {
				return absolute
			}
			return candidate
		}
	}
	return configured
}

// listenAddr keeps the rule in one place: exposure is a bind change, nothing else.
func (m *mcpService) listenAddr() string {
	if m.expose {
		return fmt.Sprintf("0.0.0.0:%d", m.port)
	}
	return fmt.Sprintf("127.0.0.1:%d", m.port)
}

func (m *mcpService) healthURL() string {
	return fmt.Sprintf("http://127.0.0.1:%d/healthz", m.port)
}

type mcpHealth struct {
	OK      bool   `json:"ok"`
	Tools   int    `json:"tools"`
	Version string `json:"version"`
}

func (m *mcpService) probe() (mcpHealth, bool) {
	client := &http.Client{Timeout: 2 * time.Second}
	resp, err := client.Get(m.healthURL())
	if err != nil {
		return mcpHealth{}, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return mcpHealth{}, false
	}
	var health mcpHealth
	if err := json.NewDecoder(resp.Body).Decode(&health); err != nil {
		return mcpHealth{}, false
	}
	return health, health.OK
}

type mcpStatus struct {
	Running       bool   `json:"running"`
	Exposed       bool   `json:"exposed"`
	Port          int    `json:"port"`
	Endpoint      string `json:"endpoint"`
	Tools         int    `json:"tools"`
	Version       string `json:"version"`
	PID           int    `json:"pid"`
	StartedAt     string `json:"started_at"`
	LastError     string `json:"last_error"`
	BinaryPresent bool   `json:"binary_present"`
}

func (m *mcpService) status() mcpStatus {
	m.mu.Lock()
	defer m.mu.Unlock()
	health, healthy := m.probe()
	_, statErr := os.Stat(m.binPath)
	status := mcpStatus{
		Running:       healthy,
		Exposed:       m.expose,
		Port:          m.port,
		Endpoint:      fmt.Sprintf("http://%s:%d/mcp", hostForDisplay(m.expose), m.port),
		Tools:         health.Tools,
		Version:       health.Version,
		LastError:     m.lastError,
		BinaryPresent: statErr == nil,
	}
	if m.proc != nil {
		status.PID = m.proc.Pid
	}
	if !m.startedAt.IsZero() {
		status.StartedAt = m.startedAt.Format(time.RFC3339)
	}
	return status
}

// hostForDisplay avoids advertising 0.0.0.0, which is a bind address rather
// than something a client can dial.
func hostForDisplay(exposed bool) string {
	if exposed {
		return "<本机IP>"
	}
	return "127.0.0.1"
}

func (m *mcpService) start(expose bool) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, healthy := m.probe(); healthy {
		if m.proc == nil {
			// Something else already owns 18089 (a previous Manager that was
			// killed before the job-object fix, or a hand-started MCP). We can
			// use it as-is, but we cannot rebind it: claiming a successful
			// expose toggle here would leave the page showing 0.0.0.0 while
			// the listener is still loopback-only.
			if m.expose == expose {
				return nil
			}
			m.lastError = fmt.Sprintf("端口 %d 已被其他进程占用，无法切换对外暴露；请先结束该进程再试", m.port)
			return fmt.Errorf("%s", m.lastError)
		}
		// Ours: only the bind policy can still need changing.
		if m.expose == expose {
			return nil
		}
		if err := m.stopLocked(); err != nil {
			return err
		}
	}
	if _, err := os.Stat(m.binPath); err != nil {
		m.lastError = fmt.Sprintf("MCP 二进制不存在：%s", m.binPath)
		return fmt.Errorf("%s", m.lastError)
	}
	m.expose = expose
	args := []string{
		"-manager", m.manager,
		"-listen", m.listenAddr(),
		"-tool-name-style", "underscore",
	}
	cmd := exec.Command(m.binPath, args...)
	applyHiddenProcess(cmd)
	cmd.Dir = filepath.Dir(m.binPath)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	m.exited.Store(false)
	gen := m.generation.Add(1)
	if err := cmd.Start(); err != nil {
		m.lastError = fmt.Sprintf("启动 MCP 失败：%v", err)
		return fmt.Errorf("%s", m.lastError)
	}
	// Reap the child so the handle is released and exit is observable. Without
	// Wait the process stays a zombie and liveness checks silently pass.
	go func(gen int64) {
		_ = cmd.Wait()
		if m.generation.Load() == gen {
			m.exited.Store(true)
		}
	}(gen)
	// Bind before probing: if the Manager is killed during startup the child
	// must already be owned by the job, otherwise the very first launch after
	// a crash leaks the port again.
	if err := bindChildToJob(cmd.Process); err != nil {
		// Not fatal: the service still works, it just loses crash cleanup.
		// Surfacing it keeps the leak diagnosable instead of silent.
		log.Printf("[mcp] failed to bind child to job object (port %d will leak on Manager crash): %v", m.port, err)
	}
	m.proc = cmd.Process
	m.startedAt = time.Now()
	m.lastError = ""
	for i := 0; i < 15; i++ {
		time.Sleep(200 * time.Millisecond)
		if _, healthy := m.probe(); healthy {
			// A healthy probe is not proof of success: if another listener
			// answered while our child died on bind, reporting "running" hides
			// a real failure behind someone else's process.
			if m.proc != nil && m.exited.Load() {
				m.proc = nil
				m.startedAt = time.Time{}
				m.lastError = fmt.Sprintf("MCP 启动后立即退出，端口 %d 可能被占用", m.port)
				return fmt.Errorf("%s", m.lastError)
			}
			return nil
		}
	}
	// Health never came up. Leaving the child running would hold the port with
	// no listener the Manager can talk to, which is indistinguishable from the
	// orphan bug above, so clean up before reporting.
	_ = m.stopLocked()
	m.lastError = "MCP 启动后健康检查未通过"
	return fmt.Errorf("%s", m.lastError)
}

func (m *mcpService) stop() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.stopLocked()
}

func (m *mcpService) stopLocked() error {
	if m.proc == nil {
		m.expose = false
		return nil
	}
	err := m.proc.Kill()
	m.proc = nil
	m.exited.Store(true)
	m.startedAt = time.Time{}
	if err != nil && !strings.Contains(err.Error(), "already finished") {
		m.lastError = fmt.Sprintf("停止 MCP 失败：%v", err)
		return err
	}
	// Wait for the port to be released so an immediate restart binds cleanly.
	for i := 0; i < 20; i++ {
		if !portInUse(m.port) {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	m.expose = false
	return nil
}

func portInUse(port int) bool {
	conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", port), 300*time.Millisecond)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}
