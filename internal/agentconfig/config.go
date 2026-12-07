package agentconfig

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"gopkg.in/yaml.v3"
)

const SchemaVersionV1 = "sdp-agent/v1"

const (
	TransportDirect  = "direct"
	TransportReverse = "reverse"
)

type Config struct {
	SchemaVersion string            `json:"schema_version" yaml:"schema_version"`
	AgentID       string            `json:"agent_id" yaml:"agent_id"`
	DisplayName   string            `json:"display_name,omitempty" yaml:"display_name,omitempty"`
	Listen        string            `json:"listen" yaml:"listen"`
	PublicURL     string            `json:"public_url,omitempty" yaml:"public_url,omitempty"`
	WorkDir       string            `json:"work_dir" yaml:"work_dir"`
	Manager       ManagerConfig     `json:"manager" yaml:"manager"`
	Binaries      BinaryConfig      `json:"binaries" yaml:"binaries"`
	AllowedRoles  []string          `json:"allowed_roles,omitempty" yaml:"allowed_roles,omitempty"`
	Labels        map[string]string `json:"labels,omitempty" yaml:"labels,omitempty"`
}

type ManagerConfig struct {
	URLs               []string `json:"urls,omitempty" yaml:"urls,omitempty"`
	Transport          string   `json:"transport" yaml:"transport"`
	AuthToken          string   `json:"auth_token,omitempty" yaml:"auth_token,omitempty"`
	EnrollmentToken    string   `json:"enrollment_token,omitempty" yaml:"enrollment_token,omitempty"`
	InsecureSkipVerify bool     `json:"insecure_skip_verify,omitempty" yaml:"insecure_skip_verify,omitempty"`
}

type BinaryConfig struct {
	Loader         string `json:"loader" yaml:"loader"`
	BusinessLoader string `json:"business_loader" yaml:"business_loader"`
	SeedLoader     string `json:"seed_loader" yaml:"seed_loader"`
	WGLoader       string `json:"wg_loader" yaml:"wg_loader"`
	WireGuardGo    string `json:"wireguard_go,omitempty" yaml:"wireguard_go,omitempty"`
	Iperf3         string `json:"iperf3,omitempty" yaml:"iperf3,omitempty"`
	Categraf       string `json:"categraf,omitempty" yaml:"categraf,omitempty"`
}

// DefaultListenAddress is the Agent's local listener. In reverse mode the
// Manager drives the Agent over the outbound session and this port only serves
// the local health probe, so the value is about picking a port that is not
// already taken by ordinary software: 18080 is claimed by cAdvisor on the SDP
// business nodes, and by a long list of unrelated tools elsewhere.
const DefaultListenAddress = ":60442"

func Default() Config {
	return Config{
		SchemaVersion: SchemaVersionV1,
		Listen:        DefaultListenAddress,
		WorkDir:       "./remote-jobs",
		Manager: ManagerConfig{
			Transport: TransportDirect,
		},
		Binaries: BinaryConfig{
			Loader:         "./quic-loader",
			BusinessLoader: "./business-loader",
			SeedLoader:     "./seed-loader",
			WGLoader:       "./wg-loader",
			WireGuardGo:    "./wireguard-go",
		},
		AllowedRoles: []string{"load_generator", "network_client", "network_server"},
		Labels:       map[string]string{},
	}
}

func DefaultPath() string {
	if value := strings.TrimSpace(os.Getenv("SDP_AGENT_CONFIG")); value != "" {
		return value
	}
	if runtime.GOOS == "windows" {
		if base := strings.TrimSpace(os.Getenv("ProgramData")); base != "" {
			return filepath.Join(base, "sdp-perf-agent", "agent.yaml")
		}
		return filepath.Join(".", "agent.yaml")
	}
	return "/etc/sdp-perf-agent/agent.yaml"
}

func PathFromArgs(args []string) string {
	for index, arg := range args {
		if arg == "-config" || arg == "--config" {
			if index+1 < len(args) {
				return strings.TrimSpace(args[index+1])
			}
		}
		if strings.HasPrefix(arg, "-config=") {
			return strings.TrimSpace(strings.TrimPrefix(arg, "-config="))
		}
		if strings.HasPrefix(arg, "--config=") {
			return strings.TrimSpace(strings.TrimPrefix(arg, "--config="))
		}
	}
	return DefaultPath()
}

func Load(path string) (Config, bool, error) {
	cfg := Default()
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return cfg, false, nil
	}
	if err != nil {
		return Config{}, false, err
	}
	if err := yaml.Unmarshal(data, &cfg); err != nil {
		return Config{}, true, fmt.Errorf("parse Agent config %s: %w", path, err)
	}
	normalize(&cfg)
	if err := cfg.Validate(); err != nil {
		return Config{}, true, fmt.Errorf("validate Agent config %s: %w", path, err)
	}
	return cfg, true, nil
}

func (c Config) Validate() error {
	if c.SchemaVersion != SchemaVersionV1 {
		return fmt.Errorf("unsupported schema_version %q", c.SchemaVersion)
	}
	if strings.TrimSpace(c.Listen) == "" {
		return errors.New("listen is required")
	}
	if strings.TrimSpace(c.WorkDir) == "" {
		return errors.New("work_dir is required")
	}
	switch c.Manager.Transport {
	case TransportDirect, TransportReverse:
	default:
		return fmt.Errorf("manager.transport must be %q or %q", TransportDirect, TransportReverse)
	}
	if c.Manager.Transport == TransportReverse && len(c.Manager.URLs) == 0 {
		return errors.New("manager.urls is required for reverse transport")
	}
	seenRoles := map[string]struct{}{}
	for _, role := range c.AllowedRoles {
		role = strings.TrimSpace(role)
		if role == "" {
			return errors.New("allowed_roles contains an empty role")
		}
		if _, exists := seenRoles[role]; exists {
			return fmt.Errorf("allowed_roles contains duplicate %q", role)
		}
		seenRoles[role] = struct{}{}
	}
	return nil
}

func EnsureIdentity(path string, cfg *Config) error {
	if strings.TrimSpace(cfg.AgentID) != "" {
		return nil
	}
	random := make([]byte, 16)
	if _, err := rand.Read(random); err != nil {
		return fmt.Errorf("generate Agent identity: %w", err)
	}
	cfg.AgentID = "agt-" + hex.EncodeToString(random)
	return Save(path, *cfg)
}

func Save(path string, cfg Config) error {
	normalize(&cfg)
	if err := cfg.Validate(); err != nil {
		return err
	}
	data, err := yaml.Marshal(cfg)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	temp, err := os.CreateTemp(filepath.Dir(path), ".agent-*.yaml")
	if err != nil {
		return err
	}
	tempPath := temp.Name()
	defer os.Remove(tempPath)
	if err := temp.Chmod(0o600); err != nil {
		_ = temp.Close()
		return err
	}
	if _, err := temp.Write(data); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Sync(); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	return os.Rename(tempPath, path)
}

func normalize(cfg *Config) {
	if strings.TrimSpace(cfg.SchemaVersion) == "" {
		cfg.SchemaVersion = SchemaVersionV1
	}
	cfg.AgentID = strings.TrimSpace(cfg.AgentID)
	cfg.DisplayName = strings.TrimSpace(cfg.DisplayName)
	cfg.Listen = strings.TrimSpace(cfg.Listen)
	cfg.PublicURL = strings.TrimRight(strings.TrimSpace(cfg.PublicURL), "/")
	cfg.WorkDir = strings.TrimSpace(cfg.WorkDir)
	cfg.Manager.Transport = strings.ToLower(strings.TrimSpace(cfg.Manager.Transport))
	if cfg.Manager.Transport == "" {
		cfg.Manager.Transport = TransportDirect
	}
	urls := make([]string, 0, len(cfg.Manager.URLs))
	seenURLs := map[string]struct{}{}
	for _, value := range cfg.Manager.URLs {
		value = strings.TrimRight(strings.TrimSpace(value), "/")
		if value == "" {
			continue
		}
		if !strings.HasPrefix(value, "http://") && !strings.HasPrefix(value, "https://") {
			value = "https://" + value
		}
		if _, exists := seenURLs[value]; exists {
			continue
		}
		seenURLs[value] = struct{}{}
		urls = append(urls, value)
	}
	cfg.Manager.URLs = urls
	roles := make([]string, 0, len(cfg.AllowedRoles))
	for _, role := range cfg.AllowedRoles {
		if role = strings.TrimSpace(role); role != "" {
			roles = append(roles, role)
		}
	}
	cfg.AllowedRoles = roles
	if cfg.Labels == nil {
		cfg.Labels = map[string]string{}
	}
}
