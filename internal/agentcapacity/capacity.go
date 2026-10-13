package agentcapacity

import (
	"fmt"
	"math"
	"runtime"
	"time"
)

const SchemaVersionV1 = "sdp-agent-validity/v1"

type Status string

const (
	StatusValid    Status = "valid"
	StatusDegraded Status = "degraded"
	StatusInvalid  Status = "invalid"
)

// DiskDevice 描述一块物理磁盘。终端管理的「资源」列要展示磁盘大小与 SSD/机械，
// /sys/block/<dev>/queue/rotational 是唯一无需 root、跨发行版稳定的判定依据；型号
// 取 device/model，仅作展示。
type DiskDevice struct {
	Name       string `json:"name"`
	SizeBytes  uint64 `json:"size_bytes"`
	Rotational bool   `json:"rotational"`
	Model      string `json:"model,omitempty"`
}

type HostSnapshot struct {
	CapturedAt           time.Time    `json:"captured_at"`
	CPUCount             int          `json:"cpu_count"`
	OSName               string       `json:"os_name,omitempty"`
	OSVersion            string       `json:"os_version,omitempty"`
	OSPrettyName         string       `json:"os_pretty_name,omitempty"`
	KernelRelease        string       `json:"kernel_release,omitempty"`
	CPUModel             string       `json:"cpu_model,omitempty"`
	Load1                float64      `json:"load_1,omitempty"`
	MemoryTotalBytes     uint64       `json:"memory_total_bytes,omitempty"`
	MemoryAvailableBytes uint64       `json:"memory_available_bytes,omitempty"`
	MemoryType           string       `json:"memory_type,omitempty"`
	MemorySpeedMHz       int          `json:"memory_speed_mhz,omitempty"`
	FDLimit              uint64       `json:"fd_limit,omitempty"`
	DiskTotalBytes       uint64       `json:"disk_total_bytes,omitempty"`
	DiskDevices          []DiskDevice `json:"disk_devices,omitempty"`
	FDUsed               uint64       `json:"fd_used,omitempty"`
	NamespaceCount       int          `json:"namespace_count,omitempty"`
	NamespaceSupported   bool         `json:"namespace_supported"`
	Goroutines           int          `json:"goroutines"`
}

type RuntimeSnapshot struct {
	WorkerLimit     int     `json:"worker_limit,omitempty"`
	WorkerUsed      int     `json:"worker_used,omitempty"`
	QueueDepth      int     `json:"queue_depth,omitempty"`
	SchedulingP95Ms float64 `json:"scheduling_p95_ms,omitempty"`
	MissedTasks     int64   `json:"missed_tasks,omitempty"`
}

type Request struct {
	TargetOnlineUsers int  `json:"target_online_users"`
	RequireNamespace  bool `json:"require_namespace"`
}

type Assessment struct {
	SchemaVersion           string          `json:"schema_version"`
	ModelVersion            string          `json:"model_version"`
	Status                  Status          `json:"status"`
	RequestedOnlineUsers    int             `json:"requested_online_users"`
	SuggestedMaxOnlineUsers int             `json:"suggested_max_online_users"`
	HeadroomUsers           int             `json:"headroom_users"`
	Reasons                 []string        `json:"reasons,omitempty"`
	Host                    HostSnapshot    `json:"host"`
	Runtime                 RuntimeSnapshot `json:"runtime"`
}

func Evaluate(host HostSnapshot, runtimeState RuntimeSnapshot, req Request) Assessment {
	if host.CPUCount <= 0 {
		host.CPUCount = runtime.NumCPU()
	}
	capacities := []int{host.CPUCount * 250}
	if host.MemoryAvailableBytes > 0 {
		capacities = append(capacities, int(host.MemoryAvailableBytes/(8*1024*1024)))
	}
	if host.FDLimit > host.FDUsed {
		capacities = append(capacities, int((host.FDLimit-host.FDUsed)/4))
	}
	suggested := minPositive(capacities...)
	if suggested < 1 {
		suggested = 1
	}
	assessment := Assessment{
		SchemaVersion: SchemaVersionV1, ModelVersion: "client-runtime-capacity/1",
		Status: StatusValid, RequestedOnlineUsers: maxInt(0, req.TargetOnlineUsers),
		SuggestedMaxOnlineUsers: suggested, HeadroomUsers: suggested - maxInt(0, req.TargetOnlineUsers),
		Host: host, Runtime: runtimeState,
	}
	invalid := func(reason string) {
		assessment.Status = StatusInvalid
		assessment.Reasons = append(assessment.Reasons, reason)
	}
	degraded := func(reason string) {
		if assessment.Status == StatusValid {
			assessment.Status = StatusDegraded
		}
		assessment.Reasons = append(assessment.Reasons, reason)
	}

	if req.RequireNamespace && !host.NamespaceSupported {
		invalid("Agent 未提供 namespace/WireGuard 客户端运行能力")
	}
	if req.TargetOnlineUsers > suggested {
		invalid(fmt.Sprintf("计划 %d 用户超过 Agent 建议容量 %d", req.TargetOnlineUsers, suggested))
	} else if req.TargetOnlineUsers > 0 && float64(req.TargetOnlineUsers) > float64(suggested)*0.8 {
		degraded("计划用户量已超过建议容量的 80%")
	}
	if host.MemoryTotalBytes > 0 && host.MemoryAvailableBytes < 256*1024*1024 {
		invalid("Agent 可用内存低于 256MB")
	} else if host.MemoryTotalBytes > 0 && float64(host.MemoryAvailableBytes)/float64(host.MemoryTotalBytes) < 0.2 {
		degraded("Agent 可用内存低于 20%")
	}
	if host.FDLimit > 0 && host.FDLimit-host.FDUsed < 128 {
		invalid("Agent 可用文件描述符少于 128")
	}
	if host.CPUCount > 0 && host.Load1/float64(host.CPUCount) >= 0.9 {
		degraded("Agent 1 分钟负载已接近 CPU 核数")
	}
	if runtimeState.WorkerLimit > 0 && float64(runtimeState.WorkerUsed)/float64(runtimeState.WorkerLimit) >= 0.85 {
		degraded("Agent worker 使用率超过 85%")
	}
	if runtimeState.QueueDepth > maxInt(16, runtimeState.WorkerLimit*4) {
		degraded("Agent 调度队列积压")
	}
	if runtimeState.SchedulingP95Ms > 100 {
		degraded("Agent 调度延迟 P95 超过 100ms")
	}
	if runtimeState.MissedTasks > 0 {
		degraded("Agent 运行期间出现错过任务")
	}
	assessment.Reasons = uniqueStrings(assessment.Reasons)
	return assessment
}

func minPositive(values ...int) int {
	result := math.MaxInt
	for _, value := range values {
		if value > 0 && value < result {
			result = value
		}
	}
	if result == math.MaxInt {
		return 0
	}
	return result
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func uniqueStrings(values []string) []string {
	seen := map[string]bool{}
	result := make([]string, 0, len(values))
	for _, value := range values {
		if value != "" && !seen[value] {
			seen[value] = true
			result = append(result, value)
		}
	}
	return result
}
