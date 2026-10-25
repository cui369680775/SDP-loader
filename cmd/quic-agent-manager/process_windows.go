//go:build windows

package main

import (
	"os"
	"os/exec"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

func applyHiddenProcess(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: 0x00000008, // DETACHED_PROCESS
	}
}

// Children started with DETACHED_PROCESS outlive their parent: killing the
// Manager left sdp-perf-mcp.exe holding 18089 forever, so the next launch
// could not bind and the page reported a startup failure with no way out
// except Task Manager. A job object with KILL_ON_JOB_CLOSE makes the kernel
// reap the child whenever the Manager dies, including TerminateProcess.
var (
	jobOnce   sync.Once
	jobHandle windows.Handle
	jobErr    error
)

func createKillOnCloseJob() (windows.Handle, error) {
	handle, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, err
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(
		handle,
		windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)),
		uint32(unsafe.Sizeof(info)),
	); err != nil {
		windows.CloseHandle(handle)
		return 0, err
	}
	return handle, nil
}

// bindProcessToJob needs a process handle, but os.Process does not expose one
// on Windows, so reopen it by PID with the minimum rights assignment needs.
func bindProcessToJob(job windows.Handle, pid int) error {
	proc, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(pid))
	if err != nil {
		return err
	}
	defer windows.CloseHandle(proc)
	return windows.AssignProcessToJobObject(job, proc)
}

// sharedJob is created once and intentionally never closed: the handle must
// stay open for the lifetime of this process so the close-at-exit rule fires
// exactly when the Manager itself goes away.
func sharedJob() (windows.Handle, error) {
	jobOnce.Do(func() {
		jobHandle, jobErr = createKillOnCloseJob()
	})
	return jobHandle, jobErr
}

func bindChildToJob(proc *os.Process) error {
	if proc == nil {
		return nil
	}
	job, err := sharedJob()
	if err != nil {
		return err
	}
	return bindProcessToJob(job, proc.Pid)
}
