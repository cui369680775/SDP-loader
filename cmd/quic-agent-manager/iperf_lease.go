package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type iperfLease struct {
	AgentID   string    `json:"agent_id"`
	Port      int       `json:"port"`
	JobID     string    `json:"job_id,omitempty"`
	ExpiresAt time.Time `json:"expires_at"`
}

var iperfJobPath = regexp.MustCompile(`/api/tunnel/iperf3/([^/]+)/stop`)

func (s *Server) prepareIperfRequest(agent Agent, requestPath string, body []byte) ([]byte, *iperfLease, error) {
	if !strings.HasSuffix(strings.TrimSuffix(requestPath, "?"), "/api/tunnel/iperf3/server/start") {
		return body, nil, nil
	}
	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		return body, nil, err
	}
	port := intFromAny(payload["port"])
	if port == 0 {
		port = s.nextIperfPort(agent.ID)
	}
	if port < 1024 || port > 65535 {
		return body, nil, fmt.Errorf("iperf3 server port must be between 1024 and 65535")
	}
	lease := iperfLease{AgentID: agent.ID, Port: port, ExpiresAt: time.Now().Add(2 * time.Hour)}
	key := iperfLeaseKey(agent.ID, port)
	s.mu.Lock()
	if current, exists := s.iperfLeases[key]; exists && current.ExpiresAt.After(time.Now()) {
		s.mu.Unlock()
		return body, nil, fmt.Errorf("iperf3 server port %d is already leased by Agent %s", port, agent.ID)
	}
	if s.iperfLeases == nil {
		s.iperfLeases = map[string]iperfLease{}
	}
	s.iperfLeases[key] = lease
	s.mu.Unlock()
	payload["port"] = port
	updated, err := json.Marshal(payload)
	if err != nil {
		s.releaseIperfLease(lease)
		return body, nil, err
	}
	return updated, &lease, nil
}

func (s *Server) commitIperfLease(lease *iperfLease, response []byte) {
	if lease == nil {
		return
	}
	var started struct {
		JobID string `json:"job_id"`
	}
	if json.Unmarshal(response, &started) == nil {
		lease.JobID = strings.TrimSpace(started.JobID)
	}
	s.mu.Lock()
	s.iperfLeases[iperfLeaseKey(lease.AgentID, lease.Port)] = *lease
	s.mu.Unlock()
}

func (s *Server) releaseIperfLease(lease iperfLease) {
	s.mu.Lock()
	delete(s.iperfLeases, iperfLeaseKey(lease.AgentID, lease.Port))
	s.mu.Unlock()
}

func (s *Server) releaseIperfJob(agentID, jobID string) {
	s.mu.Lock()
	for key, lease := range s.iperfLeases {
		if lease.AgentID == agentID && lease.JobID == jobID {
			delete(s.iperfLeases, key)
		}
	}
	s.mu.Unlock()
}

func (s *Server) nextIperfPort(agentID string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	for port := 5201; port <= 5299; port++ {
		lease, exists := s.iperfLeases[iperfLeaseKey(agentID, port)]
		if !exists || !lease.ExpiresAt.After(time.Now()) {
			return port
		}
	}
	return 0
}

func iperfLeaseKey(agentID string, port int) string { return agentID + ":" + strconv.Itoa(port) }

func intFromAny(value any) int {
	switch item := value.(type) {
	case int:
		return item
	case float64:
		return int(item)
	case json.Number:
		parsed, _ := item.Int64()
		return int(parsed)
	case string:
		parsed, _ := strconv.Atoi(strings.TrimSpace(item))
		return parsed
	default:
		return 0
	}
}

func (s *Server) prepareIperfStop(agent Agent, requestPath string) {
	matches := iperfJobPath.FindStringSubmatch(requestPath)
	if len(matches) == 2 {
		s.releaseIperfJob(agent.ID, matches[1])
	}
}

func iperfLeaseStatusCode(lease *iperfLease, response dispatchedAgentResponse) int {
	if lease == nil {
		return response.StatusCode
	}
	if response.StatusCode == http.StatusOK || response.StatusCode == http.StatusCreated {
		return response.StatusCode
	}
	return response.StatusCode
}
