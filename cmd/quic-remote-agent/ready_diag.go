package main

import (
	"sort"
	"strings"
)

type ReadyStage string

const (
	ReadyStageContext   ReadyStage = "context"
	ReadyStageAgent     ReadyStage = "agent"
	ReadyStageLocal     ReadyStage = "local_client"
	ReadyStageServer    ReadyStage = "server_peer"
	ReadyStageHandshake ReadyStage = "handshake"
	ReadyStageRoute     ReadyStage = "route_probe"
)

type ReadyReason string

const (
	ReadyReasonContextMissingToken      ReadyReason = "control_context_missing_token"
	ReadyReasonContextMissingVIP4       ReadyReason = "control_context_missing_vip4"
	ReadyReasonContextMissingAllowedIPs ReadyReason = "control_context_missing_allowed_ips"
	ReadyReasonIPCommandMissing         ReadyReason = "agent_ip_command_missing"
	ReadyReasonWGCommandMissing         ReadyReason = "agent_wg_command_missing"
	ReadyReasonNamespaceCreateFailed    ReadyReason = "namespace_create_failed"
	ReadyReasonWGInterfaceCreateFailed  ReadyReason = "wg_interface_create_failed"
	ReadyReasonRouteConfigFailed        ReadyReason = "route_config_failed"
	ReadyReasonEndpointUnreachable      ReadyReason = "endpoint_unreachable"
	ReadyReasonServerPeerNotFound       ReadyReason = "server_peer_not_found"
	ReadyReasonHandshakeTimeout         ReadyReason = "handshake_timeout"
	ReadyReasonTransferZero             ReadyReason = "wg_transfer_zero"
	ReadyReasonBusinessProbeFailed      ReadyReason = "business_route_probe_failed"
	ReadyReasonUnknown                  ReadyReason = "unknown"
)

const (
	ReadyCredibilityTrusted   = "trusted"
	ReadyCredibilityReview    = "review"
	ReadyCredibilityUntrusted = "untrusted"
)

type ReadyFailureSample struct {
	Agent      string `json:"agent,omitempty"`
	User       string `json:"user,omitempty"`
	Namespace  string `json:"namespace,omitempty"`
	VIP4       string `json:"vip4,omitempty"`
	AllowedIPs string `json:"allowed_ips,omitempty"`
	Endpoint   string `json:"endpoint,omitempty"`
	Error      string `json:"error,omitempty"`
}

type ReadyReasonCount struct {
	Stage  string `json:"stage"`
	Reason string `json:"reason"`
	Count  int    `json:"count"`
}

type ReadyCredibilitySummary struct {
	Level         string   `json:"level"`
	PrimaryDomain string   `json:"primary_domain"`
	Reasons       []string `json:"reasons"`
}

type ReadyDiagnosticsSummary struct {
	Mode        string                  `json:"mode"`
	TotalOK     int                     `json:"total_ok"`
	TotalFail   int                     `json:"total_fail"`
	ReasonTop   []ReadyReasonCount      `json:"reason_top"`
	Samples     []ReadyFailureSample    `json:"samples,omitempty"`
	Credibility ReadyCredibilitySummary `json:"credibility"`
}

type readyDiagnostics struct {
	mode        string
	sampleLimit int
	ok          int
	fail        int
	reasons     map[ReadyStage]map[ReadyReason]int
	samples     []ReadyFailureSample
}

func newReadyDiagnostics(mode string, sampleLimit int) *readyDiagnostics {
	mode = strings.TrimSpace(strings.ToLower(mode))
	if mode == "" {
		mode = "formal"
	}
	if sampleLimit <= 0 {
		sampleLimit = 20
	}
	return &readyDiagnostics{
		mode:        mode,
		sampleLimit: sampleLimit,
		reasons:     map[ReadyStage]map[ReadyReason]int{},
	}
}

func (d *readyDiagnostics) RecordSuccess(_ ReadyStage, _ int64) {
	if d == nil {
		return
	}
	d.ok++
}

func (d *readyDiagnostics) RecordFailure(stage ReadyStage, reason ReadyReason, sample ReadyFailureSample) {
	if d == nil {
		return
	}
	d.fail++
	if reason == "" {
		reason = ReadyReasonUnknown
	}
	if stage == "" {
		stage = ReadyStageHandshake
	}
	if d.reasons[stage] == nil {
		d.reasons[stage] = map[ReadyReason]int{}
	}
	d.reasons[stage][reason]++
	if len(d.samples) < d.sampleLimit {
		d.samples = append(d.samples, sample)
	}
}

func (d *readyDiagnostics) Summary() ReadyDiagnosticsSummary {
	if d == nil {
		return ReadyDiagnosticsSummary{Mode: "formal", Credibility: ReadyCredibilitySummary{Level: ReadyCredibilityTrusted, PrimaryDomain: "none"}}
	}
	out := ReadyDiagnosticsSummary{
		Mode:        d.mode,
		TotalOK:     d.ok,
		TotalFail:   d.fail,
		Samples:     append([]ReadyFailureSample(nil), d.samples...),
		Credibility: d.Credibility(),
	}
	for stage, reasons := range d.reasons {
		for reason, count := range reasons {
			out.ReasonTop = append(out.ReasonTop, ReadyReasonCount{Stage: string(stage), Reason: string(reason), Count: count})
		}
	}
	sort.Slice(out.ReasonTop, func(i, j int) bool {
		if out.ReasonTop[i].Count == out.ReasonTop[j].Count {
			if out.ReasonTop[i].Stage == out.ReasonTop[j].Stage {
				return out.ReasonTop[i].Reason < out.ReasonTop[j].Reason
			}
			return out.ReasonTop[i].Stage < out.ReasonTop[j].Stage
		}
		return out.ReasonTop[i].Count > out.ReasonTop[j].Count
	})
	if len(out.ReasonTop) > 10 {
		out.ReasonTop = out.ReasonTop[:10]
	}
	return out
}

func (d *readyDiagnostics) Credibility() ReadyCredibilitySummary {
	if d == nil || d.fail == 0 {
		return ReadyCredibilitySummary{Level: ReadyCredibilityTrusted, PrimaryDomain: "none", Reasons: []string{"Ready 阶段无失败"}}
	}
	agentFails := d.stageFailureCount(ReadyStageAgent) + d.stageFailureCount(ReadyStageLocal)
	contextFails := d.stageFailureCount(ReadyStageContext)
	if contextFails > 0 {
		return ReadyCredibilitySummary{Level: ReadyCredibilityUntrusted, PrimaryDomain: "control_context", Reasons: []string{"控制层上下文缺失会污染后续隧道判断"}}
	}
	if agentFails*100/maxInt(1, d.fail) >= 50 {
		return ReadyCredibilitySummary{Level: ReadyCredibilityUntrusted, PrimaryDomain: "agent", Reasons: []string{"Agent 本地创建失败占比过高"}}
	}
	if agentFails > 0 {
		return ReadyCredibilitySummary{Level: ReadyCredibilityReview, PrimaryDomain: "mixed", Reasons: []string{"存在 Agent 本地创建失败，需要复核后再解释产品容量"}}
	}
	return ReadyCredibilitySummary{Level: ReadyCredibilityTrusted, PrimaryDomain: "product_or_network", Reasons: []string{"Ready 失败主要集中在握手、peer、路由或业务探测阶段，可作为产品/环境瓶颈参考"}}
}

func (d *readyDiagnostics) stageFailureCount(stage ReadyStage) int {
	if d == nil {
		return 0
	}
	total := 0
	for _, count := range d.reasons[stage] {
		total += count
	}
	return total
}
