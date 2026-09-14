package agentgateway

import "time"

const ProtocolVersionV1 = "sdp-agent-gateway/v1"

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
	ID        string            `json:"id"`
	Method    string            `json:"method"`
	Path      string            `json:"path"`
	Headers   map[string]string `json:"headers,omitempty"`
	Body      []byte            `json:"body,omitempty"`
	BodyText  string            `json:"body_text,omitempty"`
	ExpiresAt time.Time         `json:"expires_at"`
	IdemKey   string            `json:"idempotency_key,omitempty"`
}

type PollResponse struct {
	ProtocolVersion  string   `json:"protocol_version"`
	SessionID        string   `json:"session_id"`
	IssuedAuthToken  string   `json:"issued_auth_token,omitempty"`
	SupportsTextBody bool     `json:"supports_text_body,omitempty"`
	Command          *Command `json:"command,omitempty"`
	PollAfterMS      int      `json:"poll_after_ms,omitempty"`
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
	AuthToken  string              `json:"auth_token,omitempty"`
	StatusCode int                 `json:"status_code"`
	Headers    map[string][]string `json:"headers,omitempty"`
	Body       []byte              `json:"body,omitempty"`
	BodyText   string              `json:"body_text,omitempty"`
	Error      string              `json:"error,omitempty"`
}

func (c Command) Payload() []byte {
	if c.BodyText != "" {
		return []byte(c.BodyText)
	}
	return c.Body
}

func (r CommandResult) Payload() []byte {
	if r.BodyText != "" {
		return []byte(r.BodyText)
	}
	return r.Body
}
