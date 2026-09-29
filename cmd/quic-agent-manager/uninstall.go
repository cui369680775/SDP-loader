package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"
)

// handleAgentUninstall takes one Agent off a test host (service, binaries,
// config, WireGuard namespaces) and only then drops it from the store, so a
// failed uninstall keeps its record and can be retried.
func (s *Server) handleAgentUninstall(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req struct {
		ID string `json:"id"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		return
	}
	id := strings.TrimSpace(req.ID)
	if id == "" {
		http.Error(w, "missing id", http.StatusBadRequest)
		return
	}

	s.mu.Lock()
	agent, ok := s.agents[id]
	s.mu.Unlock()
	if !ok {
		http.Error(w, "agent not found", http.StatusNotFound)
		return
	}
	if s.isLocalAgent(agent) {
		http.Error(w, "这是 Manager 自带的本地 Agent，不能卸载；如需从列表移除请使用「删除」", http.StatusBadRequest)
		return
	}

	method, steps, err := s.uninstallRemoteAgent(agent)
	if err != nil {
		// 现场可能只清了一半，保留记录让用户能重试，而不是先把它藏起来。
		http.Error(w, fmt.Sprintf("卸载失败：%s", err), http.StatusBadGateway)
		return
	}

	steps = append(steps, fmt.Sprintf("已通过 %s 完成卸载", methodLabel(method)))
	if strings.EqualFold(strings.TrimSpace(agent.Transport), "ssh_tunnel") {
		// SSH 隧道型 Agent：远端已经清干净，本机这条隧道也一起收掉，
		// 否则它会一直挂在 Manager 上等待一个不再存在的端口。
		if s.stopSSHTunnel(agent.ID) {
			steps = append(steps, "已断开本机的 SSH 隧道")
		}
	}

	s.mu.Lock()
	delete(s.agents, id)
	delete(s.reverseSessions, id)
	s.mu.Unlock()
	s.saveStore()

	writeJSON(w, map[string]any{"ok": true, "method": method, "steps": steps, "removed": id})
}

func methodLabel(method string) string {
	if method == "ssh" {
		return "SSH 远程卸载"
	}
	return "Agent 自清理"
}

// isLocalAgent reports whether the record points at the Agent the Manager
// itself spawns: its files sit next to the Manager binary, so removing them
// would take the Manager down.
func (s *Server) isLocalAgent(agent Agent) bool {
	if strings.TrimSpace(agent.ID) == "local" {
		return true
	}
	base := strings.TrimRight(strings.TrimSpace(agent.BaseURL), "/")
	return base != "" && strings.EqualFold(base, strings.TrimRight(strings.TrimSpace(s.localAgentURL), "/"))
}

// uninstallRemoteAgent prefers SSH: it works even when the Agent is offline,
// runs as root on the target and can remove the systemd unit file. Agents
// installed without SSH credentials on file fall back to asking the Agent to
// clean itself up, which knows its own config and working directory.
func (s *Server) uninstallRemoteAgent(agent Agent) (string, []string, error) {
	steps := []string{}
	failures := []string{}

	if strings.TrimSpace(agent.SSHHost) != "" && strings.TrimSpace(agent.SSHUser) != "" {
		client, err := sshDialFromRequest(sshRequestFromAgent(agent))
		if err != nil {
			failures = append(failures, fmt.Sprintf("SSH 连接失败：%v", err))
		} else {
			installDir, dirErr := resolveSSHInstallDir(client, agent.SSHInstallDir)
			if dirErr != nil {
				_ = client.Close()
				failures = append(failures, fmt.Sprintf("解析安装目录失败：%v", dirErr))
			} else {
				out, runErr := runSSHCommand(client, agentUninstallScript(installDir))
				_ = client.Close()
				steps = append(steps, fmt.Sprintf("已通过 SSH 执行卸载脚本（安装目录 %s）", installDir))
				if tail := lastNonEmptyLine(out); tail != "" {
					steps = append(steps, "脚本输出："+tail)
				}
				switch {
				case runErr != nil:
					failures = append(failures, fmt.Sprintf("SSH 卸载脚本失败：%v", runErr))
				case strings.Contains(out, "UNINSTALL_FAILED"):
					failures = append(failures, "SSH 卸载脚本报告未清理干净，详见脚本输出")
				default:
					return "ssh", steps, nil
				}
			}
		}
	} else {
		failures = append(failures, "未保存 SSH 凭据")
	}

	// SSH 不可用时让 Agent 自清理；它最清楚自己的配置与工作目录。超时给到
	// 30s：清理要同步执行完才会回报结果，测试目录大时删除本身就需要时间。
	response, err := s.dispatchAgentRequest(agent, http.MethodPost, "/api/self/uninstall",
		map[string]string{"Content-Type": "application/json"}, []byte(`{"confirm":"uninstall"}`), 30*time.Second)
	if err != nil {
		failures = append(failures, fmt.Sprintf("Agent 自清理失败：%v", err))
	} else if response.StatusCode != http.StatusOK {
		failures = append(failures, fmt.Sprintf("Agent 自清理返回 HTTP %d：%s", response.StatusCode, strings.TrimSpace(string(response.Body))))
	} else {
		var payload struct {
			OK       bool     `json:"ok"`
			Steps    []string `json:"steps"`
			Failures []string `json:"failures"`
			Message  string   `json:"message"`
		}
		if unmarshalErr := json.Unmarshal(response.Body, &payload); unmarshalErr != nil {
			failures = append(failures, fmt.Sprintf("解析 Agent 自清理结果失败：%v", unmarshalErr))
		} else {
			if payload.Message != "" {
				steps = append(steps, payload.Message)
			}
			steps = append(steps, payload.Steps...)
			if !payload.OK {
				failures = append(failures, strings.Join(payload.Failures, "；"))
			} else {
				return "self", steps, nil
			}
		}
	}

	return "", steps, fmt.Errorf("%s", strings.Join(failures, "；"))
}

// agentUninstallScript mirrors scripts/uninstall.sh. Two details matter:
//
//   - the process pattern is built at runtime ("${D%/}/") so the script's own
//     command line never matches it and pkill cannot kill the SSH session;
//   - every removal is guarded (an Agent install marker, an allow-list of
//     roots), because this runs as root on someone else's machine.
func agentUninstallScript(installDir string) string {
	quotedDir := shellQuote(strings.TrimSpace(installDir))
	return strings.Join([]string{
		"# SDP 压测 Agent 卸载（由 Manager 下发）",
		fmt.Sprintf("D=%s", quotedDir),
		"systemctl disable --now sdp-perf-agent >/dev/null 2>&1 || true",
		`if [ -f "$D/agent.pid" ]; then kill "$(cat "$D/agent.pid" 2>/dev/null)" 2>/dev/null || true; fi`,
		`PAT="${D%/}/"`,
		`pkill -f "$PAT" 2>/dev/null || true`,
		"sleep 1",
		`if [ -f "$D/quic-remote-agent" ] || [ -f "$D/quic-remote-agent.exe" ] || [ -f "$D/manifest.json" ]; then`,
		`  case "$D" in ""|/|/opt|/usr|/usr/local|/home|/etc|/var|"$HOME") echo "UNINSTALL_FAILED unsafe install dir: $D"; exit 0 ;; esac`,
		`  rm -rf "$D" || true`,
		"fi",
		`if [ -f /etc/sdp-perf-agent/agent.yaml ]; then rm -rf /etc/sdp-perf-agent || true; fi`,
		"rm -f /etc/systemd/system/sdp-perf-agent.service || true",
		"systemctl daemon-reload >/dev/null 2>&1 || true",
		`if command -v ip >/dev/null 2>&1; then`,
		`  for ns in $(ip netns list 2>/dev/null | awk '$1 ~ /^sdp-client-/ {print $1}'); do ip netns delete "$ns" >/dev/null 2>&1 || true; done`,
		"fi",
		`if [ -d "$D" ]; then echo "UNINSTALL_FAILED install dir remains: $D"; else echo "UNINSTALL_DONE"; fi`,
	}, "\n")
}

func lastNonEmptyLine(text string) string {
	lines := strings.Split(strings.TrimSpace(text), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		if line := strings.TrimSpace(lines[i]); line != "" {
			return line
		}
	}
	return ""
}
