package main

import (
	"context"
	"fmt"
	"net"
	"strings"
	"time"
)

// businessDialContext keeps namespace traffic bound to the WireGuard client's source address.
// The process already runs in the namespace, but source selection can still fall back to another interface.
func businessDialContext(ctx context.Context, network, address, interfaceName string, timeout time.Duration) (net.Conn, error) {
	dialer, err := businessNetDialer(network, address, interfaceName, timeout)
	if err != nil {
		return nil, err
	}
	return dialer.DialContext(ctx, network, address)
}

func businessNetDialer(network, address, interfaceName string, timeout time.Duration) (*net.Dialer, error) {
	dialer := &net.Dialer{Timeout: timeout}
	if strings.TrimSpace(interfaceName) != "" {
		local, err := resolveBusinessBindAddress(interfaceName, network, address)
		if err != nil {
			return nil, fmt.Errorf("bind WireGuard interface %s: %w", interfaceName, err)
		}
		dialer.LocalAddr = local
	}
	return dialer, nil
}

func resolveBusinessBindAddress(interfaceName, network, address string) (net.Addr, error) {
	interfaceName = strings.TrimSpace(interfaceName)
	if interfaceName == "" {
		return nil, nil
	}
	iface, err := net.InterfaceByName(interfaceName)
	if err != nil {
		return nil, err
	}
	addrs, err := iface.Addrs()
	if err != nil {
		return nil, err
	}
	host := address
	if parsed, _, splitErr := net.SplitHostPort(address); splitErr == nil {
		host = parsed
	}
	hostIP := net.ParseIP(strings.Trim(host, "[]"))
	preferIPv4 := strings.Contains(strings.ToLower(network), "4") || (hostIP != nil && hostIP.To4() != nil)
	for _, item := range addrs {
		ip, _, parseErr := net.ParseCIDR(item.String())
		if parseErr != nil || ip == nil || ip.IsUnspecified() {
			continue
		}
		if preferIPv4 && ip.To4() == nil {
			continue
		}
		if !preferIPv4 && ip.To4() != nil {
			continue
		}
		return &net.TCPAddr{IP: ip}, nil
	}
	return nil, fmt.Errorf("interface %s has no usable %s address for %s", interfaceName, network, address)
}
