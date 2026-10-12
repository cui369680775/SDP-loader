package agentupdate

import (
	"net"
	"testing"
)

// 201 的现场：客户端池铺了 200+ 个 wguh* 底座接口，netlink 枚举把 wg 接口排到了
// 物理网卡前面，旧探测把 10.253.0.245 上报成了主机地址。两条回归：
//  1. wg 接口排在最前时也要拿到物理网卡地址；
//  2. 只有底座地址可选时，宁可返回空也不能把 10.253.x 报出去。
func TestFirstReachableIPv4SkipsWireGuardUnderlay(t *testing.T) {
	addrOf := func(mapping map[string][]string) func(net.Interface) ([]net.Addr, error) {
		return func(iface net.Interface) ([]net.Addr, error) {
			var out []net.Addr
			for _, ip := range mapping[iface.Name] {
				out = append(out, &net.IPNet{IP: net.ParseIP(ip), Mask: net.CIDRMask(24, 32)})
			}
			return out, nil
		}
	}
	up := func(flags net.Flags) net.Flags { return flags | net.FlagUp }

	ifaces := []net.Interface{
		{Name: "wguh1l82g1j", Index: 73217, Flags: up(net.FlagBroadcast | net.FlagMulticast | net.FlagPointToPoint)},
		{Name: "wguh1ky2uck", Index: 73220, Flags: up(net.FlagBroadcast | net.FlagMulticast | net.FlagPointToPoint)},
		{Name: "lo", Index: 1, Flags: up(net.FlagLoopback)},
		{Name: "ens32", Index: 2, Flags: up(net.FlagBroadcast | net.FlagMulticast)},
	}
	mapping := map[string][]string{
		"wguh1l82g1j": {"10.253.0.245"},
		"wguh1ky2uck": {"10.253.0.249"},
		"lo":          {"127.0.0.1"},
		"ens32":       {"192.168.91.201"},
	}
	if got := firstReachableIPv4(ifaces, addrOf(mapping)); got != "192.168.91.201" {
		t.Fatalf("firstReachableIPv4 = %q, want 192.168.91.201", got)
	}

	onlyUnderlay := []net.Interface{
		{Name: "wguh1l82g1j", Index: 73217, Flags: up(net.FlagBroadcast | net.FlagMulticast | net.FlagPointToPoint)},
	}
	underlayOnly := map[string][]string{"wguh1l82g1j": {"10.253.0.245"}}
	if got := firstReachableIPv4(onlyUnderlay, addrOf(underlayOnly)); got != "" {
		t.Fatalf("firstReachableIPv4 = %q, want empty (底座地址不能当主机地址)", got)
	}
}

func TestIsWireGuardUnderlayAddress(t *testing.T) {
	cases := map[string]bool{
		"10.253.0.245":   true,
		"10.253.1.1":     true,
		"10.253.255.254": true,
		"192.168.91.201": false,
		"10.252.255.255": false,
		"10.254.0.1":     false,
	}
	for ip, want := range cases {
		if got := isWireGuardUnderlayAddress(net.ParseIP(ip)); got != want {
			t.Fatalf("isWireGuardUnderlayAddress(%s) = %v, want %v", ip, got, want)
		}
	}
}
