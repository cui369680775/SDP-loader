package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"quic-loader/internal/contract"
)

// environmentConfig is the deployment half of the measurement contract: which
// machines are under test and which Agents generate pressure.
//
// It lives in a file rather than in contract.go because both lists change with
// every deployment. Shipping yesterday's hosts as "the contract" is what made
// the assistant probe retired servers.
type environmentConfig struct {
	Environments []contract.Environment `json:"environments"`
	LoadAgents   []string               `json:"load_agents"`
}

func (s *Server) environmentConfigPath() string {
	if strings.TrimSpace(s.localWorkDir) == "" {
		return ""
	}
	return filepath.Join(s.localWorkDir, "environments.json")
}

// loadEnvironmentConfig applies the saved deployment to the contract.
//
// A missing or unreadable file leaves both lists EMPTY on purpose: an
// unconfigured install must report "not configured", never a built-in host.
func (s *Server) loadEnvironmentConfig() {
	path := s.environmentConfigPath()
	if path == "" {
		s.applyLiveContract(nil)
		return
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		s.applyLiveContract(nil)
		return
	}
	var cfg environmentConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		s.applyLiveContract(nil)
		return
	}
	s.applyLiveContract(cfg.Environments)
}

// applyLiveContract publishes the SUT list together with the load Agents that
// exist right now.
//
// Load Agents are derived, not configured: every online Agent that can
// generate traffic and is not itself a system under test. A new Agent therefore
// becomes a load generator the moment it registers, with no per-project file to
// edit.
func (s *Server) applyLiveContract(environments []contract.Environment) {
	contract.Configure(s.enrichEnvironments(environments), s.deriveLoadAgents(environments))
}

// enrichEnvironments fills CPU/memory from the Agent's own host metrics when
// the system under test is also a registered Agent.
//
// The GUI only knows an address and a port, so without this the contract and
// every report would show blank hardware lines. Operator-supplied values are
// never overwritten, and a host that is not an Agent stays blank.
func (s *Server) enrichEnvironments(environments []contract.Environment) []contract.Environment {
	if len(environments) == 0 {
		return nil
	}
	out := make([]contract.Environment, len(environments))
	copy(out, environments)
	s.mu.Lock()
	agents := make([]Agent, 0, len(s.agents))
	for _, agent := range s.agents {
		agents = append(agents, agent)
	}
	s.mu.Unlock()
	for i := range out {
		if out[i].CPU != "" && out[i].Mem != "" {
			continue
		}
		for _, agent := range agents {
			if !strings.EqualFold(strings.TrimSpace(agent.Host), strings.TrimSpace(out[i].Host)) {
				continue
			}
			if out[i].CPU == "" && agent.CPUNum > 0 {
				out[i].CPU = fmt.Sprintf("%dC", agent.CPUNum)
			}
			if out[i].Mem == "" {
				if gb := memoryTotalGB(agent.HostMetrics); gb > 0 {
					out[i].Mem = fmt.Sprintf("%.1f GB", gb)
				}
			}
			break
		}
	}
	return out
}

// memoryTotalGB reads memory_total_bytes from a host-metrics payload that came
// over JSON (float64) or was built in Go (int64 / int / json.Number).
func memoryTotalGB(metrics map[string]any) float64 {
	if metrics == nil {
		return 0
	}
	switch value := metrics["memory_total_bytes"].(type) {
	case float64:
		return value / 1e9
	case float32:
		return float64(value) / 1e9
	case int64:
		return float64(value) / 1e9
	case int:
		return float64(value) / 1e9
	case json.Number:
		parsed, err := value.Float64()
		if err != nil {
			return 0
		}
		return parsed / 1e9
	default:
		return 0
	}
}

func (s *Server) deriveLoadAgents(environments []contract.Environment) []string {
	sut := make(map[string]bool, len(environments))
	for _, environment := range environments {
		if host := strings.TrimSpace(environment.Host); host != "" {
			sut[host] = true
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	hosts := make([]string, 0, len(s.agents))
	for _, agent := range s.agents {
		host := strings.TrimSpace(agent.Host)
		if agent.Status != "online" || host == "" || sut[host] {
			continue
		}
		if !agentCanGenerateLoad(agent) {
			continue
		}
		hosts = append(hosts, host)
	}
	sort.Strings(hosts)
	return hosts
}

func agentCanGenerateLoad(agent Agent) bool {
	if agent.BusinessLoader || agent.WGLoader || agent.NamespaceMode {
		return true
	}
	return strings.TrimSpace(agent.ClientRuntime) != ""
}

// saveEnvironmentConfig validates, persists and applies a new deployment.
func (s *Server) saveEnvironmentConfig(cfg environmentConfig) error {
	path := s.environmentConfigPath()
	if path == "" {
		return fmt.Errorf("工作目录未配置，无法保存环境清单")
	}
	seenID := map[string]bool{}
	seenHost := map[string]bool{}
	for i := range cfg.Environments {
		env := &cfg.Environments[i]
		env.ID = strings.TrimSpace(env.ID)
		env.Host = strings.TrimSpace(env.Host)
		if env.ID == "" || env.Host == "" {
			return fmt.Errorf("环境 #%d 缺少 id 或 host", i+1)
		}
		if env.Port <= 0 {
			env.Port = 60001
		}
		if strings.TrimSpace(env.WGEndpoint) == "" {
			env.WGEndpoint = fmt.Sprintf("%s:%d", env.Host, env.Port+1)
		}
		if seenID[env.ID] {
			return fmt.Errorf("环境 id 重复：%s", env.ID)
		}
		if seenHost[env.Host] {
			return fmt.Errorf("环境 host 重复：%s", env.Host)
		}
		seenID[env.ID] = true
		seenHost[env.Host] = true
	}
	// Load Agents are derived from the live registry; an operator-supplied list
	// is accepted but ignored, so one project cannot pin another project's
	// machines.
	cfg.LoadAgents = nil
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	encoded, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	if err := writeFileAtomic(path, encoded, 0o644); err != nil {
		return err
	}
	s.applyLiveContract(cfg.Environments)
	return nil
}

// handleContractEnvironments lets the GUI (or an operator with curl) set the
// deployment without editing JSON by hand. GET reports what is in force.
func (s *Server) handleContractEnvironments(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	switch r.Method {
	case http.MethodGet:
		s.applyLiveContract(contract.Environments())
		writeJSON(w, map[string]any{
			"environments": contract.Environments(),
			"load_agents":  contract.LoadAgents(),
			"source":       s.environmentConfigPath(),
		})
	case http.MethodPost:
		var cfg environmentConfig
		if err := json.NewDecoder(r.Body).Decode(&cfg); err != nil {
			writeJSONStatus(w, http.StatusBadRequest, map[string]any{
				"error": "INVALID_REQUEST", "message": err.Error(),
			})
			return
		}
		if err := s.saveEnvironmentConfig(cfg); err != nil {
			writeJSONStatus(w, http.StatusBadRequest, map[string]any{
				"error": "INVALID_CONFIG", "message": err.Error(),
			})
			return
		}
		writeJSON(w, map[string]any{
			"ok":           true,
			"environments": contract.Environments(),
			"load_agents":  contract.LoadAgents(),
		})
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}
