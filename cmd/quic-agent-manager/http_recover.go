package main

import (
	"log"
	"net/http"
	"runtime/debug"

	"quic-loader/internal/apierr"
)

// managerHandler is the Manager's top-level HTTP handler. Every route is
// registered on http.DefaultServeMux, so wrapping the mux is the only place
// that can guard all of them: net/http recovers panics per connection, but a
// panic inside a goroutine a handler spawned (monitoring, SSH tunnels, job
// dispatch) still takes the whole process down, and that process owns every
// Agent registry, SSH tunnel and in-flight command result.
func managerHandler() http.Handler {
	return recoverManagerHandler("manager", apierr.RequestIDMiddleware(http.DefaultServeMux))
}

func recoverManagerHandler(component string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if recovered := recover(); recovered != nil {
				log.Printf("[error] %s handler panic on %s %s: %v\n%s", component, r.Method, r.URL.Path, recovered, debug.Stack())
				// Best effort: a handler may have already written a status or
				// a partial body, in which case this is a no-op and the peer
				// sees what was flushed. Losing the connection is still better
				// than losing the Manager and every registered Agent.
				defer func() { _ = recover() }()
				w.WriteHeader(http.StatusInternalServerError)
			}
		}()
		next.ServeHTTP(w, r)
	})
}
