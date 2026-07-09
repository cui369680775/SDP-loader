//go:build linux

package main

import (
	"fmt"
	"os"
	"strconv"
	"strings"
)

type WGInterfaceStats struct {
	RXBytes int64
	TXBytes int64
}

func readWGInterfaceStats(name string) (WGInterfaceStats, error) {
	b, err := os.ReadFile("/proc/net/dev")
	if err != nil {
		return WGInterfaceStats{}, err
	}
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, name+":") {
			continue
		}
		parts := strings.Fields(strings.Replace(line, ":", " ", 1))
		if len(parts) < 17 {
			return WGInterfaceStats{}, fmt.Errorf("unexpected /proc/net/dev format for %s", name)
		}
		rx, err := strconv.ParseInt(parts[1], 10, 64)
		if err != nil {
			return WGInterfaceStats{}, err
		}
		tx, err := strconv.ParseInt(parts[9], 10, 64)
		if err != nil {
			return WGInterfaceStats{}, err
		}
		return WGInterfaceStats{RXBytes: rx, TXBytes: tx}, nil
	}
	return WGInterfaceStats{}, fmt.Errorf("wireguard interface %s not found", name)
}
