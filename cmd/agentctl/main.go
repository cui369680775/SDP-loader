package main

import (
	"crypto/tls"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"

	"quic-loader/internal/agentconfig"
)

const usageText = `agentctl - manage one installed SDP pressure-test Agent

Usage:
  agentctl [global options] <command> [arguments]

Commands:
  status                     Show identity, connection mode and local health
  diagnose                   Validate config, binaries, local health and Manager
  manager test [url]         Test outbound access to a Manager
  manager set <url>          Atomically make URL the primary Manager address
  roles show                 Show roles allowed by local configuration
  config validate            Validate the Agent configuration
  config show                Print redacted effective configuration
  service <action>           Start, stop or restart the Agent service

Global options:
  -config <path>             Agent YAML/JSON config path
  -h, --help                 Show this help

Examples:
  agentctl status
  agentctl manager test https://manager.example.com
  sudo agentctl manager set https://new-manager.example.com
  sudo agentctl service restart

Credentials are never printed. Manager changes preserve the stable agent_id.`

func main() {
	if err := run(os.Args[1:], os.Stdout, os.Stderr); err != nil {
		_, _ = fmt.Fprintln(os.Stderr, "agentctl:", err)
		os.Exit(1)
	}
}

func run(args []string, stdout, stderr io.Writer) error {
	configPath := agentconfig.PathFromArgs(args)
	fs := flag.NewFlagSet("agentctl", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() { _, _ = fmt.Fprintln(stdout, usageText) }
	configFlag := fs.String("config", configPath, "Agent config path")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return nil
		}
		return err
	}
	remaining := fs.Args()
	if len(remaining) == 0 || remaining[0] == "help" {
		_, _ = fmt.Fprintln(stdout, usageText)
		return nil
	}
	cfg, found, err := agentconfig.Load(*configFlag)
	if err != nil {
		return err
	}
	if !found {
		return fmt.Errorf("Agent config not found: %s", *configFlag)
	}

	switch remaining[0] {
	case "status":
		return printStatus(stdout, cfg)
	case "diagnose":
		return diagnose(stdout, cfg)
	case "manager":
		return managerCommand(stdout, *configFlag, cfg, remaining[1:])
	case "roles":
		if len(remaining) != 2 || remaining[1] != "show" {
			return errors.New("usage: agentctl roles show")
		}
		for _, role := range cfg.AllowedRoles {
			_, _ = fmt.Fprintln(stdout, role)
		}
		return nil
	case "config":
		return configCommand(stdout, cfg, remaining[1:])
	case "service":
		return serviceCommand(stdout, remaining[1:])
	default:
		return fmt.Errorf("unknown command %q; run agentctl -h", remaining[0])
	}
}

func printStatus(output io.Writer, cfg agentconfig.Config) error {
	health, healthErr := fetchJSON(localHealthURL(cfg), cfg.Manager.InsecureSkipVerify, 2*time.Second)
	agentID := cfg.AgentID
	if healthErr == nil && strings.TrimSpace(agentID) == "" {
		candidate := strings.TrimSpace(fmt.Sprintf("%v", health["agent_id"]))
		if candidate != "" && candidate != "<nil>" {
			agentID = candidate
		}
	}
	_, _ = fmt.Fprintf(output, "Agent ID:       %s\n", agentID)
	_, _ = fmt.Fprintf(output, "Display name:   %s\n", cfg.DisplayName)
	_, _ = fmt.Fprintf(output, "Transport:      %s\n", cfg.Manager.Transport)
	_, _ = fmt.Fprintf(output, "Manager:        %s\n", primaryManager(cfg))
	_, _ = fmt.Fprintf(output, "Listen:         %s\n", cfg.Listen)
	if healthErr != nil {
		_, _ = fmt.Fprintf(output, "Local health:   unavailable (%v)\n", healthErr)
		return nil
	}
	_, _ = fmt.Fprintf(output, "Local health:   ok (version=%v, running_jobs=%v)\n", health["version"], health["jobs_running"])
	return nil
}

func diagnose(output io.Writer, cfg agentconfig.Config) error {
	checks := []struct {
		name string
		err  error
	}{
		{name: "config", err: cfg.Validate()},
		{name: "quic-loader", err: fileRequired(cfg.Binaries.Loader)},
		{name: "local Agent", err: endpointRequired(localHealthURL(cfg), cfg.Manager.InsecureSkipVerify, 2*time.Second)},
	}
	if manager := primaryManager(cfg); manager != "-" {
		checks = append(checks, struct {
			name string
			err  error
		}{name: "Manager", err: endpointRequired(strings.TrimRight(manager, "/")+"/api/health", cfg.Manager.InsecureSkipVerify, 5*time.Second)})
	}
	failed := false
	for _, check := range checks {
		if check.err != nil {
			failed = true
			_, _ = fmt.Fprintf(output, "FAIL  %-16s %v\n", check.name, check.err)
		} else {
			_, _ = fmt.Fprintf(output, "OK    %s\n", check.name)
		}
	}
	if failed {
		return errors.New("one or more diagnostics failed")
	}
	return nil
}

func managerCommand(output io.Writer, configPath string, cfg agentconfig.Config, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: agentctl manager <test|set> [url]")
	}
	switch args[0] {
	case "test":
		manager := primaryManager(cfg)
		if len(args) > 1 {
			manager = normalizeURL(args[1])
		}
		if manager == "-" {
			return errors.New("Manager URL is required")
		}
		started := time.Now()
		data, err := fetchJSON(strings.TrimRight(manager, "/")+"/api/health", cfg.Manager.InsecureSkipVerify, 8*time.Second)
		if err != nil {
			return err
		}
		_, _ = fmt.Fprintf(output, "Manager reachable: %s (%s, %d ms)\n", manager, data["status"], time.Since(started).Milliseconds())
		return nil
	case "set":
		if len(args) != 2 {
			return errors.New("usage: agentctl manager set <url>")
		}
		manager := normalizeURL(args[1])
		if manager == "" {
			return errors.New("Manager URL is required")
		}
		cfg.Manager.URLs = prependManager(manager, cfg.Manager.URLs)
		if err := agentconfig.Save(configPath, cfg); err != nil {
			return err
		}
		_, _ = fmt.Fprintf(output, "Primary Manager updated: %s\nAgent ID preserved: %s\nRestart the Agent service to apply immediately.\n", manager, cfg.AgentID)
		return nil
	default:
		return fmt.Errorf("unknown manager command %q", args[0])
	}
}

func configCommand(output io.Writer, cfg agentconfig.Config, args []string) error {
	if len(args) != 1 {
		return errors.New("usage: agentctl config <validate|show>")
	}
	switch args[0] {
	case "validate":
		if err := cfg.Validate(); err != nil {
			return err
		}
		_, _ = fmt.Fprintln(output, "Agent configuration is valid.")
		return nil
	case "show":
		cfg.Manager.AuthToken = redact(cfg.Manager.AuthToken)
		cfg.Manager.EnrollmentToken = redact(cfg.Manager.EnrollmentToken)
		data, _ := json.MarshalIndent(cfg, "", "  ")
		_, _ = fmt.Fprintln(output, string(data))
		return nil
	default:
		return fmt.Errorf("unknown config command %q", args[0])
	}
}

func serviceCommand(output io.Writer, args []string) error {
	if len(args) != 1 || (args[0] != "start" && args[0] != "stop" && args[0] != "restart") {
		return errors.New("usage: agentctl service <start|stop|restart>")
	}
	var command *exec.Cmd
	if runtime.GOOS == "windows" {
		if args[0] == "restart" {
			stop := exec.Command("sc.exe", "stop", "sdp-perf-agent")
			_, _ = stop.CombinedOutput()
			command = exec.Command("sc.exe", "start", "sdp-perf-agent")
		} else {
			command = exec.Command("sc.exe", args[0], "sdp-perf-agent")
		}
	} else {
		command = exec.Command("systemctl", args[0], "sdp-perf-agent")
	}
	data, err := command.CombinedOutput()
	if len(data) > 0 {
		_, _ = output.Write(data)
	}
	if err != nil {
		return err
	}
	_, _ = fmt.Fprintf(output, "Agent service %s completed.\n", args[0])
	return nil
}

func localHealthURL(cfg agentconfig.Config) string {
	host, port, err := net.SplitHostPort(cfg.Listen)
	if err != nil {
		if strings.HasPrefix(cfg.Listen, ":") {
			return "http://127.0.0.1" + cfg.Listen + "/health"
		}
		return "http://127.0.0.1:60442/health"
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(host, port) + "/health"
}

func endpointRequired(endpoint string, insecure bool, timeout time.Duration) error {
	_, err := fetchJSON(endpoint, insecure, timeout)
	return err
}

func fetchJSON(endpoint string, insecure bool, timeout time.Duration) (map[string]any, error) {
	client := &http.Client{Timeout: timeout, Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: insecure}}} //nolint:gosec // Explicit test-environment option.
	response, err := client.Get(endpoint)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("HTTP %d", response.StatusCode)
	}
	var data map[string]any
	if err := json.NewDecoder(response.Body).Decode(&data); err != nil {
		return nil, err
	}
	return data, nil
}

func fileRequired(path string) error {
	if strings.TrimSpace(path) == "" {
		return errors.New("path is empty")
	}
	_, err := os.Stat(path)
	return err
}

func primaryManager(cfg agentconfig.Config) string {
	if len(cfg.Manager.URLs) == 0 {
		return "-"
	}
	return cfg.Manager.URLs[0]
}

func normalizeURL(value string) string {
	value = strings.TrimRight(strings.TrimSpace(value), "/")
	if value != "" && !strings.HasPrefix(value, "http://") && !strings.HasPrefix(value, "https://") {
		value = "https://" + value
	}
	return value
}

func prependManager(value string, existing []string) []string {
	value = normalizeURL(value)
	result := []string{value}
	for _, item := range existing {
		item = normalizeURL(item)
		if item != "" && item != value {
			result = append(result, item)
		}
	}
	return result
}

func redact(value string) string {
	if value == "" {
		return ""
	}
	return "***"
}
