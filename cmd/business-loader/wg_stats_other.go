//go:build !linux

package main

import "fmt"

type WGInterfaceStats struct {
	RXBytes int64
	TXBytes int64
}

func readWGInterfaceStats(name string) (WGInterfaceStats, error) {
	return WGInterfaceStats{}, fmt.Errorf("wireguard interface stats are only supported on Linux: %s", name)
}
