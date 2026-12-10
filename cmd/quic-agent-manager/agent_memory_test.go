package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"quic-loader/internal/llmclient"
	"quic-loader/internal/knowledge"
)

func TestMemorySavesAndLoadsSession(t *testing.T) {
	dir := t.TempDir()
	memory := NewAgentMemory(dir)
	messages := []llmclient.Message{
		{Role: "system", Content: "sys"},
		{Role: "user", Content: "103 现在能承载多少在线用户"},
		{Role: "assistant", Content: "约 600"},
	}
	if err := memory.SaveSession("chat-1", messages); err != nil {
		t.Fatalf("save: %v", err)
	}
	loaded, updated, ok := memory.LoadSession("chat-1")
	if !ok {
		t.Fatal("session must load back")
	}
	if len(loaded) != 3 || loaded[1].Content != "103 现在能承载多少在线用户" {
		t.Fatalf("unexpected messages: %#v", loaded)
	}
	if time.Since(updated) > time.Minute {
		t.Fatalf("updated timestamp looks wrong: %v", updated)
	}
}

func TestStoredSessionSystemPromptIsSanitizedButEvidenceIsPreserved(t *testing.T) {
	memory := NewAgentMemory(t.TempDir())
	if err := memory.ensure(); err != nil {
		t.Fatal(err)
	}
	legacy := storedSession{
		ID:      "chat-legacy",
		Updated: time.Now(),
		Messages: []llmclient.Message{
			{Role: "system", Content: "只看 103/104/27 和 10.19.174.103。"},
			{Role: "user", Content: "检查 10.19.240.28 上的容器"},
			{Role: "tool", Content: `{"host":"10.19.240.28","status":"running"}`},
		},
	}
	raw, err := json.MarshalIndent(legacy, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(memory.sessionDir(), "chat-legacy.json")
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	changed, err := memory.SanitizeStoredSystemMessages()
	if err != nil {
		t.Fatal(err)
	}
	if changed != 1 {
		t.Fatalf("changed sessions = %d, want 1", changed)
	}
	messages, _, ok := memory.LoadSession("chat-legacy")
	if !ok {
		t.Fatal("session must still load")
	}
	if skillIPv4Pattern.MatchString(messages[0].Content) || strings.Contains(messages[0].Content, "103/104/27") {
		t.Fatalf("system prompt still contains deployment data: %s", messages[0].Content)
	}
	if !strings.Contains(messages[1].Content, "10.19.240.28") ||
		!strings.Contains(messages[2].Content, "10.19.240.28") {
		t.Fatal("user/tool evidence must remain intact")
	}
}

func TestMemoryListSessionsNewestFirst(t *testing.T) {
	memory := NewAgentMemory(t.TempDir())
	if err := memory.SaveSession("chat-a", []llmclient.Message{{Role: "user", Content: "第一个问题"}}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(5 * time.Millisecond)
	if err := memory.SaveSession("chat-b", []llmclient.Message{{Role: "user", Content: "第二个问题"}}); err != nil {
		t.Fatal(err)
	}
	list := memory.ListSessions(10)
	if len(list) != 2 {
		t.Fatalf("expected 2 sessions, got %d", len(list))
	}
	if list[0].ID != "chat-b" {
		t.Fatalf("newest first expected, got %s", list[0].ID)
	}
	if list[0].Title != "第二个问题" {
		t.Fatalf("title must come from the first user message, got %q", list[0].Title)
	}
}

// A corrupt session file must not hide the healthy ones: losing the list is a
// worse failure than losing one thread.
func TestMemorySkipsCorruptSession(t *testing.T) {
	memory := NewAgentMemory(t.TempDir())
	if err := memory.SaveSession("chat-ok", []llmclient.Message{{Role: "user", Content: "hi"}}); err != nil {
		t.Fatal(err)
	}
	bad := filepath.Join(memory.sessionDir(), "chat-bad.json")
	if err := os.WriteFile(bad, []byte("{not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	list := memory.ListSessions(10)
	if len(list) != 1 || list[0].ID != "chat-ok" {
		t.Fatalf("expected only the healthy session, got %#v", list)
	}
}

func TestFactRoundTrip(t *testing.T) {
	memory := NewAgentMemory(t.TempDir())
	fact := Fact{Date: "2026-10-24", Env: "103", Metric: "最大在线用户", Value: 600, Unit: "用户", RunID: "run-1", Note: "结论 pass"}
	if err := memory.AppendFact(fact); err != nil {
		t.Fatal(err)
	}
	facts := memory.Facts(10)
	if len(facts) != 1 {
		t.Fatalf("expected 1 fact, got %d", len(facts))
	}
	got := facts[0]
	if got.Env != "103" || got.Value != 600 || got.Unit != "用户" || got.RunID != "run-1" {
		t.Fatalf("fact did not survive the markdown round trip: %#v", got)
	}
	if !strings.Contains(memory.factsPath(), "facts.md") {
		t.Fatalf("facts must live in a human-editable file: %s", memory.factsPath())
	}
}

// A retried finalize must not inflate the history with the same measurement.
func TestFactAppendIsIdempotentPerRun(t *testing.T) {
	memory := NewAgentMemory(t.TempDir())
	fact := Fact{Env: "104", Metric: "最大并发连接", Value: 18232, Unit: "连接", RunID: "run-9"}
	for i := 0; i < 3; i++ {
		if err := memory.AppendFact(fact); err != nil {
			t.Fatal(err)
		}
	}
	if got := len(memory.Facts(10)); got != 1 {
		t.Fatalf("duplicate run must be skipped, got %d facts", got)
	}
}

func TestFactRequiresProvenance(t *testing.T) {
	memory := NewAgentMemory(t.TempDir())
	if err := memory.AppendFact(Fact{Metric: "最大在线用户", Value: 1}); err == nil {
		t.Fatal("a fact without an environment must be rejected")
	}
	if err := memory.AppendFact(Fact{Env: "103", Value: 1}); err == nil {
		t.Fatal("a fact without a metric must be rejected")
	}
}

// Recall must use the same vocabulary mapping as the knowledge base, otherwise
// "在线用户" would not find a fact recorded as "最大在线用户".
func TestSearchFactsUsesDomainVocabulary(t *testing.T) {
	memory := NewAgentMemory(t.TempDir())
	_ = memory.AppendFact(Fact{Env: "103", Metric: "最大在线用户", Value: 600, Unit: "用户", RunID: "r1"})
	_ = memory.AppendFact(Fact{Env: "27", Metric: "最大隧道吞吐量", Value: 773, Unit: "Mbps", RunID: "r2"})
	facts := memory.SearchFacts("103 在线用户到多少", 5)
	if len(facts) == 0 {
		t.Fatal("expected a recalled fact")
	}
	if facts[0].Env != "103" || !strings.Contains(facts[0].Metric, "在线用户") {
		t.Fatalf("recall picked the wrong fact: %#v", facts[0])
	}
}

// The remembered number must be the one the report quotes, and an unknown
// specialty must yield nothing rather than a guess.
func TestHeadlineMetric(t *testing.T) {
	metrics := map[string]float64{"throughput_mbps": 782.6, "online_users": 600}
	if value, unit := headlineMetric("max_tunnel_throughput", metrics); value != 782.6 || unit != "Mbps" {
		t.Fatalf("throughput headline wrong: %v %s", value, unit)
	}
	if value, _ := headlineMetric("something_new", metrics); value != 0 {
		t.Fatalf("unknown specialty must not invent a headline: %v", value)
	}
}

func TestFactFromRunSkipsInvalidEvidence(t *testing.T) {
	workDir := t.TempDir()
	s := &Server{memory: NewAgentMemory(workDir), runs: NewRunStore(workDir)}
	run := Run{ID: "run-x", Environment: "103", Specialty: "max_online_users"}
	if _, ok := s.factFromRun(run); ok {
		t.Fatal("a run without evidence must not become a remembered fact")
	}
}

func TestSkillLibraryBuiltins(t *testing.T) {
	library := NewSkillLibrary(t.TempDir())
	skills := library.List()
	names := map[string]bool{}
	for _, skill := range skills {
		names[skill.Name] = true
		if skill.Title == "" || skill.SystemHint == "" || len(skill.Tools) == 0 {
			t.Fatalf("skill %s is incomplete: %#v", skill.Name, skill)
		}
	}
	for _, want := range []string{"acceptance_probe", "anomaly_triage", "report_build", "env_compare"} {
		if !names[want] {
			t.Fatalf("missing built-in skill %s", want)
		}
	}
}

func TestSkillLibraryUnknownFallsBack(t *testing.T) {
	library := NewSkillLibrary(t.TempDir())
	skill := library.Get("does-not-exist")
	if skill.Name != "general" {
		t.Fatalf("unknown skill must fall back to general, got %q", skill.Name)
	}
}

// A file override is the operator's escape hatch for changing thresholds
// without a rebuild, so it must win over the built-in of the same name.
func TestSkillFileOverridesBuiltin(t *testing.T) {
	dir := t.TempDir()
	library := NewSkillLibrary(dir)
	if err := os.MkdirAll(library.dir, 0o755); err != nil {
		t.Fatal(err)
	}
	content := "---\nname: acceptance_probe\ntitle: 自定义验收\ntools: run_status,evidence_get\n---\n先看证据再回答。\n\n## 输出\n结论 + run_id\n"
	if err := os.WriteFile(filepath.Join(library.dir, "acceptance.md"), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	skill := library.Get("acceptance_probe")
	if skill.Source != "file" || skill.Title != "自定义验收" {
		t.Fatalf("file override did not win: %#v", skill)
	}
	if len(skill.Tools) != 2 || skill.OutputContract != "结论 + run_id" {
		t.Fatalf("override fields not parsed: %#v", skill)
	}
}

func TestSkillFileWithoutFrontmatterUsesFilename(t *testing.T) {
	library := NewSkillLibrary(t.TempDir())
	if err := os.MkdirAll(library.dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(library.dir, "my-skill.md"), []byte("只看 27 环境。\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	skill := library.Get("my-skill")
	if skill.Name != "my-skill" || skill.SystemHint != "只看 运行时目标。" {
		t.Fatalf("filename fallback failed: %#v", skill)
	}
}

// Tool filtering is the difference between a focused assistant and one that
// can start a stress run while answering a reporting question.
func TestFilterToolsNarrowsBySkill(t *testing.T) {
	all := []llmclient.Tool{
		{Function: llmclient.ToolSpec{Name: "run_status"}},
		{Function: llmclient.ToolSpec{Name: "run_apply"}},
		{Function: llmclient.ToolSpec{Name: "report_build"}},
	}
	got := filterTools(all, []string{"run.status", "report.build"})
	if len(got) != 2 {
		t.Fatalf("expected 2 tools, got %d", len(got))
	}
	for _, tool := range got {
		if tool.Function.Name == "run_apply" {
			t.Fatal("run_apply must not survive a read-only skill")
		}
	}
}

// A skill naming a tool that no longer exists must degrade to the full list
// rather than leaving the model with zero tools.
func TestFilterToolsFallsBackWhenNothingMatches(t *testing.T) {
	all := []llmclient.Tool{{Function: llmclient.ToolSpec{Name: "run_status"}}}
	got := filterTools(all, []string{"gone_tool"})
	if len(got) != 1 {
		t.Fatalf("expected fallback to the full list, got %d", len(got))
	}
}

func TestBuildChatMessagesIncludesGrounding(t *testing.T) {
	workDir := t.TempDir()
	s := &Server{
		memory: NewAgentMemory(workDir),
		skills: NewSkillLibrary(workDir),
	}
	if err := s.memory.AppendFact(Fact{Env: "103", Metric: "最大在线用户", Value: 600, Unit: "用户", RunID: "r1"}); err != nil {
		t.Fatal(err)
	}
	messages := s.buildChatMessages([]assistantMessage{{Role: "user", Content: "103 在线用户多少"}}, "acceptance_probe")
	if len(messages) == 0 || messages[0].Role != "system" {
		t.Fatalf("first message must be the system prompt: %#v", messages)
	}
	system := messages[0].Content
	if !strings.Contains(system, "当前技能") {
		t.Fatal("system prompt must carry the selected skill")
	}
	if !strings.Contains(system, "最大在线用户") {
		t.Fatal("system prompt must carry the recalled fact")
	}
}

// The conversation must survive a Manager restart: this is the whole point of
// persisting sessions.
func TestChatSessionRestoresFromDisk(t *testing.T) {
	workDir := t.TempDir()
	s := &Server{
		memory:       NewAgentMemory(workDir),
		skills:       NewSkillLibrary(workDir),
		chatSessions: map[string]*chatSession{},
	}
	messages := []llmclient.Message{
		{Role: "system", Content: "sys"},
		{Role: "user", Content: "27 的吞吐"},
		{Role: "assistant", Content: "773 Mbps"},
	}
	if err := s.memory.SaveSession("chat-restore", messages); err != nil {
		t.Fatal(err)
	}
	restored := s.chatSession("chat-restore")
	if restored == nil {
		t.Fatal("session must be restored from disk")
	}
	if len(restored.messages) != 3 || restored.messages[2].Content != "773 Mbps" {
		t.Fatalf("restored history is wrong: %#v", restored.messages)
	}
}

// The embedded corpus must actually answer an environment question. If the
// retrieval misses here, every chat answer about capacity is ungrounded, and
// the unit tests around memory would still pass — which is exactly the failure
// this test exists to catch.
//
// It asserts on role language, not on a deployment id: the docs deliberately no
// longer name environments, and a test pinned to one id would either force the
// ids back in or rot the moment the test bed changes.
func TestGroundingRetrievesEnvironmentFromEmbeddedKnowledge(t *testing.T) {
	workDir := t.TempDir()
	s := &Server{memory: NewAgentMemory(workDir), skills: NewSkillLibrary(workDir)}
	docs := s.knowledgeDocsForChat()
	if len(docs) == 0 {
		t.Fatal("embedded knowledge must be available")
	}
	grounding := s.retrieveGrounding("这台控制器机器的 CPU 和内存配置是多少")
	if grounding == "" {
		t.Fatal("expected retrieved grounding")
	}
	if !strings.Contains(grounding, "被测端") && !strings.Contains(grounding, "控制器") {
		t.Fatalf("grounding must describe the environment by role, got: %s", grounding)
	}
	if !strings.Contains(grounding, "CPU") {
		t.Fatalf("grounding must carry the CPU spec, got: %s", grounding)
	}
}

// The knowledge base ships to operators, so a deployment id or address in it is
// noise they cannot decode and cannot act on. Roles and ports belong here.
//
// Only the unambiguous signals are asserted: a testbed IPv4 address, and the
// three-digit ids. Two-digit ids (27/28/29/30) collide with ordinary numbers
// like "30 并发" and would produce false failures, so they are covered by the
// address check instead.
func TestEmbeddedKnowledgeNamesNoEnvironmentIDs(t *testing.T) {
	// 1112B0103 / 1112B0201 are product error codes and legitimately contain the
	// digits; strip them before looking for bare environment numbers.
	stripCodes := strings.NewReplacer("1112B0103", "", "1112B0201", "")
	ids := regexp.MustCompile(`\b(103|104)\b`)
	ipv4 := regexp.MustCompile(`\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b`)
	allowedIP := map[string]bool{"127.0.0.1": true, "10.0.0.10": true, "0.0.0.0": true}
	for _, doc := range knowledge.Docs() {
		text := stripCodes.Replace(doc.Content)
		if match := ids.FindString(text); match != "" {
			t.Fatalf("%s still names environment id %s", doc.Name, match)
		}
		for _, addr := range ipv4.FindAllString(text, -1) {
			if allowedIP[addr] {
				continue
			}
			t.Fatalf("%s still names deployment address %s", doc.Name, addr)
		}
	}
}

// The knowledge budget is what keeps a chat turn affordable; a regression here
// would silently push the prompt back to the full 24K corpus.
func TestGroundingStaysWithinBudget(t *testing.T) {
	workDir := t.TempDir()
	s := &Server{memory: NewAgentMemory(workDir), skills: NewSkillLibrary(workDir)}
	grounding := s.retrieveGrounding("吞吐 在线用户 并发 登录 控制层 CPU 内存 磁盘 端口 报告 阈值 环境")
	if size := len([]rune(grounding)); size > 9000 {
		t.Fatalf("grounding is too large for a chat turn: %d chars", size)
	}
}

// End-to-end: a finalized run must leave exactly one remembered fact, and a
// second finalize must not duplicate it. This is the path an operator actually
// exercises, so it is tested through the same function finalize calls.
func TestRememberRunConclusionWritesOneFact(t *testing.T) {
	workDir := t.TempDir()
	s := &Server{memory: NewAgentMemory(workDir), runs: NewRunStore(workDir)}
	run := Run{ID: "run-103-online", Environment: "103", Specialty: "max_online_users"}
	evidence := Evidence{
		RunID:       run.ID,
		SpecHash:    "spec-1",
		Environment: EnvRef{ID: "103", Host: "10.19.174.103"},
		Ports:       EvidencePorts{Iperf: 10021, Mock: 10022},
		Window:      EvidenceWindow{Start: time.Now().Add(-time.Hour), End: time.Now()},
		Metrics:     map[string]float64{"online_users": 600},
		DataQuality: DataQuality{Valid: true},
		Verdict:     VerdictPass,
	}
	if _, err := WriteEvidence(s.runs.dir, evidence); err != nil {
		t.Fatalf("write evidence: %v", err)
	}
	s.rememberRunConclusion(run)
	s.rememberRunConclusion(run)

	facts := s.memory.Facts(10)
	if len(facts) != 1 {
		t.Fatalf("expected exactly one fact after two calls, got %d", len(facts))
	}
	if facts[0].Value != 600 || facts[0].Env != "103" || facts[0].RunID != run.ID {
		t.Fatalf("remembered fact is wrong: %#v", facts[0])
	}
}

// An invalid bundle must be remembered as nothing at all: a number that
// failed data-quality checks cannot become a capacity claim.
func TestRememberRunConclusionSkipsInvalidBundle(t *testing.T) {
	workDir := t.TempDir()
	s := &Server{memory: NewAgentMemory(workDir), runs: NewRunStore(workDir)}
	run := Run{ID: "run-bad", Environment: "104", Specialty: "max_online_users"}
	evidence := Evidence{
		RunID:       run.ID,
		SpecHash:    "spec-1",
		Environment: EnvRef{ID: "104", Host: "10.19.174.104"},
		Ports:       EvidencePorts{Iperf: 10021, Mock: 10022},
		Window:      EvidenceWindow{Start: time.Now().Add(-time.Hour), End: time.Now()},
		Metrics:     map[string]float64{"online_users": 591},
		DataQuality: DataQuality{Valid: false, InvalidReasons: []string{"agent_missing"}},
		Verdict:     VerdictUndetermined,
	}
	if _, err := WriteEvidence(s.runs.dir, evidence); err != nil {
		t.Fatalf("write evidence: %v", err)
	}
	s.rememberRunConclusion(run)
	if facts := s.memory.Facts(10); len(facts) != 0 {
		t.Fatalf("invalid bundle must not be remembered, got %#v", facts)
	}
}

// Restoring a conversation must also restore the skill, otherwise the operator
// resumes a "报告生成" thread and silently gets the general tool set.
func TestSessionSkillRoundTrip(t *testing.T) {
	memory := NewAgentMemory(t.TempDir())
	messages := []llmclient.Message{{Role: "user", Content: "生成 103 报告"}}
	if err := memory.SaveSessionWithSkill("chat-skill", "report_build", messages); err != nil {
		t.Fatal(err)
	}
	if got := memory.SessionSkill("chat-skill"); got != "report_build" {
		t.Fatalf("skill not persisted: %q", got)
	}
	list := memory.ListSessions(5)
	if len(list) != 1 || list[0].Skill != "report_build" {
		t.Fatalf("summary must expose the skill: %#v", list)
	}
}

// SaveSession (the compatibility wrapper) must keep working for callers that
// do not care about skills.
func TestSaveSessionWithoutSkillStillWorks(t *testing.T) {
	memory := NewAgentMemory(t.TempDir())
	if err := memory.SaveSession("chat-plain", []llmclient.Message{{Role: "user", Content: "hi"}}); err != nil {
		t.Fatal(err)
	}
	if _, _, ok := memory.LoadSession("chat-plain"); !ok {
		t.Fatal("session must load")
	}
	if got := memory.SessionSkill("chat-plain"); got != "" {
		t.Fatalf("expected empty skill, got %q", got)
	}
}
