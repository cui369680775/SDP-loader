package main

import (
	"encoding/json"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// LocalAgentID is the stable id of the Agent running on the Manager host.
//
// The Manager starts that Agent itself (handleEnsureLocalAgent) and talks to
// it over loopback, so it never registers through /api/agent/register. It is
// still a full load generator: on a single-node deployment it is the only one,
// and operators need to pick it in the pressure-test and special-test pages.
const LocalAgentID = "local"

const defaultLocalAgentPort = 60442

// localAgentSummary builds the same Agent shape a registered Agent has from
// the local Agent's /health payload. hostHint is the Host header the operator
// used, which is the address they will recognise as "this node".
func (s *Server) localAgentSummary(hostHint string) (Agent, bool) {
	health := s.localAgentHealthInfo()
	if len(health) == 0 {
		return Agent{}, false
	}
	raw, err := json.Marshal(health)
	if err != nil {
		return Agent{}, false
	}
	var agent Agent
	if err := json.Unmarshal(raw, &agent); err != nil {
		return Agent{}, false
	}
	agent.ID = LocalAgentID
	display := strings.TrimSpace(agent.DisplayName)
	if display == "" {
		display = strings.TrimSpace(agent.Name)
	}
	if display == "" {
		display = localAgentHostname()
	}
	if display == "" {
		display = "本机"
	}
	name := display + "（本机）"
	if custom := s.localAgentName(); custom != "" {
		name = custom
	}
	// The GUI prefers display_name over name; setting only one made a renamed
	// node snap back to the Agent's own hostname on the next refresh.
	agent.Name = name
	agent.DisplayName = name
	agent.Host = preferredLocalHost(hostHint)
	agent.BaseURL = s.localAgentURL
	if agent.AgentPort <= 0 {
		agent.AgentPort = localAgentPort(s.localAgentListen)
	}
	agent.Status = "online"
	agent.LastSeen = time.Now().UTC()
	agent.Transport = "local"
	agent.Local = true
	// The local binary ships with the Manager bundle. "Update this Agent"
	// would overwrite the running bundle with itself, so it has no meaning.
	agent.UpdateAvailable = false
	agent.BundleMismatch = false
	agent.BundleMismatchReason = ""
	return agent, true
}

func localAgentHostname() string {
	host, err := os.Hostname()
	host = strings.TrimSpace(host)
	if err != nil {
		return ""
	}
	return host
}

// preferredLocalHost prefers the address the operator actually connected to.
// Only when that is loopback (desktop GUI, local curl) does it fall back to
// scanning interfaces.
func preferredLocalHost(requestHost string) string {
	host := strings.TrimSpace(requestHost)
	if parsed, _, err := net.SplitHostPort(host); err == nil {
		host = parsed
	}
	host = strings.Trim(host, "[]")
	if ip := net.ParseIP(host); ip != nil && !ip.IsLoopback() && !ip.IsUnspecified() {
		return ip.String()
	}
	if host != "" && !strings.EqualFold(host, "localhost") && !strings.EqualFold(host, "127.0.0.1") {
		return host
	}
	return primaryLocalIPv4()
}

func primaryLocalIPv4() string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return "127.0.0.1"
	}
	fallback := ""
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		name := strings.ToLower(iface.Name)
		virtual := strings.HasPrefix(name, "docker") || strings.HasPrefix(name, "veth") ||
			strings.HasPrefix(name, "br-") || strings.HasPrefix(name, "virbr") ||
			strings.HasPrefix(name, "tun") || strings.HasPrefix(name, "tap") ||
			strings.HasPrefix(name, "wg")
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, addr := range addrs {
			var ip net.IP
			switch value := addr.(type) {
			case *net.IPNet:
				ip = value.IP
			case *net.IPAddr:
				ip = value.IP
			}
			if ip == nil || ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsUnspecified() {
				continue
			}
			v4 := ip.To4()
			if v4 == nil {
				continue
			}
			if virtual {
				if fallback == "" {
					fallback = v4.String()
				}
				continue
			}
			return v4.String()
		}
	}
	if fallback != "" {
		return fallback
	}
	return "127.0.0.1"
}

// localAgentPort reads the port out of a listen address such as ":18080" or
// "127.0.0.1:18080".
func localAgentPort(listen string) int {
	listen = strings.TrimSpace(listen)
	if idx := strings.LastIndex(listen, ":"); idx >= 0 {
		if port, err := strconv.Atoi(strings.TrimSpace(listen[idx+1:])); err == nil && port > 0 {
			return port
		}
	}
	return defaultLocalAgentPort
}

func (s *Server) localAgentMetaPath() string {
	return filepath.Join(s.localWorkDir, "local-agent.json")
}

func (s *Server) loadLocalAgentName() {
	raw, err := os.ReadFile(s.localAgentMetaPath())
	if err != nil {
		return
	}
	var meta struct {
		Name string `json:"name"`
	}
	if json.Unmarshal(raw, &meta) != nil {
		return
	}
	s.localNameMu.Lock()
	s.localName = strings.TrimSpace(meta.Name)
	s.localNameMu.Unlock()
}

func (s *Server) localAgentName() string {
	s.localNameMu.RLock()
	defer s.localNameMu.RUnlock()
	return s.localName
}

func (s *Server) setLocalAgentName(name string) error {
	name = strings.TrimSpace(name)
	if name == "" {
		return fmt.Errorf("display name is empty")
	}
	raw, err := json.MarshalIndent(struct {
		Name string `json:"name"`
	}{Name: name}, "", "  ")
	if err != nil {
		return err
	}
	if err := writeFileAtomic(s.localAgentMetaPath(), append(raw, '\n'), 0o600); err != nil {
		return err
	}
	s.localNameMu.Lock()
	s.localName = name
	s.localNameMu.Unlock()
	return nil
}
