package main

import "testing"

// The exact failure seen on 2026-10-23: DSH stored the four arguments as one
// string, so flag parsing read "-manager" with the value "/". The process
// started, logged a healthy-looking banner, and every tool call then failed
// with MANAGER_UNREACHABLE. That is the worst kind of failure: it looks alive.
func TestVerifyManagerURLRejectsJoinedArguments(t *testing.T) {
	joined := []string{"-manager / http://127.0.0.1:18081 / -tool-name-style / underscore"}
	if err := verifyManagerURL("/", joined); err == nil {
		t.Fatal("a base URL of \"/\" must be rejected at startup")
	}
	if err := verifyManagerURL("http://127.0.0.1:18081", joined); err == nil {
		t.Fatal("joined arguments must be reported even when the URL itself parses")
	}
}

func TestVerifyManagerURLAcceptsValidForms(t *testing.T) {
	cases := []string{
		"http://127.0.0.1:18081",
		"https://manager.internal:18081",
		"http://10.19.240.28:18081",
	}
	for _, value := range cases {
		if err := verifyManagerURL(value, []string{"-manager", value}); err != nil {
			t.Fatalf("%s should be accepted: %v", value, err)
		}
	}
}

func TestVerifyManagerURLRejectsBadSchemes(t *testing.T) {
	for _, value := range []string{"", "   ", "127.0.0.1:18081", "ftp://127.0.0.1", "http://"} {
		if err := verifyManagerURL(value, nil); err == nil {
			t.Fatalf("%q should be rejected", value)
		}
	}
}

// A value containing spaces is fine when it is a legitimate URL fragment, but
// an argument that both starts with a dash and contains spaces is the signature
// of a joined argument list.
func TestVerifyManagerURLIgnoresHarmlessSpaces(t *testing.T) {
	if err := verifyManagerURL("http://127.0.0.1:18081", []string{"-listen", "127.0.0.1:18089"}); err != nil {
		t.Fatalf("normal argv must pass: %v", err)
	}
}
