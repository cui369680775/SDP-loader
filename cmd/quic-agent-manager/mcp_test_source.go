package main

import "context"

// mcpTestSource is an optional in-process MCP-compatible source used only by
// tests. Production always starts the real sdp-perf-mcp child, so this hook
// does not add a second runtime implementation to the shipped application.
type mcpTestSource interface {
	RoundTrip(ctx context.Context, request []byte, response any) error
}

var activeMCPTestSource mcpTestSource

func setMCPTestSource(source mcpTestSource) {
	activeMCPTestSource = source
}

func processMCPTestSource() mcpTestSource {
	return activeMCPTestSource
}
