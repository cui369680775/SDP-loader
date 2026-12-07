package main

import (
	"net"
	"strconv"
	"strings"
)

// addrForPort keeps the listen address construction in one place: the MCP
// child needs to know the exact port, and deriving it from a formatted string
// elsewhere would drift the moment the address format changes.
func addrForPort(port int) string {
	return listenAddrFor("", port)
}

// listenAddrFor honours an explicit bind address. An empty bind keeps the
// historical ":port" (all interfaces) behaviour, so desktop installs do not
// change; web deployments normally pass -bind 0.0.0.0 explicitly.
func listenAddrFor(bind string, port int) string {
	return net.JoinHostPort(strings.TrimSpace(bind), strconv.Itoa(port))
}
