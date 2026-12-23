package main

import (
	"strings"
	"sync/atomic"
)

var sessionRecoveryCount atomic.Int64

func resetSessionRecoveryStats() {
	sessionRecoveryCount.Store(0)
}

func snapshotSessionRecoveryCount() int64 {
	return sessionRecoveryCount.Load()
}

func shouldInvalidateSessionOnError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "token_lifecycle") ||
		strings.Contains(msg, "token无效") ||
		strings.Contains(msg, "token invalid") ||
		strings.Contains(msg, "token expired") ||
		strings.Contains(msg, "token失效") ||
		strings.Contains(msg, "pre_auth") ||
		strings.Contains(msg, "预认证票据无效") ||
		strings.Contains(msg, "1121b3044") ||
		strings.Contains(msg, "1121s0999")
}

func invalidateSession(session *userSession, ctx *map[string]string) {
	if session != nil {
		session.ready = false
		session.ctx = nil
		session.once = nil
		session.tokenGeneration++
	}
	if ctx != nil {
		delete(*ctx, "token")
		delete(*ctx, "preTicket")
	}
	sessionRecoveryCount.Add(1)
}

func shouldRetryTransientRequest(status int, err error) bool {
	if err == nil {
		return false
	}
	if status == 429 || status == 502 || status == 503 || status == 504 {
		return true
	}
	if status != 0 {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "timeout") ||
		strings.Contains(msg, "timed out") ||
		strings.Contains(msg, "deadline exceeded") ||
		strings.Contains(msg, "no recent network activity") ||
		strings.Contains(msg, "handshake timeout") ||
		strings.Contains(msg, "connection reset") ||
		strings.Contains(msg, "eof")
}

func retryAttemptsForConfig(cfg Config) int {
	if strings.TrimSpace(cfg.UserContextOutput) != "" {
		return userContextRequestAttempts
	}
	if cfg.TransientRetryAttempts > 0 {
		return cfg.TransientRetryAttempts + 1
	}
	return 1
}
