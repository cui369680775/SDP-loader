package workload

import (
	"encoding/json"
	"fmt"
	"strings"
)

type MigrationResult struct {
	Plan     Plan     `json:"plan"`
	Warnings []string `json:"warnings"`
}

func MigrateLegacy(raw map[string]any) (MigrationResult, error) {
	if raw == nil {
		return MigrationResult{}, fmt.Errorf("empty legacy workload config")
	}
	realBusiness := legacyMap(raw["realBusiness"])
	mixed := legacyMap(raw["mixedScenario"])
	wireguard := legacyMap(raw["wireguardClientSim"])
	warnings := []string{}

	targetOnline := firstPositiveLegacyInt(wireguard["clientCount"], mixed["onlineUsers"], realBusiness["totalConcurrency"], 1)
	activeUsers := firstPositiveLegacyInt(wireguard["executionClientCount"], mixed["activeUsers"], realBusiness["totalConcurrency"])
	if activeUsers > targetOnline {
		warnings = append(warnings, fmt.Sprintf("旧配置活跃用户 %d 超过在线用户 %d，已收敛为在线用户总量", activeUsers, targetOnline))
		activeUsers = targetOnline
	}
	rampUp := firstNonNegativeLegacyInt(realBusiness["rampUpSec"], mixed["rampUpSec"])
	hold := firstPositiveLegacyInt(wireguard["businessDurationSec"], mixed["steadySec"], realBusiness["steadySec"], 300)

	plan := Plan{
		SchemaVersion: SchemaVersionV1,
		ID:            "migrated-legacy-workload",
		Name:          "迁移的旧版 SDP 场景",
		Kind:          KindOnline,
		Inputs:        Inputs{UserDataRef: "legacy://project-user-data"},
		Population:    PopulationPlan{TargetOnlineUsers: targetOnline, RampUpSec: rampUp, HoldSec: hold},
		AgentPolicy:   AgentPolicy{Allocation: AllocationAuto},
		Acceptance:    AcceptancePolicy{MinOnlineRatio: 0.95, MinStableSec: minLegacyInt(300, hold), MaxErrorRate: 0.01},
	}
	if activeUsers > 0 {
		plan.Kind = KindActive
		mode := BehaviorContinuous
		interval := 0
		if strings.EqualFold(legacyString(wireguard["businessExecutionMode"]), string(BehaviorInterval)) || firstPositiveLegacyInt(wireguard["businessIntervalSec"]) > 0 {
			mode = BehaviorInterval
			interval = firstPositiveLegacyInt(wireguard["businessIntervalSec"], 30)
		}
		plan.Behaviors = []BehaviorPlan{{
			ID: "migrated-active-users", Name: "旧版业务访问", ActiveUsers: &activeUsers,
			FlowRef: "legacy://real-business/default", Mode: mode, IntervalSec: interval,
		}}
	}
	warnings = append(warnings,
		"已将 realBusiness、mixedScenario 和 wireguardClientSim 合并为一个 WorkloadPlan",
		"旧配置仍保留用于兼容读取，新运行应只提交标准计划",
	)
	validated, err := plan.Validated()
	if err != nil {
		return MigrationResult{}, err
	}
	return MigrationResult{Plan: validated, Warnings: warnings}, nil
}

func legacyMap(value any) map[string]any {
	if result, ok := value.(map[string]any); ok {
		return result
	}
	return map[string]any{}
}

func firstPositiveLegacyInt(values ...any) int {
	for _, value := range values {
		if number := legacyInt(value); number > 0 {
			return number
		}
	}
	return 0
}

func firstNonNegativeLegacyInt(values ...any) int {
	for _, value := range values {
		if value == nil {
			continue
		}
		if number := legacyInt(value); number >= 0 {
			return number
		}
	}
	return 0
}

func legacyInt(value any) int {
	switch typed := value.(type) {
	case int:
		return typed
	case float64:
		return int(typed)
	case json.Number:
		n, _ := typed.Int64()
		return int(n)
	default:
		var n int
		_, _ = fmt.Sscan(strings.TrimSpace(fmt.Sprint(value)), &n)
		return n
	}
}

func legacyString(value any) string {
	if value == nil {
		return ""
	}
	return strings.TrimSpace(fmt.Sprint(value))
}

func minLegacyInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
