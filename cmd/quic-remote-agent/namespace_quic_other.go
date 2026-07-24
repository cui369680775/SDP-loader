//go:build !linux

package main

import (
	"fmt"
	"net/http"
	"time"
)

func namespaceQUICDo(namespace, method, target string, headers map[string]string, body []byte, insecureTLS bool, timeout time.Duration) ([]byte, int, http.Header, error) {
	return nil, 0, nil, fmt.Errorf("namespace QUIC requests require Linux")
}
