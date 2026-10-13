package main

import (
	"net"
	"strings"
	"testing"
	"time"
)

func TestResolveBusinessBindAddressUsesInterfaceAddress(t *testing.T) {
	interfaces, err := net.Interfaces()
	if err != nil {
		t.Fatal(err)
	}
	for _, iface := range interfaces {
		addrs, addrErr := iface.Addrs()
		if addrErr != nil {
			continue
		}
		for _, item := range addrs {
			ip, _, parseErr := net.ParseCIDR(item.String())
			if parseErr != nil || ip == nil || ip.IsUnspecified() {
				continue
			}
			network := "tcp"
			if ip.To4() != nil {
				network = "tcp4"
			}
			addr, bindErr := resolveBusinessBindAddress(iface.Name, network, net.JoinHostPort(ip.String(), "443"))
			if bindErr != nil {
				t.Fatalf("interface %s address %s: %v", iface.Name, ip, bindErr)
			}
			if !strings.Contains(addr.String(), ip.String()) {
				t.Fatalf("interface %s bound address %s, want %s", iface.Name, addr, ip)
			}
			return
		}
	}
	t.Skip("no usable interface address on this host")
}

func TestBusinessNetDialerPreservesInterfaceBindingAndTimeout(t *testing.T) {
	interfaces, err := net.Interfaces()
	if err != nil {
		t.Fatal(err)
	}
	for _, iface := range interfaces {
		addrs, addrErr := iface.Addrs()
		if addrErr != nil {
			continue
		}
		for _, item := range addrs {
			ip, _, parseErr := net.ParseCIDR(item.String())
			if parseErr != nil || ip == nil || ip.IsUnspecified() || ip.To4() == nil {
				continue
			}
			dialer, dialErr := businessNetDialer("tcp", net.JoinHostPort(ip.String(), "443"), iface.Name, 7*time.Second)
			if dialErr != nil {
				t.Fatalf("interface %s: %v", iface.Name, dialErr)
			}
			if dialer.Timeout != 7*time.Second {
				t.Fatalf("timeout = %v, want 7s", dialer.Timeout)
			}
			if dialer.LocalAddr == nil {
				t.Fatal("local address was not bound")
			}
			return
		}
	}
	t.Skip("no usable IPv4 interface address on this host")
}

func TestResolveBusinessBindAddressRejectsMissingInterface(t *testing.T) {
	if _, err := resolveBusinessBindAddress("sdp-interface-that-does-not-exist", "tcp4", "192.0.2.1:443"); err == nil {
		t.Fatal("missing interface must return an error")
	}
}
