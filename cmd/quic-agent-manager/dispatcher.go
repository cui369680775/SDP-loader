package main

import (
	"bytes"
	"crypto/tls"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"quic-loader/internal/agentgateway"
)

type dispatchedAgentResponse struct {
	StatusCode int
	Headers    http.Header
	Body       []byte
}

func (s *Server) dispatchAgentRequest(agent Agent, method, requestPath string, headers map[string]string, body []byte, timeout time.Duration) (dispatchedAgentResponse, error) {
	if strings.EqualFold(agent.Transport, "reverse") || strings.HasPrefix(strings.ToLower(agent.BaseURL), "reverse://") {
		return s.dispatchReverseRequest(agent, method, requestPath, headers, body, timeout)
	}
	return s.dispatchDirectRequest(agent, method, requestPath, headers, body, timeout)
}

func (s *Server) dispatchReverseRequest(agent Agent, method, requestPath string, headers map[string]string, body []byte, timeout time.Duration) (dispatchedAgentResponse, error) {
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	deadline := time.Now().Add(timeout)
	s.mu.Lock()
	session := s.reverseSessions[agent.ID]
	supportsTextBody := session != nil && session.SupportsTextBody
	s.mu.Unlock()
	// A reverse Agent does not send a poll heartbeat while it is executing a
	// queued command. Keep the session usable during long-running workload or
	// monitoring commands; the command timeout remains the hard upper bound.
	if session == nil || time.Since(session.LastSeen) > 3*time.Minute {
		return dispatchedAgentResponse{}, fmt.Errorf("reverse Agent %s is not connected", agent.ID)
	}
	commandID := randomReverseID("command")
	responseChannel := make(chan agentgateway.CommandResult, 1)
	s.mu.Lock()
	s.reversePending[commandID] = responseChannel
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.reversePending, commandID)
		s.mu.Unlock()
	}()
	// Compress large command bodies (scenario JSON + whole CSV user pool) before
	// they go on the wire. The reverse tunnel crosses a WAN/NAT hop where a
	// multi-MB body would otherwise blow past the dispatch deadline; gzip on the
	// wire bytes cuts the transfer by roughly an order of magnitude.
	wireBody, bodyEncoding := agentgateway.EncodeBody(body)
	command := agentgateway.Command{
		ID:           commandID,
		Method:       method,
		Path:         requestPath,
		Headers:      headers,
		BodyEncoding: bodyEncoding,
		ExpiresAt:    deadline,
		IdemKey:      commandID,
	}
	if supportsTextBody && utf8.Valid(wireBody) {
		command.BodyText = string(wireBody)
	} else {
		command.Body = wireBody
	}
	queueTimer := time.NewTimer(time.Until(deadline))
	defer queueTimer.Stop()
	select {
	case session.Commands <- command:
	case <-queueTimer.C:
		return dispatchedAgentResponse{}, fmt.Errorf("timed out queueing command for reverse Agent %s", agent.ID)
	}
	remaining := time.Until(deadline)
	if remaining <= 0 {
		return dispatchedAgentResponse{}, fmt.Errorf("timed out waiting for reverse Agent %s", agent.ID)
	}
	resultTimer := time.NewTimer(remaining)
	defer resultTimer.Stop()
	select {
	case result := <-responseChannel:
		resultBody := result.Payload()
		if result.Error != "" {
			return dispatchedAgentResponse{StatusCode: result.StatusCode, Headers: http.Header(result.Headers), Body: resultBody}, fmt.Errorf("reverse Agent %s command failed: %s", agent.ID, result.Error)
		}
		return dispatchedAgentResponse{StatusCode: result.StatusCode, Headers: http.Header(result.Headers), Body: resultBody}, nil
	case <-resultTimer.C:
		return dispatchedAgentResponse{}, fmt.Errorf("timed out waiting for reverse Agent %s", agent.ID)
	}
}

// directAgentTransport is shared by every direct dispatch. Building a Transport
// per request discarded its idle connection pool each time, leaking a socket and
// a read-loop goroutine per proxied call. The health client already asserts
// DisableKeepAlives for the same reason (install_script_test.go).
var directAgentTransport = &http.Transport{
	TLSClientConfig:   &tls.Config{InsecureSkipVerify: true}, //nolint:gosec // Internal test Agents use self-signed certificates.
	IdleConnTimeout:   90 * time.Second,
	DisableKeepAlives: true,
	MaxIdleConns:      0,
}

func (s *Server) dispatchDirectRequest(agent Agent, method, requestPath string, headers map[string]string, body []byte, timeout time.Duration) (dispatchedAgentResponse, error) {
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	target := strings.TrimRight(agent.BaseURL, "/") + requestPath
	request, err := http.NewRequest(method, target, bytes.NewReader(body))
	if err != nil {
		return dispatchedAgentResponse{}, err
	}
	for key, value := range headers {
		if strings.EqualFold(key, "host") || strings.EqualFold(key, "origin") {
			continue
		}
		request.Header.Set(key, value)
	}
	token := strings.TrimSpace(agent.AuthToken)
	if token == "" {
		// Restore the token lookup dropped during the dispatcher refactor:
		// loopback/local targets and unregistered direct targets are not in
		// s.agents, so their synthetic Agent has no AuthToken field.
		token = strings.TrimSpace(s.agentTokenForTarget(target))
	}
	if token != "" {
		request.Header.Set("X-Agent-Token", token)
	}
	client := &http.Client{Timeout: timeout, Transport: directAgentTransport}
	response, err := client.Do(request)
	if err != nil {
		return dispatchedAgentResponse{}, err
	}
	defer response.Body.Close()
	data, err := io.ReadAll(response.Body)
	if err != nil {
		return dispatchedAgentResponse{}, err
	}
	if response.StatusCode == http.StatusBadRequest && strings.HasPrefix(strings.ToLower(target), "http://") && strings.Contains(string(data), "Client sent an HTTP request to an HTTPS server") {
		parsed, parseErr := url.Parse(target)
		if parseErr == nil {
			parsed.Scheme = "https"
			agent.BaseURL = strings.TrimSuffix(parsed.String(), requestPath)
			return s.dispatchDirectRequest(agent, method, requestPath, headers, body, timeout)
		}
	}
	return dispatchedAgentResponse{StatusCode: response.StatusCode, Headers: response.Header.Clone(), Body: data}, nil
}

// findAgentByTarget resolves a proxy target. allowUnregisteredDirect controls
// the address fallback: loopback callers (desktop shell, CLI, MCP) may address
// a manually entered Agent, while a remote web operator must target an Agent
// that is actually registered (or the local Agent), so the proxy cannot be
// used as a generic intranet request forwarder.
func (s *Server) findAgentByTarget(targetURL string, allowUnregisteredDirect bool) (Agent, string, bool) {
	parsed, err := url.Parse(targetURL)
	if err != nil {
		return Agent{}, "", false
	}
	requestPath := parsed.RequestURI()
	if requestPath == "" {
		requestPath = "/"
	}
	normalized := strings.TrimRight(targetURL, "/")
	s.mu.Lock()
	for _, agent := range s.agents {
		baseURL := strings.TrimRight(agent.BaseURL, "/")
		if normalized == baseURL || strings.HasPrefix(normalized, baseURL+"/") {
			s.mu.Unlock()
			return agent, requestPath, true
		}
	}
	s.mu.Unlock()
	// The Agent on the Manager host never registers itself; allow it explicitly
	// so a single-node deployment can use it through the proxy.
	if local := strings.TrimRight(strings.TrimSpace(s.localAgentURL), "/"); local != "" &&
		(normalized == local || strings.HasPrefix(normalized, local+"/")) {
		return Agent{
			ID:        LocalAgentID,
			BaseURL:   local,
			Name:      "local",
			Transport: "local",
			Local:     true,
			AuthToken: s.localAgentAuthTokenValue(),
		}, requestPath, true
	}
	// A reverse target can only be served through a live command session, and a
	// session exists only for an Agent the Manager still knows. Once an Agent is
	// reinstalled its ID changes and the old base URL is gone from the inventory:
	// fabricating an ID-less Agent here only produced a confusing
	// "reverse Agent  is not connected" 502, so answer 404 with the real reason.
	if strings.EqualFold(parsed.Scheme, "reverse") {
		return Agent{}, "", false
	}
	if !allowUnregisteredDirect {
		return Agent{}, "", false
	}
	baseURL := parsed.Scheme + "://" + parsed.Host
	return Agent{BaseURL: baseURL, AuthToken: s.agentTokenForTarget(baseURL)}, requestPath, true
}
