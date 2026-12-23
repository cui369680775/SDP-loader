package main

import (
	"sync/atomic"
)

// connectionStats is process-wide, lock-free counters used by the request
// path. A connection failure should be visible in the summary instead of being
// mistaken for a business failure.
var connectionStats struct {
	quicFailures      atomic.Int64
	http1Fallbacks    atomic.Int64
	reconnectAttempts atomic.Int64
	reconnectSuccess  atomic.Int64
}

type ConnectionStats struct {
	QUICFailures      int64 `json:"quic_failures"`
	HTTP1Fallbacks    int64 `json:"http1_fallbacks"`
	ReconnectAttempts int64 `json:"reconnect_attempts"`
	ReconnectSuccess  int64 `json:"reconnect_success"`
}

func snapshotConnectionStats() ConnectionStats {
	return ConnectionStats{
		QUICFailures:      connectionStats.quicFailures.Load(),
		HTTP1Fallbacks:    connectionStats.http1Fallbacks.Load(),
		ReconnectAttempts: connectionStats.reconnectAttempts.Load(),
		ReconnectSuccess:  connectionStats.reconnectSuccess.Load(),
	}
}

func resetConnectionStats() {
	connectionStats.quicFailures.Store(0)
	connectionStats.http1Fallbacks.Store(0)
	connectionStats.reconnectAttempts.Store(0)
	connectionStats.reconnectSuccess.Store(0)
}
