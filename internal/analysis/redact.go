package analysis

import "regexp"

// Egress redaction: the analysis context leaves this process for an LLM
// endpoint which may be a public cloud API. SDP logs are known to carry
// Authorization headers, device fingerprints, user ids and WireGuard key
// material (see internal/knowledge/sdp-日志与监控.md), so every record-derived string
// is scrubbed before it is serialized into the prompt.
//
// The key=value rules are written to survive all three shapes the context
// contains — plain log text (Authorization:xyz), JSON fields ("token":"xyz")
// and JSON escaped inside a log line (\"devFp\":\"xyz\") — while keeping the
// surrounding quotes valid, because the input is the serialized payload.
// Replacement tokens themselves never contain quotes or backslashes.

type redactionRule struct {
	re   *regexp.Regexp
	repl string
}

// Matches: <key><sep><opt-quote>[bearer ]<value> and re-emits the quote so
// JSON stays balanced. Group 1 = key, 2 = separator, 3 = opening quote.
const credentialShape = `(?i)\b(authorization|access_token|refresh_token|refreshToken|token|password|passwd|pwd|secret|api_key|apikey|private_key|privateKey|preTicket|sessionId|cookie)(\\?["']?\s*[:=]\s*)(\\?["'])?(?:bearer\s+)?([^\s,;&"\\]+)`

const identityShape = `(?i)\b(devFp|device_fp|deviceId|device_id|sdp-device|userId|user_id|username)(\\?["']?\s*[:=]\s*)(\\?["'])?([^\s,;&"\\]+)`

var redactionRules = []redactionRule{
	{regexp.MustCompile(credentialShape), `${1}${2}${3}[REDACTED]${3}`},
	{regexp.MustCompile(identityShape), `${1}${2}${3}[REDACTED-ID]${3}`},
	// Standalone Bearer tokens (no key prefix in the text).
	{regexp.MustCompile(`(?i)\bbearer\s+[A-Za-z0-9._\-+/=]{8,}`), `Bearer [REDACTED]`},
	// JWTs.
	{regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}`), `[REDACTED-JWT]`},
	// OpenAI-style keys.
	{regexp.MustCompile(`\bsk-[A-Za-z0-9_\-]{8,}`), `[REDACTED-KEY]`},
	// Long hex — hashes, digests, hex tokens (before base64 so pure-hex
	// blobs get the hex label rather than the base64 one).
	{regexp.MustCompile(`\b[0-9a-fA-F]{32,}\b`), `[REDACTED-HEX]`},
	// Long base64 blobs — WireGuard keys (44 chars) and opaque tokens.
	{regexp.MustCompile(`\b[A-Za-z0-9+/]{40,}={0,2}\b`), `[REDACTED-B64]`},
	// Email addresses.
	{regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`), `[REDACTED-EMAIL]`},
	// CN id card numbers (before the phone rule, which would otherwise eat
	// an 11-digit slice out of the middle of an 18-digit id).
	{regexp.MustCompile(`\b\d{17}[\dXx]\b`), `[REDACTED-IDCARD]`},
	// CN mobile numbers.
	{regexp.MustCompile(`\b1[3-9]\d{9}\b`), `[REDACTED-PHONE]`},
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
