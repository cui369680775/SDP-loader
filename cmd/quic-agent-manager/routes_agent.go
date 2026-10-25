package main

// Agent, monitoring and bundle routes.
//
// These are the endpoints an Agent or an operator uses to install, reach and
// observe agents: registration, reverse-channel polling, the HTTP proxy,
// monitoring collectors, and the binary bundle the install script pulls.
//
// Registration only: these functions exist so that adding an endpoint does not
// mean editing main.go, which also carries process wiring and shared helpers.

import "net/http"

func (s *Server) registerAgentRoutes() {
	http.HandleFunc("/api/agent/register", s.handleRegister)
	http.HandleFunc("/api/agent/session/poll", s.handleReversePoll)
	http.HandleFunc("/api/agent/session/result", s.handleReverseResult)
	http.HandleFunc("/api/agent/list", s.handleList)
	http.HandleFunc("/api/agent/delete", s.handleDelete)
	http.HandleFunc("/api/agent/uninstall", s.handleAgentUninstall)
	http.HandleFunc("/api/agent/refresh", s.handleRefresh)
	http.HandleFunc("/api/agent/deploy", s.handleDeploy)
	http.HandleFunc("/api/agent/ssh/test", s.handleSSHTest)
	http.HandleFunc("/api/agent/ssh/connect", s.handleSSHConnect)
	http.HandleFunc("/api/agent/ssh/disconnect", s.handleSSHDisconnect)
	http.HandleFunc("/api/agent/update", s.handleAgentUpdate)
	http.HandleFunc("/api/agent/auth-token", s.handleAgentAuthTokenUpdate)
	http.HandleFunc("/api/agent/reverse-credential/reset", s.handleReverseCredentialReset)
	http.HandleFunc("/api/agent/rename", s.handleAgentRename)
	http.HandleFunc("/api/agent/policy", s.handleAgentPolicy)
	http.HandleFunc("/api/agent/proxy", s.handleAgentProxy)
	http.HandleFunc("/api/agent/proxy/", s.handleAgentProxy)
	http.HandleFunc("/api/monitor/categraf/deploy", s.handleCategrafDeploy)
	http.HandleFunc("/api/monitor/categraf/stop", s.handleCategrafStop)
	http.HandleFunc("/api/monitor/categraf/stop-by-run", s.handleCategrafStopByRun)
	http.HandleFunc("/api/monitor/categraf/status", s.handleCategrafStatus)
	http.HandleFunc("/api/monitor/categraf/archive", s.handleCategrafArchive)
	http.HandleFunc("/api/bundle/install.sh", s.handleBundleOneClickInstaller)
	http.HandleFunc("/api/bundle/bootstrap.sh", s.handleInstallScript)
	http.HandleFunc("/api/bundle/info", s.handleBundleInfo)
	http.HandleFunc("/api/bundle/manifest", s.handleBundleManifest)
	http.HandleFunc("/api/bundle/manifest.json", s.handleBundleManifest)
	http.HandleFunc("/api/bundle/quic-remote-agent", s.handleBundleAgentBinary)
	http.HandleFunc("/api/bundle/agentctl", s.handleBundleAgentctlBinary)
	http.HandleFunc("/api/bundle/install-agent.sh", s.handleBundleOfflineInstaller)
	http.HandleFunc("/api/bundle/archive", s.handleBundleArchive)
	http.HandleFunc("/api/bundle/open-folder", s.handleOpenBundleFolder)
	http.HandleFunc("/api/bundle/SHA256SUMS", s.handleBundleSHA256Sums)
	http.HandleFunc("/api/bundle/quic-loader", s.handleBundleLoaderBinary)
	http.HandleFunc("/api/bundle/business-loader", s.handleBundleBusinessLoaderBinary)
	http.HandleFunc("/api/bundle/seed-loader", s.handleBundleSeedLoaderBinary)
	http.HandleFunc("/api/bundle/wg-loader", s.handleBundleWGLoaderBinary)
	http.HandleFunc("/api/bundle/wireguard-go", s.handleBundleWireGuardGoBinary)
	http.HandleFunc("/api/bundle/iperf3", s.handleBundleIperf3Binary)
	http.HandleFunc("/api/bundle/linux-rpms/", s.handleBundleLinuxRPM)
	http.HandleFunc("/api/bundle/samples/", s.handleBundleSample)
	http.HandleFunc("/api/bundle/assets/", s.handleBundleAsset)
}
