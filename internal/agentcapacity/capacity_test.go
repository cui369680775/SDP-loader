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
