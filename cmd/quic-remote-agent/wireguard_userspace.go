package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"quic-loader/internal/jobrunner"
)

// wireguard-go runs in the foreground for as long as its interface exists, so
// it cannot be started through jobrunner.RunJobCommand: that helper kills the
// process after a 15s timeout, which tears the tunnel down right after it was
// created. The daemons are tracked per namespace so every cleanup path
// (namespace delete, pool reset, job stop) can terminate them explicitly
// instead of relying on the kernel to reap a process holding a deleted netns.
var (
	wireGuardGoDaemonsMu sync.Mutex
	wireGuardGoDaemons   = map[string][]*exec.Cmd{}
)

func startWireGuardGoDaemon(job *jobrunner.Job, namespace, iface string) error {
	bin := strings.TrimSpace(wireGuardGoBin)
	if bin == "" {
		return fmt.Errorf("userspace WireGuard requested but wireguard-go is not installed")
	}
	cmd := exec.Command("ip", "netns", "exec", namespace, bin, iface)
	cmd.Env = append(os.Environ(), "WG_I_PREFER_BUGGY_USERSPACE_TO_KERNEL=1")
	jobrunner.AppendJobLog(job, "$ "+jobrunner.BuildCommandLine(cmd.Path, cmd.Args[1:]))
	// The process stays in the host namespace after the TUN device is moved;
	// its open TUN and UAPI descriptors remain valid across that move.
	configureDetachedProcessGroup(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return fmt.Errorf("wireguard-go stdout pipe: %w", err)
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return fmt.Errorf("wireguard-go stderr pipe: %w", err)
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start wireguard-go for namespace %s: %w", namespace, err)
	}
	jobrunner.AppendJobLog(job, fmt.Sprintf("wireguard-go started namespace=%s interface=%s pid=%d", namespace, iface, cmd.Process.Pid))
	go jobrunner.StreamLogs(job, stdout, "")
	go jobrunner.StreamLogs(job, stderr, "[ERR] ")
	go func() {
		_ = cmd.Wait()
		unregisterWireGuardGoDaemon(namespace, cmd)
		jobrunner.AppendJobLog(job, fmt.Sprintf("wireguard-go exited namespace=%s interface=%s", namespace, iface))
	}()
	job.Mu.Lock()
	job.Children = append(job.Children, cmd)
	job.Mu.Unlock()
	registerWireGuardGoDaemon(namespace, cmd)

	if err := waitWireGuardInterface(job, namespace, iface, 10*time.Second); err != nil {
		stopWireGuardGoDaemons(job, namespace)
		return err
	}
	return nil
}

func waitWireGuardHostInterface(job *jobrunner.Job, iface string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	var lastErr error
	for time.Now().Before(deadline) {
		_, err := jobrunner.CommandOutput("ip", "link", "show", iface)
		if err == nil {
			return nil
		}
		lastErr = err
		time.Sleep(200 * time.Millisecond)
	}
	return fmt.Errorf("wireguard-go did not create host interface %s within %s: %v", iface, timeout, lastErr)
}

func waitWireGuardInterface(job *jobrunner.Job, namespace, iface string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	var lastErr error
	for time.Now().Before(deadline) {
		// Probing `ip link show` is not enough: wireguard-go publishes the TUN
		// device before its UAPI socket is listening, so a following `wg set`
		// fails with "Connection reset by peer" or "Protocol not supported".
		// That window is invisible with one client and reliably hit when many
		// namespaces start at once. `wg show` goes through the same UAPI socket
		// that `wg set` will use, so it only succeeds once the daemon is ready.
		_, err := jobrunner.CommandOutput("ip", "netns", "exec", namespace, "wg", "show", iface)
		if err == nil {
			return nil
		}
		lastErr = err
		time.Sleep(50 * time.Millisecond)
	}
	return fmt.Errorf("wireguard-go did not create interface %s in namespace %s within %s: %v", iface, namespace, timeout, lastErr)
}

// runWireGuardUserSpaceSet applies `wg set` with a short retry. Even after the
// UAPI probe above, a heavily loaded host can still reset the very first
// connection (the daemon accepts the socket slightly before it can serve a
// request), and a single retry removes that flake from pool creation.
func runWireGuardUserSpaceSet(job *jobrunner.Job, namespace string, args ...string) error {
	var lastErr error
	for attempt := 0; attempt < 3; attempt++ {
		full := append([]string{"netns", "exec", namespace, "wg"}, args...)
		lastErr = jobrunner.RunJobCommand(job, "ip", full...)
		if lastErr == nil {
			return nil
		}
		message := lastErr.Error()
		if !strings.Contains(message, "Connection reset by peer") && !strings.Contains(message, "Protocol not supported") {
			return lastErr
		}
		time.Sleep(time.Duration(100*(attempt+1)) * time.Millisecond)
	}
	return lastErr
}

func registerWireGuardGoDaemon(namespace string, cmd *exec.Cmd) {
	wireGuardGoDaemonsMu.Lock()
	wireGuardGoDaemons[namespace] = append(wireGuardGoDaemons[namespace], cmd)
	wireGuardGoDaemonsMu.Unlock()
}

func unregisterWireGuardGoDaemon(namespace string, cmd *exec.Cmd) {
	wireGuardGoDaemonsMu.Lock()
	defer wireGuardGoDaemonsMu.Unlock()
	daemons := wireGuardGoDaemons[namespace]
	for i, existing := range daemons {
		if existing == cmd {
			daemons = append(daemons[:i], daemons[i+1:]...)
			break
		}
	}
	if len(daemons) == 0 {
		delete(wireGuardGoDaemons, namespace)
		return
	}
	wireGuardGoDaemons[namespace] = daemons
}

func stopWireGuardGoDaemons(job *jobrunner.Job, namespace string) {
	namespace = strings.TrimSpace(namespace)
	if namespace == "" {
		return
	}
	wireGuardGoDaemonsMu.Lock()
	daemons := wireGuardGoDaemons[namespace]
	delete(wireGuardGoDaemons, namespace)
	wireGuardGoDaemonsMu.Unlock()
	for _, cmd := range daemons {
		if cmd == nil || cmd.Process == nil {
			continue
		}
		jobrunner.AppendJobLog(job, fmt.Sprintf("stopping wireguard-go namespace=%s pid=%d", namespace, cmd.Process.Pid))
		_ = killWireGuardGoProcess(cmd)
		if job != nil {
			job.Mu.Lock()
			remaining := make([]*exec.Cmd, 0, len(job.Children))
			for _, child := range job.Children {
				if child != cmd {
					remaining = append(remaining, child)
				}
			}
			job.Children = remaining
			job.Mu.Unlock()
		}
	}
	// The in-memory registry is empty after an Agent restart. Discover helpers
	// that still hold this namespace so cleanup can remove the namespace instead
	// of leaving old TUN devices and WireGuard peers behind.
	stopOrphanedWireGuardGoProcesses(job, namespace)
}

func stopOrphanedWireGuardGoProcesses(job *jobrunner.Job, namespace string) {
	namespace = strings.TrimSpace(namespace)
	if namespace == "" {
		return
	}
	out, err := jobrunner.CommandOutput("ip", "netns", "pids", namespace)
	if err != nil {
		return
	}
	for _, field := range strings.Fields(out) {
		pid, parseErr := strconv.Atoi(field)
		if parseErr != nil || pid <= 0 || pid == os.Getpid() {
			continue
		}
		cmdline, readErr := os.ReadFile(fmt.Sprintf("/proc/%d/cmdline", pid))
		if readErr != nil || !strings.Contains(strings.ToLower(string(cmdline)), "wireguard-go") {
			continue
		}
		cmd := &exec.Cmd{Process: &os.Process{Pid: pid}}
		jobrunner.AppendJobLog(job, fmt.Sprintf("stopping orphan wireguard-go namespace=%s pid=%d", namespace, pid))
		_ = killWireGuardGoProcess(cmd)
	}
	stopWireGuardGoProcessesByInterface(job, namespace)
}

// wireguard-go moves the TUN device into the client namespace but keeps the
// daemon process in the host namespace. ip netns pids therefore cannot see it
// after an Agent restart, when the in-memory daemon registry is gone. Locate
// the daemon by the namespace's WireGuard interface name so the namespace can
// actually be deleted instead of remaining busy forever.
func stopWireGuardGoProcessesByInterface(job *jobrunner.Job, namespace string) {
	interfaces, err := wireGuardNamespaceInterfaces(namespace)
	if err != nil || len(interfaces) == 0 {
		return
	}
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return
	}
	self := os.Getpid()
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		pid, parseErr := strconv.Atoi(entry.Name())
		if parseErr != nil || pid <= 0 || pid == self {
			continue
		}
		cmdline, readErr := os.ReadFile(filepath.Join("/proc", entry.Name(), "cmdline"))
		if readErr != nil || !wireGuardGoCmdlineMatchesInterfaces(string(cmdline), interfaces) {
			continue
		}
		cmd := &exec.Cmd{Process: &os.Process{Pid: pid}}
		jobrunner.AppendJobLog(job, fmt.Sprintf("stopping host wireguard-go namespace=%s pid=%d", namespace, pid))
		_ = killWireGuardGoProcess(cmd)
	}
}

func wireGuardNamespaceInterfaces(namespace string) ([]string, error) {
	out, err := jobrunner.CommandOutput("ip", "netns", "exec", namespace, "wg", "show", "interfaces")
	if err != nil {
		return nil, err
	}
	return strings.Fields(out), nil
}

func wireGuardGoCmdlineMatchesInterfaces(cmdline string, interfaces []string) bool {
	normalized := strings.ReplaceAll(cmdline, "\x00", " ")
	if !strings.Contains(strings.ToLower(normalized), "wireguard-go") {
		return false
	}
	for _, field := range strings.Fields(normalized) {
		name := strings.TrimSuffix(filepath.Base(field), ".exe")
		for _, iface := range interfaces {
			if name == iface {
				return true
			}
		}
	}
	return false
}

// killWireGuardNamespaceProcesses is deliberately broader than the daemon
// registry. A namespace can outlive the Agent process that created it, and a
// userspace daemon can leave worker processes behind after its leader exits.
// Client namespaces contain no workload that must survive pool cleanup, so
// every remaining process in the namespace is terminated before its links are
// removed.
func killWireGuardNamespaceProcesses(job *jobrunner.Job, namespace string) {
	namespace = strings.TrimSpace(namespace)
	if namespace == "" {
		return
	}
	out, err := jobrunner.CommandOutput("ip", "netns", "pids", namespace)
	if err != nil {
		return
	}
	for _, field := range strings.Fields(out) {
		pid, parseErr := strconv.Atoi(field)
		if parseErr != nil || pid <= 0 || pid == os.Getpid() {
			continue
		}
		process, findErr := os.FindProcess(pid)
		if findErr != nil {
			continue
		}
		jobrunner.AppendJobLog(job, fmt.Sprintf("stopping namespace process namespace=%s pid=%d", namespace, pid))
		_ = process.Kill()
	}
}

// stopAllWireGuardGoDaemons is the last-resort sweep for Agent shutdown paths
// where no namespace is known anymore.
func stopAllWireGuardGoDaemons(job *jobrunner.Job) {
	wireGuardGoDaemonsMu.Lock()
	namespaces := make([]string, 0, len(wireGuardGoDaemons))
	for namespace := range wireGuardGoDaemons {
		namespaces = append(namespaces, namespace)
	}
	wireGuardGoDaemonsMu.Unlock()
	for _, namespace := range namespaces {
		stopWireGuardGoDaemons(job, namespace)
	}
}
