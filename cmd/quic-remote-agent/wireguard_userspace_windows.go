//go:build windows

package main

import "os/exec"

func configureDetachedProcessGroup(cmd *exec.Cmd) {
	applyHiddenProcess(cmd)
}

func killWireGuardGoProcess(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return nil
	}
	return cmd.Process.Kill()
}
