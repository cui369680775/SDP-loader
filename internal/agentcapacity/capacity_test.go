package agentcapacity

import "testing"

func eightCoreHost() HostSnapshot {
	return HostSnapshot{CPUCount: 8, MemoryTotalBytes: 16 << 30, MemoryAvailableBytes: 12 << 30, FDLimit: 65535, FDUsed: 200, NamespaceSupported: true}
}

func TestEvaluateOnlineBasisCapsEightCoreAgentNearSixHundred(t *testing.T) {
	host := eightCoreHost()
	runtimeState := RuntimeSnapshot{WorkerLimit: 64, WorkerUsed: 8}

	valid := Evaluate(host, runtimeState, Request{TargetOnlineUsers: 480, RequireNamespace: true})
	if valid.Status != StatusValid || valid.CapacityBasis != CapacityBasisOnline || valid.SuggestedMaxOnlineUsers != 600 {
		t.Fatalf("expected valid online assessment capped at 600, got %+v", valid)
	}
	over := Evaluate(host, runtimeState, Request{TargetOnlineUsers: 1000, RequireNamespace: true})
	if over.Status != StatusInvalid || over.SuggestedMaxOnlineUsers != 600 {
		t.Fatalf("expected 1000 online users to exceed the 600 ceiling, got %+v", over)
	}
}

func TestEvaluateActiveBusinessBasisCapsEightCoreAgentNearForty(t *testing.T) {
	host := eightCoreHost()
	runtimeState := RuntimeSnapshot{WorkerLimit: 64, WorkerUsed: 8}

	valid := Evaluate(host, runtimeState, Request{TargetOnlineUsers: 32, RequireNamespace: true, ActiveBusiness: true})
	if valid.Status != StatusValid || valid.CapacityBasis != CapacityBasisActiveBusiness || valid.SuggestedMaxOnlineUsers != 40 {
		t.Fatalf("expected valid active-business assessment capped at 40, got %+v", valid)
	}
	atCeiling := Evaluate(host, runtimeState, Request{TargetOnlineUsers: 40, RequireNamespace: true, ActiveBusiness: true})
	if atCeiling.Status != StatusDegraded || atCeiling.SuggestedMaxOnlineUsers != 40 {
		t.Fatalf("expected 40 active users to be flagged degraded at the ceiling, got %+v", atCeiling)
	}
	for _, target := range []int{41, 120} {
		over := Evaluate(host, runtimeState, Request{TargetOnlineUsers: target, RequireNamespace: true, ActiveBusiness: true})
		if over.Status != StatusInvalid || over.SuggestedMaxOnlineUsers != 40 {
			t.Fatalf("expected %d active users to be rejected, got %+v", target, over)
		}
	}
}

func TestEvaluateControlBasisKeepsLegacyCoefficient(t *testing.T) {
	host := eightCoreHost()
	result := Evaluate(host, RuntimeSnapshot{WorkerLimit: 64, WorkerUsed: 8}, Request{TargetOnlineUsers: 1000})
	if result.Status != StatusValid || result.CapacityBasis != CapacityBasisControl || result.SuggestedMaxOnlineUsers != 1536 {
		t.Fatalf("expected control basis to stay memory-bound at 1536, got %+v", result)
	}
	// 不要求 namespace 时 ActiveBusiness 不改变口径。
	withFlag := Evaluate(host, RuntimeSnapshot{WorkerLimit: 64, WorkerUsed: 8}, Request{TargetOnlineUsers: 1000, ActiveBusiness: true})
	if withFlag.CapacityBasis != CapacityBasisControl || withFlag.SuggestedMaxOnlineUsers != 1536 {
		t.Fatalf("expected control basis to ignore active_business, got %+v", withFlag)
	}
}

func TestEvaluateInvalidWhenFDOrCapacityIsInsufficient(t *testing.T) {
	host := HostSnapshot{CPUCount: 2, MemoryTotalBytes: 2 << 30, MemoryAvailableBytes: 1 << 30, FDLimit: 256, FDUsed: 200, NamespaceSupported: true}
	result := Evaluate(host, RuntimeSnapshot{}, Request{TargetOnlineUsers: 500, RequireNamespace: true})
	if result.Status != StatusInvalid {
		t.Fatalf("expected invalid assessment: %+v", result)
	}
}

func TestEvaluateDegradedForRuntimePressure(t *testing.T) {
	host := HostSnapshot{CPUCount: 8, Load1: 8, MemoryTotalBytes: 16 << 30, MemoryAvailableBytes: 8 << 30, NamespaceSupported: true}
	result := Evaluate(host, RuntimeSnapshot{WorkerLimit: 64, WorkerUsed: 60, QueueDepth: 300, MissedTasks: 1}, Request{TargetOnlineUsers: 500, RequireNamespace: true})
	if result.Status != StatusDegraded || len(result.Reasons) == 0 {
		t.Fatalf("expected degraded assessment: %+v", result)
	}
}

func TestClassifyDiskMedia(t *testing.T) {
	cases := []struct {
		name       string
		model      string
		rotational bool
		want       string
	}{
		// QEMU 把 scsi-hd 默认声明为 rotational=1，虚拟盘不能据此判成机械。
		{"qemu scsi", "QEMU HARDDISK", true, DiskMediaUnknown},
		{"qemu virtio", "QEMU VIRTUAL DISK", true, DiskMediaUnknown},
		{"vmware", "VMware Virtual disk", true, DiskMediaUnknown},
		{"vbox", "VBOX HARDDISK", true, DiskMediaUnknown},
		{"hyperv", "Msft Virtual Disk", true, DiskMediaUnknown},
		{"case insensitive", "qemu harddisk", true, DiskMediaUnknown},
		{"real hdd", "ST4000NM0033", true, DiskMediaHDD},
		{"real ssd", "SAMSUNG MZQL2960HCJR", false, DiskMediaSSD},
		{"nvme", "INTEL SSDPE2KX", false, DiskMediaSSD},
		{"unknown model ssd", "", false, DiskMediaSSD},
		{"unknown model hdd", "", true, DiskMediaHDD},
	}
	for _, tc := range cases {
		if got := classifyDiskMedia(tc.model, tc.rotational); got != tc.want {
			t.Errorf("%s: classifyDiskMedia(%q, %v) = %q, want %q", tc.name, tc.model, tc.rotational, got, tc.want)
		}
	}
}
