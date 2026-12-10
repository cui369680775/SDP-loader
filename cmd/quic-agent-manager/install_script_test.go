package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestInstallScriptIncludesNetworkDependencyInstall(t *testing.T) {
	server := &Server{bundleDir: t.TempDir()}
	req := httptest.NewRequest(http.MethodGet, "http://manager.local:18081/api/bundle/install.sh", nil)
	rec := httptest.NewRecorder()

	server.handleInstallScript(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200, got %d", rec.Code)
	}
	script := rec.Body.String()
	for _, want := range []string{
		"MANAGER_URL='http://manager.local:18081'",
		"quic-remote-agent agentctl quic-loader business-loader seed-loader wg-loader",
		"/api/bundle/$file",
		"iperf3 samples/users_base_info.csv",
		`bash "$TMP_DIR/install-agent.sh"`,
		"--manager-url \"$MANAGER_URL\"",
		"--mode \"${SDP_AGENT_MODE:-reverse}\"",
		`"${INSTALL_ARGS[@]}"`,
	} {
		if !strings.Contains(script, want) {
			t.Fatalf("install script missing %q\nscript:\n%s", want, script)
		}
	}
	if strings.Contains(script, "%!") {
		t.Fatalf("install script contains fmt formatting error: %s", script)
	}
}

// 离线包里的 install.sh 被 build-linux-bundle.ps1 写死了构建机地址；如果不按赋值行
// 整体替换，管道安装就会把目标机注册到构建机上，而不是提供脚本的这台 Manager。
func TestOneClickInstallerRebakesBundledManagerDefault(t *testing.T) {
	bundleDir := t.TempDir()
	bundled := "#!/usr/bin/env bash\n" +
		"DEFAULT_MANAGER_URL=\"http://172.11.3.16:18081\"\n" +
		"DEFAULT_TOKEN=\"sdp-perf-token-2026\"\n"
	if err := os.WriteFile(filepath.Join(bundleDir, "install.sh"), []byte(bundled), 0o644); err != nil {
		t.Fatal(err)
	}
	server := &Server{bundleDir: bundleDir, enrollmentToken: "enroll-secret"}
	rec := httptest.NewRecorder()

	server.handleBundleOneClickInstaller(rec, httptest.NewRequest(http.MethodGet, "http://manager.local:18081/api/bundle/install.sh", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200, got %d", rec.Code)
	}
	script := rec.Body.String()
	if strings.Contains(script, "172.11.3.16") {
		t.Fatalf("served script still advertises the build machine:\n%s", script)
	}
	if !strings.Contains(script, "DEFAULT_MANAGER_URL='http://manager.local:18081'") {
		t.Fatalf("served script does not default to the serving Manager:\n%s", script)
	}
	if !strings.Contains(script, "DEFAULT_TOKEN='enroll-secret'") {
		t.Fatalf("served script did not carry the enrollment token:\n%s", script)
	}
}

// A bundle built by an ANSI-decoding step keeps valid UTF-8 bytes but loses
// its Chinese text, and the resulting shell quoting error only surfaces as
// "self update FAILED with exit code 2" on the node. Serve the generated
// installer instead of a script bash cannot parse.
func TestOneClickInstallerFallsBackWhenBundledScriptIsReencoded(t *testing.T) {
	bundleDir := t.TempDir()
	corrupted := "#!/usr/bin/env bash\n" +
		"read -r -p \"璇疯緭鍏?Manager 鎺у埗涓績鍦板潃 (渚嬪 http://172.11.3.16:18081): \" input_url\n"
	if err := os.WriteFile(filepath.Join(bundleDir, "install.sh"), []byte(corrupted), 0o644); err != nil {
		t.Fatal(err)
	}
	server := &Server{bundleDir: bundleDir}
	rec := httptest.NewRecorder()

	server.handleBundleOneClickInstaller(rec, httptest.NewRequest(http.MethodGet, "http://manager.local:18081/api/bundle/install.sh", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200, got %d", rec.Code)
	}
	script := rec.Body.String()
	if strings.Contains(script, "璇疯緭鍏") {
		t.Fatalf("corrupted bundle script must not be served:\n%s", script)
	}
	if !strings.Contains(script, "MANAGER_URL='http://manager.local:18081'") {
		t.Fatalf("expected the generated installer fallback:\n%s", script)
	}
}

func TestOneClickInstallScriptBootstrapsWhenPiped(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "scripts", "install.sh"))
	if err != nil {
		t.Fatal(err)
	}
	script := string(data)
	for _, want := range []string{
		`if [ -z "${BASH_SOURCE[0]:-}" ] || [ ! -f "$ROOT/install-agent.sh" ]; then`,
		`BOOTSTRAP_BASE="${MANAGER_URL:-$DEFAULT_MANAGER_URL}"`,
		"command -v curl",
		`BOOTSTRAP_DIR="$(mktemp -d)"`,
		`trap 'rm -rf "$BOOTSTRAP_DIR"' EXIT`,
		`"$BOOTSTRAP_BASE/api/bundle/bootstrap.sh"`,
		`bash "$BOOTSTRAP_DIR/bootstrap.sh" --manager-url "$MANAGER_URL" --mode "$MODE" "${EXTRA_ARGS[@]}"`,
		`"$ROOT/install-agent.sh" --manager-url "$MANAGER_URL" --mode "$MODE"`,
	} {
		if !strings.Contains(script, want) {
			t.Fatalf("one-click install script missing %q", want)
		}
	}
	if strings.Contains(script, "%!") {
		t.Fatalf("one-click install script contains fmt formatting error: %s", script)
	}
}

func TestAgentInstallerVerifiesOnlyInstalledBundleFiles(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "scripts", "install-agent.sh"))
	if err != nil {
		t.Fatal(err)
	}
	script := string(data)
	if strings.Contains(script, "sha256sum -c SHA256SUMS") {
		t.Fatal("Agent installer must not verify unrelated Manager/RPM entries from the full bundle checksum file")
	}
	for _, want := range []string{
		"AGENT_BUNDLE_FILES=(quic-remote-agent agentctl quic-loader business-loader seed-loader wg-loader wireguard-go install-agent.sh manifest.json)",
		"verify_bundle_file \"$file\"",
		"verify_bundle_file iperf3",
		"SHA256SUMS is missing required Agent file",
		"Agent starting; waiting for local health...",
		"grep -q '^Local health:   ok'",
		"Agent did not become healthy within 20 seconds.",
		"journalctl -u sdp-perf-agent -n 50 --no-pager",
		"Agent installed and healthy.",
		"assets/wireguard-compat/wireguard-linux-compat-1.0.20220627.tar.xz",
		"WIREGUARD_COMPAT_FILES",
		"$INSTALL_DIR/wireguard-compat",
		"cleanup_managed_categraf()",
		"$INSTALL_DIR/remote-jobs/categraf",
		"pgrep -f --",
		"KillMode=control-group",
	} {
		if !strings.Contains(script, want) {
			t.Fatalf("Agent installer checksum scope missing %q", want)
		}
	}
}

func TestAgentInstallerUserModeSkipsSudoSteps(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "scripts", "install-agent.sh"))
	if err != nil {
		t.Fatal(err)
	}
	script := string(data)
	for _, want := range []string{
		"--user-mode",
		"USER_MODE=1",
		`INSTALL_DIR="$HOME/quic-remote"`,
		`CONFIG_PATH="$INSTALL_DIR/agent.yaml"`,
		"User mode: skipping system package install (no sudo)",
		"User mode: skipping kernel tuning (requires sudo)",
		// The supervisor replaced a bare nohup: a crashed Agent used to stay
		// offline until someone logged in. Assert the supervisor contract
		// instead of the old single-shot launch line.
		`"\$DIR/quic-remote-agent" -config "$CONFIG_PATH"`,
		"while true; do",
		"sleep 5",
		`nohup "$INSTALL_DIR/run-agent.sh"`,
		`echo "$!" > "$INSTALL_DIR/agent.pid"`,
		"pkill -P",
		"restart-agent.sh",
		"@reboot $INSTALL_DIR/restart-agent.sh",
		"WireGuard namespace clients and kernel tuning require a sudo install",
		"--listen <addr>",
		`printf 'listen: "%s"\n' "$LISTEN"`,
	} {
		if !strings.Contains(script, want) {
			t.Fatalf("Agent installer user mode missing %q", want)
		}
	}
}

// A re-install over an existing config used to keep every key, so --listen and
// --name were silently ignored on exactly the hosts that need them: a node
// whose default 18080 is taken kept crash-looping on bind, and cloned machines
// kept one identical display name.
func TestAgentInstallerReinstallAppliesListenAndName(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "scripts", "install-agent.sh"))
	if err != nil {
		t.Fatal(err)
	}
	script := string(data)
	for _, want := range []string{
		"LISTEN_EXPLICIT=1",
		"NAME_EXPLICIT=1",
		`if [ "$LISTEN_EXPLICIT" = 1 ] || [ "$NAME_EXPLICIT" = 1 ]; then`,
		"wrote_listen",
		"wrote_name",
		"Agent listen address set to $LISTEN",
		"Agent display name set to $AGENT_NAME",
		"Existing Agent id and credentials kept",
		"--listen must be a host:port address",
	} {
		if !strings.Contains(script, want) {
			t.Fatalf("Agent installer re-install rewrite missing %q", want)
		}
	}
	// The rewrite has to happen before agentctl sets the manager URL, otherwise
	// the config that gets validated is the one with the old listen address.
	branch := strings.Index(script, `if [ "$LISTEN_EXPLICIT" = 1 ] || [ "$NAME_EXPLICIT" = 1 ]; then`)
	managerSet := strings.Index(script, `manager set "$MANAGER_URL"`)
	if branch < 0 || managerSet < 0 || branch > managerSet {
		t.Fatalf("re-install rewrite must precede agentctl manager set (branch=%d managerSet=%d)", branch, managerSet)
	}
}

// The shipped installer default must stay off 18080: cAdvisor publishes that
// port on every SDP business node, so a default install there can never bind.
func TestAgentInstallerDefaultListenAvoids18080(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "scripts", "install-agent.sh"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), `LISTEN=":60442"`) {
		t.Fatalf("install-agent.sh default listen is not :60442")
	}
}

func TestBundleRevisionTracksOnlyInstalledAgentRuntime(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "scripts", "build-linux-bundle.ps1"))
	if err != nil {
		t.Fatal(err)
	}
	script := string(data)
	for _, want := range []string{
		`$revisionFileNames = @("quic-loader", "business-loader", "seed-loader", "wg-loader", "wireguard-go", "quic-remote-agent", "agentctl", "assets\categraf-v0.5.17-linux-amd64.tar.gz", "assets\categraf-v0.5.17-linux-arm64.tar.gz")`,
		`$revisionFileNames += "iperf3"`,
		`foreach ($name in ($revisionFileNames | Sort-Object))`,
	} {
		if !strings.Contains(script, want) {
			t.Fatalf("Agent runtime revision scope missing %q", want)
		}
	}
}

func TestAgentVersionMarksOlderAgentForUpdate(t *testing.T) {
	bundleDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(bundleDir, "manifest.json"), []byte(`{"bundle_revision":"new-build"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	server := &Server{bundleDir: bundleDir}

	older := Agent{Version: "0.4.48", BundleRevision: "current-build"}
	server.applyBundleUpdateState(&older)
	if !older.UpdateAvailable {
		t.Fatal("expected older bundle revision to require an update")
	}
	legacy := Agent{Version: "0.6.0", BundleRevision: "current-build"}
	server.applyBundleUpdateState(&legacy)
	if !legacy.UpdateAvailable {
		t.Fatalf("expected previous release version 0.6.0 to require update to %s", expectedLocalAgentVersion)
	}

	current := Agent{Version: expectedLocalAgentVersion, BundleRevision: "different-build"}
	server.applyBundleUpdateState(&current)
	// 策略变更（0.6.6 事故复盘）：旧断言曾要求"同版本不同构建仍算最新、修订不影响
	// 更新状态"，导致版本号未 bump 期间的旧构建 Agent 恒显已最新、更新按钮被禁用，
	// 修复只在新包生效的假象。现在同版本异构建必须要求更新并打 bundle_mismatch。
	if !current.UpdateAvailable {
		t.Fatal("expected matching semantic version with a different build revision to require an update")
	}
	if !current.BundleMismatch {
		t.Fatal("expected matching semantic version with a different build revision to be flagged as bundle mismatch")
	}

	versionParts := strings.Split(expectedLocalAgentVersion, ".")
	patchVersion, err := strconv.Atoi(versionParts[len(versionParts)-1])
	if err != nil {
		t.Fatalf("invalid expected Agent version %q: %v", expectedLocalAgentVersion, err)
	}
	versionParts[len(versionParts)-1] = strconv.Itoa(patchVersion + 1)
	newer := Agent{Version: strings.Join(versionParts, "."), BundleRevision: "older-build"}
	server.applyBundleUpdateState(&newer)
	if newer.UpdateAvailable {
		t.Fatal("expected a newer Agent version to remain current regardless of bundle revision")
	}
	if newer.BundleMismatch {
		t.Fatal("expected a newer Agent version not to be blocked by revision diagnostics")
	}
}

func TestAgentVersionAtLeastAcceptsVPrefixAndMissingPatch(t *testing.T) {
	cases := []struct {
		actual   string
		expected string
		want     bool
	}{
		{actual: "v0.5.43", expected: "0.5.43", want: true},
		{actual: "0.5.43.1", expected: "0.5.43", want: true},
		{actual: "0.5.43.999", expected: "0.5.43.1", want: true},
		{actual: "0.5.43", expected: "0.5.43.1", want: true},
		{actual: "0.5.42", expected: "0.5.43", want: false},
	}
	for _, tc := range cases {
		if got := agentVersionAtLeast(tc.actual, tc.expected); got != tc.want {
			t.Errorf("agentVersionAtLeast(%q, %q) = %v, want %v", tc.actual, tc.expected, got, tc.want)
		}
	}
}

func TestProbeAgentHealthKeepsOnlineDuringTransientRestart(t *testing.T) {
	requestCount := 0
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requestCount++
		if requestCount == 1 {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"status":"ok","version":"0.5.44"}`))
			return
		}
		http.Error(w, "restarting", http.StatusServiceUnavailable)
	}))
	defer remote.Close()

	server := &Server{bundleDir: t.TempDir()}
	agent := Agent{ID: "agent-1", BaseURL: remote.URL, Status: "online"}
	agent = server.probeAgentHealth(agent)
	if agent.Status != "online" || agent.HealthFailures != 0 {
		t.Fatalf("initial health = %+v", agent)
	}
	agent = server.probeAgentHealth(agent)
	if agent.Status != "online" || agent.HealthFailures != 1 {
		t.Fatalf("first transient failure = %+v", agent)
	}
	agent = server.probeAgentHealth(agent)
	if agent.Status != "online" || agent.HealthFailures != 2 {
		t.Fatalf("second transient failure = %+v", agent)
	}
	agent = server.probeAgentHealth(agent)
	if agent.Status != "offline" || agent.HealthFailures != 3 {
		t.Fatalf("third failure should mark offline = %+v", agent)
	}
}

func TestProbeReverseAgentHealthAllowsLongPollMargin(t *testing.T) {
	server := &Server{reverseSessions: map[string]*reverseSession{
		"agent-1": {ID: "session-1", LastSeen: time.Now().Add(-60 * time.Second)},
	}}
	agent := server.probeAgentHealth(Agent{ID: "agent-1", BaseURL: "reverse://agent-1", Transport: "reverse"})
	if agent.Status != "online" {
		t.Fatalf("reverse Agent inside heartbeat margin marked %q: %s", agent.Status, agent.LastError)
	}
	server.reverseSessions["agent-1"].LastSeen = time.Now().Add(-reverseSessionStaleAfter - time.Second)
	agent = server.probeAgentHealth(agent)
	if agent.Status != "offline" {
		t.Fatalf("stale reverse Agent marked %q", agent.Status)
	}
}

func TestProbeReverseAgentHealthStartupGracePeriod(t *testing.T) {
	server := &Server{
		startedAt:       time.Now(),
		reverseSessions: map[string]*reverseSession{},
	}
	agent := server.probeAgentHealth(Agent{
		ID:        "agent-1",
		BaseURL:   "reverse://agent-1",
		Transport: "reverse",
		LastSeen:  time.Now().Add(-10 * time.Minute),
		Status:    "online",
	})
	if agent.Status != "connecting" {
		t.Fatalf("expected connecting during startup grace period, got %q", agent.Status)
	}

	// Beyond startup grace period, agent without session should become offline
	server.startedAt = time.Now().Add(-reverseStartupGracePeriod - time.Second)
	agent = server.probeAgentHealth(agent)
	if agent.Status != "offline" {
		t.Fatalf("expected offline after startup grace period, got %q", agent.Status)
	}
}

func TestAgentHealthClientDisablesKeepAlive(t *testing.T) {
	client := newAgentHealthClient()
	transport, ok := client.Transport.(*http.Transport)
	if !ok {
		t.Fatalf("health client transport = %T, want *http.Transport", client.Transport)
	}
	if !transport.DisableKeepAlives {
		t.Fatal("health probes must not retain idle connections across polling cycles")
	}
}

func TestSelfUpdateConnectionDropIsAccepted(t *testing.T) {
	cases := []error{
		errors.New(`Post "http://127.0.0.1:25131/api/self/update": read tcp 127.0.0.1:25209->127.0.0.1:25131: wsarecv: An existing connection was forcibly closed by the remote host.`),
		errors.New("connection reset by peer"),
		errors.New("EOF"),
	}
	for _, err := range cases {
		if !isSelfUpdateConnectionDrop(err) {
			t.Fatalf("expected self update connection drop to be accepted: %v", err)
		}
	}
	if isSelfUpdateConnectionDrop(errors.New("dial tcp 127.0.0.1:25131: connect: connection refused")) {
		t.Fatalf("connection refused before update should not be treated as accepted")
	}
	for _, err := range []error{
		errors.New(`Post "http://127.0.0.1:25131/api/self/update": context deadline exceeded (Client.Timeout exceeded while awaiting headers)`),
		errors.New("i/o timeout while submitting self update"),
	} {
		if !isSelfUpdateRequestTimeout(err) {
			t.Fatalf("expected update timeout to be classified: %v", err)
		}
		if isSelfUpdateConnectionDrop(err) {
			t.Fatalf("request timeout must not be treated as an accepted restart: %v", err)
		}
	}
}

func TestManagerPublicURLForAgentPrefersExplicitURL(t *testing.T) {
	server := &Server{publicURL: "https://manager.example.com:8443/"}
	got := server.managerPublicURLForAgent(Agent{Host: "192.168.91.201", BaseURL: "http://192.168.91.201:18080"}, "127.0.0.1:18081")
	if got != "https://manager.example.com:8443" {
		t.Fatalf("manager public URL = %q, want explicit URL", got)
	}
}

func TestLearnAgentManagerURLUsesAgentPolledURL(t *testing.T) {
	agentHealth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/health" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":           true,
			"manager_urls": []string{"http://1.203.158.118:10025/"},
		})
	}))
	defer agentHealth.Close()

	server := &Server{}
	got := server.learnAgentManagerURL(Agent{ID: "agt-1", BaseURL: agentHealth.URL})
	if got != "http://1.203.158.118:10025" {
		t.Fatalf("learned manager URL = %q, want the URL the Agent polls", got)
	}
}

func TestLearnAgentManagerURLFallsBackWhenAgentUnreachable(t *testing.T) {
	server := &Server{}
	got := server.learnAgentManagerURL(Agent{ID: "agt-1", BaseURL: "http://127.0.0.1:1"})
	if got != "" {
		t.Fatalf("learned manager URL = %q, want empty when the Agent cannot answer", got)
	}
}

func TestLearnAgentManagerURLSkipsBlankEntries(t *testing.T) {
	agentHealth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"manager_urls": []string{"", "   "}})
	}))
	defer agentHealth.Close()

	server := &Server{}
	got := server.learnAgentManagerURL(Agent{ID: "agt-1", BaseURL: agentHealth.URL})
	if got != "" {
		t.Fatalf("learned manager URL = %q, want empty when no usable entry exists", got)
	}
}

func TestManagerURLServesCurrentBundleUsesBuiltInTLSTrust(t *testing.T) {
	manager := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/bundle/manifest" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"bundle_revision": "release-revision"})
	}))
	defer manager.Close()

	server := &Server{
		webTLS:    true,
		bundleDir: writeRevisionManifest(t, "release-revision"),
	}
	if !server.managerURLServesCurrentBundle(manager.URL) {
		t.Fatal("the self-signed built-in Manager URL must be accepted when web TLS is enabled")
	}
}

func TestAgentUpdateRejectsMissingRequiredBundleFiles(t *testing.T) {
	chdirTemp(t)
	server := &Server{
		agents: map[string]Agent{
			"agent-1": {
				ID:        "agent-1",
				BaseURL:   "http://127.0.0.1:1",
				AgentPort: 1,
			},
		},
		bundleDir: t.TempDir(),
	}
	req := httptest.NewRequest(http.MethodPost, "http://manager.local:18081/api/agent/update", strings.NewReader(`{"id":"agent-1"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Host = "manager.local:18081"
	rec := httptest.NewRecorder()

	server.handleAgentUpdate(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected HTTP 400, got %d: %s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	if !strings.Contains(body, "Linux Agent bundle is incomplete") || !strings.Contains(body, "quic-remote-agent") {
		t.Fatalf("expected missing bundle details, got: %s", body)
	}
}

func TestAgentUpdatePreflightMustConfirmReachableCurrentBundle(t *testing.T) {
	bundleDir := t.TempDir()
	// Keep this list in sync with Server.requiredRemoteBundleFiles: the fixture
	// has to contain every file the preflight demands, or the test asserts on
	// the completeness error instead of the behaviour it is checking.
	for _, name := range []string{"quic-remote-agent", "agentctl", "install-agent.sh", "SHA256SUMS", "quic-loader", "business-loader", "seed-loader", "wg-loader", "wireguard-go"} {
		if err := os.WriteFile(filepath.Join(bundleDir, name), []byte(name), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(bundleDir, "manifest.json"), []byte(`{"bundle_revision":"release-revision"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	paths := []string{}
	bodies := map[string]string{}
	currentBundle := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/bundle/manifest" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"bundle_revision":"release-revision"}`))
	}))
	defer currentBundle.Close()
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		var raw []byte
		if r.Body != nil {
			raw, _ = io.ReadAll(r.Body)
		}
		bodies[r.URL.Path] = string(raw)
		switch r.URL.Path {
		case "/health":
			_, _ = w.Write([]byte(`{"ok":true,"manager_urls":["` + currentBundle.URL + `"]}`))
		case "/api/self/update/preflight":
			_, _ = w.Write([]byte(`{"reachable":true,"bundle_version":"` + expectedLocalAgentVersion + `","bundle_revision":"release-revision"}`))
		case "/api/self/update":
			_, _ = w.Write([]byte(`{"job_id":"self-update-1","status":"running"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer remote.Close()

	server := &Server{agents: map[string]Agent{"agent-1": {ID: "agent-1", BaseURL: remote.URL}}, bundleDir: bundleDir}
	req := httptest.NewRequest(http.MethodPost, "http://manager.local:18081/api/agent/update", strings.NewReader(`{"id":"agent-1"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Host = "manager.local:18081"
	rec := httptest.NewRecorder()

	server.handleAgentUpdate(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if len(paths) != 3 || paths[0] != "/health" || paths[1] != "/api/self/update/preflight" || paths[2] != "/api/self/update" {
		t.Fatalf("unexpected agent update request sequence: %v", paths)
	}
	for _, path := range []string{"/api/self/update/preflight", "/api/self/update"} {
		if !strings.Contains(bodies[path], `"manager_url":"`+currentBundle.URL+`"`) {
			t.Fatalf("%s should use the manager URL the Agent itself polls, got body: %s", path, bodies[path])
		}
	}
	for _, want := range []string{`"expected_version":"` + expectedLocalAgentVersion + `"`, `"expected_bundle_revision":"release-revision"`} {
		if !strings.Contains(rec.Body.String(), want) {
			t.Fatalf("response missing %s: %s", want, rec.Body.String())
		}
	}
}

func TestBundleArchiveNameTracksVersionAndArch(t *testing.T) {
	want := "sdp-agent-v" + expectedLocalAgentVersion + "-" + runtime.GOARCH + ".tar.gz"
	if got := bundleArchiveName(); got != want {
		t.Fatalf("bundleArchiveName() = %q, want %q", got, want)
	}
}

func TestBundleFilePathFindsPortableDistBundle(t *testing.T) {
	root := t.TempDir()
	bundleDir := filepath.Join(root, "dist", "quic-remote-bundle-linux-amd64")
	if err := os.MkdirAll(bundleDir, 0o755); err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(bundleDir, "quic-remote-agent")
	if err := os.WriteFile(want, []byte("agent"), 0o755); err != nil {
		t.Fatal(err)
	}
	server := &Server{bundleDir: filepath.Join(root, "missing")}

	got, ok := server.findBundleFileFromBase(root, "quic-remote-agent")
	if !ok {
		t.Fatal("expected portable dist bundle file to be found")
	}
	if got != want {
		t.Fatalf("bundle path = %q, want %q", got, want)
	}
}

func TestBundledCategrafArchiveNeverFallsBackToNetwork(t *testing.T) {
	// findBundleFile also probes dist/quic-remote-bundle-linux-amd64 relative to
	// the working directory, so without an isolated cwd this test finds the real
	// repository asset and the "missing asset" case never triggers.
	chdirTemp(t)
	bundleDir := t.TempDir()
	server := &Server{bundleDir: bundleDir}
	if _, _, err := server.ensureBundledCategrafArchive("amd64"); err == nil || !strings.Contains(err.Error(), "missing assets/") {
		t.Fatalf("missing offline Categraf asset should fail locally, got %v", err)
	}
	assetDir := filepath.Join(bundleDir, "assets")
	if err := os.MkdirAll(assetDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(assetDir, categrafArchives["amd64"].name), []byte("not the approved archive"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, _, err := server.ensureBundledCategrafArchive("amd64"); err == nil || !strings.Contains(err.Error(), "SHA-256 mismatch") {
		t.Fatalf("invalid offline Categraf asset should fail checksum validation, got %v", err)
	}
}

func TestTargetHasCategrafReleaseSkipsRedundantArchiveShipping(t *testing.T) {
	spec := categrafArchives["amd64"]
	fingerprint := spec.sha256[:12]

	cases := []struct {
		name   string
		target Agent
		want   bool
	}{
		{
			name:   "matching fingerprint skips the archive",
			target: Agent{CategrafFingerprint: fingerprint},
			want:   true,
		},
		{
			name:   "uppercase fingerprint still matches",
			target: Agent{CategrafFingerprint: strings.ToUpper(fingerprint)},
			want:   true,
		},
		{
			name:   "older Agent reporting no fingerprint still receives the archive",
			target: Agent{},
			want:   false,
		},
		{
			name:   "different release receives the archive",
			target: Agent{CategrafFingerprint: "0123456789ab"},
			want:   false,
		},
		{
			name:   "a path without a fingerprint is not enough to skip",
			target: Agent{CategrafPath: "/usr/local/bin/categraf"},
			want:   false,
		},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			if got := targetHasCategrafRelease(testCase.target, spec); got != testCase.want {
				t.Fatalf("targetHasCategrafRelease = %v, want %v", got, testCase.want)
			}
		})
	}
}

func TestSanitizeAgentForResponseRemovesCredentials(t *testing.T) {
	agent := Agent{
		ID:            "http://127.0.0.1:20080",
		BaseURL:       "http://127.0.0.1:20080",
		AuthToken:     "agent-token",
		SSHPassword:   "secret-password",
		SSHPrivateKey: "secret-key",
		SSHHost:       "192.0.2.10",
		SSHUser:       "root",
	}

	got := sanitizeAgentForResponse(agent)

	if got.AuthToken != "" || got.SSHPassword != "" || got.SSHPrivateKey != "" {
		t.Fatalf("expected credentials to be removed from response, got auth_token=%q password=%q private_key=%q", got.AuthToken, got.SSHPassword, got.SSHPrivateKey)
	}
	if !got.AuthConfigured {
		t.Fatal("expected auth_configured to remain true after removing the token")
	}
	if got.SSHHost != agent.SSHHost || got.SSHUser != agent.SSHUser {
		t.Fatalf("expected non-sensitive SSH metadata to remain")
	}
}

func TestAgentPolicyUpdatesRolesAndLabels(t *testing.T) {
	server := &Server{
		agents:    map[string]Agent{"agt-1": {ID: "agt-1", BaseURL: "http://127.0.0.1:18080"}},
		storePath: filepath.Join(t.TempDir(), "agents.json"),
		bundleDir: t.TempDir(),
	}
	req := httptest.NewRequest(http.MethodPost, "/api/agent/policy", strings.NewReader(`{"id":"agt-1","allowed_roles":["monitor_collector","network_server"],"labels":{"zone":"shanghai-a"}}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	server.handleAgentPolicy(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("policy update HTTP %d: %s", rec.Code, rec.Body.String())
	}
	got := server.agents["agt-1"]
	if len(got.AllowedRoles) != 2 || got.Labels["zone"] != "shanghai-a" {
		t.Fatalf("unexpected policy: %+v", got)
	}
}

func TestDefaultSSHInstallDirUsesUserHomeForNonRoot(t *testing.T) {
	if got := defaultSSHInstallDir("root"); got != "/opt/quic-remote" {
		t.Fatalf("root default install dir = %q, want /opt/quic-remote", got)
	}
	if got := defaultSSHInstallDir("xindun"); got != "$HOME/quic-remote" {
		t.Fatalf("non-root default install dir = %q, want $HOME/quic-remote", got)
	}
}

func TestNormalizeSSHInstallDir(t *testing.T) {
	home := "/home/xindun"
	cases := []struct {
		name string
		raw  string
		want string
	}{
		{name: "empty uses quic remote under home", raw: "", want: "/home/xindun/quic-remote"},
		{name: "tilde root", raw: "~", want: "/home/xindun"},
		{name: "tilde child", raw: "~/quic-remote", want: "/home/xindun/quic-remote"},
		{name: "home var child", raw: "$HOME/quic-remote", want: "/home/xindun/quic-remote"},
		{name: "braced home var child", raw: "${HOME}/quic-remote", want: "/home/xindun/quic-remote"},
		{name: "relative child", raw: "quic-remote", want: "/home/xindun/quic-remote"},
		{name: "root level absolute preserved", raw: "/quic-remote", want: "/quic-remote"},
		{name: "absolute preserved", raw: "/data/quic-remote", want: "/data/quic-remote"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := normalizeSSHInstallDir(tc.raw, home); got != tc.want {
				t.Fatalf("normalizeSSHInstallDir(%q, %q) = %q, want %q", tc.raw, home, got, tc.want)
			}
		})
	}
}

func TestAgentInstallerPreinstallsBundledCategraf(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "scripts", "install-agent.sh"))
	if err != nil {
		t.Fatal(err)
	}
	script := string(data)
	for _, want := range []string{
		"preinstall_managed_categraf() {",
		`candidates=("$ROOT"/assets/categraf-*-linux-"$arch".tar.gz)`,
		`verify_bundle_file "${asset#"$ROOT/"}"`,
		`release_dir="$work_dir/categraf-managed/package-${sha:0:12}"`,
		`tar -xzf "$asset" -C "$release_dir"`,
		"preinstall_managed_categraf || echo",
		"the Manager will deploy the collector on the first monitoring run",
	} {
		if !strings.Contains(script, want) {
			t.Fatalf("Agent installer Categraf preinstall missing %q", want)
		}
	}
	// The work_dir is read from the agent config, so the config has to be
	// written before the preinstall runs.
	configWritten := strings.Index(script, `chmod 0600 "$CONFIG_PATH"`)
	preinstalled := strings.Index(script, "preinstall_managed_categraf || echo")
	if configWritten < 0 || preinstalled < 0 || preinstalled < configWritten {
		t.Fatalf("Categraf preinstall must run after the config write (config=%d preinstall=%d)", configWritten, preinstalled)
	}
}

func TestRemoteCategrafAssetFileMatchesRemoteArchitecture(t *testing.T) {
	// findBundleFile also probes dist/ relative to the working directory; an
	// isolated cwd keeps the missing-asset cases from resolving the real
	// repository asset.
	chdirTemp(t)
	bundleDir := t.TempDir()
	assetDir := filepath.Join(bundleDir, "assets")
	if err := os.MkdirAll(assetDir, 0o755); err != nil {
		t.Fatal(err)
	}
	amd64Name := categrafArchives["amd64"].name
	if err := os.WriteFile(filepath.Join(assetDir, amd64Name), []byte("archive"), 0o644); err != nil {
		t.Fatal(err)
	}
	server := &Server{bundleDir: bundleDir}

	file, ok := server.remoteCategrafAssetFile("amd64")
	if !ok {
		t.Fatal("expected amd64 offline package to resolve from the bundle")
	}
	if file.SubDir != "assets" || file.RemoteName != amd64Name {
		t.Fatalf("unexpected asset spec: %+v", file)
	}
	if filepath.Base(file.LocalPath) != amd64Name {
		t.Fatalf("asset local path = %q, want file %q", file.LocalPath, amd64Name)
	}
	if _, ok := server.remoteCategrafAssetFile("arm64"); ok {
		t.Fatal("arm64 asset is not bundled, resolution should fail")
	}
	if _, ok := server.remoteCategrafAssetFile("mips"); ok {
		t.Fatal("unsupported architecture should not resolve an asset")
	}
}

// chdirTemp mirrors t.Chdir for a go1.22 module. t.Chdir is go1.24+, and these
// tests read bundle files via relative paths, so the working directory has to
// be restored or later tests in the package break.
func chdirTemp(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	previous, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd: %v", err)
	}
	if err := os.Chdir(dir); err != nil {
		t.Fatalf("chdir %s: %v", dir, err)
	}
	t.Cleanup(func() {
		if err := os.Chdir(previous); err != nil {
			t.Fatalf("restore cwd %s: %v", previous, err)
		}
	})
}
