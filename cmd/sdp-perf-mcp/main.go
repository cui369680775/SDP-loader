package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"quic-loader/internal/contract"
)

// Version is the adapter version. It is reported at initialize so a client can
// tell which tool surface it is talking to.
const Version = "0.1.0"

// verifyManagerURL fails fast on a malformed base URL and points at the most
// likely cause: an arguments list that was joined into one string.
func verifyManagerURL(raw string, argv []string) error {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fmt.Errorf("-manager is empty; expected something like http://127.0.0.1:18081")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return fmt.Errorf("-manager %q is not a valid URL: %w", trimmed, err)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return fmt.Errorf("-manager %q must start with http:// or https://", trimmed)
	}
	if parsed.Host == "" {
		return fmt.Errorf("-manager %q has no host:port; expected http://127.0.0.1:18081", trimmed)
	}
	for _, arg := range argv {
		if strings.Contains(arg, " ") && strings.HasPrefix(strings.TrimSpace(arg), "-") {
			return fmt.Errorf(
				"argument %q contains spaces, which means the arguments were passed as one string; "+
					"the host must split them (one argument per line), e.g. -manager then http://127.0.0.1:18081",
				arg)
		}
	}
	return nil
}

func main() {
	managerURL := flag.String("manager", "http://127.0.0.1:18081", "Manager base URL")
	listen := flag.String("listen", "", "Serve MCP over HTTP on this address (e.g. 127.0.0.1:18089); empty means stdio")
	toolStyle := flag.String("tool-name-style", "dotted", "Advertised tool names: dotted (diag.action) or underscore (diag_action)")
	flag.Parse()

	// A host that joins its argument list into one string (DSH did) turns
	// "-manager http://host:18081" into a single argument whose value is "/".
	// The process used to start happily, log a normal-looking banner, and then
	// fail every call with a confusing MANAGER_UNREACHABLE. Refuse to start.
	if err := verifyManagerURL(*managerURL, os.Args[1:]); err != nil {
		log.Fatal(err)
	}
	client := NewManagerClient(*managerURL)
	server := NewServer(client)
	if err := server.applyToolNameStyle(*toolStyle); err != nil {
		log.Fatal(err)
	}

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	if strings.TrimSpace(*listen) == "" {
		// stdout is the protocol channel: any log line written there would
		// corrupt the stream, so diagnostics go to stderr only.
		log.SetOutput(os.Stderr)
		log.Printf("sdp-perf-mcp %s (stdio) -> %s, %d tools", Version, *managerURL, len(server.order))
		if err := server.ServeStdio(ctx, os.Stdin, os.Stdout); err != nil && ctx.Err() == nil {
			log.Fatal(err)
		}
		return
	}

	if err := serveHTTP(ctx, server, *listen, *managerURL); err != nil {
		log.Fatal(err)
	}
}

// serveHTTP is the streamable-http transport: one POST per JSON-RPC message,
// plus a health endpoint for liveness checks.
func serveHTTP(ctx context.Context, server *Server, listen, managerURL string) error {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "version": Version, "tools": len(server.order)})
	})
	mux.HandleFunc("/mcp", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Mcp-Session-Id")
		if r.Method == http.MethodOptions {
			return
		}
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		// A tool call may legitimately wait on run.watch, so the body read is
		// bounded but the handler is not raced against the client timeout.
		raw, err := io.ReadAll(io.LimitReader(r.Body, 8<<20))
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		response := server.HandleMessage(r.Context(), raw)
		if response == nil {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(response)
	})

	listener, err := net.Listen("tcp", listen)
	if err != nil {
		return err
	}
	httpServer := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(shutdownCtx)
	}()
	log.Printf("sdp-perf-mcp %s on %s -> %s (%d tools, contract %s)", Version, listen, managerURL, len(server.order), contract.Version)
	if err := httpServer.Serve(listener); err != nil && err != http.ErrServerClosed {
		return fmt.Errorf("serve: %w", err)
	}
	return nil
}
