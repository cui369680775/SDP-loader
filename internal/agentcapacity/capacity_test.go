package agentcapacity

import "testing"

func TestEvaluateValidForEightCoreThousandUsers(t *testing.T) {
	host := HostSnapshot{CPUCount: 8, MemoryTotalBytes: 16 << 30, MemoryAvailableBytes: 12 << 30, FDLimit: 65535, FDUsed: 200, NamespaceSupported: true}
	result := Evaluate(host, RuntimeSnapshot{WorkerLimit: 64, WorkerUsed: 8}, Request{TargetOnlineUsers: 1000, RequireNamespace: true})
	if result.Status != StatusValid || result.SuggestedMaxOnlineUsers < 1000 {
		t.Fatalf("unexpected assessment: %+v", result)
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
