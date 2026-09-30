package iperf3

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"quic-loader/internal/jobrunner"
	"strings"
)

func ReadIperf3Summary(outputDir string, req jobrunner.TunnelStartRequest) map[string]any {
	path := filepath.Join(outputDir, "iperf3.json")
	b, err := jobrunner.ReadTailFile(path, 4*1024*1024)
	if err != nil || len(bytes.TrimSpace(b)) == 0 {
		return nil
	}
	summary := ParseIperf3SummaryBytes(b, req)
	if summary == nil {
		return nil
	}
	summary["raw_json_path"] = path
	return summary
}

func ReadIperf3ClientLog(outputDir string, maxBytes int64) (string, string, bool) {
	path := filepath.Join(outputDir, "iperf3.json")
	f, err := os.Open(path)
	if err != nil {
		return "", path, false
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return "", path, false
	}
	if st.Size() <= maxBytes {
		b, err := io.ReadAll(f)
		if err != nil {
			return "", path, false
		}
		return string(b), path, false
	}
	start := st.Size() - maxBytes
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return "", path, true
	}
	b, err := io.ReadAll(f)
	if err != nil {
		return "", path, true
	}
	if idx := bytes.IndexByte(b, '\n'); idx >= 0 && idx+1 < len(b) {
		b = b[idx+1:]
	}
	return string(b), path, true
}

func ParseIperf3SummaryBytes(b []byte, req jobrunner.TunnelStartRequest) map[string]any {
	var raw map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(b), &raw); err == nil {
		return BuildIperf3Summary(raw, req)
	}
	return BuildIperf3StreamSummary(b, req)
}

func BuildIperf3StreamSummary(b []byte, req jobrunner.TunnelStartRequest) map[string]any {
	var latest map[string]any
	scanner := bufio.NewScanner(bytes.NewReader(b))
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var event map[string]any
		if err := json.Unmarshal(line, &event); err != nil {
			continue
		}
		name := strings.TrimSpace(fmt.Sprintf("%v", event["event"]))
		switch name {
		case "error":
			detail := strings.TrimSpace(fmt.Sprintf("%v", event["data"]))
			if detail != "" && detail != "<nil>" {
				out := BaseIperf3Summary(req)
				out["error"] = detail
				out["raw_error"] = detail
				return out
			}
		case "end":
			data := mapValue(event, "data")
			return BuildIperf3Summary(map[string]any{"end": data}, req)
		case "interval":
			data := mapValue(event, "data")
			latest = BuildIperf3IntervalSummary(data, req)
		}
	}
	return latest
}

func BuildIperf3IntervalSummary(data map[string]any, req jobrunner.TunnelStartRequest) map[string]any {
	out := BaseIperf3Summary(req)
	out["partial"] = true
	sum := mapValue(data, "sum")
	// 区间边界用于把服务端 console 的接收侧行按区间对上：压测过程中接收速率、
	// 丢包率与 Jitter 只有服务端逐秒行才有，客户端 interval 只有发送侧数据。
	if start, ok := optionalNumberValue(sum["start"]); ok {
		out["interval_start"] = start
	}
	if end, ok := optionalNumberValue(sum["end"]); ok {
		out["interval_end"] = end
	}
	// iperf3 客户端的 interval 只有本端发送侧的 sum，接收速率要等 end 块里服务端
	// 回报的 sum_received。把发送值复制成 received_mbps 会让界面得出
	// 「平均接收 == 平均发送」这种伪结论，所以未测得时不要上报该字段。
	out["sent_mbps"] = BpsToMbps(NumberValue(sum["bits_per_second"]))
	if received := mapValue(data, "sum_received"); len(received) > 0 {
		out["received_mbps"] = BpsToMbps(NumberValue(received["bits_per_second"]))
	}
	if strings.EqualFold(strings.TrimSpace(req.Protocol), "udp") {
		setOptionalNumber(out, "jitter_ms", sum["jitter_ms"])
		setOptionalNumber(out, "lost_packets", sum["lost_packets"])
		setOptionalNumber(out, "packets", sum["packets"])
		setOptionalNumber(out, "loss_percent", sum["lost_percent"])
	}
	return out
}

func BuildIperf3Summary(raw map[string]any, req jobrunner.TunnelStartRequest) map[string]any {
	out := BaseIperf3Summary(req)
	if rawErr := strings.TrimSpace(fmt.Sprintf("%v", raw["error"])); rawErr != "" && rawErr != "<nil>" {
		out["error"] = rawErr
		out["raw_error"] = rawErr
		return out
	}
	end := mapValue(raw, "end")
	if len(end) == 0 {
		return out
	}
	if strings.EqualFold(fmt.Sprintf("%v", out["protocol"]), "udp") {
		sum := mapValue(end, "sum")
		sumSent := mapValue(end, "sum_sent")
		sumReceived := mapValue(end, "sum_received")
		sent := sumSent
		if len(sent) == 0 {
			sent = sum
		}
		received := sumReceived
		if len(received) == 0 {
			received = sum
		}
		stats := UdpStatsMap(sumReceived, sum)
		out["sent_mbps"] = BpsToMbps(NumberValue(sent["bits_per_second"]))
		out["received_mbps"] = BpsToMbps(NumberValue(received["bits_per_second"]))
		setOptionalNumber(out, "jitter_ms", stats["jitter_ms"])
		setOptionalNumber(out, "lost_packets", stats["lost_packets"])
		setOptionalNumber(out, "packets", stats["packets"])
		setOptionalNumber(out, "loss_percent", stats["lost_percent"])
		return out
	}
	sumSent := mapValue(end, "sum_sent")
	sumReceived := mapValue(end, "sum_received")
	out["sent_mbps"] = BpsToMbps(NumberValue(sumSent["bits_per_second"]))
	out["received_mbps"] = BpsToMbps(NumberValue(sumReceived["bits_per_second"]))
	out["retransmits"] = NumberValue(sumSent["retransmits"])
	return out
}

func BaseIperf3Summary(req jobrunner.TunnelStartRequest) map[string]any {
	protocol := strings.ToLower(strings.TrimSpace(req.Protocol))
	if protocol != "udp" {
		protocol = "tcp"
	}
	return map[string]any{
		"kind":         "tunnel_iperf3",
		"protocol":     protocol,
		"server":       req.Server,
		"port":         req.Port,
		"duration_sec": req.DurationSec,
	}
}

func UdpStatsMap(candidates ...map[string]any) map[string]any {
	for _, candidate := range candidates {
		if len(candidate) == 0 {
			continue
		}
		if _, ok := optionalNumberValue(candidate["jitter_ms"]); ok {
			return candidate
		}
		if _, ok := optionalNumberValue(candidate["lost_packets"]); ok {
			return candidate
		}
		if _, ok := optionalNumberValue(candidate["lost_percent"]); ok {
			return candidate
		}
	}
	for _, candidate := range candidates {
		if len(candidate) > 0 {
			return candidate
		}
	}
	return map[string]any{}
}

func NumberValue(v any) float64 {
	n, ok := optionalNumberValue(v)
	if !ok {
		return 0
	}
	return n
}

func BpsToMbps(v float64) float64 {
	return v / 1000 / 1000
}
