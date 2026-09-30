//go:build !windows

package agentupdate

import "os/exec"

func applyHiddenProcess(_ *exec.Cmd) {}
