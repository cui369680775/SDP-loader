//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// A child started with DETACHED_PROCESS survives its parent, which is exactly
// how a killed Manager used to leave sdp-perf-mcp.exe holding 18089 forever.
// This asserts the job assignment actually applies, so a regression in
// bindChildToJob shows up here instead of as a port conflict in the field.
func TestBindChildToJobAssignsChild(t *testing.T) {
	cmd := exec.Command("cmd.exe", "/c", "ping", "-n", "30", "127.0.0.1")
	applyHiddenProcess(cmd)
	if err := cmd.Start(); err != nil {
		t.Fatalf("start child: %v", err)
	}
	pid := cmd.Process.Pid
	defer func() {
		_ = cmd.Process.Kill()
		_, _ = cmd.Process.Wait()
	}()

	job, err := sharedJob()
	if err != nil {
		t.Fatalf("shared job: %v", err)
	}
	before, err := isInJob(pid, job)
	if err != nil {
		t.Fatalf("query before bind: %v", err)
	}

	if err := bindChildToJob(cmd.Process); err != nil {
		t.Fatalf("bind child to job: %v", err)
	}
	after, err := isInJob(pid, job)
	if err != nil {
		t.Fatalf("query after bind: %v", err)
	}
	if !after {
		t.Fatalf("child pid %d not assigned to the job (before=%v after=%v)", pid, before, after)
	}
}

func TestSharedJobIsReused(t *testing.T) {
	first, err := sharedJob()
	if err != nil {
		t.Fatalf("first: %v", err)
	}
	second, err := sharedJob()
	if err != nil {
		t.Fatalf("second: %v", err)
	}
	if first != second {
		t.Fatalf("expected one job handle, got %v and %v", first, second)
	}
	if first == 0 {
		t.Fatal("job handle must not be zero")
	}
}

// x/sys v0.23 has no IsProcessInJob wrapper, so call kernel32 directly
// rather than re-declaring JOBOBJECT_BASIC_ACCOUNTING_INFORMATION and reading
// ActiveProcesses out of a raw buffer.
var procIsProcessInJob = windows.NewLazySystemDLL("kernel32.dll").NewProc("IsProcessInJob")

func isInJob(pid int, job windows.Handle) (bool, error) {
	proc, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return false, err
	}
	defer windows.CloseHandle(proc)
	var inJob int32
	r, _, callErr := procIsProcessInJob.Call(uintptr(proc), uintptr(job), uintptr(unsafe.Pointer(&inJob)))
	if r == 0 {
		return false, callErr
	}
	return inJob != 0, nil
}

// TestChildDiesWithParent is the end-to-end version of the fix: a helper
// process plays the Manager, spawns a long-lived child, and exits. Without the
// job the child keeps running (the original 18089 leak); with it the kernel
// reaps the child the moment the last job handle closes.
func TestChildDiesWithParent(t *testing.T) {
	if os.Getenv("SDP_JOB_HELPER") == "1" {
		cmd := exec.Command("cmd.exe", "/c", "ping", "-n", "60", "127.0.0.1")
		applyHiddenProcess(cmd)
		if err := cmd.Start(); err != nil {
			t.Fatalf("helper start child: %v", err)
		}
		if err := bindChildToJob(cmd.Process); err != nil {
			t.Fatalf("helper bind child: %v", err)
		}
		fmt.Printf("CHILD_PID=%d\n", cmd.Process.Pid)
		// Return without killing the child: only the job may stop it.
		return
	}

	helper := exec.Command(os.Args[0], "-test.run=TestChildDiesWithParent", "-test.v")
	helper.Env = append(os.Environ(), "SDP_JOB_HELPER=1")
	out, err := helper.CombinedOutput()
	if err != nil {
		t.Fatalf("helper failed: %v\n%s", err, out)
	}
	pid := parseChildPID(t, string(out))

	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if !processAlive(pid) {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	_ = killPID(pid)
	t.Fatalf("child pid %d survived its parent; the job object did not reap it", pid)
}

func parseChildPID(t *testing.T, out string) int {
	t.Helper()
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "CHILD_PID=") {
			pid, err := strconv.Atoi(strings.TrimPrefix(line, "CHILD_PID="))
			if err != nil {
				t.Fatalf("bad pid line %q: %v", line, err)
			}
			return pid
		}
	}
	t.Fatalf("helper did not report a child pid:\n%s", out)
	return 0
}

func processAlive(pid int) bool {
	proc, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		return false
	}
	defer windows.CloseHandle(proc)
	var code uint32
	if err := windows.GetExitCodeProcess(proc, &code); err != nil {
		return false
	}
	return code == 259 // STILL_ACTIVE
}

func killPID(pid int) error {
	proc, err := windows.OpenProcess(windows.PROCESS_TERMINATE, false, uint32(pid))
	if err != nil {
		return err
	}
	defer windows.CloseHandle(proc)
	return windows.TerminateProcess(proc, 1)
}
