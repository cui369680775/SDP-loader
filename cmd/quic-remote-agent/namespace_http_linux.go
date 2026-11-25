//go:build linux

package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	nsClientsMu sync.Mutex
	nsClients   = map[string]*http.Client{}
)

// namespaceGoClient returns a pooled HTTP client whose every dial happens on a
// dedicated OS thread that lives inside the client's network namespace. Keeping
// the transport per namespace is what makes keep-alive possible: the previous
// implementation forked one curl process per request, so every request paid a
// namespace switch plus a TCP handshake.
func namespaceGoClient(namespace, device string, insecureTLS bool, timeout time.Duration) (*http.Client, error) {
	key := fmt.Sprintf("%s|%s|%t", namespace, device, insecureTLS)
	nsClientsMu.Lock()
	defer nsClientsMu.Unlock()
	if c, ok := nsClients[key]; ok {
		return c, nil
	}
	d, err := namespaceDialer(namespace, device)
	if err != nil {
		return nil, err
	}
	tr := &http.Transport{
		DialContext:         d.DialContext,
		TLSClientConfig:     &tls.Config{InsecureSkipVerify: insecureTLS}, //nolint:gosec
		MaxIdleConns:        1024,
		MaxIdleConnsPerHost: 256,
		IdleConnTimeout:     120 * time.Second,
	}
	c := &http.Client{Transport: tr, Timeout: timeout}
	nsClients[key] = c
	return c, nil
}

func namespaceHTTPGoDo(namespace, device, method, target string, headers map[string]string, body []byte, insecureTLS bool, timeout time.Duration) ([]byte, int, http.Header, error) {
	client, err := namespaceGoClient(namespace, device, insecureTLS, timeout)
	if err != nil {
		return nil, 0, nil, err
	}
	var reader io.Reader
	if len(body) > 0 {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequest(method, target, reader)
	if err != nil {
		return nil, 0, nil, err
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, 0, nil, err
	}
	defer resp.Body.Close()
	data, readErr := io.ReadAll(resp.Body)
	return data, resp.StatusCode, resp.Header, readErr
}

// namespaceHTTPDo prefers the pooled Go client and falls back to the historical
// curl-per-request path when the namespace thread cannot be established.
// SDP_NS_HTTP_CURL=1 forces the old behaviour for comparison.
func namespaceHTTPDo(namespace, device, method, target string, headers map[string]string, body []byte, insecureTLS bool, timeout time.Duration) ([]byte, int, http.Header, error) {
	if os.Getenv("SDP_NS_HTTP_CURL") != "1" {
		resp, status, hdr, err := namespaceHTTPGoDo(namespace, device, method, target, headers, body, insecureTLS, timeout)
		if err == nil {
			return resp, status, hdr, nil
		}
		log.Printf("[warn] namespace %s pooled HTTP failed (%v), falling back to curl", namespace, err)
	}
	return namespaceHTTPDoCurl(namespace, device, method, target, headers, body, insecureTLS, timeout)
}

// namespaceHTTPPost sends an HTTP/1.1 or HTTP/2 request through the target
// client's namespace. Control-plane refreshToken calls use namespaceQUICDo.
func namespaceHTTPPost(namespace, target string, body []byte, insecureTLS bool) ([]byte, error) {
	result, status, _, err := namespaceHTTPDo(namespace, "", http.MethodPost, target, map[string]string{"Content-Type": "application/json"}, body, insecureTLS, 10*time.Second)
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("HTTP %d: %s", status, string(result))
	}
	return result, nil
}

// namespaceHTTPDo runs curl in a dedicated ip netns exec process. Go's HTTP
// transport may create its dial socket from an internal goroutine, which is not
// guaranteed to remain on the thread that called setns. A child process keeps
// every socket in the requested network namespace, and --interface prevents a
// direct Agent host-network fallback.
func namespaceHTTPDoCurl(namespace, device, method, target string, headers map[string]string, body []byte, insecureTLS bool, timeout time.Duration) ([]byte, int, http.Header, error) {
	if strings.TrimSpace(namespace) == "" {
		return nil, 0, nil, fmt.Errorf("business namespace is empty")
	}
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	bodyFile, err := os.CreateTemp("", "sdp-namespace-body-*")
	if err != nil {
		return nil, 0, nil, err
	}
	bodyPath := bodyFile.Name()
	if err := bodyFile.Close(); err != nil {
		_ = os.Remove(bodyPath)
		return nil, 0, nil, err
	}
	defer os.Remove(bodyPath)
	headerFile, err := os.CreateTemp("", "sdp-namespace-headers-*")
	if err != nil {
		return nil, 0, nil, err
	}
	headerPath := headerFile.Name()
	if err := headerFile.Close(); err != nil {
		_ = os.Remove(headerPath)
		return nil, 0, nil, err
	}
	defer os.Remove(headerPath)

	ctx, cancel := context.WithTimeout(context.Background(), timeout+2*time.Second)
	defer cancel()
	args := namespaceCurlArgs(namespace, device, method, target, headers, insecureTLS, timeout, bodyPath, headerPath, len(body) > 0)
	cmd := exec.CommandContext(ctx, "ip", args...)
	cmd.Stdin = bytes.NewReader(body)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	runErr := cmd.Run()
	response, readErr := os.ReadFile(bodyPath)
	headerData, _ := os.ReadFile(headerPath)
	status, statusErr := strconv.Atoi(strings.TrimSpace(stdout.String()))
	if runErr != nil {
		if ctx.Err() != nil {
			return response, status, namespaceCurlHeaders(headerData), fmt.Errorf("namespace %s device %s request timed out after %s", namespace, device, timeout)
		}
		return response, status, namespaceCurlHeaders(headerData), fmt.Errorf("namespace %s device %s curl failed: %w: %s", namespace, device, runErr, strings.TrimSpace(stderr.String()))
	}
	if statusErr != nil || status <= 0 {
		return response, 0, namespaceCurlHeaders(headerData), fmt.Errorf("namespace %s device %s curl returned invalid HTTP status %q", namespace, device, strings.TrimSpace(stdout.String()))
	}
	if readErr != nil {
		return nil, status, namespaceCurlHeaders(headerData), readErr
	}
	return response, status, namespaceCurlHeaders(headerData), nil
}

func namespaceCurlArgs(namespace, device, method, target string, headers map[string]string, insecureTLS bool, timeout time.Duration, bodyPath, headerPath string, hasBody bool) []string {
	args := []string{
		"netns", "exec", namespace,
		"curl", "--silent", "--show-error", "--location",
		"--request", method,
		"--max-time", strconv.FormatFloat(timeout.Seconds(), 'f', -1, 64),
		"--output", bodyPath,
		"--dump-header", headerPath,
		"--write-out", "%{http_code}",
	}
	if strings.TrimSpace(device) != "" {
		args = append(args, "--interface", device)
	}
	if insecureTLS {
		args = append(args, "--insecure")
	}
	keys := make([]string, 0, len(headers))
	for key := range headers {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		args = append(args, "--header", key+": "+headers[key])
	}
	if hasBody {
		args = append(args, "--data-binary", "@-")
	}
	return append(args, target)
}

func namespaceCurlHeaders(raw []byte) http.Header {
	sections := strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n\n")
	for index := len(sections) - 1; index >= 0; index-- {
		lines := strings.Split(sections[index], "\n")
		if len(lines) == 0 || !strings.HasPrefix(strings.TrimSpace(lines[0]), "HTTP/") {
			continue
		}
		headers := make(http.Header)
		for _, line := range lines[1:] {
			key, value, ok := strings.Cut(line, ":")
			if ok {
				headers.Add(strings.TrimSpace(key), strings.TrimSpace(value))
			}
		}
		return headers
	}
	return make(http.Header)
}
