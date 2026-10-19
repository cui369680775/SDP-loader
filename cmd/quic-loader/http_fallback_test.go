package main

import (
	"errors"
	"testing"
)

func TestIsQUICTransportFailure(t *testing.T) {
	tests := []struct {
		name string
		err  error
		want bool
	}{
		{name: "nil", err: nil, want: false},
		{name: "quic idle timeout", err: errors.New("timeout: no recent network activity"), want: true},
		{name: "quic handshake timeout", err: errors.New("handshake timeout"), want: true},
		{name: "ordinary timeout", err: errors.New("context deadline exceeded"), want: false},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := isQUICTransportFailure(test.err); got != test.want {
				t.Fatalf("isQUICTransportFailure(%v) = %v, want %v", test.err, got, test.want)
			}
		})
	}
}
