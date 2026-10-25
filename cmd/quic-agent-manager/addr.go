package main

import "fmt"

// addrForPort keeps the listen address construction in one place: the MCP
// child needs to know the exact port, and deriving it from a formatted string
// elsewhere would drift the moment the address format changes.
func addrForPort(port int) string {
	return fmt.Sprintf(":%d", port)
}
