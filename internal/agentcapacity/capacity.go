package agentcapacity

import (
	"fmt"
	"math"
	"runtime"
	"strings"
	"time"
)

const SchemaVersionV1 = "sdp-agent-validity/v1"

type Status string

const (
	StatusValid    Status = "valid"
	StatusDegraded Status = "degraded"
	StatusInvalid  Status = "invalid"
)

// DiskDevice 描述一块磁盘。终端管理的「资源」列要展示磁盘大小与介质类型。
//
// Rotational 是 /sys/block/<dev>/queue/rotational 的原始值，只代表「块设备驱动
// 怎么声明自己」，在虚拟机上并不等于底层介质：QEMU 把 scsi-hd 默认声明成
// rotational=1，于是所有虚拟盘都上报「机械」（2026-10-23 实测 6 台 QEMU 虚拟机
// 12 块盘全部 ROTA=1，而宿主机是 SSD）。所以这个字段只能作原始事实保留，
// 不能直接拿来下结论。
//
// MediaType 是归一化后的结论："ssd" / "hdd" / "unknown"。虚拟/云盘型号一律记
// unknown —— 宁可显示「未识别」，也不能把虚拟盘误标成机械误导选型。
type DiskDevice struct {
	Name       string `json:"name"`
	SizeBytes  uint64 `json:"size_bytes"`
	Rotational bool   `json:"rotational"`
	Model      string `json:"model,omitempty"`
	MediaType  string `json:"media_type"`
}

// DiskMediaType 归一化磁盘介质结论。
const (
	DiskMediaSSD     = "ssd"
	DiskMediaHDD     = "hdd"
	DiskMediaUnknown = "unknown"
)

// virtualDiskModels 命中即视为虚拟/云盘：这些设备的 rotational 由 hypervisor
// 声明，与宿主机真实介质无关，不能据此判定 SSD/机械。
var virtualDiskModels = []string{
	"qemu harddisk",
	"qemu virtual disk",
	"vmware virtual disk",
	"virtual disk",
	"vbox harddisk",
	"virtual hd",
	"msft virtual disk",
	"amazon elastic block store",
	"nvme amazon",
	"aliyun",
	"google persistentdisk",
}

// classifyDiskMedia 根据型号与 rotational 给出介质结论。型号命中虚拟盘直接
// unknown；否则才用 rotational 判断，这与物理机上的语义一致。
func classifyDiskMedia(model string, rotational bool) string {
	lower := strings.ToLower(strings.TrimSpace(model))
	for _, marker := range virtualDiskModels {
		if strings.Contains(lower, marker) {
			return DiskMediaUnknown
		}
	}
	if rotational {
		return DiskMediaHDD
	}
	return DiskMediaSSD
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
	// ActiveBusiness 表示这些用户除了保持在线，还要持续发起业务请求（登录、
	// 业务访问、登出重登等）。只保活在线的开销与活跃业务不在一个量级，必须
	// 分开估算；RequireNamespace 为假时不看该字段，按纯控制层口径。
	ActiveBusiness bool `json:"active_business,omitempty"`
}

// 容量口径与 CPU 系数（每核建议承载的在线用户数）。系数来自现场摸底，不是
// 拍脑袋的整数：
//   - control：不走 namespace 的纯控制层/在线口径，沿用历史 250；
//   - online：WireGuard namespace 内只保持在线（每 20 秒 refreshToken），
//     两台 8 核 Agent 按 400/600 分压实测全部 Ready，故 8 核约 600 用户；
//   - active_business：namespace 内持续发业务请求，三台 8 核 Agent 按 7/7/6
//     分 120 个用户时每台约 40 用户即把 CPU 打到约 98%、load 13~39，是明确
//     瓶颈，故 8 核约 40 用户。
const (
	CapacityBasisControl        = "control"
	CapacityBasisOnline         = "online"
	CapacityBasisActiveBusiness = "active_business"

	cpuUsersPerCoreControl        = 250
	cpuUsersPerCoreOnline         = 75
	cpuUsersPerCoreActiveBusiness = 5
)

func capacityBasis(req Request) (string, int) {
	if !req.RequireNamespace {
		return CapacityBasisControl, cpuUsersPerCoreControl
	}
	if req.ActiveBusiness {
		return CapacityBasisActiveBusiness, cpuUsersPerCoreActiveBusiness
	}
	return CapacityBasisOnline, cpuUsersPerCoreOnline
}

type Assessment struct {
	SchemaVersion           string          `json:"schema_version"`
	ModelVersion            string          `json:"model_version"`
	Status                  Status          `json:"status"`
	CapacityBasis           string          `json:"capacity_basis,omitempty"`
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
	basis, cpuUsersPerCore := capacityBasis(req)
	capacities := []int{host.CPUCount * cpuUsersPerCore}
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
		SchemaVersion: SchemaVersionV1, ModelVersion: "client-runtime-capacity/2", CapacityBasis: basis,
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
