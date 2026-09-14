//go:build linux

package main

import (
	"bytes"
	"crypto/tls"
	"io"
	"net/http"
	"runtime"
	"time"

	"github.com/quic-go/quic-go/http3"
	"golang.org/x/sys/unix"
)

// namespaceQUICDo sends one HTTP/3 request from a client's network namespace.
// It is reserved for control-plane calls such as refreshToken. A QUIC UDP socket
// created in one namespace must never be shared with another namespace.
func namespaceQUICDo(namespace, method, target string, headers map[string]string, body []byte, insecureTLS bool, timeout time.Duration) ([]byte, int, http.Header, error) {
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	original, err := unix.Open("/proc/thread-self/ns/net", unix.O_RDONLY, 0)
	if err != nil {
		return nil, 0, nil, err
	}
	defer unix.Close(original)
	ns, err := unix.Open("/var/run/netns/"+namespace, unix.O_RDONLY, 0)
	if err != nil {
		return nil, 0, nil, err
	}
	defer unix.Close(ns)
	if err := unix.Setns(ns, unix.CLONE_NEWNET); err != nil {
		return nil, 0, nil, err
	}
	defer func() { _ = unix.Setns(original, unix.CLONE_NEWNET) }()
	req, err := http.NewRequest(method, target, bytes.NewReader(body))
	if err != nil {
		return nil, 0, nil, err
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	transport := &http3.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: insecureTLS}, DisableCompression: true} //nolint:gosec
	defer transport.Close()
	client := &http.Client{Timeout: timeout, Transport: transport}
	resp, err := client.Do(req)
	if err != nil {
		return nil, 0, nil, err
	}
	defer resp.Body.Close()
	result, err := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
	if err != nil {
		return nil, resp.StatusCode, resp.Header.Clone(), err
	}
	return result, resp.StatusCode, resp.Header.Clone(), nil
}
