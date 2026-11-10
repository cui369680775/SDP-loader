package main

// Agent memory for the built-in assistant.
//
// Three layers, deliberately different lifetimes:
//
//	session  — one conversation, persisted so a Manager restart does not erase
//	           the thread an operator was in the middle of.
//	task     — the conclusion of one run, written automatically on finalize.
//	           This is what makes "103 上次摸底到多少" answerable later.
//	facts    — a flat, append-only list of measured values. It is markdown so
//	           an engineer can open and correct it, and it is searched with the
//	           same vocabulary mapping as the knowledge base so "在线用户" finds
//	           a line that says "alive".
//
// Facts are only ever written from a measurement (a finalized run or an
// explicit remember call). A model must not be able to invent a capacity
// number that later reads as evidence.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"quic-loader/internal/agentkb"
	"quic-loader/internal/llmclient"
)

// Fact is one measured value with enough provenance to be re-checked.
type Fact struct {
	Date   string  `json:"date"`
	Env    string  `json:"env"`
	Metric string  `json:"metric"`
	Value  float64 `json:"value"`
	Unit   string  `json:"unit"`
	RunID  string  `json:"run_id,omitempty"`
	Note   string  `json:"note,omitempty"`
}

func (f Fact) line() string {
	parts := []string{
		"date=" + f.Date,
		"env=" + f.Env,
		"metric=" + f.Metric,
		"value=" + trimFloat(f.Value),
	}
	if f.Unit != "" {
		parts = append(parts, "unit="+f.Unit)
	}
	if f.RunID != "" {
		parts = append(parts, "run="+f.RunID)
	}
	if f.Note != "" {
		parts = append(parts, "note="+strings.ReplaceAll(f.Note, "\n", " "))
	}
	return "- " + strings.Join(parts, " | ")
}

func (f Fact) display() string {
	unit := f.Unit
	if unit != "" {
		unit = " " + unit
	}
	text := fmt.Sprintf("%s 环境 %s：%s = %s%s", f.Date, f.Env, f.Metric, trimFloat(f.Value), unit)
	if f.RunID != "" {
		text += "（run " + f.RunID + "）"
	}
	if f.Note != "" {
		text += "，" + f.Note
	}
	return text
}

// SessionSummary is what the picker needs: enough to recognize a thread
// without loading every message.
type SessionSummary struct {
	ID       string    `json:"id"`
	Title    string    `json:"title"`
	Updated  time.Time `json:"updated"`
	Skill    string    `json:"skill,omitempty"`
	Messages int       `json:"messages"`
	// Renamed distinguishes an operator title from a derived one, so the UI
	// can show which threads were deliberately named.
	Renamed bool `json:"renamed,omitempty"`
	// Compact marks a thread whose context was summarized.
	Compact bool `json:"compact,omitempty"`
}

type storedSession struct {
	ID      string    `json:"id"`
	Updated time.Time `json:"updated"`
	Skill   string    `json:"skill,omitempty"`
	// Title is operator-chosen. Empty means "derive from the first user
	// message", so sessions written before this field existed still list.
	Title string `json:"title,omitempty"`
	// Summary holds a compaction of messages[:SummaryUpto]. The original
	// messages stay in the file: compaction must not destroy evidence, and an
	// export still has to produce the full transcript.
	Summary     string              `json:"summary,omitempty"`
	SummaryUpto int                 `json:"summary_upto,omitempty"`
	SummaryAt   time.Time           `json:"summary_at,omitempty"`
	Messages    []llmclient.Message `json:"messages"`
}

// AgentMemory is safe for concurrent use: chat turns and finalize can land at
// the same moment.
type AgentMemory struct {
	dir string
	mu  sync.Mutex
	// Attachment housekeeping state, so "did the sweeper run" is answerable
	// from the UI rather than taken on faith. Written under mu.
	lastSweepAt      time.Time
	lastSweepDeleted int
	lastSweepBytes   int64
}

func NewAgentMemory(workDir string) *AgentMemory {
	dir := filepath.Join(workDir, "agent-memory")
	return &AgentMemory{dir: dir}
}

func (m *AgentMemory) sessionDir() string { return filepath.Join(m.dir, "sessions") }

func (m *AgentMemory) factsPath() string { return filepath.Join(m.dir, "facts.md") }

func (m *AgentMemory) ensure() error {
	if err := os.MkdirAll(m.sessionDir(), 0o755); err != nil {
		return err
	}
	return nil
}

// SaveSession writes the conversation atomically. A half-written session file
// would be loaded as a truncated history, which is worse than losing the turn.
func (m *AgentMemory) SaveSession(id string, messages []llmclient.Message) error {
	return m.SaveSessionWithSkill(id, "", messages)
}

// SaveSessionWithSkill also records which skill the thread was using. Without
// it, restoring a conversation silently drops back to the general skill and the
// operator's next question gets a different tool set than the one they chose.
func (m *AgentMemory) SaveSessionWithSkill(id, skill string, messages []llmclient.Message) error {
	id = strings.TrimSpace(id)
	if id == "" {
		return fmt.Errorf("empty session id")
	}
	if err := m.ensure(); err != nil {
		return err
	}
	messages, _ = sanitizeStoredSystemMessages(messages)
	payload := storedSession{ID: id, Updated: time.Now(), Skill: strings.TrimSpace(skill), Messages: messages}
	// Preserve operator metadata. Saving a turn must not silently reset a
	// renamed title or drop a compaction note; that would make both features
	// appear to "randomly revert" after the next message.
	if existing, err := os.ReadFile(filepath.Join(m.sessionDir(), id+".json")); err == nil {
		var prior storedSession
		if json.Unmarshal(existing, &prior) == nil {
			payload.Title = prior.Title
			payload.Summary = prior.Summary
			payload.SummaryUpto = prior.SummaryUpto
			payload.SummaryAt = prior.SummaryAt
			if prior.Updated.After(payload.Updated) {
				payload.Updated = prior.Updated
			}
		}
	}
	data, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return writeFileAtomic(filepath.Join(m.sessionDir(), id+".json"), data, 0o644)
}

// LoadSession restores a conversation after a restart.
func (m *AgentMemory) LoadSession(id string) ([]llmclient.Message, time.Time, bool) {
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, time.Time{}, false
	}
	data, err := os.ReadFile(filepath.Join(m.sessionDir(), id+".json"))
	if err != nil {
		return nil, time.Time{}, false
	}
	var stored storedSession
	if err := json.Unmarshal(data, &stored); err != nil {
		return nil, time.Time{}, false
	}
	if len(stored.Messages) == 0 {
		return nil, time.Time{}, false
	}
	stored.Messages, _ = sanitizeStoredSystemMessages(stored.Messages)
	return stored.Messages, stored.Updated, true
}

func sanitizeStoredSystemMessages(messages []llmclient.Message) ([]llmclient.Message, bool) {
	out := append([]llmclient.Message(nil), messages...)
	changed := false
	for index := range out {
		if strings.TrimSpace(out[index].Role) != "system" {
			continue
		}
		clean := sanitizeSkillText(out[index].Content)
		if clean != out[index].Content {
			out[index].Content = clean
			changed = true
		}
	}
	return out, changed
}

// SanitizeStoredSystemMessages scrubs legacy skill/system prompts from saved
// conversations. User and tool messages are intentionally left untouched:
// those contain the live addresses and evidence needed to understand a run.
func (m *AgentMemory) SanitizeStoredSystemMessages() (int, error) {
	entries, err := os.ReadDir(m.sessionDir())
	if err != nil {
		if os.IsNotExist(err) {
			return 0, nil
		}
		return 0, err
	}
	changed := 0
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		path := filepath.Join(m.sessionDir(), entry.Name())
		raw, err := os.ReadFile(path)
		if err != nil {
			return changed, err
		}
		var stored storedSession
		if err := json.Unmarshal(raw, &stored); err != nil || len(stored.Messages) == 0 {
			continue
		}
		clean, didChange := sanitizeStoredSystemMessages(stored.Messages)
		if !didChange {
			continue
		}
		stored.Messages = clean
		data, err := json.MarshalIndent(stored, "", "  ")
		if err != nil {
			return changed, err
		}
		if err := writeFileAtomic(path, data, 0o644); err != nil {
			return changed, err
		}
		changed++
	}
	return changed, nil
}

// SessionSkill reports the skill a stored conversation was using, so the UI can
// restore the selection along with the messages.
func (m *AgentMemory) SessionSkill(id string) string {
	id = strings.TrimSpace(id)
	if id == "" {
		return ""
	}
	data, err := os.ReadFile(filepath.Join(m.sessionDir(), id+".json"))
	if err != nil {
		return ""
	}
	var stored storedSession
	if err := json.Unmarshal(data, &stored); err != nil {
		return ""
	}
	return stored.Skill
}

// ListSessions returns newest first. A corrupt file is skipped rather than
// failing the list: one bad thread must not hide the rest.
func (m *AgentMemory) ListSessions(limit int) []SessionSummary {
	entries, err := os.ReadDir(m.sessionDir())
	if err != nil {
		// An empty list, not nil: the frontend renders dataSource directly, and
		// a null would make it distinguish "no endpoint" from "no history".
		return []SessionSummary{}
	}
	out := make([]SessionSummary, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(m.sessionDir(), entry.Name()))
		if err != nil {
			continue
		}
		var stored storedSession
		if err := json.Unmarshal(data, &stored); err != nil || stored.ID == "" {
			continue
		}
		title := strings.TrimSpace(stored.Title)
		if title == "" {
			title = sessionTitle(stored.Messages)
		}
		out = append(out, SessionSummary{
			ID:       stored.ID,
			Title:    title,
			Updated:  stored.Updated,
			Skill:    stored.Skill,
			Messages: len(stored.Messages),
			Renamed:  strings.TrimSpace(stored.Title) != "",
			Compact:  stored.Summary != "",
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Updated.After(out[j].Updated) })
	if limit > 0 && len(out) > limit {
		out = out[:limit]
	}
	return out
}

func sessionTitle(messages []llmclient.Message) string {
	for _, item := range messages {
		if item.Role != "user" {
			continue
		}
		text := strings.TrimSpace(item.Content)
		if text == "" {
			continue
		}
		runes := []rune(text)
		if len(runes) > 40 {
			return string(runes[:40]) + "…"
		}
		return text
	}
	return "（无标题）"
}

// AppendFact adds one measured value. Duplicates (same env+metric+run) are
// skipped: a retried finalize must not inflate the history.
func (m *AgentMemory) AppendFact(fact Fact) error {
	if strings.TrimSpace(fact.Env) == "" || strings.TrimSpace(fact.Metric) == "" {
		return fmt.Errorf("fact needs env and metric")
	}
	if fact.Date == "" {
		fact.Date = time.Now().Format("2006-01-02")
	}
	if err := m.ensure(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if existing, err := m.readFactsLocked(); err == nil {
		for _, item := range existing {
			if fact.RunID != "" && item.Env == fact.Env && item.Metric == fact.Metric && item.RunID == fact.RunID {
				return nil
			}
		}
	}
	file, err := os.OpenFile(m.factsPath(), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	defer file.Close()
	if info, err := file.Stat(); err == nil && info.Size() == 0 {
		if _, err := file.WriteString("# 实测结论（由 Manager 在 run finalize 时自动追加）\n\n"); err != nil {
			return err
		}
	}
	_, err = file.WriteString(fact.line() + "\n")
	return err
}

func (m *AgentMemory) readFactsLocked() ([]Fact, error) {
	data, err := os.ReadFile(m.factsPath())
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	var facts []Fact
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "- ") {
			continue
		}
		if fact, ok := parseFactLine(line); ok {
			facts = append(facts, fact)
		}
	}
	return facts, nil
}

func parseFactLine(line string) (Fact, bool) {
	var fact Fact
	for _, part := range strings.Split(strings.TrimPrefix(line, "- "), "|") {
		key, value, found := strings.Cut(strings.TrimSpace(part), "=")
		if !found {
			continue
		}
		value = strings.TrimSpace(value)
		switch strings.TrimSpace(key) {
		case "date":
			fact.Date = value
		case "env":
			fact.Env = value
		case "metric":
			fact.Metric = value
		case "value":
			if _, err := fmt.Sscanf(value, "%f", &fact.Value); err != nil {
				return Fact{}, false
			}
		case "unit":
			fact.Unit = value
		case "run":
			fact.RunID = value
		case "note":
			fact.Note = value
		}
	}
	return fact, fact.Env != "" && fact.Metric != ""
}

// Facts returns the newest entries first.
func (m *AgentMemory) Facts(limit int) []Fact {
	m.mu.Lock()
	facts, _ := m.readFactsLocked()
	m.mu.Unlock()
	if limit > 0 && len(facts) > limit {
		facts = facts[len(facts)-limit:]
	}
	for left, right := 0, len(facts)-1; left < right; left, right = left+1, right-1 {
		facts[left], facts[right] = facts[right], facts[left]
	}
	return facts
}

// SearchFacts ranks facts against the operator's question. Relevance comes
// from agentkb so the assistant uses one vocabulary mapping everywhere; ties
// break on recency, because a re-test supersedes an older number.
func (m *AgentMemory) SearchFacts(query string, limit int) []Fact {
	facts := m.Facts(0)
	if len(facts) == 0 {
		return nil
	}
	type scored struct {
		fact  Fact
		score float64
		index int
	}
	ranked := make([]scored, 0, len(facts))
	for index, fact := range facts {
		text := fact.Env + " " + fact.Metric + " " + fact.Unit + " " + fact.Note
		ranked = append(ranked, scored{fact: fact, score: agentkb.Score(text, query), index: index})
	}
	sort.SliceStable(ranked, func(i, j int) bool {
		if ranked[i].score != ranked[j].score {
			return ranked[i].score > ranked[j].score
		}
		return ranked[i].index < ranked[j].index
	})
	if limit <= 0 {
		limit = 8
	}
	out := make([]Fact, 0, limit)
	for _, item := range ranked {
		if item.score <= 0 && len(out) > 0 {
			break
		}
		out = append(out, item.fact)
		if len(out) >= limit {
			break
		}
	}
	return out
}

// RenderFacts formats recalled facts for the system prompt.
func RenderFacts(facts []Fact) string {
	if len(facts) == 0 {
		return ""
	}
	var builder strings.Builder
	builder.WriteString("历史实测结论（Manager 记录的既有测量值，可直接引用；注意日期，复测值优先）：")
	builder.WriteString("\n")
	for _, fact := range facts {
		builder.WriteString("- ")
		builder.WriteString(fact.display())
		builder.WriteString("\n")
	}
	return builder.String()
}

// factFromRun turns a finalized run's evidence into one fact. It returns false
// when the run has no trustworthy number: an invalid bundle must not become a
// remembered capacity claim.
func (s *Server) factFromRun(run Run) (Fact, bool) {
	if s.memory == nil {
		return Fact{}, false
	}
	evidence, err := ReadEvidence(s.runs.dir, run.ID)
	if err != nil || !evidence.DataQuality.Valid {
		return Fact{}, false
	}
	metric := strings.TrimSpace(run.Specialty)
	if metric == "" {
		return Fact{}, false
	}
	value, unit := headlineMetric(metric, evidence.Metrics)
	if value == 0 {
		return Fact{}, false
	}
	return Fact{
		Date:   time.Now().Format("2006-01-02"),
		Env:    run.Environment,
		Metric: specialtyMetricLabel(metric),
		Value:  value,
		Unit:   unit,
		RunID:  run.ID,
		Note:   "结论 " + evidence.Verdict,
	}, true
}

// headlineMetric picks the one number an operator would quote for a specialty.
// Choosing it in one place keeps the remembered value consistent with what the
// report shows, instead of each caller picking a different field.
func headlineMetric(specialty string, metrics map[string]float64) (float64, string) {
	candidates := map[string][]struct {
		key  string
		unit string
	}{
		"max_tunnel_throughput":  {{"throughput_mbps", "Mbps"}, {"received_mbps", "Mbps"}, {"mbps", "Mbps"}},
		"max_online_users":       {{"online_users", "用户"}, {"alive", "用户"}, {"max_online_users", "用户"}},
		"concurrent_connections": {{"concurrent_connections", "连接"}, {"peak_active", "连接"}},
		"new_connections":        {{"connections_per_second", "CPS"}, {"cps", "CPS"}},
		"control_online":         {{"rps", "RPS"}, {"refresh_rps", "RPS"}},
		"control_login":          {{"tps", "TPS"}, {"overall_tps", "TPS"}},
	}
	ordered, ok := candidates[specialty]
	if !ok {
		// Unknown specialty: no fact rather than a guess. A wrong headline
		// number would be quoted back as evidence forever.
		return 0, ""
	}
	for _, item := range ordered {
		if value, ok := metrics[item.key]; ok && value > 0 {
			return value, item.unit
		}
	}
	return 0, ""
}

func specialtyMetricLabel(specialty string) string {
	switch specialty {
	case "max_tunnel_throughput":
		return "最大隧道吞吐量"
	case "max_online_users":
		return "最大在线用户"
	case "concurrent_connections":
		return "最大并发连接"
	case "new_connections":
		return "新建连接 CPS"
	case "control_online":
		return "控制层在线用户峰值 RPS"
	case "control_login":
		return "控制器专项登录 TPS"
	}
	return specialty
}

// ---- session titles and context compaction ----

// RenameSession sets a human-chosen title. The auto title is derived from the
// first user message, which stops being useful once a thread covers three
// environments; an explicit title is the only way to keep a long list usable.
func (m *AgentMemory) RenameSession(id, title string) error {
	id = strings.TrimSpace(id)
	title = strings.TrimSpace(title)
	if id == "" {
		return fmt.Errorf("empty session id")
	}
	if title == "" {
		return fmt.Errorf("标题不能为空")
	}
	runes := []rune(title)
	if len(runes) > 80 {
		return fmt.Errorf("标题过长（最多 80 字）")
	}
	path := filepath.Join(m.sessionDir(), id+".json")
	data, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("会话不存在：%w", err)
	}
	var stored storedSession
	if err := json.Unmarshal(data, &stored); err != nil {
		return err
	}
	stored.Title = title
	encoded, err := json.MarshalIndent(stored, "", "  ")
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return writeFileAtomic(path, encoded, 0o644)
}

// DeleteSession removes one stored conversation.
func (m *AgentMemory) DeleteSession(id string) error {
	id = strings.TrimSpace(id)
	if id == "" {
		return fmt.Errorf("empty session id")
	}
	if strings.ContainsAny(id, `\/`) || strings.Contains(id, "..") {
		return fmt.Errorf("非法会话 id")
	}
	path := filepath.Join(m.sessionDir(), id+".json")
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := os.Remove(path); err != nil {
		return err
	}
	return nil
}

// SaveSummary stores a compaction summary next to the messages it replaced.
// It is kept separate from Messages so a later turn can still load the original
// transcript for export: compaction must not destroy evidence.
func (m *AgentMemory) SaveSummary(id, summary string, uptoMessage int) error {
	id = strings.TrimSpace(id)
	if id == "" {
		return fmt.Errorf("empty session id")
	}
	if err := m.ensure(); err != nil {
		return err
	}
	path := filepath.Join(m.sessionDir(), id+".json")
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var stored storedSession
	if err := json.Unmarshal(data, &stored); err != nil {
		return err
	}
	stored.Summary = strings.TrimSpace(summary)
	stored.SummaryUpto = uptoMessage
	stored.SummaryAt = time.Now()
	encoded, err := json.MarshalIndent(stored, "", "  ")
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return writeFileAtomic(path, encoded, 0o644)
}

// SessionSummaryNote returns the stored compaction note, if any.
func (m *AgentMemory) SessionSummaryNote(id string) (string, int) {
	id = strings.TrimSpace(id)
	if id == "" {
		return "", 0
	}
	data, err := os.ReadFile(filepath.Join(m.sessionDir(), id+".json"))
	if err != nil {
		return "", 0
	}
	var stored storedSession
	if err := json.Unmarshal(data, &stored); err != nil {
		return "", 0
	}
	return stored.Summary, stored.SummaryUpto
}
