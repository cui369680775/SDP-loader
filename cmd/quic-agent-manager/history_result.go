package main

import (
	"encoding/csv"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"
)

// This file mirrors the history result derivation the GUI used to perform while
// polling a live run: merge job summaries, parse them into result rows, and fold
// each Agent's timeline.csv into a trend series. The Manager runs these on the
// server so a multi-day run keeps its report-ready result even when the browser
// is closed for the whole duration.

func historyNum(value any) float64 {
	switch typed := value.(type) {
	case float64:
		return typed
	case float32:
		return float64(typed)
	case int:
		return float64(typed)
	case int64:
		return float64(typed)
	case json.Number:
		parsed, _ := typed.Float64()
		return parsed
	case string:
		parsed, _ := strconv.ParseFloat(strings.TrimSpace(typed), 64)
		return parsed
	default:
		return 0
	}
}

func historyRound(value float64, digits int) float64 {
	scale := math.Pow10(digits)
	return math.Round(value*scale) / scale
}

func historyMap(value any) map[string]any {
	result, _ := value.(map[string]any)
	return result
}

func historySlice(value any) []any {
	result, _ := value.([]any)
	return result
}

type historyHistogram struct {
	buckets  []historyHistogramBucket
	overflow float64
}

type historyHistogramBucket struct {
	le    float64
	count float64
}

func historyReadHistogram(raw any) *historyHistogram {
	m := historyMap(raw)
	if m == nil {
		return nil
	}
	if unit := strings.TrimSpace(stringValue(m["unit"])); unit != "ms" {
		return nil
	}
	bucketItems, ok := m["buckets"].([]any)
	if !ok {
		return nil
	}
	histogram := &historyHistogram{}
	if value, exists := m["overflow_count"]; exists {
		histogram.overflow = historyNum(value)
	} else if value, exists := m["overflowCount"]; exists {
		histogram.overflow = historyNum(value)
	}
	for _, item := range bucketItems {
		bucket := historyMap(item)
		if bucket == nil {
			continue
		}
		histogram.buckets = append(histogram.buckets, historyHistogramBucket{
			le:    historyNum(bucket["le"]),
			count: historyNum(bucket["count"]),
		})
	}
	return histogram
}

func historyMergeHistograms(items []*historyHistogram) *historyHistogram {
	valid := make([]*historyHistogram, 0, len(items))
	for _, item := range items {
		if item != nil {
			valid = append(valid, item)
		}
	}
	if len(valid) == 0 {
		return nil
	}
	counts := map[float64]float64{}
	overflow := 0.0
	for _, histogram := range valid {
		overflow += histogram.overflow
		for _, bucket := range histogram.buckets {
			counts[bucket.le] += bucket.count
		}
	}
	keys := make([]float64, 0, len(counts))
	for le := range counts {
		keys = append(keys, le)
	}
	sort.Float64s(keys)
	merged := &historyHistogram{overflow: overflow}
	for _, le := range keys {
		merged.buckets = append(merged.buckets, historyHistogramBucket{le: le, count: counts[le]})
	}
	return merged
}

func historyHistogramMap(histogram *historyHistogram, overflowKey string) map[string]any {
	buckets := make([]any, 0, len(histogram.buckets))
	for _, bucket := range histogram.buckets {
		buckets = append(buckets, map[string]any{"le": bucket.le, "count": bucket.count})
	}
	return map[string]any{
		"unit":      "ms",
		"buckets":   buckets,
		overflowKey: histogram.overflow,
	}
}

func historyRowHistogramMap(histogram *historyHistogram) map[string]any {
	return historyHistogramMap(histogram, "overflowCount")
}

func historyLatencyStats(basis string, histogram *historyHistogram, avgMs float64) map[string]any {
	if histogram == nil {
		return map[string]any{
			"basis": basis, "samples": 0.0, "avg_ms": 0.0, "p50_ms": 0.0,
			"p90_ms": 0.0, "p95_ms": 0.0, "p99_ms": 0.0, "max_ms": 0.0,
		}
	}
	samples := histogram.overflow
	for _, bucket := range histogram.buckets {
		samples += bucket.count
	}
	if samples <= 0 {
		return map[string]any{
			"basis": basis, "samples": 0.0, "avg_ms": 0.0, "p50_ms": 0.0,
			"p90_ms": 0.0, "p95_ms": 0.0, "p99_ms": 0.0, "max_ms": 0.0,
		}
	}
	percentiles := []float64{0.5, 0.9, 0.95, 0.99}
	ranks := make([]float64, len(percentiles))
	for i, percentile := range percentiles {
		ranks[i] = math.Max(1, math.Ceil(samples*percentile))
	}
	values := make([]float64, len(ranks))
	resolved := make([]bool, len(ranks))
	prevLe := 0.0
	prevSeen := 0.0
	seen := 0.0
	for _, bucket := range histogram.buckets {
		seen += bucket.count
		for i, rank := range ranks {
			if resolved[i] || seen < rank {
				continue
			}
			if bucket.count <= 0 {
				values[i] = bucket.le
			} else {
				fraction := (rank - prevSeen) / bucket.count
				if fraction < 0 {
					fraction = 0
				}
				if fraction > 1 {
					fraction = 1
				}
				values[i] = historyRound(prevLe+(bucket.le-prevLe)*fraction, 2)
			}
			resolved[i] = true
		}
		prevLe = bucket.le
		prevSeen = seen
	}
	fallback := 0.0
	if len(histogram.buckets) > 0 {
		fallback = histogram.buckets[len(histogram.buckets)-1].le
	}
	for i := range values {
		if !resolved[i] {
			values[i] = fallback
		}
	}
	return map[string]any{
		"basis":   basis,
		"samples": samples,
		"avg_ms":  historyNum(avgMs),
		"p50_ms":  values[0],
		"p90_ms":  values[1],
		"p95_ms":  values[2],
		"p99_ms":  values[3],
		"max_ms":  fallback,
	}
}

func historyApplyMergedLatency(target map[string]any, successItems, allTimedItems []*historyHistogram, successAverage, allTimedAverage float64) {
	if successHistogram := historyMergeHistograms(successItems); successHistogram != nil {
		stats := historyLatencyStats("successful_samples", successHistogram, successAverage)
		target["latency_histogram_success"] = historyHistogramMap(successHistogram, "overflow_count")
		target["latency_success"] = stats
		target["p50_ms"] = stats["p50_ms"]
		target["p95_ms"] = stats["p95_ms"]
		target["p99_ms"] = stats["p99_ms"]
	}
	if allTimedHistogram := historyMergeHistograms(allTimedItems); allTimedHistogram != nil {
		stats := historyLatencyStats("all_timed_samples", allTimedHistogram, allTimedAverage)
		target["latency_histogram_all_timed"] = historyHistogramMap(allTimedHistogram, "overflow_count")
		target["latency_all_timed"] = stats
	}
}

func historyNormalizeRow(row map[string]any) map[string]any {
	samples := historyNum(row["samples"])
	success := historyNum(row["success"])
	fail := historyNum(row["fail"])
	hide := false
	if flag, ok := row["latencyPercentilesHidden"].(bool); ok && flag {
		hide = true
	}
	if success < 20 {
		hide = true
	}
	row["samples"] = samples
	row["success"] = success
	row["fail"] = fail
	row["avgMs"] = historyRound(historyNum(row["avgMs"]), 2)
	if samples > 0 {
		row["errorRate"] = historyRound(fail/samples*100, 2)
	} else {
		row["errorRate"] = 0.0
	}
	row["tps"] = historyRound(historyNum(row["tps"]), 2)
	if hide {
		row["p95"] = 0.0
		row["p99"] = 0.0
	} else {
		row["p95"] = historyRound(historyNum(row["p95"]), 2)
		row["p99"] = historyRound(historyNum(row["p99"]), 2)
	}
	row["latencyPercentilesHidden"] = hide
	return row
}

func historyAggregateRows(key, label string, rows []map[string]any) map[string]any {
	out := map[string]any{
		"key": key, "label": label, "samples": 0.0, "success": 0.0, "fail": 0.0,
		"avgMs": 0.0, "minMs": 0.0, "maxMs": 0.0, "stddev": 0.0,
		"errorRate": 0.0, "tps": 0.0, "p95": 0.0, "p99": 0.0,
	}
	avgWeightedSum := 0.0
	p95WeightedSum := 0.0
	p99WeightedSum := 0.0
	hidden := false
	histograms := make([]*historyHistogram, 0, len(rows))
	for _, row := range rows {
		samples := historyNum(row["samples"])
		out["samples"] = historyNum(out["samples"]) + samples
		out["success"] = historyNum(out["success"]) + historyNum(row["success"])
		out["fail"] = historyNum(out["fail"]) + historyNum(row["fail"])
		out["tps"] = historyNum(out["tps"]) + historyNum(row["tps"])
		avgWeightedSum += historyNum(row["avgMs"]) * samples
		p95WeightedSum += historyNum(row["p95"]) * samples
		p99WeightedSum += historyNum(row["p99"]) * samples
		if flag, ok := row["latencyPercentilesHidden"].(bool); ok && flag {
			hidden = true
		}
		if histogram := historyReadHistogram(row["histogramSuccess"]); histogram != nil {
			histograms = append(histograms, histogram)
		}
	}
	totalSamples := historyNum(out["samples"])
	if totalSamples > 0 {
		out["avgMs"] = avgWeightedSum / totalSamples
	} else {
		out["avgMs"] = 0.0
	}
	if merged := historyMergeHistograms(histograms); merged != nil {
		stats := historyLatencyStats("successful_samples", merged, historyNum(out["avgMs"]))
		out["p95"] = stats["p95_ms"]
		out["p99"] = stats["p99_ms"]
		out["histogramSuccess"] = historyRowHistogramMap(merged)
	} else if totalSamples > 0 {
		out["p95"] = p95WeightedSum / totalSamples
		out["p99"] = p99WeightedSum / totalSamples
	}
	out["latencyPercentilesHidden"] = hidden
	return historyNormalizeRow(out)
}

func historyNestedNumber(m map[string]any, key string) (float64, bool) {
	if m == nil {
		return 0, false
	}
	value, exists := m[key]
	if !exists || value == nil {
		return 0, false
	}
	return historyNum(value), true
}

func historyParseSummaryRows(summary map[string]any) []map[string]any {
	if summary == nil {
		return nil
	}
	steps := historyMap(summary["steps"])
	stepNames := make([]string, 0, len(steps))
	for name := range steps {
		stepNames = append(stepNames, name)
	}
	sort.Strings(stepNames)
	stepRows := make([]map[string]any, 0, len(stepNames))
	for _, name := range stepNames {
		value := historyMap(steps[name])
		if value == nil {
			continue
		}
		latencySuccess := historyMap(value["latency_success"])
		avgMs, ok := historyNestedNumber(latencySuccess, "avg_ms")
		if !ok {
			avgMs = historyNum(value["avg_ms"])
		}
		p95, ok := historyNestedNumber(latencySuccess, "p95_ms")
		if !ok {
			p95 = historyNum(value["p95_ms"])
		}
		p99, ok := historyNestedNumber(latencySuccess, "p99_ms")
		if !ok {
			p99 = historyNum(value["p99_ms"])
		}
		row := map[string]any{
			"key":                     name,
			"label":                   name,
			"samples":                 historyNum(value["count"]),
			"success":                 historyNum(value["success"]),
			"fail":                    historyNum(value["fail"]),
			"avgMs":                   avgMs,
			"minMs":                   0.0,
			"maxMs":                   0.0,
			"stddev":                  0.0,
			"errorRate":               0.0,
			"tps":                     historyNum(value["rps"]),
			"p95":                     p95,
			"p99":                     p99,
			"latencyPercentilesHidden": false,
		}
		if histogram := historyReadHistogram(value["latency_histogram_success"]); histogram != nil {
			row["histogramSuccess"] = historyRowHistogramMap(histogram)
		}
		stepRows = append(stepRows, historyNormalizeRow(row))
	}
	latencySuccess := historyMap(summary["latency_success"])
	overallAvg, ok := historyNestedNumber(latencySuccess, "avg_ms")
	if !ok {
		overallAvg = historyNum(summary["overall_avg_ms"])
	}
	overallP95, ok := historyNestedNumber(latencySuccess, "p95_ms")
	if !ok {
		overallP95 = historyNum(summary["overall_p95_ms"])
	}
	overallP99, ok := historyNestedNumber(latencySuccess, "p99_ms")
	if !ok {
		overallP99 = historyNum(summary["overall_p99_ms"])
	}
	overall := historyNormalizeRow(map[string]any{
		"key":                     "overall",
		"label":                   "overall",
		"samples":                 historyNum(summary["total_steps"]),
		"success":                 historyNum(summary["successful_steps"]),
		"fail":                    historyNum(summary["failed_steps"]),
		"avgMs":                   overallAvg,
		"minMs":                   0.0,
		"maxMs":                   0.0,
		"stddev":                  0.0,
		"errorRate":               0.0,
		"tps":                     historyNum(summary["overall_rps"]),
		"p95":                     overallP95,
		"p99":                     overallP99,
		"latencyPercentilesHidden": false,
	})
	if historyNum(overall["samples"]) <= 0 && len(stepRows) > 0 {
		overall = historyAggregateRows("overall", "overall", stepRows)
	}
	rows := make([]map[string]any, 0, len(stepRows)+1)
	rows = append(rows, overall)
	rows = append(rows, stepRows...)
	return rows
}

func historySummaryHasSteps(summary map[string]any) bool {
	if summary == nil || summary["truncated"] == true {
		return false
	}
	if len(historyMap(summary["steps"])) > 0 {
		return true
	}
	return historyNum(summary["total_steps"]) > 0
}

func historySummaryUsableForMerge(summary map[string]any) bool {
	if summary == nil || summary["truncated"] == true {
		return false
	}
	if len(historyMap(summary["steps"])) > 0 {
		return true
	}
	return historyNum(summary["total_steps"]) > 0
}

type historyStepAccumulator struct {
	count                   float64
	success                 float64
	fail                    float64
	rps                     float64
	avgWeightedSum          float64
	avgMs                   float64
	p95                     float64
	p99                     float64
	successAvgWeightedSum   float64
	allTimedAvgWeightedSum  float64
	successHistograms       []*historyHistogram
	allTimedHistograms      []*historyHistogram
}

func historyMergeSummaries(summaries []map[string]any) map[string]any {
	valid := make([]map[string]any, 0, len(summaries))
	for _, summary := range summaries {
		if summary != nil {
			valid = append(valid, summary)
		}
	}
	if len(valid) == 0 {
		return nil
	}
	merged := map[string]any{
		"total_steps":           0.0,
		"successful_steps":      0.0,
		"failed_steps":          0.0,
		"overall_rps":           0.0,
		"elapsed_sec":           0.0,
		"overall_p50_ms":        0.0,
		"overall_avg_ms":        0.0,
		"overall_p95_ms":        0.0,
		"overall_p99_ms":        0.0,
		"per_step_errors":       map[string]any{},
		"per_step_error_msgs":   map[string]any{},
		"error_type_counter":    map[string]any{},
		"error_msg_counter":     map[string]any{},
		"failure_samples":       []any{},
	}
	overallAvgWeighted := 0.0
	overallSuccessAvgWeighted := 0.0
	overallAllTimedAvgWeighted := 0.0
	overallSuccessHistograms := make([]*historyHistogram, 0, len(valid))
	overallAllTimedHistograms := make([]*historyHistogram, 0, len(valid))
	steps := map[string]*historyStepAccumulator{}
	stageOrder := make([]string, 0)
	stages := map[string]map[string]any{}
	failureSamples := make([]any, 0)

	addCounters := func(destination map[string]any, raw any) {
		for key, value := range historyMap(raw) {
			destination[key] = historyNum(destination[key]) + historyNum(value)
		}
	}

	for _, summary := range valid {
		summaryCount := historyNum(summary["total_steps"])
		overallAvgWeighted += historyNum(summary["overall_avg_ms"]) * summaryCount
		successStats := historyMap(summary["latency_success"])
		allTimedStats := historyMap(summary["latency_all_timed"])
		overallSuccessAvgWeighted += historyNum(successStats["avg_ms"]) * historyNum(successStats["samples"])
		overallAllTimedAvgWeighted += historyNum(allTimedStats["avg_ms"]) * historyNum(allTimedStats["samples"])
		if histogram := historyReadHistogram(summary["latency_histogram_success"]); histogram != nil {
			overallSuccessHistograms = append(overallSuccessHistograms, histogram)
		}
		if histogram := historyReadHistogram(summary["latency_histogram_all_timed"]); histogram != nil {
			overallAllTimedHistograms = append(overallAllTimedHistograms, histogram)
		}
		merged["total_steps"] = historyNum(merged["total_steps"]) + summaryCount
		merged["successful_steps"] = historyNum(merged["successful_steps"]) + historyNum(summary["successful_steps"])
		merged["failed_steps"] = historyNum(merged["failed_steps"]) + historyNum(summary["failed_steps"])
		merged["overall_rps"] = historyNum(merged["overall_rps"]) + historyNum(summary["overall_rps"])
		merged["elapsed_sec"] = math.Max(historyNum(merged["elapsed_sec"]), historyNum(summary["elapsed_sec"]))
		merged["overall_p95_ms"] = math.Max(historyNum(merged["overall_p95_ms"]), historyNum(summary["overall_p95_ms"]))
		merged["overall_p99_ms"] = math.Max(historyNum(merged["overall_p99_ms"]), historyNum(summary["overall_p99_ms"]))

		for name, raw := range historyMap(summary["steps"]) {
			value := historyMap(raw)
			if value == nil {
				continue
			}
			acc := steps[name]
			if acc == nil {
				acc = &historyStepAccumulator{}
				steps[name] = acc
			}
			count := historyNum(value["count"])
			acc.count += count
			acc.success += historyNum(value["success"])
			acc.fail += historyNum(value["fail"])
			acc.rps += historyNum(value["rps"])
			acc.avgWeightedSum += historyNum(value["avg_ms"]) * count
			if acc.count > 0 {
				acc.avgMs = historyRound(acc.avgWeightedSum/acc.count, 2)
			}
			acc.p95 = math.Max(acc.p95, historyNum(value["p95_ms"]))
			acc.p99 = math.Max(acc.p99, historyNum(value["p99_ms"]))
			stepSuccess := historyMap(value["latency_success"])
			stepAllTimed := historyMap(value["latency_all_timed"])
			acc.successAvgWeightedSum += historyNum(stepSuccess["avg_ms"]) * historyNum(stepSuccess["samples"])
			acc.allTimedAvgWeightedSum += historyNum(stepAllTimed["avg_ms"]) * historyNum(stepAllTimed["samples"])
			if histogram := historyReadHistogram(value["latency_histogram_success"]); histogram != nil {
				acc.successHistograms = append(acc.successHistograms, histogram)
			}
			if histogram := historyReadHistogram(value["latency_histogram_all_timed"]); histogram != nil {
				acc.allTimedHistograms = append(acc.allTimedHistograms, histogram)
			}
		}
		for step, raw := range historyMap(summary["per_step_errors"]) {
			target := historyMap(merged["per_step_errors"])
			entry, ok := target[step].(map[string]any)
			if !ok {
				entry = map[string]any{}
				target[step] = entry
			}
			addCounters(entry, raw)
		}
		for step, raw := range historyMap(summary["per_step_error_msgs"]) {
			target := historyMap(merged["per_step_error_msgs"])
			entry, ok := target[step].(map[string]any)
			if !ok {
				entry = map[string]any{}
				target[step] = entry
			}
			addCounters(entry, raw)
		}
		for _, rawStage := range historySlice(summary["load_stages"]) {
			stage := historyMap(rawStage)
			if stage == nil {
				continue
			}
			name := strings.TrimSpace(stringValue(stage["name"]))
			if name == "" {
				name = fmt.Sprintf("stage-%d", len(stageOrder)+1)
			}
			target := stages[name]
			if target == nil {
				target = map[string]any{
					"name": name, "scenario_ref": stage["scenario_ref"],
					"duration_sec": 0.0, "concurrency": 0.0, "total_steps": 0.0,
					"success": 0.0, "fail": 0.0, "success_rate": 0.0, "rps": 0.0,
					"avg_ms": 0.0, "p95_ms": 0.0, "p99_ms": 0.0,
				}
				stages[name] = target
				stageOrder = append(stageOrder, name)
			}
			count := historyNum(stage["total_steps"])
			target["duration_sec"] = math.Max(historyNum(target["duration_sec"]), historyNum(stage["duration_sec"]))
			target["concurrency"] = historyNum(target["concurrency"]) + historyNum(stage["concurrency"])
			target["total_steps"] = historyNum(target["total_steps"]) + count
			target["success"] = historyNum(target["success"]) + historyNum(stage["success"])
			target["fail"] = historyNum(target["fail"]) + historyNum(stage["fail"])
			target["rps"] = historyNum(target["rps"]) + historyNum(stage["rps"])
			// Re-derive the weighted average from the accumulated total unless the
			// previous value was itself weighted; TS keeps an explicit accumulator,
			// which we reproduce below with the running sums stored in private keys.
			if _, ok := target["_avg_weighted_sum"]; !ok {
				target["_avg_weighted_sum"] = historyNum(target["avg_ms"]) * (historyNum(target["total_steps"]) - count)
			}
			target["_avg_weighted_sum"] = historyNum(target["_avg_weighted_sum"]) + historyNum(stage["avg_ms"])*count
			total := historyNum(target["total_steps"])
			if total > 0 {
				target["avg_ms"] = historyRound(historyNum(target["_avg_weighted_sum"])/total, 2)
			}
			target["p95_ms"] = math.Max(historyNum(target["p95_ms"]), historyNum(stage["p95_ms"]))
			target["p99_ms"] = math.Max(historyNum(target["p99_ms"]), historyNum(stage["p99_ms"]))
			if historyNum(target["success"]) < 20 {
				target["p95_ms"] = 0.0
				target["p99_ms"] = 0.0
			}
			if total > 0 {
				target["success_rate"] = historyNum(target["success"]) / total
			}
		}
		for _, sample := range historySlice(summary["failure_samples"]) {
			if len(failureSamples) >= 50 {
				break
			}
			failureSamples = append(failureSamples, sample)
		}
	}
	merged["failure_samples"] = failureSamples
	if historyNum(merged["total_steps"]) > 0 {
		merged["overall_avg_ms"] = historyRound(overallAvgWeighted/historyNum(merged["total_steps"]), 2)
	} else {
		merged["overall_avg_ms"] = 0.0
	}
	successAverage := 0.0
	if historyNum(merged["successful_steps"]) > 0 {
		successAverage = overallSuccessAvgWeighted / historyNum(merged["successful_steps"])
	}
	allTimedAverage := 0.0
	if historyNum(merged["total_steps"]) > 0 {
		allTimedAverage = overallAllTimedAvgWeighted / historyNum(merged["total_steps"])
	}
	historyApplyMergedLatency(merged, overallSuccessHistograms, overallAllTimedHistograms, successAverage, allTimedAverage)

	mergedSteps := map[string]any{}
	for name, acc := range steps {
		step := map[string]any{
			"count": acc.count, "success": acc.success, "fail": acc.fail,
			"rps": acc.rps, "avg_ms": acc.avgMs, "p95_ms": acc.p95, "p99_ms": acc.p99,
		}
		stepSuccessAverage := 0.0
		if acc.success > 0 {
			stepSuccessAverage = acc.successAvgWeightedSum / acc.success
		}
		stepAllTimedAverage := 0.0
		if acc.count > 0 {
			stepAllTimedAverage = acc.allTimedAvgWeightedSum / acc.count
		}
		historyApplyMergedLatency(step, acc.successHistograms, acc.allTimedHistograms, stepSuccessAverage, stepAllTimedAverage)
		mergedSteps[name] = step
	}
	merged["steps"] = mergedSteps
	mergedStages := make([]any, 0, len(stageOrder))
	for _, name := range stageOrder {
		stage := stages[name]
		delete(stage, "_avg_weighted_sum")
		mergedStages = append(mergedStages, stage)
	}
	merged["load_stages"] = mergedStages

	// Match mergeSummaries' final step: rebuild totals from the merged step
	// rows so overall and per-step numbers come from the same aggregation.
	if len(mergedSteps) > 0 {
		rows := historyParseSummaryRows(map[string]any{"steps": mergedSteps})
		if len(rows) > 1 && historyNum(rows[0]["samples"]) > 0 {
			overall := rows[0]
			merged["total_steps"] = overall["samples"]
			merged["successful_steps"] = overall["success"]
			merged["failed_steps"] = overall["fail"]
			merged["overall_rps"] = overall["tps"]
			merged["overall_avg_ms"] = overall["avgMs"]
			merged["overall_p95_ms"] = overall["p95"]
			merged["overall_p99_ms"] = overall["p99"]
		}
	}
	return merged
}

func historyParseTimelineTime(raw string) (float64, bool) {
	text := strings.TrimSpace(raw)
	if text == "" {
		return 0, false
	}
	if parsed, err := time.Parse(time.RFC3339Nano, text); err == nil {
		return float64(parsed.UnixMilli()), true
	}
	return 0, false
}

func historyFormatMillis(ms float64) string {
	return time.UnixMilli(int64(ms)).UTC().Format("2006-01-02T15:04:05.000Z")
}

type historyTimelineStage struct {
	name        string
	durationSec float64
	concurrency float64
}

type historyTimelineRuntimePoint struct {
	at     float64
	target float64
	online float64
}

func historyTimelineContext(summary map[string]any) ([]historyTimelineStage, []historyTimelineRuntimePoint) {
	stages := make([]historyTimelineStage, 0)
	for _, raw := range historySlice(summary["load_stages"]) {
		stage := historyMap(raw)
		if stage == nil {
			continue
		}
		name := strings.TrimSpace(stringValue(stage["name"]))
		if name == "" {
			name = strings.TrimSpace(stringValue(stage["phase"]))
		}
		duration := historyNum(stage["duration_sec"])
		if _, exists := stage["duration_sec"]; !exists {
			duration = historyNum(stage["durationSec"])
		}
		concurrency := historyNum(stage["concurrency"])
		if concurrency > 0 {
			stages = append(stages, historyTimelineStage{name: name, durationSec: math.Max(0, duration), concurrency: concurrency})
		}
	}
	runtimePoints := make([]historyTimelineRuntimePoint, 0)
	for _, raw := range historySlice(summary["runtime_timeline"]) {
		item := historyMap(raw)
		if item == nil {
			continue
		}
		atText := stringValue(item["at"])
		if atText == "" {
			atText = stringValue(item["At"])
		}
		at, ok := historyParseTimelineTime(atText)
		if !ok {
			continue
		}
		target := historyNum(item["target"])
		if _, exists := item["target"]; !exists {
			target = historyNum(item["Target"])
		}
		online := historyNum(item["online"])
		if _, exists := item["online"]; !exists {
			online = historyNum(item["Online"])
		}
		runtimePoints = append(runtimePoints, historyTimelineRuntimePoint{at: at, target: target, online: online})
	}
	sort.Slice(runtimePoints, func(i, j int) bool { return runtimePoints[i].at < runtimePoints[j].at })
	return stages, runtimePoints
}

func historyTimelinePointMeta(ts float64, elapsedSec float64, bucketSec float64, stages []historyTimelineStage, runtimePoints []historyTimelineRuntimePoint) (string, any) {
	phase := ""
	cursor := 0.0
	for _, stage := range stages {
		duration := math.Max(0, stage.durationSec)
		if duration == 0 || elapsedSec < cursor+duration {
			phase = stage.name
			break
		}
		cursor += duration
	}
	if phase == "" && len(stages) > 0 {
		phase = stages[len(stages)-1].name
	}
	var concurrency any
	var runtimePoint *historyTimelineRuntimePoint
	for i := range runtimePoints {
		if runtimePoints[i].at <= ts {
			runtimePoint = &runtimePoints[i]
		}
	}
	if runtimePoint != nil {
		if runtimePoint.online > 0 {
			concurrency = runtimePoint.online
		} else {
			concurrency = runtimePoint.target
		}
	}
	if concurrency == nil {
		for _, stage := range stages {
			if stage.name == phase && stage.concurrency > 0 {
				concurrency = stage.concurrency
				break
			}
		}
	}
	_ = bucketSec
	return phase, concurrency
}

// historyParseControlTimelineCsv parses the aggregated control timeline format
// written by the unified scheduler (one row per bucket). Legacy per-request
// timelines return nil and the caller keeps the previously archived trend.
func historyParseControlTimelineCsv(content string, bucketSec int) []map[string]any {
	return historyParseControlTimelineCsvWithSummary(content, bucketSec, nil)
}

// historyParseControlTimelineCsvWithSummary mirrors the GUI timeline parser:
// 1s buckets from older loaders are re-bucketed to at least the requested
// display window (5s by default), missing windows are materialised as empty
// buckets so the chart gets a regular time axis, and concurrency comes from
// the runtime snapshots (or stage fallback) instead of whichever buckets
// happened to contain samples.
func historyParseControlTimelineCsvWithSummary(content string, bucketSec int, summary map[string]any) []map[string]any {
	text := strings.ReplaceAll(content, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	lines := make([]string, 0)
	for _, line := range strings.Split(text, "\n") {
		if strings.TrimSpace(line) != "" {
			lines = append(lines, line)
		}
	}
	if len(lines) < 2 {
		return nil
	}
	parseLine := func(line string) []string {
		reader := csv.NewReader(strings.NewReader(line))
		reader.FieldsPerRecord = -1
		record, err := reader.Read()
		if err != nil {
			return strings.Split(line, ",")
		}
		return record
	}
	headers := parseLine(lines[0])
	column := map[string]int{}
	for index, header := range headers {
		column[strings.ToLower(strings.TrimSpace(header))] = index
	}
	atIndex, hasAt := column["at"]
	_, hasSamples := column["samples"]
	_, hasP95 := column["p95_ms"]
	_, hasP99 := column["p99_ms"]
	if !hasAt || !hasSamples || !hasP95 || !hasP99 {
		return nil
	}
	requestedBucketSec := float64(bucketSec)
	if requestedBucketSec < 1 {
		requestedBucketSec = 5
	}
	valueAt := func(cols []string, name string) string {
		index, ok := column[name]
		if !ok || index < 0 || index >= len(cols) {
			return ""
		}
		return cols[index]
	}
	type timelineRow struct {
		ts        float64
		samples   float64
		success   float64
		fail      float64
		avg       float64
		p95       float64
		p99       float64
		bucketSec float64
	}
	rows := make([]timelineRow, 0, len(lines)-1)
	maxRowBucketSec := 1.0
	for _, line := range lines[1:] {
		cols := parseLine(line)
		if atIndex >= len(cols) {
			continue
		}
		// 新版 loader 在每个时间桶里除整体行（step 为空）外还会写按步骤拆分的行，
		// 供前端按接口下钻。总体趋势只消费整体行，否则同一批样本会被重复累加。
		if strings.TrimSpace(valueAt(cols, "step")) != "" {
			continue
		}
		tsFloat, ok := historyParseTimelineTime(cols[atIndex])
		if !ok {
			continue
		}
		samples := math.Max(0, historyNum(valueAt(cols, "samples")))
		if samples <= 0 {
			continue
		}
		success := math.Max(0, historyNum(valueAt(cols, "success")))
		if _, exists := column["success_count"]; exists {
			success = math.Max(0, historyNum(valueAt(cols, "success_count")))
		}
		fail := math.Max(0, samples-success)
		if _, exists := column["fail"]; exists {
			fail = math.Max(0, historyNum(valueAt(cols, "fail")))
		}
		rowBucketSec := requestedBucketSec
		if raw := valueAt(cols, "bucket_sec"); raw != "" {
			rowBucketSec = math.Max(1, historyNum(raw))
		}
		maxRowBucketSec = math.Max(maxRowBucketSec, rowBucketSec)
		avg := 0.0
		if raw := valueAt(cols, "avg_ms"); raw != "" {
			avg = math.Max(0, historyNum(raw))
		}
		rows = append(rows, timelineRow{
			ts:        tsFloat,
			samples:   samples,
			success:   success,
			fail:      fail,
			avg:       avg,
			p95:       math.Max(0, historyNum(valueAt(cols, "p95_ms"))),
			p99:       math.Max(0, historyNum(valueAt(cols, "p99_ms"))),
			bucketSec: rowBucketSec,
		})
	}
	if len(rows) == 0 {
		return nil
	}
	// A loader that already wrote 60s rows cannot be split into 5s points;
	// older loaders that wrote 1s rows are merged into the requested view.
	displayBucketSec := math.Max(requestedBucketSec, maxRowBucketSec)
	displayBucketMs := int64(math.Round(displayBucketSec * 1000))
	type aggregateBucket struct {
		samples   float64
		success   float64
		fail      float64
		avgWeight float64
		p95       float64
		p99       float64
	}
	buckets := map[int64]*aggregateBucket{}
	for _, row := range rows {
		bucket := int64(math.Floor(row.ts/float64(displayBucketMs))) * displayBucketMs
		item := buckets[bucket]
		if item == nil {
			item = &aggregateBucket{}
			buckets[bucket] = item
		}
		item.samples += row.samples
		item.success += row.success
		item.fail += row.fail
		item.avgWeight += row.avg * row.samples
		// Exact merged percentiles need the raw latencies; for coarse display
		// buckets keep the worst sub-bucket percentile as a conservative value.
		item.p95 = math.Max(item.p95, row.p95)
		item.p99 = math.Max(item.p99, row.p99)
	}
	if len(buckets) == 0 {
		return nil
	}
	keys := make([]int64, 0, len(buckets))
	for bucket := range buckets {
		keys = append(keys, bucket)
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i] < keys[j] })
	stages, runtimePoints := historyTimelineContext(summary)
	firstBucket := historyTimelineStartBucket(keys[0], runtimePoints, displayBucketMs)
	// Every Agent's trend must cover the same run window: extend to the last
	// runtime snapshot so an Agent whose tail windows had no samples still
	// contributes its measured concurrency there.
	lastBucket := historyTimelineEndBucket(keys[len(keys)-1], runtimePoints, displayBucketMs)
	points := make([]map[string]any, 0, int((lastBucket-firstBucket)/displayBucketMs)+1)
	for bucket := firstBucket; bucket <= lastBucket; bucket += displayBucketMs {
		item := buckets[bucket]
		samples, success, fail, avgWeight, p95, p99 := 0.0, 0.0, 0.0, 0.0, 0.0, 0.0
		if item != nil {
			samples, success, fail = item.samples, item.success, item.fail
			avgWeight, p95, p99 = item.avgWeight, item.p95, item.p99
		}
		elapsedSec := math.Max(0, float64(bucket-firstBucket)/1000)
		// Take the latest runtime snapshot inside the bucket so a window
		// without samples still reports how many VUs were online.
		phase, concurrency := historyTimelinePointMeta(float64(bucket+displayBucketMs-1), elapsedSec, displayBucketSec, stages, runtimePoints)
		point := map[string]any{
			"at":                       historyFormatMillis(float64(bucket)),
			"samples":                  samples,
			"success":                  success,
			"fail":                     fail,
			"tps":                      historyRound(samples/math.Max(0.1, displayBucketSec), 2),
			"avgMs":                    0.0,
			"p95":                      0.0,
			"p99":                      0.0,
			"latencyPercentilesHidden": samples <= 0 || success < 10,
		}
		if samples > 0 {
			point["avgMs"] = historyRound(avgWeight/samples, 2)
			point["p95"] = historyRound(p95, 2)
			point["p99"] = historyRound(p99, 2)
		}
		if phase != "" {
			point["phase"] = phase
		}
		if concurrency != nil {
			point["concurrency"] = concurrency
		}
		points = append(points, point)
	}
	return points
}

func historyTimelineStartBucket(firstDataBucket int64, runtimePoints []historyTimelineRuntimePoint, bucketMs int64) int64 {
	if len(runtimePoints) == 0 {
		return firstDataBucket
	}
	runtimeStart := int64(math.Floor(runtimePoints[0].at/float64(bucketMs))) * bucketMs
	if runtimeStart > firstDataBucket {
		return firstDataBucket
	}
	// Do not let a corrupt/stale summary expand the chart across an unbounded gap.
	if firstDataBucket-runtimeStart > bucketMs*2000 {
		return firstDataBucket
	}
	return runtimeStart
}

func historyTimelineEndBucket(lastSampleBucket int64, runtimePoints []historyTimelineRuntimePoint, bucketMs int64) int64 {
	if len(runtimePoints) == 0 {
		return lastSampleBucket
	}
	runtimeEnd := int64(math.Floor(runtimePoints[len(runtimePoints)-1].at/float64(bucketMs))) * bucketMs
	if runtimeEnd <= lastSampleBucket {
		return lastSampleBucket
	}
	// Do not let a corrupt/stale summary stretch the chart across an unbounded gap.
	if runtimeEnd-lastSampleBucket > bucketMs*2000 {
		return lastSampleBucket
	}
	return runtimeEnd
}

func historyMergeControlTrendSeries(series [][]map[string]any) []map[string]any {
	type parsedSeries struct {
		origin   float64
		step     float64
		byOffset map[int64]map[string]any
	}
	parsed := make([]parsedSeries, 0, len(series))
	for _, points := range series {
		sorted := make([]struct {
			ts    float64
			point map[string]any
		}, 0, len(points))
		for _, point := range points {
			ts, ok := historyParseTimelineTime(stringValue(point["at"]))
			if !ok {
				continue
			}
			sorted = append(sorted, struct {
				ts    float64
				point map[string]any
			}{ts: ts, point: point})
		}
		if len(sorted) == 0 {
			continue
		}
		sort.Slice(sorted, func(i, j int) bool { return sorted[i].ts < sorted[j].ts })
		step := 0.0
		for i := 1; i < len(sorted); i++ {
			diff := sorted[i].ts - sorted[i-1].ts
			if diff > 0 && (step == 0 || diff < step) {
				step = diff
			}
		}
		if step <= 0 {
			step = 1000
		}
		// Quantise to the series' own bucket step so sub-second start offsets
		// between Agents still land on the same elapsed bucket.
		byOffset := map[int64]map[string]any{}
		for _, entry := range sorted {
			offset := int64(math.Max(0, math.Round((entry.ts-sorted[0].ts)/step)*step))
			byOffset[offset] = entry.point
		}
		parsed = append(parsed, parsedSeries{origin: sorted[0].ts, step: step, byOffset: byOffset})
	}
	if len(parsed) == 0 {
		return nil
	}
	origins := make([]float64, 0, len(parsed))
	for _, item := range parsed {
		origins = append(origins, item.origin)
	}
	sort.Float64s(origins)
	base := origins[(len(origins)-1)/2]
	commonStep := parsed[0].step
	globalMaxOffset := int64(0)
	for _, item := range parsed {
		if item.step < commonStep {
			commonStep = item.step
		}
		for offset := range item.byOffset {
			if offset > globalMaxOffset {
				globalMaxOffset = offset
			}
		}
	}
	step := int64(commonStep)
	if step <= 0 {
		step = 1000
	}
	type bucket struct {
		samples     float64
		success     float64
		fail        float64
		tps         float64
		concurrency float64
		avgWeight   float64
		p95         float64
		p99         float64
	}
	buckets := map[int64]*bucket{}
	// Walk every series across the full merged window. A window where an Agent
	// has no point (sparse legacy input, or its timeline ended earlier) keeps
	// that Agent's last measured online count instead of dropping its
	// concurrency contribution to zero.
	for _, item := range parsed {
		lastConcurrency := 0.0
		for offset := int64(0); offset <= globalMaxOffset; offset += step {
			point := item.byOffset[offset]
			if point == nil {
				if lastConcurrency <= 0 {
					continue
				}
				target := buckets[offset]
				if target == nil {
					target = &bucket{}
					buckets[offset] = target
				}
				target.concurrency += lastConcurrency
				continue
			}
			concurrency := historyNum(point["concurrency"])
			if concurrency > 0 {
				lastConcurrency = concurrency
			} else {
				concurrency = lastConcurrency
			}
			target := buckets[offset]
			if target == nil {
				target = &bucket{}
				buckets[offset] = target
			}
			samples := historyNum(point["samples"])
			target.samples += samples
			target.success += historyNum(point["success"])
			target.fail += historyNum(point["fail"])
			target.tps += historyNum(point["tps"])
			target.concurrency += concurrency
			target.avgWeight += historyNum(point["avgMs"]) * samples
			target.p95 = math.Max(target.p95, historyNum(point["p95"]))
			target.p99 = math.Max(target.p99, historyNum(point["p99"]))
		}
	}
	keys := make([]int64, 0, len(buckets))
	for offset := range buckets {
		keys = append(keys, offset)
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i] < keys[j] })
	result := make([]map[string]any, 0, len(keys))
	for _, offset := range keys {
		item := buckets[offset]
		point := map[string]any{
			"at":      historyFormatMillis(base + float64(offset)),
			"samples": item.samples,
			"success": item.success,
			"fail":    item.fail,
			"tps":     historyRound(item.tps, 2),
			"avgMs":   0.0,
			"p95":     item.p95,
			"p99":     item.p99,
			// Hide only when the combined bucket is too small. One sparse Agent
			// must not hide a percentile another Agent measured with enough samples.
			"latencyPercentilesHidden": item.success < 10,
		}
		if item.samples > 0 {
			point["avgMs"] = historyRound(item.avgWeight/item.samples, 2)
		}
		if item.concurrency > 0 {
			point["concurrency"] = item.concurrency
		}
		result = append(result, point)
	}
	return result
}

// historyStripFailureSamplePayloads bounds a job/merged summary before it is
// persisted, mirroring the GUI's compactSummaryForManager. Large request and
// response blobs are replaced with their byte lengths.
func historyStripFailureSamplePayloads(summary map[string]any) {
	if summary == nil {
		return
	}
	strip := func(value any) {
		items, ok := value.([]any)
		if !ok {
			return
		}
		for index, raw := range items {
			sample := historyMap(raw)
			if sample == nil {
				continue
			}
			if request, exists := sample["request"]; exists {
				delete(sample, "request")
				sample["request_bytes"] = float64(len(fmt.Sprint(request)))
			}
			if response, exists := sample["response"]; exists {
				delete(sample, "response")
				sample["response_bytes"] = float64(len(fmt.Sprint(response)))
			}
			items[index] = sample
		}
	}
	if samples, exists := summary["failure_samples"]; exists {
		strip(samples)
	}
	if business := historyMap(summary["business"]); business != nil {
		if samples, exists := business["failure_samples"]; exists {
			strip(samples)
		}
	}
}

// historyRebuildControlResult fills summary, rows and trend from final job
// summaries and timeline files. It is a no-op when any job summary is missing,
// so a partially archived run never overwrites a previously complete result.
func (s *Server) historyRebuildControlResult(record map[string]any, jobs []map[string]any) bool {
	if len(jobs) == 0 {
		return false
	}
	summaries := make([]map[string]any, 0, len(jobs))
	for _, job := range jobs {
		summary := historyMap(job["summary"])
		if !historySummaryUsableForMerge(summary) {
			return false
		}
		summaries = append(summaries, summary)
	}
	merged := historyMergeSummaries(summaries)
	if merged == nil {
		return false
	}
	rows := historyParseSummaryRows(merged)
	record["summary"] = merged
	record["rows"] = rows

	bucketSec := 5
	if run := historyMap(record["run"]); run != nil {
		if value := int(historyNum(run["remotePullSec"])); value > 0 {
			bucketSec = value
		}
	}
	series := make([][]map[string]any, 0, len(jobs))
	for _, job := range jobs {
		agent, ok := s.resolveHistoryAgent(job)
		if !ok {
			continue
		}
		jobID := strings.TrimSpace(stringValue(job["jobId"]))
		if jobID == "" {
			continue
		}
		response, err := s.dispatchAgentRequest(agent, "GET", "/api/run/"+jobID+"/file?name=timeline.csv", nil, nil, 20*time.Second)
		if err != nil || response.StatusCode < 200 || response.StatusCode >= 300 {
			continue
		}
		var payload map[string]any
		if err := json.Unmarshal(response.Body, &payload); err != nil {
			continue
		}
		content := stringValue(payload["content"])
		if strings.TrimSpace(content) == "" {
			continue
		}
		points := historyParseControlTimelineCsvWithSummary(content, bucketSec, historyMap(job["summary"]))
		if len(points) > 0 {
			series = append(series, points)
		}
	}
	if trend := historyMergeControlTrendSeries(series); len(trend) > 0 {
		record["trend"] = trend
	}
	delete(record, "resultStale")
	return true
}
