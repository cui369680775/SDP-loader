package main

import (
	"runtime"
	"sync"
	"time"
)

type ClientResourceStats struct {
	Samples           int64 `json:"samples"`
	PeakHeapMB        int64 `json:"peak_heap_mb"`
	PeakGoroutines    int   `json:"peak_goroutines"`
	GuardEvents       int64 `json:"guard_events"`
	MaxHeapMBGuard    int   `json:"max_heap_mb_guard"`
	MaxGoroutineGuard int   `json:"max_goroutine_guard"`
}

type clientResourceMonitor struct {
	mu        sync.Mutex
	stats     ClientResourceStats
	stop      chan struct{}
	done      chan struct{}
	maxHeapMB int
	maxG      int
}

func startClientResourceMonitor(maxHeapMB, maxGoroutines int) *clientResourceMonitor {
	m := &clientResourceMonitor{
		stats: ClientResourceStats{MaxHeapMBGuard: maxHeapMB, MaxGoroutineGuard: maxGoroutines},
		stop:  make(chan struct{}), done: make(chan struct{}),
		maxHeapMB: maxHeapMB, maxG: maxGoroutines,
	}
	m.sample()
	go func() {
		defer close(m.done)
		ticker := time.NewTicker(2 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-m.stop:
				return
			case <-ticker.C:
				m.sample()
			}
		}
	}()
	return m
}

func (m *clientResourceMonitor) sample() {
	if m == nil {
		return
	}
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	heapMB := int64(ms.HeapAlloc / (1024 * 1024))
	goroutines := runtime.NumGoroutine()
	m.mu.Lock()
	m.stats.Samples++
	if heapMB > m.stats.PeakHeapMB {
		m.stats.PeakHeapMB = heapMB
	}
	if goroutines > m.stats.PeakGoroutines {
		m.stats.PeakGoroutines = goroutines
	}
	if (m.maxHeapMB > 0 && int(heapMB) > m.maxHeapMB) ||
		(m.maxG > 0 && goroutines > m.maxG) {
		m.stats.GuardEvents++
	}
	m.mu.Unlock()
}

func (m *clientResourceMonitor) Stop() ClientResourceStats {
	if m == nil {
		return ClientResourceStats{}
	}
	close(m.stop)
	<-m.done
	m.sample()
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.stats
}
