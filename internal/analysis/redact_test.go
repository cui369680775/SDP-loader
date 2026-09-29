package analysis

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestRedactTextMasksCredentialsAndIdentities(t *testing.T) {
	cases := []struct {
		name    string
		in      string
		leak    string
		missing string
	}{
		{"authorization header", `headers:map[Authorization:TgJb1K2Mdaua4G27FCt75Pzf7OfLC4FN Sdp-Agent:mac]`, "TgJb1K2Mdaua4G27FCt75Pzf7OfLC4FN", "[REDACTED]"},
		{"bearer", `GET /api Authorization: Bearer abcdef1234567890`, "abcdef1234567890", "[REDACTED]"},
		{"json token field", `{"token":"super-secret-value","ok":true}`, "super-secret-value", `"[REDACTED]"`},
		{"password assign", `password=Trusfort@20151010&user=root`, "Trusfort@20151010", "[REDACTED]"},
		{"jwt", `payload eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl value`, "eyJhbGciOiJIUzI1NiJ9", "[REDACTED-JWT]"},
		{"api key", `use sk-abcdefghijklmnop for the gateway`, "sk-abcdefghijklmnop", "[REDACTED-KEY]"},
		{"devFp", `{"devFp":"ftqUf3R846r9793833D5Hmu9Zf652689_45733"}`, "ftqUf3R846r9793833D5Hmu9Zf652689", "[REDACTED-ID]"},
		{"devFp escaped json", `{\"devFp\":\"ftqUf3R846r9793833D5Hmu9Zf652689_45733\"}`, "ftqUf3R846r9793833D5Hmu9Zf652689", "[REDACTED-ID]"},
		{"sdp device", `Sdp-Device:q3603Le0Lx5WO38L8o1C6A1835Yw8418`, "q3603Le0Lx5WO38L8o1C6A1835Yw8418", "[REDACTED-ID]"},
		{"wireguard key", `privateKey 4WS0nBKgaVhXraEXPTb1TqIbI/fZvLeS4TuQyMcENVM= keep`, "4WS0nBKgaVhXraEXPTb1TqIbI/fZvLeS4TuQyMcENVM", "[REDACTED-B64]"},
		{"email", `contact zhangsan@example.com now`, "zhangsan@example.com", "[REDACTED-EMAIL]"},
		{"phone", `call 13812345678 today`, "13812345678", "[REDACTED-PHONE]"},
		{"idcard", `id 110101199001011234 end`, "110101199001011234", "[REDACTED-IDCARD]"},
		{"hash", `sig=0123456789abcdef0123456789abcdef01234567`, "0123456789abcdef0123456789abcdef01234567", "[REDACTED-HEX]"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			out := RedactText(tc.in)
			if strings.Contains(out, tc.leak) {
				t.Errorf("leaked %q: %s", tc.leak, out)
			}
			if !strings.Contains(out, tc.missing) {
				t.Errorf("expected %q in: %s", tc.missing, out)
			}
		})
	}
}

func TestRedactTextKeepsJSONValid(t *testing.T) {
	payload := `{"logs":{"execLog":["line Authorization: abc123def456","{\"token\":\"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln\"}"]},"count":3}`
	redacted := RedactText(payload)
	var parsed map[string]any
	if err := json.Unmarshal([]byte(redacted), &parsed); err != nil {
		t.Fatalf("redaction broke JSON: %v (%s)", err, redacted)
	}
	if !strings.Contains(redacted, "[REDACTED]") {
		t.Fatalf("expected redaction: %s", redacted)
	}
}

func TestRedactTextLeavesBenignText(t *testing.T) {
	benign := `2026-09-28T10:03:12 ERROR dial tcp timeout to 192.168.91.10:443 scenario=login overall p95=443`
	if RedactText(benign) != benign {
		t.Fatalf("benign log mutated: %s", RedactText(benign))
	}
}

func TestBuildContextRedactsByDefault(t *testing.T) {
	record := fixtureRecord()
	record["execLog"] = []any{
		`2026-09-28T10:03:12 ERROR request failed Authorization: TgJb1K2Mdaua4G27FCt75Pzf7OfLC4FN devFp=ftqUf3R846r9793833D5Hmu9Zf652689_45733`,
	}
	built := BuildContext(record, nil, 0)
	if strings.Contains(built.JSON, "TgJb1K2Mdaua4G27FCt75Pzf7OfLC4FN") {
		t.Fatal("authorization leaked by default")
	}
	if strings.Contains(built.JSON, "ftqUf3R846r9793833D5Hmu9Zf652689") {
		t.Fatal("device fingerprint leaked by default")
	}
	if !strings.Contains(built.JSON, "[REDACTED]") {
		t.Fatalf("expected redaction markers: %s", built.JSON)
	}

	raw := BuildContextWithOptions(record, nil, Options{KeepSensitive: true})
	if !strings.Contains(raw.JSON, "TgJb1K2Mdaua4G27FCt75Pzf7OfLC4FN") {
		t.Fatal("keep_sensitive must preserve raw content")
	}
}

func TestBuildContextExcludeLogs(t *testing.T) {
	record := fixtureRecord()
	points := []SuspiciousPoint{{
		Metric:          "cpu_usage_pct",
		StartAt:         "2026-09-28T10:02:00Z",
		EndAt:           "2026-09-28T10:04:00Z",
		PeakValue:       96.4,
		Reason:          "CPU 超阈值",
		RelatedLogLines: []string{"ERROR dial tcp timeout"},
	}}
	built := BuildContextWithOptions(record, points, Options{ExcludeLogs: true})
	for _, key := range built.EvidenceKeys {
		if key == "data.logs" {
			t.Fatal("data.logs must be absent when logs are excluded")
		}
	}
	if strings.Contains(built.JSON, `"logs"`) {
		t.Fatal("logs chapter leaked into payload")
	}
	if strings.Contains(built.JSON, "ERROR dial tcp timeout") {
		t.Fatal("related log lines leaked when logs are excluded")
	}
}
