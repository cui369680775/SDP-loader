//go:build !windows

package main

import "os/exec"

func applyHiddenProcess(_ *exec.Cmd) {}
