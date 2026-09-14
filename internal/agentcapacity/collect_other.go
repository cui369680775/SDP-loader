//go:build !linux

package agentcapacity

import (
	"runtime"
	"time"
)

func CollectHost(namespaceSupported bool) HostSnapshot {
	return HostSnapshot{
		CapturedAt: time.Now(), CPUCount: runtime.NumCPU(), NamespaceSupported: namespaceSupported,
		Goroutines: runtime.NumGoroutine(),
	}
}
