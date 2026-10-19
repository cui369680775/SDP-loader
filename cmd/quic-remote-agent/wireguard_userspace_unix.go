//go:build !windows

package main

import (
	"os/exec"
	"syscall"
)

// configureDetachedProcessGroup puts a long-running helper into its own
// process group so signals aimed at the Agent's own group never reach it.
func configureDetachedProcessGroup(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.Setpgid = true
}

// killWireGuardGoProcess terminates the daemon and everything it spawned.
// wireguard-go forks a worker per interface, so killing only the leader can
// leave the worker holding the TUN device and the namespace alive.
func killWireGuardGoProcess(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return nil
	}
	pid := cmd.Process.Pid
	if pgid, err := syscall.Getpgid(pid); err == nil && pgid == pid {
		if err := syscall.Kill(-pgid, syscall.SIGKILL); err == nil {
			return nil
		}
	}
	if err := cmd.Process.Kill(); err != nil {
		return err
	}
	return nil
}
