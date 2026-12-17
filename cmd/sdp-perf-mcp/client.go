package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// ManagerClient is the only way this process talks to the control plane.
//
// The adapter deliberately has no direct Agent access and no shell escape:
// everything it can do, a human can do from the GUI, which keeps the Agent
// path auditable and prevents "it worked for the AI but not for me".
type ManagerClient struct {
	base      string
	http      *http.Client
	authToken string
}

func NewManagerClient(base string) *ManagerClient {
	client := &http.Client{Timeout: 30 * time.Second}
	if parsed, err := url.Parse(strings.TrimSpace(base)); err == nil && parsed.Scheme == "https" && isLoopbackHost(parsed.Hostname()) {
		// The Manager's web mode uses a self-signed loopback certificate for
		// its managed MCP child. Skip verification only for loopback targets;
		// remote https endpoints keep normal certificate verification.
		transport := http.DefaultTransport.(*http.Transport).Clone()
		transport.TLSClientConfig = &tls.Config{InsecureSkipVerify: true} //nolint:gosec
		client.Transport = transport
	}
	return &ManagerClient{
		base: strings.TrimRight(base, "/"),
		http: client,
	}
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(strings.TrimSpace(host), "localhost") {
		return true
	}
	ip := net.ParseIP(strings.TrimSpace(host))
	return ip != nil && ip.IsLoopback()
}

// WithAuthToken attaches the Manager-issued credential to every request. The
// token is held only on the client and is never copied into tool arguments,
// result payloads or logs.
func (c *ManagerClient) WithAuthToken(token string) *ManagerClient {
	c.authToken = strings.TrimSpace(token)
	return c
}

// APIError keeps the upstream status and body so a caller can tell a contract
// violation (400) from a busy environment (409) from a dead Manager.
type APIError struct {
	Status  int
	Code    string
	Message string
	Body    string
}

func (e *APIError) Error() string {
	if e.Code != "" {
		return fmt.Sprintf("%s (HTTP %d): %s", e.Code, e.Status, e.Message)
	}
	return fmt.Sprintf("HTTP %d: %s", e.Status, e.Message)
}

func (c *ManagerClient) Get(ctx context.Context, path string, query url.Values, out any) error {
	target := c.base + path
	if len(query) > 0 {
		target += "?" + query.Encode()
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return err
	}
	return c.do(request, out)
}

func (c *ManagerClient) Post(ctx context.Context, path string, payload any, out any) error {
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base+path, bytes.NewReader(data))
	if err != nil {
		return err
	}
	request.Header.Set("Content-Type", "application/json")
	return c.do(request, out)
}

func (c *ManagerClient) do(request *http.Request, out any) error {
	if c.authToken != "" && request.Header.Get("Authorization") == "" {
		request.Header.Set("Authorization", "Bearer "+c.authToken)
	}
	response, err := c.http.Do(request)
	if err != nil {
		return &APIError{Status: 0, Code: "MANAGER_UNREACHABLE", Message: err.Error()}
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, 64<<20))
	if err != nil {
		return err
	}
	if response.StatusCode >= 400 {
		apiErr := &APIError{Status: response.StatusCode, Body: string(body)}
		var decoded struct {
			Error   string `json:"error"`
			Message string `json:"message"`
		}
		if json.Unmarshal(body, &decoded) == nil && (decoded.Error != "" || decoded.Message != "") {
			apiErr.Code = decoded.Error
			apiErr.Message = decoded.Message
			if apiErr.Message == "" {
				apiErr.Message = decoded.Error
			}
		} else {
			apiErr.Message = strings.TrimSpace(string(body))
		}
		return apiErr
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(body, out); err != nil {
		return fmt.Errorf("decode %s: %w", request.URL.Path, err)
	}
	return nil
}

// Watch uses a longer timeout than the default client: the endpoint long-polls
// and is expected to hold the request for the caller's whole budget.
func (c *ManagerClient) Watch(ctx context.Context, query url.Values) (map[string]any, error) {
	target := c.base + "/api/runs/watch?" + query.Encode()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	client := &http.Client{Timeout: watchHTTPTimeout(query.Get("timeout_ms")), Transport: c.http.Transport}
	if c.authToken != "" {
		request.Header.Set("Authorization", "Bearer "+c.authToken)
	}
	response, err := client.Do(request)
	if err != nil {
		return nil, &APIError{Status: 0, Code: "MANAGER_UNREACHABLE", Message: err.Error()}
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, 8<<20))
	if err != nil {
		return nil, err
	}
	if response.StatusCode >= 400 {
		return nil, &APIError{Status: response.StatusCode, Message: strings.TrimSpace(string(body)), Body: string(body)}
	}
	var decoded map[string]any
	if err := json.Unmarshal(body, &decoded); err != nil {
		return nil, err
	}
	return decoded, nil
}

func watchHTTPTimeout(raw string) time.Duration {
	timeout := 35 * time.Second
	if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 {
		timeout = time.Duration(parsed)*time.Millisecond + 10*time.Second
	}
	return timeout
}
