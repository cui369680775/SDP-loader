package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// MockServerStartRequest defines the payload for starting an in-process mock server.
// The port is completely user-defined according to SDP RBAC authorization.
type MockServerStartRequest struct {
	Port     int    `json:"port"`
	Protocol string `json:"protocol"` // "http" (default) or "tcp"
}

// MockServerStatusResponse exposes live connection metrics for dual-end alignment.
type MockServerStatusResponse struct {
	Running               bool   `json:"running"`
	Port                  int    `json:"port"`
	Protocol              string `json:"protocol"`
	StartedAt             string `json:"started_at,omitempty"`
	UptimeSec             int64  `json:"uptime_sec"`
	ActiveConnections     int64  `json:"active_connections"`
	PeakActiveConnections int64  `json:"peak_active_connections"`
	TotalAccepted         int64  `json:"total_accepted"`
	ClosedConnections     int64  `json:"closed_connections"`
	RequestsReceived      int64  `json:"requests_received"`
	BytesReceived         int64  `json:"bytes_received"`
	BytesSent             int64  `json:"bytes_sent"`
}

type managedMockServer struct {
	mu                    sync.RWMutex
	port                  int
	protocol              string
	running               bool
	startedAt             time.Time
	listener              net.Listener
	httpServer            *http.Server
	stopChan              chan struct{}
	activeConns           int64
	peakActiveConns       int64
	totalAccepted         int64
	closedConns           int64
	requestsReceived      int64
	bytesReceived         int64
	bytesSent             int64
	trackedConns          map[net.Conn]struct{}
	trackedConnsMu        sync.Mutex
}

func newManagedMockServer() *managedMockServer {
	return &managedMockServer{
		trackedConns: make(map[net.Conn]struct{}),
	}
}

func (m *managedMockServer) start(port int, protocol string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if port <= 0 || port > 65535 {
		return fmt.Errorf("invalid port %d: must be between 1 and 65535 matching your SDP RBAC authorization", port)
	}

	protocol = strings.ToLower(strings.TrimSpace(protocol))
	if protocol == "" {
		protocol = "http"
	}
	if protocol != "http" && protocol != "tcp" {
		return fmt.Errorf("unsupported protocol %q: must be http or tcp", protocol)
	}

	if m.running {
		if m.port == port && m.protocol == protocol {
			return nil // already running with same config
		}
	}

	addr := fmt.Sprintf(":%d", port)
	// 先把新端口绑上，再停旧服务：否则换端口失败时会把在跑的服务停掉且无法恢复。
	// 同端口换协议属于特例，必须先释放旧监听才可能绑上。
	if m.running && m.port == port {
		m.stopLocked()
	}
	newListener, err := net.Listen("tcp", addr)
	if err != nil {
		return fmt.Errorf("listen on %s failed: %w", addr, err)
	}
	if m.running {
		m.stopLocked()
	}
	ln := newListener

	m.listener = ln
	m.port = port
	m.protocol = protocol
	m.running = true
	m.startedAt = time.Now()
	m.stopChan = make(chan struct{})
	atomic.StoreInt64(&m.activeConns, 0)
	atomic.StoreInt64(&m.peakActiveConns, 0)
	atomic.StoreInt64(&m.totalAccepted, 0)
	atomic.StoreInt64(&m.closedConns, 0)
	atomic.StoreInt64(&m.requestsReceived, 0)
	atomic.StoreInt64(&m.bytesReceived, 0)
	atomic.StoreInt64(&m.bytesSent, 0)
	m.trackedConns = make(map[net.Conn]struct{})

	if protocol == "http" {
		mux := http.NewServeMux()
		mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
			atomic.AddInt64(&m.requestsReceived, 1)
			if r.Body != nil {
				n, _ := io.Copy(io.Discard, r.Body)
				atomic.AddInt64(&m.bytesReceived, n)
				_ = r.Body.Close()
			}
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Connection", "keep-alive")
			resp := fmt.Sprintf(`{"status":"ok","time":"%s","active_connections":%d}`+"\n",
				time.Now().Format(time.RFC3339Nano), atomic.LoadInt64(&m.activeConns))
			w.WriteHeader(http.StatusOK)
			wn, _ := w.Write([]byte(resp))
			atomic.AddInt64(&m.bytesSent, int64(wn))
		})

		m.httpServer = &http.Server{
			Handler: mux,
			ConnState: func(conn net.Conn, state http.ConnState) {
				switch state {
				case http.StateNew:
					active := atomic.AddInt64(&m.activeConns, 1)
					atomic.AddInt64(&m.totalAccepted, 1)
					m.updatePeak(active)
					m.trackedConnsMu.Lock()
					m.trackedConns[conn] = struct{}{}
					m.trackedConnsMu.Unlock()
				case http.StateClosed, http.StateHijacked:
					atomic.AddInt64(&m.activeConns, -1)
					atomic.AddInt64(&m.closedConns, 1)
					m.trackedConnsMu.Lock()
					delete(m.trackedConns, conn)
					m.trackedConnsMu.Unlock()
				}
			},
		}

		// Capture the server in a local: stop() nils m.httpServer, so reading the
		// field from the goroutine races with shutdown and used to nil-deref once
		// the whole package ran under parallel load.
		srv := m.httpServer
		go func() {
			if serveErr := srv.Serve(ln); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
				// logging or error tracking
			}
		}()
	} else {
		// TCP echo / ping-pong mode
		go m.runTCP(ln)
	}

	return nil
}

func (m *managedMockServer) runTCP(ln net.Listener) {
	for {
		conn, err := ln.Accept()
		if err != nil {
			select {
			case <-m.stopChan:
				return
			default:
				time.Sleep(10 * time.Millisecond)
				continue
			}
		}

		active := atomic.AddInt64(&m.activeConns, 1)
		atomic.AddInt64(&m.totalAccepted, 1)
		m.updatePeak(active)

		m.trackedConnsMu.Lock()
		m.trackedConns[conn] = struct{}{}
		m.trackedConnsMu.Unlock()

		go func(c net.Conn) {
			defer func() {
				_ = c.Close()
				atomic.AddInt64(&m.activeConns, -1)
				atomic.AddInt64(&m.closedConns, 1)
				m.trackedConnsMu.Lock()
				delete(m.trackedConns, c)
				m.trackedConnsMu.Unlock()
			}()

			buf := make([]byte, 4096)
			for {
				n, readErr := c.Read(buf)
				if n > 0 {
					atomic.AddInt64(&m.bytesReceived, int64(n))
					atomic.AddInt64(&m.requestsReceived, 1)
					// Echo back or respond PONG
					wn, writeErr := c.Write(buf[:n])
					if wn > 0 {
						atomic.AddInt64(&m.bytesSent, int64(wn))
					}
					if writeErr != nil {
						return
					}
				}
				if readErr != nil {
					return
				}
			}
		}(conn)
	}
}

func (m *managedMockServer) updatePeak(active int64) {
	for {
		current := atomic.LoadInt64(&m.peakActiveConns)
		if active <= current {
			break
		}
		if atomic.CompareAndSwapInt64(&m.peakActiveConns, current, active) {
			break
		}
	}
}

func (m *managedMockServer) stop() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.stopLocked()
}

func (m *managedMockServer) stopLocked() error {
	if !m.running {
		return nil
	}
	m.running = false
	if m.stopChan != nil {
		close(m.stopChan)
	}
	if m.httpServer != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = m.httpServer.Shutdown(ctx)
		m.httpServer = nil
	}
	if m.listener != nil {
		_ = m.listener.Close()
		m.listener = nil
	}
	m.trackedConnsMu.Lock()
	for conn := range m.trackedConns {
		_ = conn.Close()
	}
	m.trackedConns = make(map[net.Conn]struct{})
	m.trackedConnsMu.Unlock()
	return nil
}

func (m *managedMockServer) status() MockServerStatusResponse {
	m.mu.RLock()
	defer m.mu.RUnlock()

	var uptime int64
	var startedAtStr string
	if m.running && !m.startedAt.IsZero() {
		uptime = int64(time.Since(m.startedAt).Seconds())
		startedAtStr = m.startedAt.Format(time.RFC3339)
	}

	return MockServerStatusResponse{
		Running:               m.running,
		Port:                  m.port,
		Protocol:              m.protocol,
		StartedAt:             startedAtStr,
		UptimeSec:             uptime,
		ActiveConnections:     atomic.LoadInt64(&m.activeConns),
		PeakActiveConnections: atomic.LoadInt64(&m.peakActiveConns),
		TotalAccepted:         atomic.LoadInt64(&m.totalAccepted),
		ClosedConnections:     atomic.LoadInt64(&m.closedConns),
		RequestsReceived:      atomic.LoadInt64(&m.requestsReceived),
		BytesReceived:         atomic.LoadInt64(&m.bytesReceived),
		BytesSent:             atomic.LoadInt64(&m.bytesSent),
	}
}

// Handlers on Server

func (s *Server) handleMockStart(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	var req MockServerStartRequest
	if err := decodeJSON(r.Body, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid json: " + err.Error()})
		return
	}

	if s.mockServer == nil {
		s.mockServer = newManagedMockServer()
	}

	if err := s.mockServer.start(req.Port, req.Protocol); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	writeJSON(w, http.StatusOK, s.mockServer.status())
}

func (s *Server) handleMockStatus(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	if s.mockServer == nil {
		writeJSON(w, http.StatusOK, MockServerStatusResponse{Running: false})
		return
	}

	writeJSON(w, http.StatusOK, s.mockServer.status())
}

func (s *Server) handleMockStop(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	if s.mockServer != nil {
		_ = s.mockServer.stop()
	}

	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": "stopped"})
}
