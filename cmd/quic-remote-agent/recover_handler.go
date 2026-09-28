package main

import (
	"log"
	"net/http"
	"runtime/debug"
)

// recoverHandler converts a panic in any handler into a 500 instead of killing
// the process. The Agent runs every workload, every monitoring run and every
// WireGuard namespace it supervises, and the reverse channel calls handlers
// directly through httptest recorders, which bypasses the per-connection
// recover net/http installs on a real server. A single panic there used to take
// down all in-flight pressure tests with it.
func recoverHandler(component string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if recovered := recover(); recovered != nil {
				log.Printf("[error] %s handler panic on %s %s: %v\n%s", component, r.Method, r.URL.Path, recovered, debug.Stack())
				// The response may already be half written, in which case this
				// is a no-op and the peer sees a truncated body; that is still
				// better than losing every other running task.
				defer func() { _ = recover() }()
				w.WriteHeader(http.StatusInternalServerError)
			}
		}()
		next.ServeHTTP(w, r)
	})
}
