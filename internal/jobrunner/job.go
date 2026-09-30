package jobrunner

import (
	"os"
	"os/exec"
	"sync"
	"time"
)

type TunnelStartRequest struct {
	Server      string `json:"server"`
	Port        int    `json:"port"`
	Protocol    string `json:"protocol"`
	DurationSec int    `json:"duration_sec"`
	Parallel    int    `json:"parallel"`
	Bandwidth   string `json:"bandwidth"`
	Reverse     bool   `json:"reverse"`
	Namespace   string `json:"namespace,omitempty"`
	CustomArgs  string `json:"custom_args,omitempty"`
}

type JobInfo struct {
	JobID      string    `json:"job_id"`
	Status     string    `json:"status"`
	ExitCode   int       `json:"exit_code"`
	StartedAt  time.Time `json:"started_at"`
	FinishedAt time.Time `json:"finished_at,omitempty"`
	OutputDir  string    `json:"output_dir"`
}

type Job struct {
	ID           string
	Status       string
	ExitCode     int
	Error        string
	OutputDir    string
	StartedAt    time.Time
	FinishedAt   time.Time
	Command      string
	LogLines     []string
	Process      *os.Process
	StopReason   string
	Kind         string
	LogMode      string
	TunnelReq    TunnelStartRequest
	Children     []*exec.Cmd
	ParentJobID  string
	ParentJob    *Job
	LastPolledAt time.Time
	Mu           sync.Mutex
}

func (j *Job) RecordPoll() {
	if j == nil {
		return
	}
	j.Mu.Lock()
	j.LastPolledAt = time.Now()
	j.Mu.Unlock()
}

func (j *Job) LastPollTime() time.Time {
	if j == nil {
		return time.Time{}
	}
	j.Mu.Lock()
	defer j.Mu.Unlock()
	return j.LastPolledAt
}
