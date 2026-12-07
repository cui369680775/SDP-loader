package main

import "runtime"

// exeSuffix keeps default binary paths correct off Windows.
//
// The defaults used to be hard-coded "./quic-remote-agent.exe" etc. On the
// Linux bundle the files have no extension, so the Manager reported the local
// Agent as missing and every local load test failed at startup.
func exeSuffix() string {
	if runtime.GOOS == "windows" {
		return ".exe"
	}
	return ""
}
