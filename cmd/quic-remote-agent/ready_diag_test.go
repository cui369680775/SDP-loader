package main

import "testing"

func TestReadyDiagnosticsBoundsSamplesByReason(t *testing.T) {
	d := newReadyDiagnostics("formal", 2)
	d.RecordFailure(ReadyStageAgent, ReadyReasonNamespaceCreateFailed, ReadyFailureSample{User: "u1"})
	d.RecordFailure(ReadyStageAgent, ReadyReasonNamespaceCreateFailed, ReadyFailureSample{User: "u2"})
	d.RecordFailure(ReadyStageAgent, ReadyReasonNamespaceCreateFailed, ReadyFailureSample{User: "u3"})

	out := d.Summary()
	if out.TotalFail != 3 {
		t.Fatalf("TotalFail = %d, want 3", out.TotalFail)
	}
	if len(out.Samples) != 2 {
		t.Fatalf("sample count = %d, want bounded 2", len(out.Samples))
	}
	if out.ReasonTop[0].Reason != string(ReadyReasonNamespaceCreateFailed) || out.ReasonTop[0].Count != 3 {
		t.Fatalf("unexpected top reason: %+v", out.ReasonTop)
	}
}

func TestReadyCredibilityMarksAgentFailuresUntrustworthy(t *testing.T) {
	d := newReadyDiagnostics("formal", 5)
	for i := 0; i < 7; i++ {
		d.RecordFailure(ReadyStageAgent, ReadyReasonNamespaceCreateFailed, ReadyFailureSample{Agent: "201"})
	}
	for i := 0; i < 3; i++ {
		d.RecordSuccess(ReadyStageHandshake, 1200)
	}

	c := d.Credibility()
	if c.Level != ReadyCredibilityUntrusted {
		t.Fatalf("credibility = %+v, want untrusted", c)
	}
	if c.PrimaryDomain != "agent" {
		t.Fatalf("primary domain = %q, want agent", c.PrimaryDomain)
	}
}

func TestFormalModeDoesNotKeepUnboundedSamples(t *testing.T) {
	d := newReadyDiagnostics("formal", 20)
	for i := 0; i < 1000; i++ {
		d.RecordFailure(ReadyStageHandshake, ReadyReasonHandshakeTimeout, ReadyFailureSample{User: "u"})
	}
	if got := len(d.Summary().Samples); got != 20 {
		t.Fatalf("formal sample count = %d, want 20", got)
	}
}
