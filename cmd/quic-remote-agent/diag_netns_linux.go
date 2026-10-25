//go:build linux

package main

import (
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

// containerPid resolves the init pid of a container. It is only used to enter
// that container network namespace, so the value is re-validated by the kernel:
// a stale pid simply fails setns.
func containerPid(container string) (int, error) {
	out, err := exec.Command("docker", "inspect", "--format", "{{.State.Pid}}", container).Output()
	if err != nil {
		return 0, fmt.Errorf("读取容器 pid 失败: %w", friendlyExecErr(err))
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(out)))
	if err != nil || pid <= 0 {
		return 0, fmt.Errorf("容器 %q 的 pid 非法: %q", container, strings.TrimSpace(string(out)))
	}
	return pid, nil
}

// probeHTTPInContainerNetns runs the HTTP probe from inside the target
// container network namespace. The container image has neither curl nor ss, and
// docker exec costs a few hundred milliseconds on its own, so both the tool and
// the exec path are removed from the measurement: only the kernel namespace
// switch plus the HTTP call remain.
func probeHTTPInContainerNetns(container, method, url, payload string) diagHTTPProbeTimes {
	pid, err := containerPid(container)
	if err != nil {
		return diagHTTPProbeTimes{Error: err.Error()}
	}
	orig, err := os.Open("/proc/self/ns/net")
	if err != nil {
		return diagHTTPProbeTimes{Error: "open host netns: " + err.Error()}
	}
	defer orig.Close()
	target, err := os.Open(fmt.Sprintf("/proc/%d/ns/net", pid))
	if err != nil {
		return diagHTTPProbeTimes{Error: fmt.Sprintf("open container netns: %v", err)}
	}
	defer target.Close()

	runtime.LockOSThread()
	// A failed restore leaves this OS thread in the container namespace, so the
	// thread is terminated rather than returned to the pool: never unlock after a
	// failed setns back.
	restored := false
	defer func() {
		if restored {
			runtime.UnlockOSThread()
		}
	}()
	entered := time.Now()
	if err := unix.Setns(int(target.Fd()), unix.CLONE_NEWNET); err != nil {
		restored = true
		return diagHTTPProbeTimes{Error: "setns: " + err.Error()}
	}
	enterMs := time.Since(entered).Milliseconds()

	hz := clockTicksPerSecond()
	cpuBefore := processTreeCPU(pid)
	thrBefore := threadCPUSnapshot(pid)
	wallBefore := time.Now()
	probe := probeHTTPInProcess(method, url, payload)
	cpuAfter := processTreeCPU(pid)
	thrAfter := threadCPUSnapshot(pid)
	probe.WallMs = time.Since(wallBefore).Milliseconds()
	if hz > 0 {
		probe.ServerCPUMs = (cpuAfter - cpuBefore) * 1000 / hz
		probe.ThreadCPUMs = threadCPUDelta(thrBefore, thrAfter, hz, 6)
	}
	probe.EnterMs = enterMs
	probe.Netns = fmt.Sprintf("pid:%d", pid)

	if err := unix.Setns(int(orig.Fd()), unix.CLONE_NEWNET); err != nil {
		// Do not unlock: this thread must not serve anything else again.
		probe.Error = "restore netns: " + err.Error()
		return probe
	}
	restored = true
	return probe
}

// probeTCPInContainerNetns runs a raw TCP round-trip from inside the target
// container network namespace, for the same reason the HTTP probe does: the
// container image may not ship a client, and docker exec adds its own cost.
func probeTCPInContainerNetns(container, host string, port int, payload []byte, readBytes int) diagTCPProbeTimes {
	pid, err := containerPid(container)
	if err != nil {
		return diagTCPProbeTimes{Error: err.Error()}
	}
	orig, err := os.Open("/proc/self/ns/net")
	if err != nil {
		return diagTCPProbeTimes{Error: "open host netns: " + err.Error()}
	}
	defer orig.Close()
	target, err := os.Open(fmt.Sprintf("/proc/%d/ns/net", pid))
	if err != nil {
		return diagTCPProbeTimes{Error: fmt.Sprintf("open container netns: %v", err)}
	}
	defer target.Close()

	runtime.LockOSThread()
	restored := false
	defer func() {
		if restored {
			runtime.UnlockOSThread()
		}
	}()
	if err := unix.Setns(int(target.Fd()), unix.CLONE_NEWNET); err != nil {
		restored = true
		return diagTCPProbeTimes{Error: "setns: " + err.Error()}
	}
	probe := probeTCPRoundTrip(host, port, payload, readBytes)
	if err := unix.Setns(int(orig.Fd()), unix.CLONE_NEWNET); err != nil {
		probe.Error = "restore netns: " + err.Error()
		return probe
	}
	restored = true
	return probe
}
