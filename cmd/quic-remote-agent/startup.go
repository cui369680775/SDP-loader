package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"quic-loader/internal/agentconfig"
)

type agentStartupOptions struct {
	ConfigPath string
	Config     agentconfig.Config
	// LicensePath is the -license override; empty means the license sits next
	// to ConfigPath so one file drop covers the host.
	LicensePath string
}

func parseAgentStartupOptions(args []string, output io.Writer) (agentStartupOptions, error) {
	configPath := agentconfig.PathFromArgs(args)
	cfg, found, err := agentconfig.Load(configPath)
	if err != nil {
		return agentStartupOptions{}, err
	}
	managerURL := ""
	if len(cfg.Manager.URLs) > 0 {
		managerURL = cfg.Manager.URLs[0]
	}

	fs := flag.NewFlagSet("quic-remote-agent", flag.ContinueOnError)
	fs.SetOutput(output)
	fs.Usage = func() {
		_, _ = fmt.Fprintln(output, `quic-remote-agent - SDP pressure-test Agent runtime

Usage:
  quic-remote-agent [options]

Recommended:
  quic-remote-agent -config /etc/sdp-perf-agent/agent.yaml

The Agent is a long-running service. Test operators should use sdp-perf instead
of composing loader arguments here. Command-line options below remain available
for local development and compatibility; explicit options override the config.

Connection modes:
  direct   Manager reaches the Agent listen address.
  reverse  Agent polls an outbound HTTPS Manager endpoint; no inbound Agent port
           is required for Manager control.

Examples:
  quic-remote-agent -config /etc/sdp-perf-agent/agent.yaml
  quic-remote-agent -manager-url https://manager.example.com -transport reverse

Options:`)
		fs.PrintDefaults()
	}

	configFlag := fs.String("config", configPath, "Agent YAML/JSON config path")
	listen := fs.String("listen", cfg.Listen, "local diagnostics/API listen address")
	loaderBin := fs.String("loader-bin", cfg.Binaries.Loader, "compatibility override: quic-loader binary")
	businessLoaderBin := fs.String("business-loader-bin", cfg.Binaries.BusinessLoader, "compatibility override: business-loader binary")
	seedLoaderBin := fs.String("seed-loader-bin", cfg.Binaries.SeedLoader, "compatibility override: seed-loader binary")
	wgLoaderBin := fs.String("wg-loader-bin", cfg.Binaries.WGLoader, "compatibility override: wg-loader binary")
	workDir := fs.String("work-dir", cfg.WorkDir, "Agent jobs, cache and local state directory")
	iperf3Bin := fs.String("iperf3-bin", cfg.Binaries.Iperf3, "optional iperf3 binary; defaults to bundled binary then PATH")
	categrafBin := fs.String("categraf-bin", cfg.Binaries.Categraf, "optional Categraf binary for local resource collection")
	managerURLFlag := fs.String("manager-url", managerURL, "Manager base URL; prefer manager.urls in config")
	transport := fs.String("transport", cfg.Manager.Transport, "Manager transport: direct or reverse")
	publicURL := fs.String("public-url", cfg.PublicURL, "direct mode public Agent URL advertised to Manager")
	agentName := fs.String("agent-name", cfg.DisplayName, "Agent display name")
	authToken := fs.String("auth-token", cfg.Manager.AuthToken, "legacy shared token; prefer protected config or environment provisioning")
	licensePath := fs.String("license", "", "license file path (default: license.dat in the config directory)")
	if err := fs.Parse(args); err != nil {
		return agentStartupOptions{}, err
	}

	configPath = strings.TrimSpace(*configFlag)
	if configPath == "" {
		return agentStartupOptions{}, errors.New("config path cannot be empty")
	}
	cfg.Listen = strings.TrimSpace(*listen)
	cfg.WorkDir = strings.TrimSpace(*workDir)
	cfg.PublicURL = strings.TrimRight(strings.TrimSpace(*publicURL), "/")
	cfg.DisplayName = strings.TrimSpace(*agentName)
	cfg.Manager.Transport = strings.ToLower(strings.TrimSpace(*transport))
	cfg.Manager.AuthToken = strings.TrimSpace(*authToken)
	if value := strings.TrimRight(strings.TrimSpace(*managerURLFlag), "/"); value != "" {
		cfg.Manager.URLs = prependUnique(value, cfg.Manager.URLs)
	}
	cfg.Binaries.Loader = strings.TrimSpace(*loaderBin)
	cfg.Binaries.BusinessLoader = strings.TrimSpace(*businessLoaderBin)
	cfg.Binaries.SeedLoader = strings.TrimSpace(*seedLoaderBin)
	cfg.Binaries.WGLoader = strings.TrimSpace(*wgLoaderBin)
	cfg.Binaries.Iperf3 = strings.TrimSpace(*iperf3Bin)
	cfg.Binaries.Categraf = strings.TrimSpace(*categrafBin)
	if err := cfg.Validate(); err != nil {
		return agentStartupOptions{}, err
	}
	if err := agentconfig.EnsureIdentity(configPath, &cfg); err != nil {
		if found {
			return agentStartupOptions{}, err
		}
		fallback := filepath.Join(cfg.WorkDir, "agent.yaml")
		if fallbackErr := agentconfig.EnsureIdentity(fallback, &cfg); fallbackErr != nil {
			return agentStartupOptions{}, fmt.Errorf("persist Agent identity to %s: %w; fallback %s: %v", configPath, err, fallback, fallbackErr)
		}
		configPath = fallback
	}
	if cfg.DisplayName == "" {
		hostname, _ := os.Hostname()
		cfg.DisplayName = defaultAgentDisplayName(hostname, cfg.AgentID)
		if err := agentconfig.Save(configPath, cfg); err != nil {
			return agentStartupOptions{}, fmt.Errorf("persist default Agent display name: %w", err)
		}
	}
	return agentStartupOptions{ConfigPath: configPath, Config: cfg, LicensePath: strings.TrimSpace(*licensePath)}, nil
}

func defaultAgentDisplayName(hostname, agentID string) string {
	hostname = strings.TrimSpace(hostname)
	if strings.HasPrefix(strings.ToLower(hostname), "jmeter-") {
		hostname = hostname[len("jmeter-"):]
	}
	hostname = strings.TrimSpace(hostname)
	if hostname == "" {
		id := strings.TrimSpace(agentID)
		if len(id) > 8 {
			id = id[len(id)-8:]
		}
		hostname = id
	}
	if hostname == "" {
		hostname = "local"
	}
	return "sdp-agent-" + hostname
}

func prependUnique(value string, values []string) []string {
	value = normalizeManagerURL(value)
	result := []string{value}
	for _, item := range values {
		item = normalizeManagerURL(item)
		if item != "" && item != value {
			result = append(result, item)
		}
	}
	return result
}

func normalizeManagerURL(value string) string {
	value = strings.TrimRight(strings.TrimSpace(value), "/")
	if value != "" && !strings.HasPrefix(value, "http://") && !strings.HasPrefix(value, "https://") {
		value = "https://" + value
	}
	return value
}
