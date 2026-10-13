//go:build linux

package agentcapacity

import (
	"os"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

func CollectHost(namespaceSupported bool) HostSnapshot {
	snapshot := HostSnapshot{CapturedAt: time.Now(), CPUCount: runtime.NumCPU(), NamespaceSupported: namespaceSupported, Goroutines: runtime.NumGoroutine()}
	if data, err := os.ReadFile("/proc/loadavg"); err == nil {
		fields := strings.Fields(string(data))
		if len(fields) > 0 {
			snapshot.Load1, _ = strconv.ParseFloat(fields[0], 64)
		}
	}
	if data, err := os.ReadFile("/proc/meminfo"); err == nil {
		for _, line := range strings.Split(string(data), "\n") {
			fields := strings.Fields(line)
			if len(fields) < 2 {
				continue
			}
			value, _ := strconv.ParseUint(fields[1], 10, 64)
			switch strings.TrimSuffix(fields[0], ":") {
			case "MemTotal":
				snapshot.MemoryTotalBytes = value * 1024
			case "MemAvailable":
				snapshot.MemoryAvailableBytes = value * 1024
			}
		}
	}
	var limit syscall.Rlimit
	if err := syscall.Getrlimit(syscall.RLIMIT_NOFILE, &limit); err == nil {
		snapshot.FDLimit = limit.Cur
	}
	if entries, err := os.ReadDir("/proc/self/fd"); err == nil {
		snapshot.FDUsed = uint64(len(entries))
	}
	enrichHardware(&snapshot)
	if entries, err := os.ReadDir("/var/run/netns"); err == nil {
		snapshot.NamespaceCount = len(entries)
	}
	return snapshot
}
