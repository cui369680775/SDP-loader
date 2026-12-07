package agentupdate

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

func PostRegistration(client *http.Client, registerURL string, payload map[string]any) (map[string]any, error) {
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	resp, err := client.Post(registerURL, "application/json", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("HTTP %d %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	decoded := map[string]any{}
	if err := json.NewDecoder(resp.Body).Decode(&decoded); err != nil {
		// An older Manager sends a tiny JSON object we cannot parse more deeply;
		// registration itself already succeeded, so do not fail over noise.
		return nil, nil
	}
	return decoded, nil
}

func AgentPublicEndpoint(publicURL, listen string) (baseURL string, host string, port int) {
	publicURL = strings.TrimRight(strings.TrimSpace(publicURL), "/")
	if publicURL != "" {
		u, err := UrlParse(publicURL)
		if err == nil && u.Hostname() != "" {
			p, _ := strconv.Atoi(u.Port())
			if p == 0 {
				if u.Scheme == "https" {
					p = 443
				} else {
					p = 80
				}
			}
			return publicURL, u.Hostname(), p
		}
	}
	port = ListenPort(listen)
	if port == 0 {
		// Matches agentconfig.DefaultListenAddress. The old 18080 default is
		// taken by cAdvisor on the SDP business nodes, so an Agent that never
		// reported a port used to be advertised on someone else's listener.
		port = 60442
	}
	host = FirstNonLoopbackIPv4()
	if host == "" {
		host = "127.0.0.1"
	}
	return fmt.Sprintf("http://%s:%d", host, port), host, port
}

func UrlParse(raw string) (*url.URL, error) {
	if !strings.HasPrefix(raw, "http://") && !strings.HasPrefix(raw, "https://") {
		raw = "http://" + raw
	}
	return url.Parse(raw)
}

func ListenPort(listen string) int {
	_, portText, err := net.SplitHostPort(listen)
	if err != nil {
		if strings.HasPrefix(listen, ":") {
			portText = strings.TrimPrefix(listen, ":")
		} else {
			return 0
		}
	}
	port, _ := strconv.Atoi(portText)
	return port
}

// wireGuardUnderlayCIDR 与接口名前缀是本工具自己的 WireGuard 底座：客户端池会在主机
// 上为每个虚拟客户端铺一对接口（主机侧 wguh*、命名空间侧 wgun*，地址从 10.253.0.0/16
// 里逐个 /30 切分）。这些地址只存在于主机与命名空间之间，不是主机的可达地址。
const (
	wireGuardUnderlayCIDR         = "10.253.0.0/16"
	wireGuardUnderlayHostIfacePre = "wguh"
	wireGuardUnderlayNsIfacePre   = "wgun"
)

func isWireGuardUnderlayAddress(ip net.IP) bool {
	if ip == nil {
		return false
	}
	_, underlay, err := net.ParseCIDR(wireGuardUnderlayCIDR)
	return err == nil && underlay.Contains(ip)
}

func isWireGuardUnderlayInterface(name string) bool {
	name = strings.ToLower(strings.TrimSpace(name))
	return strings.HasPrefix(name, wireGuardUnderlayHostIfacePre) || strings.HasPrefix(name, wireGuardUnderlayNsIfacePre)
}

// routeSourceIPv4 问内核「到 target 的流量会从哪个源地址出发」。UDP connect 不发包，
// 纯本地查路由，主机不通外网也不会失败。
func routeSourceIPv4(target string) string {
	conn, err := net.Dial("udp4", target)
	if err != nil {
		return ""
	}
	defer conn.Close()
	local, ok := conn.LocalAddr().(*net.UDPAddr)
	if !ok || local.IP == nil || local.IP.IsLoopback() {
		return ""
	}
	return local.IP.String()
}

// FirstNonLoopbackIPv4 探测 Agent 自己的可达地址，供注册与自更新回连使用。
//
// 现场教训（201）：客户端池铺了 200+ 个 wg 底座接口，而 Linux 的 netlink 枚举
// 顺序不按 ifindex（ip a 里 index 73217 的 wg 接口排在 lo/ens32 前面），
// 「第一个 UP 非 loopback 接口的 IPv4」会抓到 10.253.0.245 这类底座地址，把
// 虚拟客户端的底座误报成主机地址，页面显示与可达性判断全部被带偏。所以：
//  1. 优先用内核路由（对公网探针做 UDP connect）得到真正会用的源地址；
//  2. 兜底枚举网卡时显式跳过 wguh*/wgun* 接口与 10.253.0.0/16 段地址；
//  3. 两者都拿不到才回退旧的「首个 IPv4」行为（宁可旧行为也不要空地址）。
func FirstNonLoopbackIPv4() string {
	if ip := routeSourceIPv4("8.8.8.8:9"); ip != "" && !isWireGuardUnderlayAddress(net.ParseIP(ip)) {
		return ip
	}
	if ifaces, err := net.Interfaces(); err == nil {
		if host := firstReachableIPv4(ifaces, func(iface net.Interface) ([]net.Addr, error) {
			return iface.Addrs()
		}); host != "" {
			return host
		}
	}
	return legacyFirstNonLoopbackIPv4()
}

// firstReachableIPv4 枚举网卡挑第一个可用 IPv4，跳过 down/loopback 接口与本工具
// 的 WireGuard 底座地址。
func firstReachableIPv4(ifaces []net.Interface, addrsOf func(net.Interface) ([]net.Addr, error)) string {
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		if isWireGuardUnderlayInterface(iface.Name) {
			continue
		}
		addrs, err := addrsOf(iface)
		if err != nil {
			continue
		}
		for _, addr := range addrs {
			var ip net.IP
			switch v := addr.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			ip4 := ip.To4()
			if ip4 == nil || ip4.IsLoopback() || isWireGuardUnderlayAddress(ip4) {
				continue
			}
			return ip4.String()
		}
	}
	return ""
}

func legacyFirstNonLoopbackIPv4() string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return ""
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, addr := range addrs {
			var ip net.IP
			switch v := addr.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			if ip4 := ip.To4(); ip4 != nil && !ip4.IsLoopback() {
				return ip4.String()
			}
		}
	}
	return ""
}
