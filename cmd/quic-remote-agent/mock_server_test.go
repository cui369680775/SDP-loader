package main

import (
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestMockServerStartStopHTTP(t *testing.T) {
	mock := newManagedMockServer()

	// 1. Rejects invalid port
	if err := mock.start(0, "http"); err == nil {
		t.Fatalf("expected error for port 0, got nil")
	}
	if err := mock.start(70000, "http"); err == nil {
		t.Fatalf("expected error for port 70000, got nil")
	}

	// 2. Pick a dynamic free port
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("failed to get free port: %v", err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()

	if err := mock.start(port, "http"); err != nil {
		t.Fatalf("failed to start mock HTTP on port %d: %v", port, err)
	}
	defer func() { _ = mock.stop() }()

	// 3. Verify status
	status := mock.status()
	if !status.Running || status.Port != port || status.Protocol != "http" {
		t.Fatalf("unexpected status: %+v", status)
	}

	// 4. Send HTTP request
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/api/test", port))
	if err != nil {
		t.Fatalf("failed to request mock server: %v", err)
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected status 200, got %d: %s", resp.StatusCode, string(body))
	}
	if !strings.Contains(string(body), `"status":"ok"`) {
		t.Fatalf("expected status:ok in body, got: %s", string(body))
	}

	// 5. Verify metrics
	statusAfter := mock.status()
	if statusAfter.TotalAccepted < 1 || statusAfter.RequestsReceived < 1 {
		t.Fatalf("expected TotalAccepted >= 1 and RequestsReceived >= 1, got %+v", statusAfter)
	}

	// 6. Stop
	if err := mock.stop(); err != nil {
		t.Fatalf("failed to stop mock server: %v", err)
	}
	statusStopped := mock.status()
	if statusStopped.Running {
		t.Fatalf("expected mock server to be stopped, got %+v", statusStopped)
	}
}

func TestMockServerStartStopTCP(t *testing.T) {
	mock := newManagedMockServer()

	// Pick a dynamic free port
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("failed to get free port: %v", err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()

	if err := mock.start(port, "tcp"); err != nil {
		t.Fatalf("failed to start mock TCP on port %d: %v", port, err)
	}
	defer func() { _ = mock.stop() }()

	conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", port), 3*time.Second)
	if err != nil {
		t.Fatalf("failed to connect to mock TCP: %v", err)
	}
	defer conn.Close()

	msg := "PING\n"
	if _, err := conn.Write([]byte(msg)); err != nil {
		t.Fatalf("failed to write to mock TCP: %v", err)
	}

	buf := make([]byte, 128)
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	n, err := conn.Read(buf)
	if err != nil {
		t.Fatalf("failed to read from mock TCP: %v", err)
	}
	if string(buf[:n]) != msg {
		t.Fatalf("expected %q, got %q", msg, string(buf[:n]))
	}

	status := mock.status()
	if status.ActiveConnections < 1 || status.TotalAccepted < 1 {
		t.Fatalf("expected active and accepted conns >= 1, got %+v", status)
	}

	_ = conn.Close()
	time.Sleep(50 * time.Millisecond)

	statusAfterClose := mock.status()
	if statusAfterClose.ActiveConnections != 0 {
		t.Fatalf("expected 0 active conns after close, got %d", statusAfterClose.ActiveConnections)
	}
}

// 端口被别的服务（例如吞吐压测的 iperf3 -s）占着时，换端口启动必须失败，
// 但原来那个还在跑的 Mock 不能被顺手停掉——否则验收任务会白白失去证据。
func TestMockServerStartKeepsRunningWhenTargetPortIsTaken(t *testing.T) {
	mock := newManagedMockServer()
	defer func() { _ = mock.stop() }()

	taken, err := net.Listen("tcp", ":0")
	if err != nil {
		t.Fatalf("failed to reserve port: %v", err)
	}
	defer taken.Close()
	takenPort := taken.Addr().(*net.TCPAddr).Port

	free, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("failed to get free port: %v", err)
	}
	runningPort := free.Addr().(*net.TCPAddr).Port
	_ = free.Close()

	if err := mock.start(runningPort, "http"); err != nil {
		t.Fatalf("failed to start mock on %d: %v", runningPort, err)
	}
	if err := mock.start(takenPort, "http"); err == nil {
		t.Fatalf("expected port %d to be taken, but start succeeded", takenPort)
	}
	status := mock.status()
	if !status.Running || status.Port != runningPort {
		t.Fatalf("original mock must keep serving after a failed port switch, got %+v", status)
	}
}
