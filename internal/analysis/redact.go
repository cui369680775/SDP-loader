package analysis

import "regexp"

// Egress redaction: the analysis context leaves this process for an LLM
// endpoint which may be a public cloud API. SDP logs are known to carry
// Authorization headers, device fingerprints, user ids and WireGuard key
// material (see knowledge/sdp-日志与监控.md), so every record-derived string
// is scrubbed before it is serialized into the prompt.
//
// Replacement tokens are quote-free on purpose: redaction runs over the
// serialized JSON payload, and introducing a quote would corrupt it.

type redactionRule struct {
	re   *regexp.Regexp
	repl string
}

var redactionRules = []redactionRule{
	// JSON object fields with quoted values: keep the quotes valid.
	{regexp.MustCompile(`(?i)("(?:authorization|access_token|refresh_token|refreshToken|token|password|passwd|secret|api_key|apikey|private_key|privateKey|preTicket|pre_ticket|sessionId|session_id|cookie)"\s*:\s*)"[^"]*"`), `${1}"[REDACTED]"`},
	// key=value / key: value outside JSON (log text, headers, env lines).
	{regexp.MustCompile(`(?i)\b(authorization|access_token|refresh_token|refreshToken|token|password|passwd|pwd|secret|api_key|apikey|private_key|privateKey|preTicket|sessionId|cookie)(["']?\s*[:=]\s*)(?:bearer\s+)?[^\s,;"'&)}\]]+`), `${1}${2}[REDACTED]`},
	// Bearer headers.
	{regexp.MustCompile(`(?i)\bbearer\s+[A-Za-z0-9._\-+/=]{8,}`), `Bearer [REDACTED]`},
	// JWTs.
	{regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}`), `[REDACTED-JWT]`},
	// OpenAI-style keys.
	{regexp.MustCompile(`\bsk-[A-Za-z0-9_\-]{8,}`), `[REDACTED-KEY]`},
	// Device fingerprints / user identifiers (quoted or bare values).
	{regexp.MustCompile(`(?i)\b(devFp|device_fp|deviceId|device_id|userId|user_id|username)(["']?\s*[:=]\s*)("[^"]*"|[^\s,;"'&)}\]]+)`), `${1}${2}[REDACTED-ID]`},
	// Long base64 blobs — WireGuard keys (44 chars) and opaque tokens.
	{regexp.MustCompile(`\b[A-Za-z0-9+/]{40,}={0,2}\b`), `[REDACTED-B64]`},
	// Long hex — hashes, digests, hex tokens.
	{regexp.MustCompile(`\b[0-9a-fA-F]{32,}\b`), `[REDACTED-HEX]`},
	// Email addresses.
	{regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`), `[REDACTED-EMAIL]`},
	// CN mobile numbers.
	{regexp.MustCompile(`\b1[3-9]\d{9}\b`), `[REDACTED-PHONE]`},
	// CN id card numbers.
	{regexp.MustCompile(`\b\d{17}[\dXx]\b`), `[REDACTED-IDCARD]`},
}

// RedactText masks credential- and identity-shaped substrings.
func RedactText(text string) string {
	if text == "" {
		return text
	}
	for _, rule := range redactionRules {
		text = rule.re.ReplaceAllString(text, rule.repl)
	}
	return text
}
