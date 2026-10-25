package main

// Attachment lifecycle for the built-in assistant.
//
// agent_attach.go writes every pasted screenshot into
// <work-dir>/agent-memory/attachments/ and never removes one: images are
// content-addressed, so re-sending the same screenshot does not grow the
// directory, but a year of test evidence still does. Left alone the directory
// grows without bound, which eventually matters on the machines this Manager
// runs on (a laptop disk, or a VM shared with the test agents).
//
// The sweeper is reference-aware on purpose. Deleting by age alone would break
// a thread an operator still uses: the session JSON keeps `attach://<hash>.png`
// and the image is re-read every time that thread is opened. So the rule is:
//
//	1. referenced by any session            -> never delete
//	2. unreferenced and very recent         -> keep (an upload in flight)
//	3. unreferenced and older than maxAge   -> delete
//	4. unreferenced and total over the cap  -> delete oldest first
//
// Rule 2 exists because SaveImage writes the file before the session that will
// reference it is saved; a sweeper that ran in that window would delete the
// screenshot the operator just attached.

import (
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	// attachmentGracePeriod protects an image whose session file has not been
	// written yet. SaveImage happens first, SaveSessionWithSkill a few hundred
	// milliseconds later; ten minutes covers a slow model turn too.
	attachmentGracePeriod = 10 * time.Minute
	// maxAttachmentAge is when an unreferenced image becomes garbage. A month
	// keeps last sprint's screenshots while bounding the directory.
	maxAttachmentAge = 30 * 24 * time.Hour
	// maxAttachmentBytes caps the directory when nothing is old enough to
	// expire. Oldest-first, so an active thread's images survive.
	maxAttachmentBytes = int64(512 << 20)
	// attachmentSweepInterval is deliberately slow: this is housekeeping, and
	// a boot-time pass already handles the backlog.
	attachmentSweepInterval = time.Hour
)

// attachmentPolicy is parameterised so tests can drive the sweeper without
// waiting a month, and so an operator can tighten it without a rebuild later.
type attachmentPolicy struct {
	Grace    time.Duration
	MaxAge   time.Duration
	MaxBytes int64
	Now      time.Time
}

func defaultAttachmentPolicy() attachmentPolicy {
	return attachmentPolicy{
		Grace:    attachmentGracePeriod,
		MaxAge:   maxAttachmentAge,
		MaxBytes: maxAttachmentBytes,
		Now:      time.Now(),
	}
}

// AttachmentStats is what the operator needs to answer "is this thing
// actually cleaning up". Numbers, not a promise.
type AttachmentStats struct {
	Dir          string    `json:"dir"`
	Files        int       `json:"files"`
	Bytes        int64     `json:"bytes"`
	Referenced   int       `json:"referenced"`
	OrphanFiles  int       `json:"orphan_files"`
	OrphanBytes  int64     `json:"orphan_bytes"`
	MaxBytes     int64     `json:"max_bytes"`
	MaxAgeHours  float64   `json:"max_age_hours"`
	GraceMinutes float64   `json:"grace_minutes"`
	LastSweepAt  time.Time `json:"last_sweep_at,omitempty"`
	LastSweepDel int       `json:"last_sweep_deleted"`
	LastSweepByt int64     `json:"last_sweep_bytes"`
}

// AttachmentSweepResult reports what one pass did, so a manual "clean now"
// button can show a real number instead of a spinner that means nothing.
type AttachmentSweepResult struct {
	Scanned    int       `json:"scanned"`
	Referenced int       `json:"referenced"`
	Deleted    int       `json:"deleted"`
	FreedBytes int64     `json:"freed_bytes"`
	Kept       int       `json:"kept"`
	Problems   []string  `json:"problems,omitempty"`
	At         time.Time `json:"at"`
}

// sweepMu serialises passes so the hourly goroutine and a manual click cannot
// both decide a file is garbage and race on the same Remove.
var sweepMu sync.Mutex

// referencedAttachments scans every stored session for attach:// references.
// It works on raw bytes rather than unmarshalling: the session schema has
// changed twice already, and a reference counter that breaks on the next field
// rename would quietly start deleting live screenshots.
func (m *AgentMemory) referencedAttachments() map[string]bool {
	out := map[string]bool{}
	entries, err := os.ReadDir(m.sessionDir())
	if err != nil {
		return out
	}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(m.sessionDir(), entry.Name()))
		if err != nil {
			continue
		}
		text := string(raw)
		for offset := 0; ; {
			index := strings.Index(text[offset:], "attach://")
			if index < 0 {
				break
			}
			start := offset + index + len("attach://")
			end := start
			for end < len(text) && isAttachmentNameByte(text[end]) {
				end++
			}
			if end > start {
				out[text[start:end]] = true
			}
			offset = end
			if offset >= len(text) {
				break
			}
		}
	}
	return out
}

// isAttachmentNameByte accepts the characters a content-addressed filename can
// contain. Anything else ends the token: JSON quotes, escaped slashes, prose.
func isAttachmentNameByte(b byte) bool {
	switch {
	case b >= 'a' && b <= 'z', b >= 'A' && b <= 'Z', b >= '0' && b <= '9':
		return true
	case b == '.', b == '_', b == '-':
		return true
	}
	return false
}

// AttachmentStats reports the current footprint without changing anything.
func (m *AgentMemory) AttachmentStats() AttachmentStats {
	sweepMu.Lock()
	defer sweepMu.Unlock()
	stats := AttachmentStats{
		Dir:          m.attachmentDir(),
		MaxBytes:     maxAttachmentBytes,
		MaxAgeHours:  maxAttachmentAge.Hours(),
		GraceMinutes: attachmentGracePeriod.Minutes(),
	}
	referenced := m.referencedAttachments()
	items := m.attachmentFiles()
	for _, item := range items {
		stats.Files++
		stats.Bytes += item.size
		if referenced[item.name] {
			stats.Referenced++
			continue
		}
		stats.OrphanFiles++
		stats.OrphanBytes += item.size
	}
	return stats
}

type attachmentFile struct {
	name    string
	size    int64
	modTime time.Time
}

func (m *AgentMemory) attachmentFiles() []attachmentFile {
	entries, err := os.ReadDir(m.attachmentDir())
	if err != nil {
		return nil
	}
	items := make([]attachmentFile, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || strings.HasPrefix(entry.Name(), ".tmp-") {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		items = append(items, attachmentFile{name: entry.Name(), size: info.Size(), modTime: info.ModTime()})
	}
	return items
}

// SweepAttachments removes garbage under the given policy. A dry run computes
// the same set and returns without touching disk, which is what the "预览" path
// uses before an operator trusts the button.
func (m *AgentMemory) SweepAttachments(policy attachmentPolicy, dryRun bool) AttachmentSweepResult {
	sweepMu.Lock()
	defer sweepMu.Unlock()
	if policy.Now.IsZero() {
		policy.Now = time.Now()
	}
	if policy.Grace <= 0 {
		policy.Grace = attachmentGracePeriod
	}
	if policy.MaxAge <= 0 {
		policy.MaxAge = maxAttachmentAge
	}
	result := AttachmentSweepResult{At: policy.Now}
	referenced := m.referencedAttachments()
	items := m.attachmentFiles()
	result.Scanned = len(items)
	result.Referenced = len(referenced)

	// Orphans only: a referenced image is evidence for a thread that still
	// exists, whatever its age. Referenced bytes are charged to the cap first,
	// so a heavily-used memory still gets its screenshots protected.
	orphans := make([]attachmentFile, 0, len(items))
	var referencedBytes int64
	for _, item := range items {
		if referenced[item.name] {
			referencedBytes += item.size
			continue
		}
		orphans = append(orphans, item)
	}
	// Newest first: the cap is spent on the most recent screenshots and the
	// oldest are evicted, which is the behaviour an operator expects from a
	// cache. Sorting ascending and stopping when full would keep the old ones.
	sort.Slice(orphans, func(i, j int) bool { return orphans[i].modTime.After(orphans[j].modTime) })

	budget := policy.MaxBytes - referencedBytes
	if budget < 0 {
		budget = 0
	}
	drop := map[string]bool{}
	for _, item := range orphans {
		age := policy.Now.Sub(item.modTime)
		if age < policy.Grace {
			// Upload in flight: keep it, but still charge its bytes so the cap
			// is not silently exceeded by a burst of fresh screenshots.
			budget -= item.size
			continue
		}
		if age > policy.MaxAge {
			drop[item.name] = true
			continue
		}
		if item.size > budget {
			drop[item.name] = true
			continue
		}
		budget -= item.size
	}

	for _, item := range orphans {
		if !drop[item.name] {
			continue
		}
		if dryRun {
			result.Deleted++
			result.FreedBytes += item.size
			continue
		}
		if err := os.Remove(filepath.Join(m.attachmentDir(), item.name)); err != nil {
			result.Problems = append(result.Problems, item.name+": "+err.Error())
			continue
		}
		result.Deleted++
		result.FreedBytes += item.size
	}
	result.Kept = result.Scanned - result.Deleted
	if !dryRun {
		m.mu.Lock()
		m.lastSweepAt = policy.Now
		m.lastSweepDeleted = result.Deleted
		m.lastSweepBytes = result.FreedBytes
		m.mu.Unlock()
	}
	return result
}

// startAttachmentSweeper runs one pass at startup (so a long-stopped Manager
// clears its backlog immediately) and then hourly. The loop blocks, so main
// starts it in its own goroutine.
func (s *Server) startAttachmentSweeper() {
	if s.memory == nil {
		return
	}
	s.memory.SweepAttachments(s.attachmentPolicyFromSettings(), false)
	ticker := time.NewTicker(attachmentSweepInterval)
	defer ticker.Stop()
	for range ticker.C {
		s.memory.SweepAttachments(s.attachmentPolicyFromSettings(), false)
	}
}

// handleAgentAttachmentAdmin serves the attachment footprint and the manual
// sweep. Registered on exact paths so the subtree handler that serves images
// keeps working untouched.
//
//	GET  /api/analysis/agent/attachments/stats
//	POST /api/analysis/agent/attachments/sweep  {"dry_run":true}
func (s *Server) handleAgentAttachmentAdmin(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if s.rejectRemoteAnalysis(w, r) {
		return
	}
	if s.memory == nil {
		writeJSON(w, map[string]any{"files": 0, "bytes": 0})
		return
	}
	switch {
	case strings.HasSuffix(r.URL.Path, "/stats"):
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		stats := s.memory.AttachmentStats()
		s.memory.mu.Lock()
		stats.LastSweepAt = s.memory.lastSweepAt
		stats.LastSweepDel = s.memory.lastSweepDeleted
		stats.LastSweepByt = s.memory.lastSweepBytes
		s.memory.mu.Unlock()
		writeJSON(w, stats)
	case strings.HasSuffix(r.URL.Path, "/sweep"):
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var req struct {
			DryRun bool `json:"dry_run"`
		}
		// An empty body means "just clean", which is what the button sends.
		if r.ContentLength > 0 {
			if err := decodeJSON(w, r, &req); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				writeJSON(w, map[string]string{"error": err.Error()})
				return
			}
		}
		result := s.memory.SweepAttachments(s.attachmentPolicyFromSettings(), req.DryRun)
		writeJSON(w, map[string]any{"ok": true, "dry_run": req.DryRun, "result": result})
	default:
		http.NotFound(w, r)
	}
}
