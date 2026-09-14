package assessment

import (
	"fmt"
	"time"

	"quic-loader/internal/agentcapacity"
	"quic-loader/internal/workload"
)

const (
	ResultSchemaVersionV1 = "sdp-result/v1"
	RuleVersionV1         = "sdp-assessment/1"
)

type State string

const (
	StateMeetsTarget  State = "meets_target"
	StateFailsTarget  State = "fails_target"
	StateInconclusive State = "inconclusive"
)

type Input struct {
	RunID               string                     `json:"run_id"`
	ExecutionStatus     string                     `json:"execution_status"`
	Workload            workload.Plan              `json:"workload"`
	AgentValidities     []agentcapacity.Assessment `json:"agent_validities"`
	PeakOnlineUsers     int                        `json:"peak_online_users"`
	StableDurationSec   int                        `json:"stable_duration_sec"`
	TotalRequests       int64                      `json:"total_requests"`
	FailedRequests      int64                      `json:"failed_requests"`
	MonitoringRequired  bool                       `json:"monitoring_required"`
	MonitoringExpected  int                        `json:"monitoring_expected"`
	MonitoringReporting int                        `json:"monitoring_reporting"`
	ExpectedRequests    bool                       `json:"expected_requests"`
	DataComplete        bool                       `json:"data_complete"`
}

type ResultSummary struct {
	SchemaVersion       string                     `json:"schema_version"`
	RunID               string                     `json:"run_id"`
	ExecutionStatus     string                     `json:"execution_status"`
	Workload            workload.Plan              `json:"workload"`
	AgentValidities     []agentcapacity.Assessment `json:"agent_validities"`
	PeakOnlineUsers     int                        `json:"peak_online_users"`
	StableDurationSec   int                        `json:"stable_duration_sec"`
	TotalRequests       int64                      `json:"total_requests"`
	FailedRequests      int64                      `json:"failed_requests"`
	ErrorRate           float64                    `json:"error_rate"`
	MonitoringExpected  int                        `json:"monitoring_expected"`
	MonitoringReporting int                        `json:"monitoring_reporting"`
	ExpectedRequests    bool                       `json:"expected_requests"`
	DataComplete        bool                       `json:"data_complete"`
	GeneratedAt         time.Time                  `json:"generated_at"`
}

type Evidence struct {
	Key    string `json:"key"`
	Status string `json:"status"`
	Value  string `json:"value"`
	Detail string `json:"detail"`
}

type Assessment struct {
	SchemaVersion   string     `json:"schema_version"`
	RuleVersion     string     `json:"rule_version"`
	State           State      `json:"state"`
	Confidence      string     `json:"confidence"`
	Title           string     `json:"title"`
	Evidence        []Evidence `json:"evidence"`
	Limitations     []string   `json:"limitations,omitempty"`
	Recommendations []string   `json:"recommendations,omitempty"`
}

type Output struct {
	ResultSummary ResultSummary `json:"result_summary"`
	Assessment    Assessment    `json:"assessment"`
}

func Evaluate(input Input) (Output, error) {
	plan, err := input.Workload.Validated()
	if err != nil {
		return Output{}, fmt.Errorf("invalid workload for assessment: %w", err)
	}
	errorRate := float64(0)
	if input.TotalRequests > 0 {
		errorRate = float64(input.FailedRequests) / float64(input.TotalRequests)
	}
	summary := ResultSummary{
		SchemaVersion: ResultSchemaVersionV1, RunID: input.RunID, ExecutionStatus: input.ExecutionStatus,
		Workload: plan, AgentValidities: input.AgentValidities, PeakOnlineUsers: input.PeakOnlineUsers,
		StableDurationSec: input.StableDurationSec, TotalRequests: input.TotalRequests, FailedRequests: input.FailedRequests,
		ErrorRate: errorRate, MonitoringExpected: input.MonitoringExpected, MonitoringReporting: input.MonitoringReporting,
		ExpectedRequests: input.ExpectedRequests,
		DataComplete:     input.DataComplete, GeneratedAt: time.Now(),
	}
	assessment := Assessment{SchemaVersion: "sdp-assessment/v1", RuleVersion: RuleVersionV1, State: StateMeetsTarget, Confidence: "high", Title: "满足目标"}

	inconclusive := func(key, value, detail string) {
		assessment.State = StateInconclusive
		assessment.Confidence = "low"
		assessment.Title = "无法判断"
		assessment.Evidence = append(assessment.Evidence, Evidence{Key: key, Status: "inconclusive", Value: value, Detail: detail})
		assessment.Limitations = append(assessment.Limitations, detail)
	}
	fail := func(key, value, detail string) {
		if assessment.State != StateInconclusive {
			assessment.State = StateFailsTarget
			if assessment.Confidence != "medium" {
				assessment.Confidence = "high"
			}
			assessment.Title = "不满足目标"
		}
		assessment.Evidence = append(assessment.Evidence, Evidence{Key: key, Status: "fail", Value: value, Detail: detail})
	}
	pass := func(key, value, detail string) {
		assessment.Evidence = append(assessment.Evidence, Evidence{Key: key, Status: "pass", Value: value, Detail: detail})
	}

	if input.ExecutionStatus != "completed" {
		inconclusive("execution", input.ExecutionStatus, "执行未完整结束，不能形成容量结论")
	} else {
		pass("execution", input.ExecutionStatus, "执行流程完整结束")
	}
	if len(input.AgentValidities) == 0 {
		inconclusive("agent_validity", "missing", "缺少 Agent 有效性证据")
	} else {
		for _, validity := range input.AgentValidities {
			switch validity.Status {
			case agentcapacity.StatusInvalid:
				inconclusive("agent_validity", string(validity.Status), "至少一个 Agent 无效，无法归因被测节点")
			case agentcapacity.StatusDegraded:
				if assessment.Confidence == "high" {
					assessment.Confidence = "medium"
				}
				assessment.Evidence = append(assessment.Evidence, Evidence{Key: "agent_validity", Status: "warning", Value: string(validity.Status), Detail: "Agent 存在资源压力，结论可信度降低"})
			default:
				pass("agent_validity", string(validity.Status), "Agent 发压能力有效")
			}
		}
	}
	if !input.DataComplete {
		inconclusive("data_quality", "incomplete", "结果数据不完整")
	} else {
		pass("data_quality", "complete", "关键结果数据完整")
	}
	if input.MonitoringRequired && (input.MonitoringExpected <= 0 || input.MonitoringReporting < input.MonitoringExpected) {
		inconclusive("monitoring", fmt.Sprintf("%d/%d", input.MonitoringReporting, input.MonitoringExpected), "被测节点资源监控覆盖不足")
	} else if input.MonitoringExpected > 0 {
		pass("monitoring", fmt.Sprintf("%d/%d", input.MonitoringReporting, input.MonitoringExpected), "被测节点监控覆盖完整")
	}

	target := plan.Population.TargetOnlineUsers
	ratio := float64(0)
	if target > 0 {
		ratio = float64(input.PeakOnlineUsers) / float64(target)
	}
	if ratio < plan.Acceptance.MinOnlineRatio {
		fail("online_users", fmt.Sprintf("%d/%d", input.PeakOnlineUsers, target), fmt.Sprintf("在线率 %.2f%% 低于目标 %.2f%%", ratio*100, plan.Acceptance.MinOnlineRatio*100))
	} else {
		pass("online_users", fmt.Sprintf("%d/%d", input.PeakOnlineUsers, target), "达到目标在线用户规模")
	}
	if input.StableDurationSec < plan.Acceptance.MinStableSec {
		fail("stable_duration", fmt.Sprintf("%ds", input.StableDurationSec), fmt.Sprintf("稳定时长低于 %d 秒", plan.Acceptance.MinStableSec))
	} else {
		pass("stable_duration", fmt.Sprintf("%ds", input.StableDurationSec), "稳定运行时间达到要求")
	}
	if errorRate > plan.Acceptance.MaxErrorRate {
		fail("error_rate", fmt.Sprintf("%.2f%%", errorRate*100), fmt.Sprintf("错误率超过 %.2f%%", plan.Acceptance.MaxErrorRate*100))
	} else {
		pass("error_rate", fmt.Sprintf("%.2f%%", errorRate*100), "错误率在目标范围内")
	}
	if input.ExpectedRequests && input.TotalRequests == 0 {
		fail("requests", "0", "压测配置包含业务请求，但整个运行期间没有产生任何业务请求")
	} else if input.ExpectedRequests {
		pass("requests", fmt.Sprintf("%d", input.TotalRequests), "已产生业务请求，可继续结合成功率和延迟判断业务链路")
	}

	switch assessment.State {
	case StateMeetsTarget:
		assessment.Recommendations = []string{"保留本轮计划、Agent 有效性和监控证据作为容量基线"}
	case StateFailsTarget:
		assessment.Recommendations = []string{"根据失败证据定位容量不足或业务错误后重新测试"}
	case StateInconclusive:
		assessment.Recommendations = []string{"补齐 Agent、监控或结果证据后重新执行，当前结果不得作为容量结论"}
	}
	assessment.Limitations = unique(assessment.Limitations)
	return Output{ResultSummary: summary, Assessment: assessment}, nil
}

func unique(values []string) []string {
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
