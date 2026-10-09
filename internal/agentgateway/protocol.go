package agentgateway

import (
	"bytes"
	"compress/gzip"
	"io"
	"time"
)

const ProtocolVersionV1 = "sdp-agent-gateway/v1"

// BodyEncodingGzip marks a tunnel body whose bytes are gzip-compressed.
const BodyEncodingGzip = "gzip"

// BodyCompressMinBytes is the threshold above which a tunnel body is worth
// gzipping. Control-plane jobs ship a generated scenario JSON plus an entire
// CSV user pool (tens of MB) through a single reverse command; compressing
// before the JSON/base64 envelope cuts the WAN hop by roughly an order of
// magnitude, which is the difference between finishing inside the GUI request
// timeout and blowing through it. Tiny bodies (health checks, status pings) stay
// uncompressed so the common control path keeps its ~100ms round trip.
const BodyCompressMinBytes = 8 << 10

type PollRequest struct {
	ProtocolVersion  string         `json:"protocol_version"`
	AgentID          string         `json:"agent_id"`
	SessionID        string         `json:"session_id,omitempty"`
	AckCommandID     string         `json:"ack_command_id,omitempty"`
	SupportsTextBody bool           `json:"supports_text_body,omitempty"`
	AuthToken        string         `json:"auth_token,omitempty"`
	Agent            map[string]any `json:"agent,omitempty"`
}

type Command struct {
	ID       string            `json:"id"`
	Method   string            `json:"method"`
	Path     string            `json:"path"`
	Headers  map[string]string `json:"headers,omitempty"`
	Body     []byte            `json:"body,omitempty"`
	BodyText string            `json:"body_text,omitempty"`
	// BodyEncoding, when set to BodyEncodingGzip, means Body/BodyText carry
	// gzip-compressed bytes that Payload decompresses. Absent means raw.
	BodyEncoding string    `json:"body_encoding,omitempty"`
	ExpiresAt    time.Time `json:"expires_at"`
	IdemKey      string    `json:"idempotency_key,omitempty"`
}

type PollResponse struct {
	ProtocolVersion  string   `json:"protocol_version"`
	SessionID        string   `json:"session_id"`
	IssuedAuthToken  string   `json:"issued_auth_token,omitempty"`
	SupportsTextBody bool     `json:"supports_text_body,omitempty"`
	Command          *Command `json:"command,omitempty"`
	PollAfterMS      int      `json:"poll_after_ms,omitempty"`
	// 与 license 授权的补齐：Manager 在新会话首次建立时顺手带一份自身的
	// license.dat。离线部署的 Agent 没有其它渠道拿到启用授权；没有许可证
	// 进程在启动阶段就被拒绝，所以这只是为了让已带某个有效 license、只需
	// 轮换到最新一份的节点自动同步。缺失 license.dat 的新机仍需人工先放一份。
	LicenseDat string `json:"license_dat,omitempty"`
}

type CommandResult struct {
	ProtocolVersion string `json:"protocol_version"`
	AgentID         string `json:"agent_id"`
	SessionID       string `json:"session_id"`
	CommandID       string `json:"command_id"`
	// AuthToken authenticates the result the same way PollRequest.AuthToken
	// authenticates a poll: without it, an unauthenticated caller who guesses or
	// observes a command/session ID could post a forged result and the Manager
	// would accept it as if it came from the real Agent.
	AuthToken    string              `json:"auth_token,omitempty"`
	StatusCode   int                 `json:"status_code"`
	Headers      map[string][]string `json:"headers,omitempty"`
	Body         []byte              `json:"body,omitempty"`
	BodyText     string              `json:"body_text,omitempty"`
	BodyEncoding string              `json:"body_encoding,omitempty"`
	Error        string              `json:"error,omitempty"`
}

// EncodeBody compresses body when it is large enough to benefit and returns the
// bytes to place on the wire plus the encoding marker to send alongside them. A
// non-positive or uncompressible payload is returned raw so the wire format
// never grows.
func EncodeBody(body []byte) ([]byte, string) {
	if len(body) < BodyCompressMinBytes {
		return body, ""
	}
	var buf bytes.Buffer
	w, err := gzip.NewWriterLevel(&buf, gzip.BestSpeed)
	if err != nil {
		return body, ""
	}
	if _, err := w.Write(body); err != nil {
		return body, ""
	}
	if err := w.Close(); err != nil {
		return body, ""
	}
	if buf.Len() >= len(body) {
		return body, ""
	}
	return buf.Bytes(), BodyEncodingGzip
}

// DecodeBody reverses EncodeBody. It is best-effort: if the marker says gzip
// but the bytes are not valid gzip they are returned untouched, so a
// marker/bytes mismatch surfaces downstream as an ordinary parse error rather
// than silent data loss.
func DecodeBody(body []byte, encoding string) []byte {
	if encoding != BodyEncodingGzip || len(body) == 0 {
		return body
	}
	r, err := gzip.NewReader(bytes.NewReader(body))
	if err != nil {
		return body
	}
	defer r.Close()
	out, err := io.ReadAll(r)
	if err != nil {
		return body
	}
	return out
}

func (c Command) body() []byte {
	if c.BodyText != "" {
		return []byte(c.BodyText)
	}
	return c.Body
}

func (c Command) Payload() []byte {
	return DecodeBody(c.body(), c.BodyEncoding)
}

func (r CommandResult) body() []byte {
	if r.BodyText != "" {
		return []byte(r.BodyText)
	}
	return r.Body
}

func (r CommandResult) Payload() []byte {
	return DecodeBody(r.body(), r.BodyEncoding)
}
