package main

import "testing"

func TestClassifyErrorSeparatesTransportAndRateLimit(t *testing.T) {
	cases := []struct {
		msg  string
		want string
	}{
		{"http status 429", "rate_limited"},
		{"business code 1121S0999-操作失败", "biz_1121s0999-操作失败"},
		{"tls: bad certificate", "tls_error"},
		{"connection refused", "connection_refused"},
	}
	for _, tc := range cases {
		if got := classifyError(errString(tc.msg)); got != tc.want {
			t.Fatalf("classifyError(%q)=%q want %q", tc.msg, got, tc.want)
		}
	}
}

type errString string

func (e errString) Error() string { return string(e) }

func TestConnectionStatsSnapshot(t *testing.T) {
	resetConnectionStats()
	connectionStats.quicFailures.Add(2)
	connectionStats.http1Fallbacks.Add(2)
	connectionStats.reconnectAttempts.Add(2)
	connectionStats.reconnectSuccess.Add(1)
	got := snapshotConnectionStats()
	if got.QUICFailures != 2 || got.HTTP1Fallbacks != 2 || got.ReconnectAttempts != 2 || got.ReconnectSuccess != 1 {
		t.Fatalf("unexpected connection stats: %+v", got)
	}
}
