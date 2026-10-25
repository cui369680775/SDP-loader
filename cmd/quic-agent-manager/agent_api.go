package main

// Read-only endpoints for the built-in assistant's memory and skills.
//
// These exist so the operator can see what the assistant is working from and
// correct it. A memory system nobody can inspect turns a wrong fact into a
// permanent belief; showing the list, the run it came from and the date is what
// keeps it auditable.

import (
	"net/http"
	"strconv"
	"strings"

	"quic-loader/internal/llmclient"
)

// handleAgentSkills lists the selectable behaviours. It never returns the
// system prompt body to the browser: the hint is an implementation detail, the
// title and description are what an operator chooses by.
func (s *Server) handleAgentSkills(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.rejectRemoteAnalysis(w, r) {
		return
	}
	skills := s.skills.List()
	out := make([]map[string]any, 0, len(skills))
	for _, skill := range skills {
		out = append(out, map[string]any{
			"name":        skill.Name,
			"title":       skill.Title,
			"description": skill.Description,
			"tools":       skill.Tools,
			"source":      skill.Source,
		})
	}
	writeJSON(w, map[string]any{"skills": out, "problems": s.skills.ValidateSkills()})
}

// handleAgentSessions lists or loads persisted conversations.
//
// GET                       → list
// GET ?session_id=<id>      → full message history
func (s *Server) handleAgentSessions(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if s.rejectRemoteAnalysis(w, r) {
		return
	}
	if s.memory == nil {
		writeJSON(w, map[string]any{"sessions": []any{}})
		return
	}
	// Renaming and deleting are management actions, not model actions: they
	// are not exposed as tools, so the assistant cannot rename its own thread
	// or delete evidence.
	switch r.Method {
	case http.MethodPost:
		s.handleSessionMutation(w, r)
		return
	case http.MethodDelete:
		s.handleSessionMutation(w, r)
		return
	case http.MethodGet:
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if id := strings.TrimSpace(r.URL.Query().Get("session_id")); id != "" {
		messages, updated, ok := s.memory.LoadSession(id)
		if !ok {
			http.Error(w, "session not found", http.StatusNotFound)
			return
		}
		summary, upto := s.memory.SessionSummaryNote(id)
		writeJSON(w, map[string]any{
			"session_id":   id,
			"updated":      updated,
			"skill":        s.memory.SessionSkill(id),
			"messages":     sessionMessagesForUI(messages),
			"summary":      summary,
			"summary_upto": upto,
		})
		return
	}
	limit := 20
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 {
			limit = parsed
		}
	}
	writeJSON(w, map[string]any{"sessions": s.memory.ListSessions(limit)})
}

// handleAgentFacts exposes the measured-fact list. Facts are append-only, so
// there is no write endpoint here: the only writers are run finalize and an
// explicit tool call, both of which carry provenance.
func (s *Server) handleAgentFacts(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.rejectRemoteAnalysis(w, r) {
		return
	}
	if s.memory == nil {
		writeJSON(w, map[string]any{"facts": []any{}})
		return
	}
	limit := 50
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 {
			limit = parsed
		}
	}
	facts := s.memory.Facts(limit)
	out := make([]map[string]any, 0, len(facts))
	for _, fact := range facts {
		out = append(out, map[string]any{
			"date":   fact.Date,
			"env":    fact.Env,
			"metric": fact.Metric,
			"value":  fact.Value,
			"unit":   fact.Unit,
			"run_id": fact.RunID,
			"note":   fact.Note,
		})
	}
	writeJSON(w, map[string]any{"facts": out})
}

// handleSessionMutation renames (POST) or deletes (DELETE) one conversation.
//
// Both are deliberately Manager-side only: they are not MCP tools, so a model
// cannot rename its own thread to hide what it did, and cannot delete the
// transcript that holds its evidence.
func (s *Server) handleSessionMutation(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID    string `json:"id"`
		Title string `json:"title"`
	}
	if r.Method == http.MethodDelete {
		req.ID = strings.TrimSpace(r.URL.Query().Get("session_id"))
	} else if err := decodeJSON(w, r, &req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": err.Error()})
		return
	}
	id := strings.TrimSpace(req.ID)
	if id == "" {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "缺少 session_id"})
		return
	}
	if r.Method == http.MethodDelete {
		if err := s.memory.DeleteSession(id); err != nil {
			w.WriteHeader(http.StatusNotFound)
			writeJSON(w, map[string]string{"error": err.Error()})
			return
		}
		s.chatMu.Lock()
		delete(s.chatSessions, id)
		s.chatMu.Unlock()
		writeJSON(w, map[string]any{"ok": true, "deleted": id})
		return
	}
	if err := s.memory.RenameSession(id, req.Title); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, map[string]any{"ok": true, "id": id, "title": strings.TrimSpace(req.Title)})
}

// sessionMessagesForUI converts stored messages into what the transcript needs.
//
// Two things are stripped: the system prompt (it is rebuilt per turn and is
// several KB of retrieved knowledge) and tool plumbing (tool calls and their
// results are bookkeeping, not conversation). What remains is the operator's
// turns plus the assistant's answers, with image refs turned into URLs the
// browser can render.
func sessionMessagesForUI(messages []llmclient.Message) []assistantMessage {
	out := make([]assistantMessage, 0, len(messages))
	for _, item := range messages {
		if item.Role != "user" && item.Role != "assistant" {
			continue
		}
		text := strings.TrimSpace(item.Content)
		if text == "" && len(item.Parts) == 0 {
			continue
		}
		entry := assistantMessage{Role: item.Role, Content: text}
		for _, part := range item.Parts {
			if part.Type != "image_url" || part.ImageURL == nil {
				continue
			}
			url := part.ImageURL.URL
			if strings.HasPrefix(url, "attach://") {
				url = "/api/analysis/agent/attachments/" + strings.TrimPrefix(url, "attach://")
			}
			entry.Images = append(entry.Images, url)
		}
		out = append(out, entry)
	}
	return out
}

// handleAgentAttachment serves one stored image so a restored session can show
// past screenshots. Path traversal is blocked in readAttachment; this handler
// only adds the response headers.
func (s *Server) handleAgentAttachment(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.rejectRemoteAnalysis(w, r) {
		return
	}
	if s.memory == nil {
		http.NotFound(w, r)
		return
	}
	file := strings.TrimSpace(strings.TrimPrefix(r.URL.Path, "/api/analysis/agent/attachments/"))
	data, mime, err := s.memory.readAttachment(file)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Cache-Control", "private, max-age=86400")
	_, _ = w.Write(data)
}
