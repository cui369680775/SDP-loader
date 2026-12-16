// Package apierr defines the structured error contract shared by the Manager
// and Agent HTTP APIs. Every user-facing error should answer three questions:
// where it happened, why it happened, and what the operator can do next.
package apierr

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net/http"
	"strings"
	"time"
)

const RequestIDHeader = "X-Request-Id"

// Where identifies the failing service, component, endpoint and field.
type Where struct {
	Service   string `json:"service,omitempty"`
	Component string `json:"component,omitempty"`
	Endpoint  string `json:"endpoint,omitempty"`
	Target    string `json:"target,omitempty"`
	Field     string `json:"field,omitempty"`
}

// Error is the JSON error envelope. The legacy "error" field stays a short
// human-readable string so existing clients keep working while newer clients
// can branch on Code and render Where/Cause/Hint.
type Error struct {
	Code       string         `json:"code"`
	Category   string         `json:"category,omitempty"`
	Message    string         `json:"error"`
	Where      Where          `json:"where"`
	Cause      string         `json:"cause,omitempty"`
	Hint       []string       `json:"hint,omitempty"`
	RequestID  string         `json:"request_id,omitempty"`
	Retryable  bool           `json:"retryable"`
	Details    map[string]any `json:"details,omitempty"`
	HTTPStatus int            `json:"-"`
	Err        error          `json:"-"`
}

func New(status int, code, category, message string) *Error {
	return &Error{
		Code:       code,
		Category:   category,
		Message:    message,
		HTTPStatus: status,
	}
}

func (e *Error) WithWhere(where Where) *Error {
	if e == nil {
		return nil
	}
	e.Where = where
	return e
}

func (e *Error) WithCause(cause string) *Error {
	if e == nil {
		return nil
	}
	e.Cause = strings.TrimSpace(cause)
	return e
}

func (e *Error) WithHint(hints ...string) *Error {
	if e == nil {
		return nil
	}
	for _, hint := range hints {
		if value := strings.TrimSpace(hint); value != "" {
			e.Hint = append(e.Hint, value)
		}
	}
	return e
}

func (e *Error) WithDetails(details map[string]any) *Error {
	if e == nil {
		return nil
	}
	e.Details = details
	return e
}

func (e *Error) WithRetryable(retryable bool) *Error {
	if e == nil {
		return nil
	}
	e.Retryable = retryable
	return e
}

func (e *Error) WithErr(err error) *Error {
	if e == nil {
		return nil
	}
	e.Err = err
	if e.Cause == "" && err != nil {
		e.Cause = err.Error()
	}
	return e
}

func (e *Error) Error() string {
	if e == nil {
		return ""
	}
	if e.Message != "" {
		return e.Message
	}
	if e.Cause != "" {
		return e.Cause
	}
	if e.Err != nil {
		return e.Err.Error()
	}
	return e.Code
}

func (e *Error) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Err
}

// Normalize fills the fields every response needs. It is safe to call more
// than once and does not overwrite explicit caller values.
func (e *Error) Normalize(r *http.Request, service, component string) *Error {
	if e == nil {
		return nil
	}
	if e.HTTPStatus == 0 {
		e.HTTPStatus = http.StatusInternalServerError
	}
	if strings.TrimSpace(e.Code) == "" {
		e.Code = "INTERNAL_ERROR"
	}
	if strings.TrimSpace(e.Message) == "" {
		e.Message = "请求处理失败"
	}
	if strings.TrimSpace(e.Where.Service) == "" {
		e.Where.Service = service
	}
	if strings.TrimSpace(e.Where.Component) == "" {
		e.Where.Component = component
	}
	if strings.TrimSpace(e.Where.Endpoint) == "" && r != nil {
		e.Where.Endpoint = strings.TrimSpace(r.Method + " " + r.URL.Path)
	}
	if e.RequestID == "" {
		e.RequestID = RequestIDFrom(r)
	}
	return e
}

type requestIDContextKey struct{}

// WithRequestID stores a request ID in a context for downstream handlers and
// goroutines that keep the request context.
func WithRequestID(ctx context.Context, requestID string) context.Context {
	return context.WithValue(ctx, requestIDContextKey{}, strings.TrimSpace(requestID))
}

// RequestIDFrom returns the request ID from the context or the request header.
func RequestIDFrom(r *http.Request) string {
	if r == nil {
		return ""
	}
	if value, ok := r.Context().Value(requestIDContextKey{}).(string); ok {
		if id := normalizeRequestID(value); id != "" {
			return id
		}
	}
	return normalizeRequestID(r.Header.Get(RequestIDHeader))
}

// EnsureRequestID reuses a valid inbound X-Request-Id or generates one.
func EnsureRequestID(r *http.Request) (string, *http.Request) {
	id := RequestIDFrom(r)
	if id == "" {
		id = newRequestID()
	}
	clone := r.Clone(WithRequestID(r.Context(), id))
	if clone.Header.Get(RequestIDHeader) == "" {
		clone.Header.Set(RequestIDHeader, id)
	}
	return id, clone
}

// RequestIDMiddleware wires X-Request-Id through the handler chain and echoes
// it on the response so UI messages can be correlated with Manager/Agent logs.
func RequestIDMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, request := EnsureRequestID(r)
		w.Header().Set(RequestIDHeader, id)
		next.ServeHTTP(w, request)
	})
}

func normalizeRequestID(raw string) string {
	id := strings.TrimSpace(raw)
	if id == "" || len(id) > 128 {
		return ""
	}
	for _, ch := range id {
		if ch < 0x21 || ch > 0x7e {
			return ""
		}
	}
	return id
}

func newRequestID() string {
	random := make([]byte, 4)
	if _, err := rand.Read(random); err != nil {
		return fmt.Sprintf("req-%d", time.Now().UnixNano())
	}
	return fmt.Sprintf("req-%d-%s", time.Now().UnixMilli(), hex.EncodeToString(random))
}
