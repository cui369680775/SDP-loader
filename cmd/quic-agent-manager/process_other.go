//go:build !windows

package main

import (
	"os"
	"os/exec"
)

func applyHiddenProcess(_ *exec.Cmd) {}

// bindChildToJob is a no-op off Windows: the packaged Manager only ships for
// Windows, and POSIX process groups need a different reap strategy that has
// no user-visible effect on the supported platform.
func bindChildToJob(_ *os.Process) error { return nil }
