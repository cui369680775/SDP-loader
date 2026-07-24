//go:build !linux

package main

import "fmt"

func namespaceHTTPPost(namespace, target string, body []byte, insecureTLS bool) ([]byte, error) {
	return nil, fmt.Errorf("namespace HTTP requests require Linux")
}
