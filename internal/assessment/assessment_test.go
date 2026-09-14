package assessment

import (
	"testing"

	"quic-loader/internal/agentcapacity"
	"quic-loader/internal/workload"
)

func assessmentPlan() workload.Plan {
	return workload.Plan{
		SchemaVersion: "sdp-workload/v1", ID: "online", Name: "online", Kind: workload.KindOnline,
		Inputs: workload.Inputs{UserDataRef: "users.csv"}, Population: workload.PopulationPlan{TargetOnlineUsers: 1000, HoldSec: 600},
		AgentPolicy: workload.AgentPolicy{Allocation: workload.AllocationAuto},
		Acceptance:  workload.AcceptancePolicy{MinOnlineRatio: 0.95, MinStableSec: 300, MaxErrorRate: 0.01},
	}
}

func TestEvaluateMeetsTarget(t *testing.T) {
	output, err := Evaluate(Input{ExecutionStatus: "completed", Workload: assessmentPlan(), AgentValidities: []agentcapacity.Assessment{{Status: agentcapacity.StatusValid}}, PeakOnlineUsers: 980, StableDurationSec: 600, TotalRequests: 1000, FailedRequests: 5, DataComplete: true})
	if err != nil || output.Assessment.State != StateMeetsTarget {
		t.Fatalf("unexpected output: %+v err=%v", output, err)
	}
}

func TestEvaluateInvalidAgentIsInconclusive(t *testing.T) {
	output, err := Evaluate(Input{ExecutionStatus: "completed", Workload: assessmentPlan(), AgentValidities: []agentcapacity.Assessment{{Status: agentcapacity.StatusInvalid}}, PeakOnlineUsers: 1000, StableDurationSec: 600, DataComplete: true})
	if err != nil || output.Assessment.State != StateInconclusive {
		t.Fatalf("unexpected output: %+v err=%v", output, err)
	}
}

func TestEvaluateDoneDoesNotAutomaticallyPass(t *testing.T) {
	output, err := Evaluate(Input{ExecutionStatus: "completed", Workload: assessmentPlan(), PeakOnlineUsers: 1000, StableDurationSec: 600, DataComplete: true})
	if err != nil || output.Assessment.State != StateInconclusive {
		t.Fatalf("missing Agent evidence must be inconclusive: %+v err=%v", output, err)
	}
}

func TestEvaluateBusinessWorkloadWithNoRequestsFails(t *testing.T) {
	output, err := Evaluate(Input{
		ExecutionStatus:   "completed",
		Workload:          assessmentPlan(),
		AgentValidities:   []agentcapacity.Assessment{{Status: agentcapacity.StatusValid}},
		PeakOnlineUsers:   1000,
		StableDurationSec: 600,
		ExpectedRequests:  true,
		DataComplete:      true,
	})
	if err != nil || output.Assessment.State != StateFailsTarget {
		t.Fatalf("business workload without requests must fail: %+v err=%v", output, err)
	}
	for _, evidence := range output.Assessment.Evidence {
		if evidence.Key == "requests" && evidence.Status == "fail" {
			return
		}
	}
	t.Fatal("missing zero-request failure evidence")
}
