package main

import "testing"

func TestClientResourceMonitorSamplesAndStops(t *testing.T) {
	monitor := startClientResourceMonitor(0, 0)
	stats := monitor.Stop()
	if stats.Samples < 2 {
		t.Fatalf("expected initial and final samples, got %+v", stats)
	}
	if stats.PeakGoroutines <= 0 {
		t.Fatalf("peak goroutines not recorded: %+v", stats)
	}
}
