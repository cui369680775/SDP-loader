package main

import (
	"encoding/json"
	"net/http"
)

type analysisProgress struct {
	Stage string `json:"stage"`
	Chars int    `json:"chars,omitempty"`
}

func wantsAnalysisStream(r *http.Request) bool {
	return r.Header.Get("Accept") == "text/event-stream"
}

func writeAnalysisEvent(w http.ResponseWriter, event string, payload any) bool {
	flusher, ok := w.(http.Flusher)
	if !ok {
		return false
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return false
	}
	_, err = w.Write([]byte("event: " + event + "\ndata: " + string(data) + "\n\n"))
	if err != nil {
		return false
	}
	flusher.Flush()
	return true
}

func beginAnalysisStream(w http.ResponseWriter) bool {
	if _, ok := w.(http.Flusher); !ok {
		return false
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")
	return true
}
