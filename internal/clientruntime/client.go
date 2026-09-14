package clientruntime

import (
	"sync"
	"sync/atomic"
)

type ClientState struct {
	busy  atomic.Bool
	token atomic.Value
	mu    sync.Mutex
}

func (s *ClientState) TryBegin() bool {
	return s.busy.CompareAndSwap(false, true)
}

func (s *ClientState) End() {
	s.busy.Store(false)
}

func (s *ClientState) Do(fn func()) bool {
	if !s.TryBegin() {
		return false
	}
	defer s.End()
	s.mu.Lock()
	defer s.mu.Unlock()
	fn()
	return true
}

func (s *ClientState) SetToken(token string) {
	s.token.Store(token)
}

func (s *ClientState) Token() string {
	value := s.token.Load()
	if value == nil {
		return ""
	}
	return value.(string)
}
