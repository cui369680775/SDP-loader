package main

import (
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"testing"
)

func onlineInstallTestBash(t *testing.T) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		for _, base := range []string{os.Getenv("ProgramFiles"), os.Getenv("LOCALAPPDATA")} {
			candidate := filepath.Join(base, "Git", "bin", "bash.exe")
			if _, err := os.Stat(candidate); err == nil {
				return candidate
			}
		}
		t.Skip("Git Bash is required for installer execution on Windows")
	}
	bash, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("bash is required for installer execution")
	}
	return bash
}

func TestOnlineInstallTransfersOnlyChangedComponents(t *testing.T) {
	bash := onlineInstallTestBash(t)
	components := []string{"quic-remote-agent", "agentctl", "quic-loader", "business-loader", "seed-loader", "wg-loader", "wireguard-go", "iperf3", "samples/users_base_info.csv"}
	cases := []struct {
		name          string
		fresh         bool
		changed       []string
		missing       []string
		noOptional    bool
		userMode      bool
		explicitDir   bool
		oneClick      bool
		piped         bool
		corruptRemote string
		missingSum    string
		unavailable   string
		wantDownloads []string
	}{
		{name: "first install", fresh: true, explicitDir: true, wantDownloads: components},
		{name: "unchanged payload", explicitDir: true},
		{name: "only Agent changed", explicitDir: true, changed: []string{"quic-remote-agent"}, wantDownloads: []string{"quic-remote-agent"}},
		{name: "missing and corrupt files", explicitDir: true, changed: []string{"business-loader"}, missing: []string{"wg-loader"}, wantDownloads: []string{"business-loader", "wg-loader"}},
		{name: "optional components changed", explicitDir: true, changed: []string{"iperf3", "samples/users_base_info.csv"}, wantDownloads: []string{"iperf3", "samples/users_base_info.csv"}},
		{name: "optional files absent from release", explicitDir: true, noOptional: true},
		{name: "user mode default directory", userMode: true},
		{name: "user mode explicit directory", userMode: true, explicitDir: true},
		{name: "bad component aborts before installer", explicitDir: true, changed: []string{"quic-remote-agent"}, corruptRemote: "quic-remote-agent", wantDownloads: []string{"quic-remote-agent"}},
		{name: "bad optional component aborts before installer", explicitDir: true, changed: []string{"iperf3"}, corruptRemote: "iperf3", wantDownloads: []string{"iperf3"}},
		{name: "bad installer aborts before payload", explicitDir: true, corruptRemote: "install-agent.sh"},
		{name: "bad manifest aborts before payload", explicitDir: true, corruptRemote: "manifest.json"},
		{name: "missing checksum aborts before installation", explicitDir: true, missingSum: "quic-remote-agent"},
		{name: "download failure aborts before installation", explicitDir: true, changed: []string{"quic-remote-agent"}, unavailable: "quic-remote-agent", wantDownloads: []string{"quic-remote-agent"}},
		{name: "one click only Agent changed", explicitDir: true, oneClick: true, changed: []string{"quic-remote-agent"}, wantDownloads: []string{"quic-remote-agent"}},
		{name: "piped update from an old bundle directory", explicitDir: true, oneClick: true, piped: true, changed: []string{"quic-remote-agent"}, wantDownloads: []string{"quic-remote-agent"}},
		{name: "one click user mode default directory", userMode: true, oneClick: true},
		{name: "one click user mode explicit directory", userMode: true, explicitDir: true, oneClick: true},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			root := t.TempDir()
			home := filepath.Join(root, "home")
			installDir := filepath.Join(home, "quic-remote")
			if test.explicitDir {
				installDir = filepath.Join(root, "installed files")
			}
			staging := filepath.Join(root, "staging")
			for _, dir := range []string{home, installDir, staging} {
				if err := os.MkdirAll(dir, 0o755); err != nil {
					t.Fatal(err)
				}
			}
			files := map[string]string{
				"manifest.json":    "{}\n",
				"install-agent.sh": "#!/usr/bin/env bash\nset -euo pipefail\necho INSTALLER_STARTED\nprintf 'INSTALL_ARG=<%s>\\n' \"$@\"\nprintf 'INSTALL_CWD=<%s>\\n' \"$PWD\"\n",
			}
			for _, name := range components {
				if test.noOptional && (name == "iperf3" || strings.HasPrefix(name, "samples/")) {
					continue
				}
				files[name] = "new content of " + name + "\n"
			}
			var sums strings.Builder
			for name, content := range files {
				if name != test.missingSum {
					fmt.Fprintf(&sums, "%x  %s\n", sha256.Sum256([]byte(content)), name)
				}
				if test.fresh || name == "install-agent.sh" {
					continue
				}
				missing := false
				for _, missingName := range test.missing {
					missing = missing || name == missingName
				}
				if missing {
					continue
				}
				for _, changedName := range test.changed {
					if name == changedName {
						content = "old or damaged component\n"
					}
				}
				target := filepath.Join(installDir, filepath.FromSlash(name))
				if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(target, []byte(content), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			files["SHA256SUMS"] = sums.String()
			if test.corruptRemote != "" {
				files[test.corruptRemote] = "corrupted server response\n"
			}
			var mutex sync.Mutex
			requests := map[string]int{}
			bundleDir := filepath.Join(root, "bundle")
			if err := os.MkdirAll(bundleDir, 0o755); err != nil {
				t.Fatal(err)
			}
			wrapper, err := os.ReadFile(filepath.Join("..", "..", "scripts", "install.sh"))
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(bundleDir, "install.sh"), wrapper, 0o755); err != nil {
				t.Fatal(err)
			}
			manager := &Server{bundleDir: bundleDir, enrollmentToken: "test-enrollment"}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				name := strings.TrimPrefix(r.URL.Path, "/api/bundle/")
				switch name {
				case "install.sh":
					manager.handleBundleOneClickInstaller(w, r)
					return
				case "bootstrap.sh":
					manager.handleInstallScript(w, r)
					return
				}
				mutex.Lock()
				requests[name]++
				mutex.Unlock()
				if name == test.unavailable {
					http.Error(w, "download unavailable", http.StatusServiceUnavailable)
					return
				}
				content, ok := files[name]
				if !ok {
					http.NotFound(w, r)
					return
				}
				_, _ = w.Write([]byte(content))
			}))
			defer server.Close()
			manager.publicURL = "http://manager-advertised.invalid:18081"
			script := filepath.Join(root, "install.sh")
			scriptContent := []byte(onlineInstallScript(server.URL))
			if test.oneClick {
				response, err := http.Get(server.URL + "/api/bundle/install.sh")
				if err != nil {
					t.Fatal(err)
				}
				scriptContent, err = io.ReadAll(response.Body)
				response.Body.Close()
				if err != nil || response.StatusCode != http.StatusOK {
					t.Fatalf("fetch entrypoint: status=%d err=%v", response.StatusCode, err)
				}
			}
			if err := os.WriteFile(script, scriptContent, 0o755); err != nil {
				t.Fatal(err)
			}
			args := []string{"install.sh", "--manager-url", server.URL, "--listen", ":18082", "--config", "config with spaces/agent.yaml", "--name", "monitor 103"}
			if test.explicitDir {
				args = append(args, "--install-dir", "installed files")
			}
			if test.userMode {
				args = append(args, "--user-mode")
			}
			command := exec.Command(bash, args...)
			if test.piped {
				staleInstaller := filepath.Join(root, "install-agent.sh")
				if err := os.WriteFile(staleInstaller, []byte("#!/usr/bin/env bash\necho STALE_INSTALLER_RAN\nexit 91\n"), 0o755); err != nil {
					t.Fatal(err)
				}
				command = exec.Command(bash, append([]string{"-s", "--"}, args[1:]...)...)
				command.Stdin = strings.NewReader(string(scriptContent))
			}
			command.Dir = root
			command.Env = append(os.Environ(), "HOME="+filepath.ToSlash(home), "TMPDIR="+filepath.ToSlash(staging), "SDP_AGENT_MODE=reverse", "NO_PROXY=127.0.0.1,localhost")
			output, err := command.CombinedOutput()
			if test.corruptRemote != "" || test.missingSum != "" || test.unavailable != "" {
				if err == nil || strings.Contains(string(output), "INSTALLER_STARTED") {
					t.Fatalf("checksum mismatch must abort before installation: err=%v\n%s", err, output)
				}
			} else {
				if err != nil {
					t.Fatalf("installer failed: %v\n%s", err, output)
				}
				for _, want := range []string{"INSTALLER_STARTED", "INSTALL_ARG=<:18082>", "INSTALL_ARG=<config with spaces/agent.yaml>", "INSTALL_ARG=<monitor 103>", fmt.Sprintf("component transfer: downloaded %d files", len(test.wantDownloads))} {
					if !strings.Contains(string(output), want) {
						t.Fatalf("installer output missing %q:\n%s", want, output)
					}
				}
				if !strings.Contains(string(output), "INSTALL_ARG=<--install-dir>\nINSTALL_ARG=<installed files>") && test.explicitDir {
					t.Fatalf("explicit installation arguments lost:\n%s", output)
				}
			}
			mutex.Lock()
			defer mutex.Unlock()
			var downloads []string
			// curl now runs with --retry 6 (cross-subnet downloads were dying on
			// a single transient failure), so a component the server keeps
			// failing is expected to be requested 1+6 times. Every other
			// component must still be fetched exactly once: duplicate fetches
			// are how an "incremental" install silently re-downloads everything.
			maxRequests := 1
			if test.unavailable != "" {
				maxRequests = 7
			}
			for name, count := range requests {
				if count > maxRequests {
					t.Errorf("component %q requested %d times, want at most %d", name, count, maxRequests)
				}
				if test.unavailable == name && count < 2 {
					t.Errorf("component %q was not retried after a 503: %d request(s)", name, count)
				}
				if name != "SHA256SUMS" && name != "manifest.json" && name != "install-agent.sh" {
					downloads = append(downloads, name)
				}
			}
			wantDownloads := append([]string(nil), test.wantDownloads...)
			sort.Strings(downloads)
			sort.Strings(wantDownloads)
			if strings.Join(downloads, ",") != strings.Join(wantDownloads, ",") {
				t.Errorf("downloaded %v, want %v\n%s", downloads, wantDownloads, output)
			}
			entries, err := os.ReadDir(staging)
			if err != nil || len(entries) != 0 {
				t.Errorf("staged files must be cleaned on success and failure: entries=%v err=%v", entries, err)
			}
		})
	}
}
