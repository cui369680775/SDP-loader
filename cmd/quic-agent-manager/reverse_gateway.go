package main

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"reflect"
	"strings"
	"sync/atomic"
	"time"

	"quic-loader/internal/agentgateway"
)

type reverseSession struct {
	ID               string
	AgentID          string
	Generation       int64
	Commands         chan agentgateway.Command
	InFlight         *agentgateway.Command
	SupportsTextBody bool
	LastSeen         time.Time
}

var reverseSequence atomic.Uint64

const (
	// reversePollMaxBytes bounds the poll request body (a small JSON health
	// snapshot). This request is decoded before authorizeReverseAgent runs, so
	// without a cap an unauthenticated caller could force the Manager to buffer
	// an arbitrarily large body in memory.
	reversePollMaxBytes = 256 << 10
	// reverseResultMaxBytes must cover the base64-encoded form of the largest
	// proxied Agent response (reverseMaxResponseBytes = 32 MiB raw in
	// cmd/quic-remote-agent/reverse_session.go, which the JSON encoder turns into
	// base64 at 4/3 the size) plus JSON/header overhead.
	reverseResultMaxBytes = 48 << 20
)

// randomReverseID generates an unpredictable session/command identifier.
// These IDs gate access to reverseSessions/reversePending (see
// handleReversePoll and dispatchReverseRequest); the previous
// "prefix-<unixnano>-<counter>" scheme was guessable by any caller who could
// observe or estimate server time, which combined with the previously
// default-allow authorizeReverseAgent let a stranger post a forged command
// result. crypto/rand removes that predictability regardless of the auth fix.
func randomReverseID(prefix string) string {
	value := make([]byte, 16)
	if _, err := rand.Read(value); err != nil {
		// Entropy failure is effectively unrecoverable; fall back to the old
		// scheme rather than block command dispatch entirely.
		return fmt.Sprintf("%s-%d-%d", prefix, time.Now().UnixNano(), reverseSequence.Add(1))
	}
	return prefix + "-" + hex.EncodeToString(value)
}

func (s *Server) handleReversePoll(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var poll agentgateway.PollRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, reversePollMaxBytes)).Decode(&poll); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if poll.ProtocolVersion != agentgateway.ProtocolVersionV1 || strings.TrimSpace(poll.AgentID) == "" {
		http.Error(w, "unsupported protocol_version or missing agent_id", http.StatusBadRequest)
		return
	}
	if !s.authorizeReverseAgent(poll.AgentID, poll.AuthToken) {
		http.Error(w, "invalid Agent credential", http.StatusUnauthorized)
		return
	}
	s.reconcileReverseIdentity(poll.AgentID, poll.Agent)
	issuedToken := s.issueReverseToken(poll.AgentID, poll.AuthToken)
	effectiveToken := poll.AuthToken
	if issuedToken != "" {
		effectiveToken = issuedToken
	}
	session := s.touchReverseSession(poll.AgentID, poll.SessionID)
	s.setReverseSessionTextBodySupport(session, poll.SupportsTextBody)
	s.ackReverseCommand(session, poll.AckCommandID)
	s.upsertReverseSnapshot(poll.AgentID, effectiveToken, session, poll.Agent)

	response := agentgateway.PollResponse{
		ProtocolVersion:  agentgateway.ProtocolVersionV1,
		SessionID:        session.ID,
		SupportsTextBody: true,
		PollAfterMS:      100,
	}
	if issuedToken != "" {
		response.IssuedAuthToken = issuedToken
	}
	// New or reattached session: hand over the Manager's license once (not on
	// every 100ms poll). The Agent persists it when missing or out of date;
	// without a valid local copy the process would never have started this poll.
	if poll.SessionID == "" || poll.SessionID != session.ID {
		if data, err := os.ReadFile(s.licensePath); err == nil && len(data) > 0 {
			response.LicenseDat = base64.StdEncoding.EncodeToString(data)
		}
	}
	if command := s.reverseInFlightCommand(session); command != nil {
		response.Command = command
		response.PollAfterMS = 0
	} else {
		select {
		case command := <-session.Commands:
			s.setReverseInFlightCommand(session, command)
			response.Command = &command
			response.PollAfterMS = 0
		case <-time.After(25 * time.Second):
		}
	}
	writeJSON(w, response)
}

// reconcileReverseIdentity keeps a reinstall or config reset from leaving a
// stale offline record behind when the Agent generates a new identity. The
// enrollment token has already authenticated this poll; matching is still
// deliberately limited to one offline reverse Agent with the same host and no
// active session so two live Agents cannot be merged by accident.
func (s *Server) reconcileReverseIdentity(agentID string, snapshot map[string]any) {
	if strings.TrimSpace(agentID) == "" || snapshot == nil {
		return
	}
	host := strings.TrimSpace(fmt.Sprint(snapshot["host"]))
	if host == "" || host == "<nil>" {
		return
	}
	name := strings.TrimSpace(fmt.Sprint(snapshot["name"]))

	now := time.Now()
	s.mu.Lock()
	if _, exists := s.agents[agentID]; exists {
		s.mu.Unlock()
		return
	}
	var candidateID string
	// Identity is keyed on the stable Agent name (hostname-derived at install
	// time) first, and host second. A reinstall can change the reported host
	// (e.g. the Agent starts self-reporting a tunnel masquerade address), and
	// a pure host match would then leave the stale offline record behind as a
	// ghost entry. Name survives reinstalls on the same machine, so it is the
	// more reliable key; host is kept as a fallback for records without a name.
	for id, candidate := range s.agents {
		if id == "" || id == agentID {
			continue
		}
		if name != "" && candidate.Name == name {
			// Same installed machine: strongest signal.
		} else if candidate.Host != host {
			continue
		}
		if candidate.Transport != "reverse" && !strings.HasPrefix(strings.ToLower(candidate.BaseURL), "reverse://") {
			continue
		}
		if candidate.Status == "online" {
			continue
		}
		if session := s.reverseSessions[id]; session != nil && now.Sub(session.LastSeen) <= reverseSessionStaleAfter {
			continue
		}
		if candidateID != "" {
			// Neither name nor host is unique enough to migrate safely.
			s.mu.Unlock()
			return
		}
		candidateID = id
	}
	if candidateID == "" {
		s.mu.Unlock()
		return
	}
	candidate := s.agents[candidateID]
	delete(s.agents, candidateID)
	delete(s.reverseSessions, candidateID)
	candidate.ID = agentID
	candidate.BaseURL = "reverse://" + agentID
	candidate.Status = "offline"
	candidate.LastSeen = time.Time{}
	candidate.LastError = ""
	candidate.HealthFailures = 0
	candidate.AuthToken = ""
	candidate.CredentialReset = false
	candidate.SessionID = ""
	candidate.SessionGeneration = 0
	s.agents[agentID] = candidate
	s.mu.Unlock()
	s.saveStore()
}

func (s *Server) setReverseSessionTextBodySupport(session *reverseSession, supported bool) {
	if session == nil {
		return
	}
	s.mu.Lock()
	session.SupportsTextBody = supported
	s.mu.Unlock()
}

func (s *Server) issueReverseToken(agentID, presented string) string {
	s.mu.Lock()
	agent, exists := s.agents[agentID]
	s.mu.Unlock()
	if exists && strings.TrimSpace(agent.AuthToken) != "" && strings.TrimSpace(agent.AuthToken) != strings.TrimSpace(s.enrollmentToken) {
		return ""
	}
	if strings.TrimSpace(s.enrollmentToken) != "" && !matchesEnrollmentToken(presented, s.enrollmentToken) {
		return ""
	}
	value := make([]byte, 24)
	if _, err := rand.Read(value); err != nil {
		return ""
	}
	token := hex.EncodeToString(value)
	s.mu.Lock()
	agent = s.agents[agentID]
	agent.AuthToken = token
	agent.CredentialReset = false
	agent.ID = agentID
	s.agents[agentID] = agent
	s.mu.Unlock()
	s.saveStore()
	return token
}

func (s *Server) handleReverseResult(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var result agentgateway.CommandResult
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, reverseResultMaxBytes)).Decode(&result); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if result.ProtocolVersion != agentgateway.ProtocolVersionV1 || result.AgentID == "" || result.CommandID == "" {
		http.Error(w, "invalid reverse command result", http.StatusBadRequest)
		return
	}
	if !s.authorizeReverseAgent(result.AgentID, result.AuthToken) {
		http.Error(w, "invalid Agent credential", http.StatusUnauthorized)
		return
	}
	s.mu.Lock()
	session, active := s.reverseSessions[result.AgentID]
	responseChannel := s.reversePending[result.CommandID]
	if active && session.ID == result.SessionID {
		session.LastSeen = time.Now()
	}
	s.mu.Unlock()
	if !active || session.ID != result.SessionID {
		http.Error(w, "stale reverse session", http.StatusConflict)
		return
	}
	s.clearReverseInFlightCommand(session, result.CommandID)
	if responseChannel == nil {
		http.Error(w, "command is no longer pending", http.StatusGone)
		return
	}
	select {
	case responseChannel <- result:
		writeJSON(w, map[string]any{"ok": true})
	default:
		http.Error(w, "command result already delivered", http.StatusConflict)
	}
}

func (s *Server) ackReverseCommand(session *reverseSession, commandID string) {
	if session == nil || strings.TrimSpace(commandID) == "" {
		return
	}
	s.clearReverseInFlightCommand(session, commandID)
}

func (s *Server) reverseInFlightCommand(session *reverseSession) *agentgateway.Command {
	s.mu.Lock()
	defer s.mu.Unlock()
	if session == nil || session.InFlight == nil {
		return nil
	}
	if !session.InFlight.ExpiresAt.IsZero() && time.Now().After(session.InFlight.ExpiresAt) {
		session.InFlight = nil
		return nil
	}
	command := *session.InFlight
	return &command
}

func (s *Server) setReverseInFlightCommand(session *reverseSession, command agentgateway.Command) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if session != nil {
		copyCommand := command
		session.InFlight = &copyCommand
	}
}

func (s *Server) clearReverseInFlightCommand(session *reverseSession, commandID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if session != nil && session.InFlight != nil && session.InFlight.ID == commandID {
		session.InFlight = nil
	}
}

func (s *Server) authorizeReverseAgent(agentID, authToken string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	enrollmentToken := strings.TrimSpace(s.enrollmentToken)
	agent, exists := s.agents[agentID]
	if exists && agent.CredentialReset {
		// An administrator explicitly cleared this one Agent's credential via
		// handleReverseCredentialReset (only reachable when no enrollment token
		// is configured -- see that handler). Allow exactly this Agent ID to
		// re-enroll with any token on its next poll, without reopening
		// enrollment for every other unknown agent_id.
		return true
	}
	if !exists || strings.TrimSpace(agent.AuthToken) == "" {
		// No dedicated credential on file for this Agent ID yet, so this is
		// effectively a first-time enrollment (new Agent, or a stored record that
		// never received a token). It can only proceed with a matching
		// enrollment token.
		//
		// This used to default-allow whenever the Manager had no enrollment
		// token configured, or whenever the stored record's AuthToken happened
		// to be empty -- either condition let any caller who knew or guessed an
		// agent_id register as that Agent. Reverse-transport Agents are minted a
		// dedicated token on their very first successful poll (see
		// issueReverseToken), so in normal operation AuthToken is only empty
		// before that first poll; requiring the enrollment token there is the
		// intended gate, not a regression.
		return matchesEnrollmentToken(authToken, enrollmentToken)
	}
	return agent.AuthToken == strings.TrimSpace(authToken)
}

func (s *Server) touchReverseSession(agentID, requestedSessionID string) *reverseSession {
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.reverseSessions[agentID]
	if current != nil && requestedSessionID != "" && current.ID == requestedSessionID {
		current.LastSeen = time.Now()
		return current
	}
	generation := int64(1)
	if current != nil {
		generation = current.Generation + 1
	}
	session := &reverseSession{
		ID:         randomReverseID("session"),
		AgentID:    agentID,
		Generation: generation,
		Commands:   make(chan agentgateway.Command, 8),
		LastSeen:   time.Now(),
	}
	s.reverseSessions[agentID] = session
	return session
}

func (s *Server) upsertReverseSnapshot(agentID, authToken string, session *reverseSession, snapshot map[string]any) {
	data, _ := json.Marshal(snapshot)
	var incoming Agent
	_ = json.Unmarshal(data, &incoming)
	incoming.ID = agentID
	incoming.BaseURL = "reverse://" + agentID
	incoming.Transport = "reverse"
	incoming.Status = "online"
	incoming.LastSeen = time.Now()
	incoming.HealthFailures = 0
	incoming.LastError = ""
	incoming.SessionID = session.ID
	incoming.SessionGeneration = session.Generation
	incoming.DisplayName = normalizeLegacyAgentDisplayName(incoming.DisplayName)
	if incoming.Name == "" {
		incoming.Name = agentID
	}
	_, hasCapabilities := snapshot["capabilities"]
	s.mu.Lock()
	if existing, exists := s.agents[agentID]; exists {
		if _, hasPort := snapshot["agent_port"]; !hasPort {
			incoming.AgentPort = existing.AgentPort
		}
		if existing.DisplayName != "" && !isLegacyAgentDisplayName(existing.DisplayName) {
			incoming.DisplayName = existing.DisplayName
		}
		if len(existing.AllowedRoles) > 0 {
			incoming.AllowedRoles = append([]string(nil), existing.AllowedRoles...)
		}
		if existing.Labels != nil {
			incoming.Labels = cloneLabels(existing.Labels)
		}
		if existing.AuthToken != "" {
			incoming.AuthToken = existing.AuthToken
		}
		// Identity-only cold-start polls omit health-derived fields (including
		// capabilities). Keep the last observed values instead of zeroing them
		// so the GUI does not lose roles/capabilities between full snapshots.
		if !hasCapabilities {
			preserveReverseHealthFields(&existing, &incoming)
		}
	}
	if incoming.AuthToken == "" {
		incoming.AuthToken = strings.TrimSpace(authToken)
	}
	s.applyBundleUpdateState(&incoming)
	shouldPersist := true
	if existing, exists := s.agents[agentID]; exists {
		shouldPersist = !reflect.DeepEqual(persistentReverseAgent(existing), persistentReverseAgent(incoming))
	}
	s.agents[agentID] = incoming
	s.mu.Unlock()
	if shouldPersist {
		s.saveStore()
	}
}

func preserveReverseHealthFields(existing, incoming *Agent) {
	incoming.Capabilities = append([]string(nil), existing.Capabilities...)
	if existing.CapabilityStatus != nil {
		incoming.CapabilityStatus = make(map[string]any, len(existing.CapabilityStatus))
		for key, value := range existing.CapabilityStatus {
			incoming.CapabilityStatus[key] = value
		}
	}
	incoming.BundleRevision = existing.BundleRevision
	incoming.BundleBuiltAt = existing.BundleBuiltAt
	incoming.Iperf3Available = existing.Iperf3Available
	incoming.Iperf3Version = existing.Iperf3Version
	incoming.Iperf3Path = existing.Iperf3Path
	incoming.Iperf3Source = existing.Iperf3Source
	incoming.Iperf3Error = existing.Iperf3Error
	incoming.CategrafAvailable = existing.CategrafAvailable
	incoming.CategrafPath = existing.CategrafPath
	incoming.CategrafFingerprint = existing.CategrafFingerprint
	incoming.CategrafError = existing.CategrafError
	incoming.PID = existing.PID
	incoming.OS = existing.OS
	incoming.Arch = existing.Arch
	incoming.CPUNum = existing.CPUNum
	incoming.Goroutines = existing.Goroutines
	incoming.UptimeSec = existing.UptimeSec
	incoming.MemAllocMB = existing.MemAllocMB
	incoming.MemSysMB = existing.MemSysMB
	incoming.HostMetrics = existing.HostMetrics
	incoming.Capacity = existing.Capacity
	incoming.AgentValidity = existing.AgentValidity
	incoming.JobsTotal = existing.JobsTotal
	incoming.JobsRunning = existing.JobsRunning
	incoming.BusinessLoader = existing.BusinessLoader
	incoming.BusinessLoaderPath = existing.BusinessLoaderPath
	incoming.NamespaceBusinessPool = existing.NamespaceBusinessPool
	incoming.ClientRuntime = existing.ClientRuntime
	incoming.WGLoader = existing.WGLoader
	incoming.WGCmdPath = existing.WGCmdPath
	incoming.WGCmdError = existing.WGCmdError
	incoming.WGLoaderPath = existing.WGLoaderPath
	incoming.MixedJourney = existing.MixedJourney
	incoming.RealBusiness = existing.RealBusiness
	incoming.NamespaceMode = existing.NamespaceMode
	incoming.IPCmdPath = existing.IPCmdPath
	incoming.IPCmdError = existing.IPCmdError
}

func persistentReverseAgent(agent Agent) Agent {
	agent.Status = ""
	agent.LastSeen = time.Time{}
	agent.LastError = ""
	agent.HealthFailures = 0
	agent.DiskUsage = ""
	agent.PID = 0
	agent.Goroutines = 0
	agent.UptimeSec = 0
	agent.MemAllocMB = 0
	agent.MemSysMB = 0
	agent.HostMetrics = nil
	agent.Capacity = nil
	agent.AgentValidity = nil
	agent.JobsTotal = 0
	agent.JobsRunning = 0
	agent.CapabilityStatus = nil
	agent.SessionID = ""
	agent.SessionGeneration = 0
	return agent
}

func cloneLabels(values map[string]string) map[string]string {
	result := make(map[string]string, len(values))
	for key, value := range values {
		result[key] = value
	}
	return result
}
