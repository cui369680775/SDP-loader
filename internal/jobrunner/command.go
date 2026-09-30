package jobrunner

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"strings"
	"time"
)

func RunJobCommand(job *Job, name string, args ...string) error {
	return RunJobCommandWithTimeout(job, 15*time.Second, name, args...)
}

func RunJobCommandWithTimeout(job *Job, timeout time.Duration, name string, args ...string) error {
	AppendJobLog(job, "$ "+BuildCommandLine(name, args))
	out, err := CommandOutputWithTimeout(timeout, name, args...)
	if len(out) > 0 {
		for _, line := range strings.Split(strings.TrimRight(out, "\r\n"), "\n") {
			if strings.TrimSpace(line) != "" {
				AppendJobLog(job, line)
			}
		}
	}
	if err != nil {
		return fmt.Errorf("%s failed: %w", BuildCommandLine(name, args), err)
	}
	return nil
}

func CommandOK(name string, args ...string) error {
	_, err := CommandOutputWithTimeout(10*time.Second, name, args...)
	return err
}

func CommandOutput(name string, args ...string) (string, error) {
	return CommandOutputWithTimeout(10*time.Second, name, args...)
}

var CommandOutputWithTimeoutFn = DefaultCommandOutputWithTimeout

func CommandOutputWithTimeout(timeout time.Duration, name string, args ...string) (string, error) {
	return CommandOutputWithTimeoutFn(timeout, name, args...)
}

func DefaultCommandOutputWithTimeout(timeout time.Duration, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	out, err := cmd.CombinedOutput()
	if ctx.Err() == context.DeadlineExceeded {
		return string(out), fmt.Errorf("%s timed out after %s", BuildCommandLine(name, args), timeout.Round(time.Second))
	}
	if err != nil {
		text := strings.TrimSpace(string(out))
		if text == "" {
			return "", fmt.Errorf("%s failed: %w", BuildCommandLine(name, args), err)
		}
		return text, fmt.Errorf("%s failed: %w: %s", BuildCommandLine(name, args), err, text)
	}
	return string(out), nil
}

func WaitCommand(job *Job, cmd *exec.Cmd) {
	err := cmd.Wait()
	job.Mu.Lock()
	defer job.Mu.Unlock()
	job.FinishedAt = time.Now()
	if job.StopReason != "" {
		job.Status = "stopped"
		job.ExitCode = 130
		job.Error = job.StopReason
		job.Process = nil
		return
	}
	if err != nil {
		job.Status = "failed"
		job.ExitCode = 1
		job.Error = err.Error()
		job.Process = nil
		return
	}
	job.Status = "done"
	job.ExitCode = 0
	job.Process = nil
}

func BuildCommandLine(bin string, args []string) string {
	var b bytes.Buffer
	b.WriteString(Quote(bin))
	for _, a := range args {
		b.WriteByte(' ')
		b.WriteString(Quote(a))
	}
	return b.String()
}

func Quote(s string) string {
	if s == "" {
		return `""`
	}
	if strings.ContainsAny(s, " \t\"") {
		return `"` + strings.ReplaceAll(s, `"`, `\"`) + `"`
	}
	return s
}

func StopJobProcessTree(job *Job, reason string) {
	job.Mu.Lock()
	if job.Status == "running" || job.Status == "starting" {
		job.Status = "stopping"
	}
	if job.StopReason == "" {
		job.StopReason = reason
	}
	p := job.Process
	children := append([]*exec.Cmd(nil), job.Children...)
	job.Mu.Unlock()
	if p != nil {
		_ = p.Kill()
	}
	for _, cmd := range children {
		if cmd != nil && cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
	}
}
