//go:build linux

package main

import (
	"bytes"
	"crypto/tls"
	"fmt"
	"io"
	"net/http"
	"runtime"
	"time"

	"golang.org/x/sys/unix"
)

// namespaceHTTPPost sends refresh traffic through the target client's namespace.
func namespaceHTTPPost(namespace, target string, body []byte, insecureTLS bool) ([]byte, error) {
	result, status, _, err := namespaceHTTPDo(namespace, http.MethodPost, target, map[string]string{"Content-Type": "application/json"}, body, insecureTLS)
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("HTTP %d: %s", status, string(result))
	}
	return result, nil
}

// namespaceHTTPDo executes one request on a locked OS thread because network
// namespaces are thread-scoped. Connections are never reused across namespaces.
func namespaceHTTPDo(namespace, method, target string, headers map[string]string, body []byte, insecureTLS bool) ([]byte, int, http.Header, error) {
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
	client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: insecureTLS}, DisableKeepAlives: true}}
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
