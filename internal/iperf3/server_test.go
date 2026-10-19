package iperf3

import (
	"net"
	"reflect"
	"testing"
	"time"
)

func TestBuildIperf3ServerArgs(t *testing.T) {
	tests := []struct {
		name        string
		port        int
		bindAddress string
		want        []string
		wantError   bool
	}{
		{name: "legacy wildcard", port: 10022, want: []string{"-s", "-p", "10022", "--forceflush"}},
		{name: "explicit service address", port: 10022, bindAddress: " 10.19.174.103 ", want: []string{"-s", "-p", "10022", "--forceflush", "-B", "10.19.174.103"}},
		{name: "ipv6 address", port: 5201, bindAddress: "::1", want: []string{"-s", "-p", "5201", "--forceflush", "-B", "::1"}},
		{name: "invalid address", port: 10022, bindAddress: "10.19.174.103 -D", wantError: true},
		{name: "hostname rejected", port: 10022, bindAddress: "example.test", wantError: true},
		{name: "invalid port", port: 65536, wantError: true},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			args, err := BuildIperf3ServerArgs(test.port, test.bindAddress)
			if (err != nil) != test.wantError {
				t.Fatalf("error = %v, wantError = %v", err, test.wantError)
			}
			if err == nil && !reflect.DeepEqual(args, test.want) {
				t.Fatalf("args = %v, want %v", args, test.want)
			}
		})
	}
}

func TestWaitForTCPListenerAtBoundAddress(t *testing.T) {
	listener, err := net.Listen("tcp4", "127.0.0.2:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	port := listener.Addr().(*net.TCPAddr).Port
	if err := WaitForTCPListenerAt("127.0.0.2", port, time.Second); err != nil {
		t.Fatalf("bound listener should be ready: %v", err)
	}
	if err := WaitForTCPListener(port, 200*time.Millisecond); err == nil {
		t.Fatal("loopback readiness must not claim a listener bound to another address")
	}
}
