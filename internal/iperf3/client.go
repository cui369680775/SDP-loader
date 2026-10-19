package iperf3

import (
	"fmt"
	"net"
	"quic-loader/internal/jobrunner"
	"runtime"
	"strconv"
	"strings"
	"time"
	"unicode"
)

func BuildIperf3ClientArgs(req jobrunner.TunnelStartRequest) []string {
	args := []string{
		"--json-stream",
		"--forceflush",
		"-i", "1",
		"-c", req.Server,
		"-p", fmt.Sprintf("%d", req.Port),
		"-t", fmt.Sprintf("%d", req.DurationSec),
	}
	if req.Protocol == "udp" {
		bw := req.Bandwidth
		if strings.TrimSpace(bw) == "" {
			bw = "100M"
		}
		args = append(args, "-u", "-b", bw)
		custom := req.CustomArgs
		if !strings.Contains(custom, "-l") && !strings.Contains(custom, "--length") {
			args = append(args, "-l", "1280")
		}
		// 客户端 interval 只有发送侧数据；每秒接收侧丢包/Jitter 只在服务端控制台。
		// --get-server-output 让 iperf3 在 end 前追加 server_output_text 事件，
		// 界面据此还原丢包率与 Jitter 的秒级时序曲线。
		if !strings.Contains(custom, "get-server-output") {
			args = append(args, "--get-server-output")
		}
	}
	if req.Parallel > 1 && req.Protocol != "udp" {
		args = append(args, "-P", fmt.Sprintf("%d", req.Parallel))
	}
	if req.Reverse && req.Protocol != "udp" {
		args = append(args, "-R")
	}
	if strings.TrimSpace(req.CustomArgs) != "" {
		args = append(args, SplitCommandLineArgs(req.CustomArgs)...)
	}
	return args
}

func BuildIperf3ServerArgs(port int, bindAddress string) ([]string, error) {
	if port < 1 || port > 65535 {
		return nil, fmt.Errorf("invalid iperf3 server port %d", port)
	}
	args := []string{"-s", "-p", strconv.Itoa(port), "--forceflush"}
	bindAddress = strings.TrimSpace(bindAddress)
	if bindAddress != "" {
		if net.ParseIP(bindAddress) == nil {
			return nil, fmt.Errorf("bind_address must be a local IP address")
		}
		args = append(args, "-B", bindAddress)
	}
	return args, nil
}

func WaitForTCPListener(port int, timeout time.Duration) error {
	return WaitForTCPListenerAt("", port, timeout)
}

func WaitForTCPListenerAt(bindAddress string, port int, timeout time.Duration) error {
	bindAddress = strings.TrimSpace(bindAddress)
	if bindAddress == "" || bindAddress == "0.0.0.0" {
		bindAddress = "127.0.0.1"
	} else if bindAddress == "::" {
		bindAddress = "::1"
	}
	deadline := time.Now().Add(timeout)
	address := net.JoinHostPort(bindAddress, strconv.Itoa(port))
	var lastErr error
	for time.Now().Before(deadline) {
		conn, err := net.DialTimeout("tcp", address, 150*time.Millisecond)
		if err == nil {
			_ = conn.Close()
			return nil
		}
		lastErr = err
		time.Sleep(50 * time.Millisecond)
	}
	return fmt.Errorf("listener %s unavailable: %w", address, lastErr)
}

// WaitForPortFree blocks until nothing is listening on the given TCP port, so a
// freshly started server can bind it. Binding is the reliable check: a Dial to a
// closed port can be reset by a firewall, whereas a successful Listen proves the
// port is actually free.
func WaitForPortFree(port int, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	address := net.JoinHostPort("0.0.0.0", strconv.Itoa(port))
	var lastErr error
	for {
		listener, err := net.Listen("tcp", address)
		if err == nil {
			_ = listener.Close()
			return nil
		}
		lastErr = err
		if !time.Now().Before(deadline) {
			return fmt.Errorf("port %d still in use: %w", port, lastErr)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

type Iperf3Info struct {
	Available bool
	Path      string
	Source    string
	Version   string
	Error     string
}

func ExecutableName(base string) string {
	if runtime.GOOS == "windows" {
		return base + ".exe"
	}
	return base
}

func SplitCommandLineArgs(s string) []string {
	var args []string
	var current strings.Builder
	inQuote := rune(0)
	for _, r := range s {
		switch {
		case r == '"' || r == '\'':
			if inQuote == r {
				inQuote = 0
			} else if inQuote == 0 {
				inQuote = r
			} else {
				current.WriteRune(r)
			}
		case unicode.IsSpace(r) && inQuote == 0:
			if current.Len() > 0 {
				args = append(args, current.String())
				current.Reset()
			}
		default:
			current.WriteRune(r)
		}
	}
	if current.Len() > 0 {
		args = append(args, current.String())
	}
	return args
}
