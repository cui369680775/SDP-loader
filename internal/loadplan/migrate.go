package loadplan

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// MigrateLegacy converts persisted pre-unified profiles into ordinary fixed or
// staircase stages. It is intentionally a read-boundary helper; new callers
// should construct Plan directly.
func MigrateLegacy(raw map[string]any) (Plan, error) {
	if raw == nil {
		return Plan{}, fmt.Errorf("empty legacy load plan")
	}
	if model := strings.TrimSpace(stringValue(raw["model"])); model == string(ModelFixed) || model == string(ModelStaircase) {
		b, err := json.Marshal(raw)
		if err != nil {
			return Plan{}, err
		}
		var plan Plan
		if err := json.Unmarshal(b, &plan); err != nil {
			return Plan{}, err
		}
		return plan.Validated()
	}
	profile := strings.ToLower(strings.TrimSpace(stringValue(raw["loadProfile"])))
	if profile == "" {
		profile = strings.ToLower(strings.TrimSpace(stringValue(raw["profile"])))
	}
	switch profile {
	case "fixed", "":
		target := maxLegacyInt(raw["targetConcurrency"], raw["concurrency"], 1)
		hold := maxLegacyDuration(raw["holdSec"], raw["durationSec"], raw["steadySec"], 60)
		ramp := maxLegacyDuration(raw["rampUpSec"], 0)
		return Compile(FixedInput{TargetConcurrency: target, RampUp: ramp, Hold: hold})
	case "staged", "three_stage":
		if rawStages, ok := raw["stages"].([]any); ok && len(rawStages) > 0 {
			stages := make([]StageInput, 0, len(rawStages))
			for index, item := range rawStages {
				stage := mapValue(item)
				stages = append(stages, StageInput{
					ID: fmt.Sprintf("migrated-stage-%d", index+1), Name: firstLegacyString(stage["name"], fmt.Sprintf("阶段 %d", index+1)),
					TargetConcurrency: maxLegacyInt(stage["targetConcurrency"], stage["concurrency"], 1),
					Hold:              maxLegacyDuration(stage["holdSec"], stage["durationSec"], 60),
				})
			}
			return Compile(StaircaseInput{Stages: stages})
		}
		phases := []struct {
			name, key       string
			durationKeys    []any
			concurrencyKeys []any
		}{
			{name: "阶段 1", key: "warmup", durationKeys: []any{raw["warmupSec"]}, concurrencyKeys: []any{raw["warmupConcurrency"], raw["concurrency"]}},
			{name: "阶段 2", key: "steady", durationKeys: []any{raw["steadySec"], raw["durationSec"]}, concurrencyKeys: []any{raw["steadyConcurrency"], raw["concurrency"]}},
			{name: "阶段 3", key: "cooldown", durationKeys: []any{raw["cooldownSec"]}, concurrencyKeys: []any{raw["cooldownConcurrency"], raw["concurrency"]}},
		}
		stages := make([]StageInput, 0, len(phases))
		for index, phase := range phases {
			stages = append(stages, StageInput{ID: fmt.Sprintf("migrated-stage-%d", index+1), Name: phase.name, TargetConcurrency: maxLegacyInt(append(phase.concurrencyKeys, 1)...), Hold: maxLegacyDuration(append(phase.durationKeys, 60)...)})
		}
		return Compile(StaircaseInput{Stages: stages})
	case "step":
		start := maxLegacyInt(raw["stepStartConcurrency"], 1)
		max := maxLegacyInt(raw["stepMaxConcurrency"], raw["concurrency"], start)
		increment := maxLegacyInt(raw["stepSize"], 1)
		hold := maxLegacyDuration(raw["stepDurationSec"], raw["durationSec"], 60)
		stages := make([]StageInput, 0, (max-start)/increment+1)
		for target := start; target <= max; target += increment {
			stages = append(stages, StageInput{ID: fmt.Sprintf("migrated-stage-%d", len(stages)+1), Name: fmt.Sprintf("阶段 %d", len(stages)+1), TargetConcurrency: target, Hold: hold})
		}
		if stages[len(stages)-1].TargetConcurrency != max {
			stages = append(stages, StageInput{ID: fmt.Sprintf("migrated-stage-%d", len(stages)+1), Name: fmt.Sprintf("阶段 %d", len(stages)+1), TargetConcurrency: max, Hold: hold})
		}
		return Compile(StaircaseInput{Stages: stages})
	case "capacity_search", "spike", "soak", "mix", "weighted":
		return Plan{}, fmt.Errorf("legacy load model %q is no longer supported; choose fixed or staircase", profile)
	default:
		return Plan{}, fmt.Errorf("legacy load model %q is not supported", profile)
	}
}

func mapValue(value any) map[string]any {
	if result, ok := value.(map[string]any); ok {
		return result
	}
	return map[string]any{}
}

func stringValue(value any) string {
	if value == nil {
		return ""
	}
	return strings.TrimSpace(fmt.Sprint(value))
}

func firstLegacyString(value any, fallback string) string {
	if text := stringValue(value); text != "" && text != "<nil>" {
		return text
	}
	return fallback
}

func maxLegacyInt(values ...any) int {
	max := 0
	for _, value := range values {
		candidate := int(numberValue(value))
		if candidate > max {
			max = candidate
		}
	}
	return max
}

func maxLegacyDuration(values ...any) time.Duration {
	max := time.Duration(0)
	for _, value := range values {
		seconds := numberValue(value)
		if text := strings.TrimSpace(fmt.Sprint(value)); text != "" && text != "<nil>" {
			if parsed, err := time.ParseDuration(text); err == nil {
				seconds = parsed.Seconds()
			} else if parsed, err := strconv.ParseFloat(text, 64); err == nil {
				seconds = parsed
			}
		}
		if duration := time.Duration(seconds * float64(time.Second)); duration > max {
			max = duration
		}
	}
	return max
}

func numberValue(value any) float64 {
	switch number := value.(type) {
	case int:
		return float64(number)
	case int64:
		return float64(number)
	case float64:
		return number
	case float32:
		return float64(number)
	case json.Number:
		parsed, _ := number.Float64()
		return parsed
	default:
		parsed, _ := strconv.ParseFloat(strings.TrimSpace(fmt.Sprint(value)), 64)
		return parsed
	}
}
