package main

import (
	"crypto/tls"
	"net/http"
	"time"
)

// newManagerHTTPClient applies the Agent's configured Manager TLS policy to
// direct requests that happen outside the reverse poll session.
func newManagerHTTPClient(timeout time.Duration, insecureSkipVerify bool) *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.TLSClientConfig = &tls.Config{InsecureSkipVerify: insecureSkipVerify} //nolint:gosec // Explicit per-Agent configuration for self-signed Managers.
	return &http.Client{Timeout: timeout, Transport: transport}
}
