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
		port = 18080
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

func FirstNonLoopbackIPv4() string {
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
