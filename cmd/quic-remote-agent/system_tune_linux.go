//go:build linux

package main

import (
	"log"
	"os"
	"strconv"
	"strings"
)

// autoTuneLinuxKernelParameters inspects and upgrades kernel parameters for high-concurrency
// network namespace client pools (e.g. 10,000+ clients). It attempts direct writes to /proc/sys
// and persists the configuration in /etc/sysctl.d if writable.
func autoTuneLinuxKernelParameters() {
	tunings := []struct {
		procPath  string
		minValue  int64
		targetVal string
	}{
		{"/proc/sys/user/max_net_namespaces", 65536, "65536"},
		{"/proc/sys/fs/file-max", 2097152, "2097152"},
		{"/proc/sys/fs/nr_open", 2097152, "2097152"},
		{"/proc/sys/fs/inotify/max_user_watches", 524288, "524288"},
		{"/proc/sys/fs/inotify/max_user_instances", 8192, "8192"},
		{"/proc/sys/net/netfilter/nf_conntrack_max", 1048576, "1048576"},
		{"/proc/sys/net/nf_conntrack_max", 1048576, "1048576"},
		{"/proc/sys/net/core/somaxconn", 65535, "65535"},
		{"/proc/sys/net/core/netdev_max_backlog", 65535, "65535"},
		{"/proc/sys/net/core/rmem_max", 67108864, "67108864"},
		{"/proc/sys/net/core/wmem_max", 67108864, "67108864"},
		{"/proc/sys/net/ipv4/tcp_max_syn_backlog", 65535, "65535"},
		{"/proc/sys/vm/max_map_count", 262144, "262144"},
	}

	appliedCount := 0
	for _, item := range tunings {
		currentRaw, err := os.ReadFile(item.procPath)
		if err != nil {
			continue
		}
		currentVal, parseErr := strconv.ParseInt(strings.TrimSpace(string(currentRaw)), 10, 64)
		if parseErr == nil && currentVal >= item.minValue {
			continue
		}
		if err := os.WriteFile(item.procPath, []byte(item.targetVal+"\n"), 0o644); err == nil {
			appliedCount++
		}
	}

	if portRangeRaw, err := os.ReadFile("/proc/sys/net/ipv4/ip_local_port_range"); err == nil {
		fields := strings.Fields(string(portRangeRaw))
		if len(fields) >= 2 {
			pStart, _ := strconv.Atoi(fields[0])
			pEnd, _ := strconv.Atoi(fields[1])
			if pStart > 2000 || pEnd < 60000 {
				if err := os.WriteFile("/proc/sys/net/ipv4/ip_local_port_range", []byte("1024 65535\n"), 0o644); err == nil {
					appliedCount++
				}
			}
		}
	}

	// Persist to /etc/sysctl.d if possible
	sysctlConf := "/etc/sysctl.d/99-sdp-perf-agent.conf"
	if _, err := os.Stat("/etc/sysctl.d"); err == nil {
		confContent := `# SDP Performance Test Agent - High Concurrency Tuning
user.max_net_namespaces = 65536
fs.file-max = 2097152
fs.nr_open = 2097152
fs.inotify.max_user_watches = 524288
fs.inotify.max_user_instances = 8192
net.netfilter.nf_conntrack_max = 1048576
net.core.somaxconn = 65535
net.core.netdev_max_backlog = 65535
net.core.rmem_max = 67108864
net.core.wmem_max = 67108864
net.core.rmem_default = 16777216
net.core.wmem_default = 16777216
net.ipv4.tcp_max_syn_backlog = 65535
net.ipv4.ip_local_port_range = 1024 65535
net.ipv4.tcp_tw_reuse = 1
net.ipv4.tcp_fin_timeout = 15
vm.max_map_count = 262144
`
		_ = os.WriteFile(sysctlConf, []byte(confContent), 0o644)
	}

	if appliedCount > 0 {
		log.Printf("[INFO] Linux kernel tuning applied (%d parameters upgraded for high-concurrency client pools)", appliedCount)
	}
}
