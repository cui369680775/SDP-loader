package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// writeAttachmentFile drops a fake screenshot of the given size.
func writeAttachmentFile(t *testing.T, dir, name string, size int, modTime time.Time) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, make([]byte, size), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, modTime, modTime); err != nil {
		t.Fatal(err)
	}
}

// A screenshot referenced by a stored session is evidence for that thread and
// must survive any sweep, however old or however tight the cap.
func TestSweepKeepsReferencedAttachments(t *testing.T) {
	workDir := t.TempDir()
	memory := NewAgentMemory(workDir)
	old := time.Now().Add(-90 * 24 * time.Hour)
	writeAttachmentFile(t, memory.attachmentDir(), "kept.png", 2048, old)
	writeAttachmentFile(t, memory.attachmentDir(), "orphan.png", 2048, old)
	// Write the session file directly: the scan in production reads raw bytes so
	// this is the same input it sees, without depending on the session schema.
	if err := os.MkdirAll(memory.sessionDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	raw := `{"id":"s1","messages":[{"role":"user","content":"看图","parts":[{"type":"image_url","image_url":{"url":"attach://kept.png"}}]}]}`
	if err := os.WriteFile(filepath.Join(memory.sessionDir(), "s1.json"), []byte(raw), 0o644); err != nil {
		t.Fatal(err)
	}

	result := memory.SweepAttachments(attachmentPolicy{
		Grace:    time.Minute,
		MaxAge:   time.Hour,
		MaxBytes: 1,
		Now:      time.Now(),
	}, false)

	if _, err := os.Stat(filepath.Join(memory.attachmentDir(), "kept.png")); err != nil {
		t.Fatalf("referenced attachment was deleted: %v", err)
	}
	if _, err := os.Stat(filepath.Join(memory.attachmentDir(), "orphan.png")); !os.IsNotExist(err) {
		t.Fatalf("orphan attachment should be gone, err=%v", err)
	}
	if result.Deleted != 1 || result.Referenced != 1 {
		t.Fatalf("unexpected result: %#v", result)
	}
}

// SaveImage writes bytes before the session that references them is saved. A
// sweep in that window must not delete the attachment that is about to be used.
func TestSweepSkipsAttachmentsInsideGracePeriod(t *testing.T) {
	workDir := t.TempDir()
	memory := NewAgentMemory(workDir)
	writeAttachmentFile(t, memory.attachmentDir(), "fresh.png", 512, time.Now())

	result := memory.SweepAttachments(attachmentPolicy{
		Grace:    10 * time.Minute,
		MaxAge:   time.Second,
		MaxBytes: 1,
		Now:      time.Now(),
	}, false)

	if result.Deleted != 0 {
		t.Fatalf("fresh upload must be kept: %#v", result)
	}
	if _, err := os.Stat(filepath.Join(memory.attachmentDir(), "fresh.png")); err != nil {
		t.Fatalf("fresh attachment missing: %v", err)
	}
}

// Once nothing is old enough to expire, the cap must still bound the directory.
// Oldest first, so the newest screenshots survive.
func TestSweepEnforcesByteCapOldestFirst(t *testing.T) {
	workDir := t.TempDir()
	memory := NewAgentMemory(workDir)
	now := time.Now()
	writeAttachmentFile(t, memory.attachmentDir(), "oldest.png", 400, now.Add(-3*time.Hour))
	writeAttachmentFile(t, memory.attachmentDir(), "middle.png", 400, now.Add(-2*time.Hour))
	writeAttachmentFile(t, memory.attachmentDir(), "newest.png", 400, now.Add(-time.Hour))

	// Cap fits two files plus a little slack; the oldest must go.
	result := memory.SweepAttachments(attachmentPolicy{
		Grace:    time.Minute,
		MaxAge:   24 * time.Hour,
		MaxBytes: 900,
		Now:      now,
	}, false)

	if result.Deleted != 1 {
		t.Fatalf("expected exactly one eviction, got %#v", result)
	}
	if _, err := os.Stat(filepath.Join(memory.attachmentDir(), "oldest.png")); !os.IsNotExist(err) {
		t.Fatal("oldest file should have been evicted first")
	}
	for _, name := range []string{"middle.png", "newest.png"} {
		if _, err := os.Stat(filepath.Join(memory.attachmentDir(), name)); err != nil {
			t.Fatalf("%s should be kept: %v", name, err)
		}
	}
}

// A dry run is what the UI previews before the operator trusts the button; it
// must report the same set without deleting anything.
func TestSweepDryRunDeletesNothing(t *testing.T) {
	workDir := t.TempDir()
	memory := NewAgentMemory(workDir)
	stale := time.Now().Add(-60 * 24 * time.Hour)
	writeAttachmentFile(t, memory.attachmentDir(), "stale.png", 256, stale)

	policy := attachmentPolicy{Grace: time.Minute, MaxAge: time.Hour, MaxBytes: 1 << 20, Now: time.Now()}
	if result := memory.SweepAttachments(policy, true); result.Deleted != 1 {
		t.Fatalf("dry run should report the deletion: %#v", result)
	}
	if _, err := os.Stat(filepath.Join(memory.attachmentDir(), "stale.png")); err != nil {
		t.Fatalf("dry run must not delete: %v", err)
	}
	if result := memory.SweepAttachments(policy, false); result.Deleted != 1 {
		t.Fatalf("real run should delete: %#v", result)
	}
	if _, err := os.Stat(filepath.Join(memory.attachmentDir(), "stale.png")); !os.IsNotExist(err) {
		t.Fatal("real run should remove the file")
	}
}

// Stats are what make the feature trustworthy: the operator sees file count,
// total bytes and orphan bytes rather than a promise that cleanup happens.
func TestAttachmentStatsCountsOrphans(t *testing.T) {
	workDir := t.TempDir()
	memory := NewAgentMemory(workDir)
	now := time.Now()
	writeAttachmentFile(t, memory.attachmentDir(), "used.png", 100, now)
	writeAttachmentFile(t, memory.attachmentDir(), "idle.png", 300, now)
	raw := `{"id":"s1","messages":[{"role":"user","content":"x","parts":[{"type":"image_url","image_url":{"url":"attach://used.png"}}]}]}`
	if err := os.MkdirAll(memory.sessionDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(memory.sessionDir(), "s1.json"), []byte(raw), 0o644); err != nil {
		t.Fatal(err)
	}

	stats := memory.AttachmentStats()
	if stats.Files != 2 || stats.Referenced != 1 {
		t.Fatalf("unexpected stats: %#v", stats)
	}
	if stats.OrphanFiles != 1 || stats.OrphanBytes != 300 {
		t.Fatalf("orphan accounting is wrong: %#v", stats)
	}
	if stats.Bytes != 400 {
		t.Fatalf("total bytes = %d", stats.Bytes)
	}
}
