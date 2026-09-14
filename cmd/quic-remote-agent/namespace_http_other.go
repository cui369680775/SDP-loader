//go:build !linux

package main

import (
	"fmt"
	"net/http"
	"time"
)

func namespaceHTTPPost(namespace, target string, body []byte, insecureTLS bool) ([]byte, error) {
	return nil, fmt.Errorf("namespace HTTP requests require Linux")
}

var namespaceHTTPDoFn func(namespace, device, method, target string, headers map[string]string, body []byte, insecureTLS bool, timeout time.Duration) ([]byte, int, http.Header, error)

func namespaceHTTPDo(namespace, device, method, target string, headers map[string]string, body []byte, insecureTLS bool, timeout time.Duration) ([]byte, int, http.Header, error) {
	if namespaceHTTPDoFn != nil {
		return namespaceHTTPDoFn(namespace, device, method, target, headers, body, insecureTLS, timeout)
	}
	return nil, 0, nil, fmt.Errorf("namespace HTTP requests require Linux")
}
