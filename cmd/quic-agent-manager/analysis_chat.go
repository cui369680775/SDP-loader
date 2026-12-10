package main

// Built-in agent for the "AI 智能分析" page.
//
// It deliberately reuses the MCP tool surface instead of defining its own:
// an operator who can drive 18 tools from an external agent sees exactly the
// same 18 here, with the same schemas, the same allowlists and the same
// Manager-side validation. Two tool layers would drift, and the layer the
// human tests would not be the layer the external agent gets.
//
// Authority is not the same for every tool. Read-only calls run immediately;
// anything that changes state (a stress run, a matrix, a service restart) is
// held as "pending_approval" and only executed after the operator clicks
// approve in the GUI. The model cannot approve its own action.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"quic-loader/internal/agentkb"
	"quic-loader/internal/contract"
	"quic-loader/internal/diagaction"
	"quic-loader/internal/llmclient"
	"quic-loader/internal/knowledge"
)

const (
	// chatMaxSteps is the default per-turn tool budget in 逐步确认 mode.
	// 8 was too tight for a run + host + evidence walk in one turn; 60 is
	// also maxStepBudget (agent_settings.go), the hard ceiling.
	chatMaxSteps = 60
	// chatAutonomousSteps is the ceiling in ReAct mode. withDefaults keeps it
	// >= chatMaxSteps, so 60 is the effective default there as well.
	chatAutonomousSteps = 60
	chatStepTimeout     = 90 * time.Second
	chatSessionTTL      = 30 * time.Minute
	chatResultMaxRune   = 12000
	// chatRepeatLimit is how many times the same tool+arguments may be called
	// in one turn before the loop concludes the model is circling. Two repeats
	// are legitimate (retry after a transient Agent error); the third is not.
	chatRepeatLimit = 3
)

const assistantSystemPrompt = `你是 SDP 性能测试平台的内置助手，服务于正在做摸底测试的性能测试工程师。

规则：
1. 需要数据时调用工具去取，不要凭印象回答。没有取到就直说"当前没有这项数据"，绝不编造数值。
2. 涉及容量结论时，区分"实测值"与"推断值"，并说明推断依据（哪个 run、哪个环境、哪个指标）。
3. 终端管理是 Agent 清单的唯一权威来源。被测端、施压 Agent 是两类不同角色，地址随部署变化，
   不得凭记忆写死，也不得用测量契约里的地址替代终端管理里的 Agent。
   - 用户提到 Agent 地址、短编号（如 201）、ID、显示名、name、label 或 base_url 时，先看当前终端快照，
     必要时调用 agent_list；按完整 host、host 末段、id、display_name、name、label、base_url 匹配。
   - 短编号指向 Agent 时，不要调用 env_validate，也不要把“不是测量契约环境”当成“终端不存在”。
   - 找到在线 Agent 后，先调用 diag_action(action=container_list) 判断它是容器部署还是裸机部署；只有 container_list 返回真实容器名时，container_status/container_logs/container_inspect/container_spec/service_status/service_logs/container_read/http_probe_in 才能使用该精确容器名。
   - 如果 container_list 为空，说明 Agent 是裸机或当前没有 Docker 容器；读取主机 CPU/内存/磁盘/负载时调用 diag_action(action=host_read, command=cpu|mem|disk|loadavg|ps|net|os)，不要伪造 target。
   - target 只表示 Docker 容器名，不得填 host、system、文件路径（如 /proc/meminfo）或凭空猜测的服务名；host 只表示探测目标主机，path 只表示 HTTP 路径，command 只表示固定的 container_read 命令名。
   - 只读动作可直接执行，写动作等待人工批准。若 container_list 为空，停止所有 container_read 重试，改用 host_read 或直接说明没有该项数据。
   - env_list 用于测量契约和系统承载规则；只有用户明确问被测环境/验收契约时才以它为主。
4. 阈值约定：CPU>90%、平均响应>3s、TPS 不再随并发增长，任一条命中即应停止加阶梯。
5. 先给结论再给依据。需要复测时明确指出要补哪个指标。
   输出风格见下方「回复风格」一节，冲突时以它为准。
6. 会改变环境状态的工具（发起压测、销毁、重启服务）在界面里需要人工审批，你的请求会被挂起等待确认，这是正常流程。`

// chatGoalDiscipline addresses the failure mode where a diagnosis drifts into
// "collect and summarise everything": the model keeps probing, loses the
// original object, and ends with a data inventory instead of an answer.
// It is a separate block so the ordering rule (base → discipline → style →
// operator instruction) stays readable.
const chatGoalDiscipline = `目标纪律（优先级高于任何取数冲动）：
- 本轮目标 = 用户这句话里点名的对象（Agent/环境/接口）与现象。第一次调用工具前先确定它。
- 目标对象一旦确定，不得中途换成别的地址、别的环境，也不得改成"先把全部数据梳理一遍"。
- 同一个工具用同样的参数重复 2 次仍没有新信息，就停止这条路：写"未取到：X，原因：Y"，不要换个目标硬凑。
- 用户没给目标地址时先问一句，不要拿测量契约或记忆里的地址顶上。
- 每轮结束时必须回答用户最初的问题；取不到数据也要给出"结论 + 缺什么 + 下一步"。`

// replyStylePrompts turns the stored ReplyStyle into the instruction that
// actually shapes the answer. The zero value ("") behaves like "concise", so a
// settings file written by an older build needs no migration.
//
// These are deliberately phrased as output constraints, not personality: the
// complaint they fix is "the answer is long and rambling", and the cheapest
// reliable fix is to state the shape of the answer.
var replyStylePrompts = map[string]string{
	"concise": `回复风格：结论优先，只给结论与关键数据。
- 第 1 行一句话结论；其后最多 5 行依据，每行一个指标，写成"指标：值 单位"。
- 禁止复制工具原文、JSON、日志片段、引用块；要说明出处只写"来源：工具名/字段名"。
- 不使用多级编号（如 1.1），不写"本轮/我/首先/其次/综上"，不复述执行过程。
- 正文不超过 12 行；超了就是在展开，不是在回答。
- 没有取到的数据写"未取到：X"，不要推断，也不要用推测填满篇幅。`,
	"detailed": `回复风格：详细论证。
- 给出结论、判断依据、以及依据来自哪个工具或哪个 run。
- 有多个可能原因时逐条排除，说明为什么排除。
- 仍然避免重复提问内容、无信息量的铺垫，以及整段粘贴工具原文。`,
	"verbatim": `回复风格：只给结论。
- 只输出结果本身：数值、是/否、或一段可直接粘贴的文本。
- 不解释推理过程，不列步骤；用户追问时再展开。`,
}

// composeSystemPrompt is the single place where the system prompt is built.
// Order matters: base rules, then the style contract, then the operator's own
// instruction (so a custom rule can override a style hint), then the skill.
func (s *Server) composeSystemPrompt(skill string) string {
	settings := s.loadAssistantSettings()
	system := assistantSystemPrompt
	system += "\n\n" + chatGoalDiscipline
	if style := strings.TrimSpace(replyStylePrompts[settings.ReplyStyle]); style != "" {
		system += "\n\n" + style
	}
	if extra := strings.TrimSpace(settings.ReplyInstruction); extra != "" {
		system += "\n\n补充要求（优先级高于上面的风格说明）：\n" + extra
	}
	if s.skills != nil {
		system += "\n\n" + s.skills.Get(skill).prompt()
	}
	return system
}

// chatStepLimitPrompt is used for one final, tool-less model call when the step
// budget runs out. Returning a canned sentence would discard everything the run
// just learned; a wrap-up turns the tool log into a partial answer the operator
// can actually use, and names what still needs to be fetched.
const chatStepLimitPrompt = `本轮工具调用次数已达上限，需要先收尾。

请只根据已经拿到的工具结果回答，不要再调用任何工具：
1. 已经确认的结论，必须带数值和来源（哪个 run / 哪个工具）。
2. 还没有取到的数据，以及没取到的原因。
3. 如果还需要继续，列出下一步要做的最多 3 件事，按优先级排序。

没有数据支撑的部分直接写"未取到"，不要推断。`

// chatDriftPrompt is the wrap-up when the loop stopped because the model kept
// asking the same question. It must not invite more tool calls: the whole point
// is to turn what was already learned into an answer.
const chatDriftPrompt = `本轮检测到重复调用同一个工具（参数相同）且没有获得新信息，继续下去不会推进目标。
停止取数，不要调用任何工具，直接按下面三点回答：
1. 已经能确认的结论（带数值和来源）；没有就写"未取到"。
2. 还缺哪些数据，为什么取不到。
3. 最多 3 个下一步动作，按优先级。
不要复述执行过程，不要粘贴工具原文。`

type assistantMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
	// Attachments are only read on the turn that introduces the message; the
	// stored message keeps text markers plus attach:// refs.
	Attachments []attachmentInput `json:"attachments,omitempty"`
	// Images lets a restored session render past screenshots. It is filled on
	// read (never accepted on write) so the browser does not have to know the
	// disk layout.
	Images []string `json:"images,omitempty"`
}

type chatActionView struct {
	Tool    string         `json:"tool"`
	Summary string         `json:"summary"`
	Args    map[string]any `json:"args,omitempty"`
	Reason  string         `json:"reason,omitempty"`
	Warning string         `json:"warning,omitempty"`
	Write   bool           `json:"write"`
}

type chatSession struct {
	id       string
	messages []llmclient.Message
	tools    []llmclient.Tool
	// skill is the behaviour selected for this conversation. Changing it
	// re-filters the tool list; keeping the old list would let a "report"
	// session silently start a stress run.
	skill string
	// toolsFor records which skill the cached tools were filtered for.
	toolsFor string
	// pending holds tool calls awaiting approval; consumed by the next request.
	pending  []llmclient.ToolCall
	lastUsed time.Time
	// autonomous turns ReAct mode on: the model keeps calling read tools
	// without asking between steps. Write tools still stop for approval, so
	// autonomy never turns into "it restarted the service on its own".
	autonomous bool
	// budget caps tool steps in one turn. Autonomy without a budget is how an
	// agent burns an afternoon re-reading the same evidence.
	budget int
	// summary mirrors the compaction note on disk, so a reopened session knows
	// its context was shortened.
	summary     string
	summaryUpto int
	mu          sync.Mutex
}

type assistantChatResponse struct {
	Status    string           `json:"status"`
	SessionID string           `json:"session_id,omitempty"`
	Reply     string           `json:"reply,omitempty"`
	Actions   []chatActionView `json:"actions,omitempty"`
	Steps     int              `json:"steps,omitempty"`
	// Limit echoes the step ceiling that was hit, so the GUI can explain the
	// stop without hard-coding 8/18.
	Limit int             `json:"limit,omitempty"`
	Model string          `json:"model,omitempty"`
	Skill string          `json:"skill,omitempty"`
	Usage llmclient.Usage `json:"usage,omitempty"`
	Trace []string        `json:"trace,omitempty"`
}

// readTools is the ONLY set that runs without a human. It is an allowlist on
// purpose: a write-denylist would auto-execute any tool added to the MCP
// surface later, which is exactly the failure nobody notices in review.
// Anything not listed here — including a typo or a future tool — needs approval.
var readTools = map[string]bool{
	"env_list":      true,
	"env_validate":  true,
	"agent_list":    true,
	"run_status":    true,
	"run_watch":     true,
	"evidence_get":  true,
	"diag_collect":  true,
	"matrix_status": true,
}

func (s *Server) handleAssistantChat(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.rejectRemoteAnalysis(w, r) {
		return
	}

	var req struct {
		SessionID string             `json:"session_id"`
		Messages  []assistantMessage `json:"messages"`
		Approve   bool               `json:"approve"`
		Reject    bool               `json:"reject"`
		// Skill selects the behaviour for this turn; empty keeps the current
		// one so a client that does not send it is not reset every message.
		Skill string `json:"skill"`
		// Autonomous enables ReAct mode: keep chaining read tools without
		// asking between steps. Write tools still require approval.
		Autonomous bool `json:"autonomous"`
		// Compact asks for one explicit summarization of the current thread.
		Compact bool `json:"compact"`
		// Stream asks for server-sent events instead of one JSON body. The
		// response then carries step/tool/delta/final events; see
		// handleAssistantChatStream.
		Stream bool `json:"stream"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": err.Error()})
		return
	}

	cfg := s.loadLLMConfig()
	if !cfg.Usable() {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "LLM 未配置：请先在「1. LLM 接入配置」里填写 base_url 与 model"})
		return
	}

	session := s.chatSession(req.SessionID)
	if session == nil {
		session = s.newChatSession(req.Messages, req.Skill)
		if session == nil {
			w.WriteHeader(http.StatusBadRequest)
			writeJSON(w, map[string]string{"error": "messages 不能为空"})
			return
		}
	} else if !req.Approve && !req.Reject && len(req.Messages) > 0 {
		// Append the new turn instead of rebuilding from the browser's copy.
		// Rebuilding used to drop tool results, image parts and the compaction
		// note every message, which is why long threads degraded: the model
		// kept losing the evidence it had just fetched.
		session.mu.Lock()
		session.skill = strings.TrimSpace(req.Skill)
		if err := s.appendUserTurn(session, req.Messages); err != nil {
			session.mu.Unlock()
			w.WriteHeader(http.StatusBadRequest)
			writeJSON(w, map[string]string{"error": err.Error()})
			return
		}
		session.pending = nil
		session.mu.Unlock()
	} else if !req.Approve && !req.Reject && strings.TrimSpace(req.Skill) != "" {
		session.mu.Lock()
		session.skill = strings.TrimSpace(req.Skill)
		session.mu.Unlock()
	}

	if req.Autonomous {
		session.mu.Lock()
		session.autonomous = true
		session.mu.Unlock()
	}

	if len(session.tools) == 0 || session.toolsFor != session.skill {
		tools, err := s.mcpToolDefs(r.Context())
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			writeJSON(w, map[string]string{"error": "无法读取 MCP 工具列表：" + err.Error()})
			return
		}
		skill := s.skills.Get(session.skill)
		session.tools = filterTools(tools, skill.Tools)
		session.toolsFor = session.skill
	}

	session.mu.Lock()
	defer session.mu.Unlock()
	session.lastUsed = time.Now()

	if req.Compact {
		summary, err := s.compactSession(r.Context(), session, cfg)
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			writeJSON(w, map[string]string{"error": "压缩失败：" + err.Error()})
			return
		}
		s.persistSessionLocked(session)
		if s.memory != nil {
			if err := s.memory.SaveSummary(session.id, summary, session.summaryUpto); err != nil {
				log.Printf("[chat] save summary %s: %v", session.id, err)
			}
		}
		writeJSON(w, assistantChatResponse{
			Status:    "compacted",
			SessionID: session.id,
			Reply:     "已压缩此前的对话，保留最近 " + strconv.Itoa(compactKeepTail) + " 条原始消息。\n\n" + summary,
			Skill:     session.skill,
		})
		return
	}

	switch {
	case req.Reject && len(session.pending) > 0:
		for _, call := range session.pending {
			session.messages = append(session.messages, llmclient.Message{
				Role: "tool", ToolCallID: call.ID, Name: call.Function.Name,
				Content: "操作者已拒绝该操作。不要重试同一操作，改为说明为什么需要它，或换一个只读方案。",
			})
		}
		session.pending = nil
	case req.Approve && len(session.pending) > 0:
		session.messages, _ = s.runChatTools(r.Context(), session.pending, session.messages, nil)
		session.pending = nil
	}

	// Compact automatically before the loop when the transcript has outgrown
	// the budget. Doing it here (not mid-loop) keeps a tool sequence atomic:
	// summarizing between a tool call and its result would orphan the call.
	if needsCompaction(session.messages) {
		if _, err := s.compactSession(r.Context(), session, cfg); err != nil {
			log.Printf("[chat] auto compact %s: %v", session.id, err)
		} else if s.memory != nil {
			if err := s.memory.SaveSummary(session.id, session.summary, session.summaryUpto); err != nil {
				log.Printf("[chat] save summary %s: %v", session.id, err)
			}
		}
	}

	if req.Stream {
		// The lock is already held by this handler; the streamed path must not
		// try to take it again. runChatLoopWithEvents is called directly.
		s.streamChatLoop(w, r, session, cfg)
		s.persistSessionLocked(session)
		return
	}

	result, err := s.runChatLoop(r.Context(), session, cfg)
	s.persistSessionLocked(session)
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		writeJSON(w, map[string]string{"error": err.Error()})
		return
	}
	result.SessionID = session.id
	result.Model = cfg.Model
	result.Skill = session.skill
	writeJSON(w, result)
}

// sseWriter emits one server-sent event. Writing is flushed immediately: a
// buffered event that never reaches the browser is indistinguishable from a
// hung run, which is the bug this whole path exists to fix.
type sseWriter struct {
	w  http.ResponseWriter
	fl http.Flusher
	mu sync.Mutex
}

func newSSEWriter(w http.ResponseWriter) (*sseWriter, bool) {
	fl, ok := w.(http.Flusher)
	if !ok {
		return nil, false
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	// Proxies that buffer responses would defeat the purpose; this header is
	// the conventional opt-out.
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	fl.Flush()
	return &sseWriter{w: w, fl: fl}, true
}

func (s *sseWriter) send(event string, payload any) {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	fmt.Fprintf(s.w, "event: %s\ndata: %s\n\n", event, encoded)
	s.fl.Flush()
}

// streamChatLoop runs the same loop as the JSON endpoint but reports progress.
//
// Errors are sent as an "error" event rather than a non-200 status: the status
// line is already committed by the time the model is called, so a later
// WriteHeader would be ignored by net/http and the browser would see a
// successful-but-empty stream.
func (s *Server) streamChatLoop(w http.ResponseWriter, r *http.Request, session *chatSession, cfg llmclient.Config) {
	writer, ok := newSSEWriter(w)
	if !ok {
		// No flusher means this server cannot stream (or a test recorder is in
		// use). Fall back to the JSON shape so the caller still gets an answer.
		result, err := s.runChatLoop(r.Context(), session, cfg)
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			writeJSON(w, map[string]string{"error": err.Error()})
			return
		}
		result.SessionID = session.id
		result.Model = cfg.Model
		result.Skill = session.skill
		writeJSON(w, result)
		return
	}
	writer.send("session", map[string]any{"session_id": session.id, "model": cfg.Model, "skill": session.skill})

	var deltas int
	events := &chatEvents{
		OnStep: func(step int, maxSteps int) {
			writer.send("step", map[string]any{"step": step, "max_steps": maxSteps})
		},
		OnToolStart: func(id string, label string, summary string) {
			writer.send("tool_start", map[string]any{"id": id, "label": label, "summary": summary})
		},
		OnTool: func(id string, label string, summary string, ok bool, detail string) {
			writer.send("tool", map[string]any{
				"id": id, "label": label, "summary": summary, "ok": ok, "detail": detail,
			})
		},
		OnDelta: func(text string) {
			deltas++
			writer.send("delta", map[string]any{"text": text})
		},
		OnReasoning: func(text string) {
			writer.send("reasoning", map[string]any{"text": text})
		},
	}
	result, err := s.runChatLoopWithEvents(r.Context(), session, cfg, events)
	if err != nil {
		writer.send("error", map[string]any{"error": err.Error()})
		return
	}
	writer.send("final", map[string]any{
		"status":  result.Status,
		"reply":   result.Reply,
		"actions": result.Actions,
		"steps":   result.Steps,
		"limit":   result.Limit,
		"trace":   result.Trace,
		"usage":   result.Usage,
		// deltas lets the UI tell "streamed and finished" from "the provider
		// answered in one shot", which matters when a gateway ignores stream.
		"deltas": deltas,
	})
}

func (s *Server) newChatSession(history []assistantMessage, skill string) *chatSession {
	skill = strings.TrimSpace(skill)
	messages := s.buildChatMessages(history, skill)
	if len(messages) <= 1 {
		return nil
	}
	session := &chatSession{
		id:       fmt.Sprintf("chat-%d", time.Now().UnixNano()),
		messages: messages,
		skill:    skill,
		lastUsed: time.Now(),
	}
	s.chatMu.Lock()
	if s.chatSessions == nil {
		s.chatSessions = map[string]*chatSession{}
	}
	for id, item := range s.chatSessions {
		if time.Since(item.lastUsed) > chatSessionTTL {
			delete(s.chatSessions, id)
		}
	}
	s.chatSessions[session.id] = session
	s.chatMu.Unlock()
	s.persistSession(session)
	return session
}

// chatSession looks up a live session and, failing that, restores one from
// disk. The disk path is what makes a Manager restart survivable: the operator
// was mid-investigation, and an in-memory-only store would silently start a
// new thread that has forgotten the run it was discussing.
func (s *Server) chatSession(id string) *chatSession {
	id = strings.TrimSpace(id)
	if id == "" {
		return nil
	}
	s.chatMu.Lock()
	session := s.chatSessions[id]
	s.chatMu.Unlock()
	if session != nil && time.Since(session.lastUsed) <= chatSessionTTL {
		return session
	}
	if session != nil {
		s.chatMu.Lock()
		delete(s.chatSessions, id)
		s.chatMu.Unlock()
	}
	if s.memory == nil {
		return nil
	}
	messages, updated, ok := s.memory.LoadSession(id)
	if !ok {
		return nil
	}
	summary, upto := s.memory.SessionSummaryNote(id)
	session = &chatSession{
		id: id, messages: messages, skill: s.memory.SessionSkill(id),
		lastUsed: updated, summary: summary, summaryUpto: upto,
	}
	s.chatMu.Lock()
	if s.chatSessions == nil {
		s.chatSessions = map[string]*chatSession{}
	}
	s.chatSessions[id] = session
	s.chatMu.Unlock()
	return session
}

// persistSession snapshots the conversation. It is called after a turn rather
// than on every message so a long tool loop writes once, not eight times.
func (s *Server) persistSession(session *chatSession) {
	if s.memory == nil || session == nil {
		return
	}
	session.mu.Lock()
	defer session.mu.Unlock()
	s.persistSessionLocked(session)
}

// persistSessionLocked is the variant for callers that already hold the
// session lock. The handler holds it for the whole turn, so calling the
// locking version from there deadlocks — the request hangs with no log line,
// which is why this split exists rather than a plain recursive lock.
func (s *Server) persistSessionLocked(session *chatSession) {
	if s.memory == nil || session == nil {
		return
	}
	messages := append([]llmclient.Message(nil), session.messages...)
	if err := s.memory.SaveSessionWithSkill(session.id, session.skill, messages); err != nil {
		log.Printf("[chat] persist session %s: %v", session.id, err)
	}
}

// buildChatMessages assembles the system prompt: rules, then the selected
// skill, then the knowledge and memory that this specific question retrieves.
// Retrieval is per-turn on purpose — the operator's next question is usually
// about a different environment.
func (s *Server) buildChatMessages(history []assistantMessage, skill string) []llmclient.Message {
	query := lastUserMessage(history)
	system := s.composeSystemPrompt(skill)
	if grounding := s.retrieveGrounding(query); grounding != "" {
		system += "\n\n" + grounding
	}
	messages := []llmclient.Message{{Role: "system", Content: system}}
	for _, item := range history {
		role := strings.TrimSpace(item.Role)
		if role != "user" && role != "assistant" {
			continue
		}
		content := strings.TrimSpace(item.Content)
		// A user message may carry attachments with no text at all (a
		// screenshot plus nothing else). Dropping it here is how the first
		// turn of a session used to lose every attachment.
		if role == "user" && len(item.Attachments) > 0 {
			built, err := s.buildUserMessage(content, item.Attachments)
			if err != nil || (strings.TrimSpace(built.Content) == "" && len(built.Parts) == 0) {
				continue
			}
			messages = append(messages, built)
			continue
		}
		if content == "" {
			continue
		}
		messages = append(messages, llmclient.Message{Role: role, Content: content})
	}
	return messages
}

func lastUserMessage(history []assistantMessage) string {
	for index := len(history) - 1; index >= 0; index-- {
		if strings.TrimSpace(history[index].Role) == "user" {
			return strings.TrimSpace(history[index].Content)
		}
	}
	return ""
}

// retrieveGrounding gathers the two things the model cannot derive on its own:
// product rules (knowledge base) and earlier measurements (memory facts). Both
// are retrieved rather than injected wholesale so the prompt stays small.
func (s *Server) retrieveGrounding(query string) string {
	query = strings.TrimSpace(query)
	if query == "" {
		return ""
	}
	var sections []string
	if s.memory != nil {
		if facts := s.memory.SearchFacts(query, 8); len(facts) > 0 {
			sections = append(sections, RenderFacts(facts))
		}
	}
	docs := s.knowledgeDocsForChat()
	if len(docs) > 0 {
		if chunks := agentkb.Search(docs, query, agentkb.DefaultBudget); len(chunks) > 0 {
			sections = append(sections, agentkb.Render(chunks))
		}
	}
	return strings.Join(sections, "\n\n")
}

// knowledgeDocsForChat resolves the same corpus the assessment path uses, so
// there is one place to add a document and both features see it.
func (s *Server) knowledgeDocsForChat() []agentkb.Doc {
	loaded := s.loadKnowledgeDocs()
	out := make([]agentkb.Doc, 0, len(loaded))
	for _, doc := range loaded {
		out = append(out, agentkb.Doc{Name: doc.Name, Content: doc.Content})
	}
	if len(out) == 0 {
		for _, doc := range knowledge.Docs() {
			out = append(out, agentkb.Doc{Name: doc.Name, Content: doc.Content})
		}
	}
	return out
}

// withRuntimeAgentInventory adds a current, non-persisted view of terminal
// management to the provider request. The transcript still contains only the
// clean system prompt, while the model can recognize a base_url or host the
// operator copied from the terminal page without first guessing an identifier.
func (s *Server) withRuntimeAgentInventory(messages []llmclient.Message) []llmclient.Message {
	inventory := s.runtimeAgentInventory(messages)
	if inventory == "" {
		return messages
	}
	out := append([]llmclient.Message(nil), messages...)
	for index := range out {
		if strings.TrimSpace(out[index].Role) == "system" {
			out[index].Content = strings.TrimSpace(out[index].Content) + "\n\n" + inventory
			return out
		}
	}
	return append([]llmclient.Message{{Role: "system", Content: inventory}}, out...)
}

func (s *Server) runtimeAgentInventory(messages []llmclient.Message) string {
	if s == nil {
		return ""
	}
	s.mu.Lock()
	agents := make([]Agent, 0, len(s.agents))
	for _, agent := range s.agents {
		agents = append(agents, agent)
	}
	s.mu.Unlock()
	if len(agents) == 0 {
		return ""
	}
	query := recentUserText(messages, 3)
	matched := make(map[string]bool, len(agents))
	for _, agent := range agents {
		if runtimeAgentMentioned(query, agent) {
			matched[agent.ID] = true
		}
	}
	sort.Slice(agents, func(i, j int) bool {
		if matched[agents[i].ID] != matched[agents[j].ID] {
			return matched[agents[i].ID]
		}
		if (agents[i].Status == "online") != (agents[j].Status == "online") {
			return agents[i].Status == "online"
		}
		left := firstNonEmpty(agents[i].Host, agents[i].BaseURL, agents[i].ID)
		right := firstNonEmpty(agents[j].Host, agents[j].BaseURL, agents[j].ID)
		if left == right {
			return agents[i].ID < agents[j].ID
		}
		return left < right
	})
	var builder strings.Builder
	builder.WriteString("当前终端管理 Agent 快照（每轮从 Manager 运行时生成，是 Agent/容器问题的唯一权威清单；不写入技能或历史会话）：")
	fmt.Fprintf(&builder, "\n- 共 %d 个；短编号按 host 最后一段匹配；标有 mentioned=true 的与当前问题直接相关。", len(agents))
	for index, agent := range agents {
		if index == 64 {
			builder.WriteString("\n- 其余 Agent 请调用 agent_list 查看")
			break
		}
		_, mapped := contract.FindEnvironment(agent.Host)
		readonlyDiagnostics := agent.Status == "online"
		containerWrite := mapped && agent.Status == "online"
		aliases := runtimeAgentAliases(agent)
		if len(aliases) > 8 {
			aliases = aliases[:8]
		}
		fmt.Fprintf(&builder,
			"\n- host=%s id=%s name=%s status=%s transport=%s readonly_diagnostics=%t container_write=%t mentioned=%t aliases=%s",
			firstNonEmpty(agent.Host, "-"),
			firstNonEmpty(agent.ID, "-"),
			firstNonEmpty(agent.DisplayName, agent.Name, agent.Label, agent.ID, "-"),
			firstNonEmpty(agent.Status, "unknown"),
			firstNonEmpty(agent.Transport, "-"),
			readonlyDiagnostics,
			containerWrite,
			matched[agent.ID],
			strings.Join(aliases, "|"),
		)
	}
	builder.WriteString("\n用户提到以上任一项时，应直接视为已注册 Agent；调用 diag_action 时 agent 参数传原始 host、host 末段、id、display_name、name、label 或 base_url。")
	builder.WriteString("\n容器诊断必须先调用 diag_action(action=container_list)；后续 target 只表示 Docker 容器名，且只填该结果中的精确名称，不填 host、system 或文件路径。若清单为空，读取主机资源改用 diag_action(action=host_read, command=cpu|mem|disk|loadavg|ps|net|os)，host_read 不填 target。")
	return builder.String()
}

func runtimeAgentAliases(agent Agent) []string {
	seen := map[string]bool{}
	aliases := make([]string, 0, 8)
	add := func(value string) {
		value = strings.TrimSpace(value)
		if value == "" || seen[value] {
			return
		}
		seen[value] = true
		aliases = append(aliases, value)
	}
	for _, value := range []string{agent.Host, agent.ID, agent.BaseURL, agent.DisplayName, agent.Name, agent.Label} {
		add(value)
	}
	if host := strings.TrimSpace(agent.Host); host != "" {
		parts := strings.Split(host, ".")
		if len(parts) == 4 {
			add(parts[3])
		}
	}
	for _, value := range []string{agent.DisplayName, agent.Name} {
		fields := strings.FieldsFunc(value, func(r rune) bool {
			return r == '-' || r == '_' || r == '.' || r == ':' || r == '/' || r == ' '
		})
		for _, field := range fields {
			if len(field) >= 2 && len(field) <= 4 {
				allDigits := true
				for _, r := range field {
					if r < '0' || r > '9' {
						allDigits = false
						break
					}
				}
				if allDigits {
					add(field)
				}
			}
		}
	}
	return aliases
}

func recentUserText(messages []llmclient.Message, limit int) string {
	if limit <= 0 {
		return ""
	}
	parts := make([]string, 0, limit)
	for index := len(messages) - 1; index >= 0 && len(parts) < limit; index-- {
		if strings.TrimSpace(messages[index].Role) == "user" {
			parts = append(parts, messages[index].Content)
		}
	}
	return strings.Join(parts, "\n")
}

func runtimeAgentMentioned(query string, agent Agent) bool {
	query = strings.ToLower(query)
	if strings.TrimSpace(query) == "" {
		return false
	}
	for _, alias := range runtimeAgentAliases(agent) {
		alias = strings.TrimSpace(alias)
		if alias != "" && containsAgentAlias(query, strings.ToLower(alias)) {
			return true
		}
	}
	return false
}

func containsAgentAlias(text, alias string) bool {
	if len(alias) > 3 {
		return strings.Contains(text, alias)
	}
	offset := 0
	for {
		index := strings.Index(text[offset:], alias)
		if index < 0 {
			return false
		}
		index += offset
		beforeOK := index == 0 || !isASCIIWordByte(text[index-1])
		after := index + len(alias)
		afterOK := after == len(text) || !isASCIIWordByte(text[after])
		if beforeOK && afterOK {
			return true
		}
		offset = index + len(alias)
	}
}

func isASCIIWordByte(value byte) bool {
	return value >= 'a' && value <= 'z' ||
		value >= 'A' && value <= 'Z' ||
		value >= '0' && value <= '9' ||
		value == '_'
}

// runChatLoop alternates model and tools. It stops at the first turn that asks
// for a write, because a human decision is now on the critical path.
func (s *Server) runChatLoop(ctx context.Context, session *chatSession, cfg llmclient.Config) (assistantChatResponse, error) {
	return s.runChatLoopWithEvents(ctx, session, cfg, nil)
}

// chatEvents receives progress while the ReAct loop runs. A nil value means
// "no observer" (the plain JSON endpoint), which is why every send is nil-guarded.
//
// The callback runs on the request goroutine, between steps and per token, so it
// must be cheap. The SSE handler only writes to a buffered writer, which is.
type chatEvents struct {
	// OnStep fires at the start of each model call, so the UI can say
	// "第 2 步：读取环境列表" instead of a generic spinner.
	OnStep func(step int, maxSteps int)
	// OnDelta fires for each streamed text fragment of the final answer.
	OnDelta func(string)
	// OnReasoning fires for each streamed reasoning fragment. Providers that do
	// not expose the channel never call it, so the UI renders the block only
	// when it received something.
	OnReasoning func(string)
	// OnToolStart fires before a tool leaves the Manager, so a slow Agent
	// probe is visible instead of looking like a frozen model call.
	OnToolStart func(id string, label string, summary string)
	// OnTool fires after a tool call completed, with a short human label.
	OnTool func(id string, label string, summary string, ok bool, detail string)
}

func (s *Server) runChatLoopWithEvents(ctx context.Context, session *chatSession, cfg llmclient.Config, events *chatEvents) (assistantChatResponse, error) {
	client := llmclient.New(cfg)
	var trace []string
	var usage llmclient.Usage
	// seenCalls counts identical (tool, arguments) pairs across the turn. A
	// model that has lost the plot repeats the same probe instead of concluding;
	// without this guard the 60-step budget just buys more of the same.
	seenCalls := map[string]int{}
	drifted := false
	stepsUsed := 0

	// ReAct mode raises the step ceiling: the point of autonomy is to let the
	// model chain "check the environment -> pull evidence -> compare" without a
	// human click between each. The budget stays finite so a looping model
	// costs one turn, not the whole afternoon.
	// An operator sweeping three environments needs more steps than one asking
	// a single question, and only they know which case this is. The budget is a
	// setting now; the constants remain the defaults (see agent_settings.go).
	settings := s.loadAssistantSettings()
	maxSteps := settings.StepBudgetConfirm
	if session.autonomous {
		maxSteps = settings.StepBudgetAutonomous
	}
	for step := 0; step < maxSteps; step++ {
		stepsUsed = step + 1
		// Expand attach:// refs for the provider only, once per step: tool
		// results appended by the previous step must be visible, while the
		// stored copy keeps the small reference form (a base64 screenshot per
		// persist would bloat the session file).
		outbound := s.withRuntimeAgentInventory(s.expandAttachments(session.messages))
		if events != nil && events.OnStep != nil {
			events.OnStep(step+1, maxSteps)
		}
		stepCtx, cancel := context.WithTimeout(ctx, chatStepTimeout)
		var (
			reply string
			calls []llmclient.ToolCall
			used  llmclient.Usage
			err   error
		)
		if events != nil {
			// Streaming only exists to keep the operator informed. When nobody is
			// watching, the non-streaming call is cheaper and better supported.
			var onDelta func(string)
			if events.OnDelta != nil {
				onDelta = events.OnDelta
			}
			var onReasoning func(string)
			if events.OnReasoning != nil {
				onReasoning = events.OnReasoning
			}
			reply, calls, used, err = client.StreamWithToolsReasoning(stepCtx, outbound, session.tools, onDelta, onReasoning)
		} else {
			reply, calls, used, err = client.CompleteWithTools(stepCtx, outbound, session.tools)
		}
		cancel()
		if err != nil {
			return assistantChatResponse{}, err
		}
		usage.PromptTokens += used.PromptTokens
		usage.CompletionTokens += used.CompletionTokens

		if len(calls) == 0 {
			session.messages = append(session.messages, llmclient.Message{Role: "assistant", Content: reply})
			return assistantChatResponse{
				Status: "done",
				Reply:  reply,
				Steps:  step + 1,
				Usage:  usage,
				Trace:  trace,
			}, nil
		}

		session.messages = append(session.messages, llmclient.Message{
			Role: "assistant", Content: reply, ToolCalls: calls,
		})

		for _, call := range calls {
			key := call.Function.Name + "\x00" + call.Function.Arguments
			seenCalls[key]++
			if seenCalls[key] >= chatRepeatLimit {
				drifted = true
			}
		}

		var holds, runs []llmclient.ToolCall
		for _, call := range calls {
			if chatNeedsApproval(call) {
				holds = append(holds, call)
			} else {
				runs = append(runs, call)
			}
		}

		if len(runs) > 0 {
			session.messages, trace = s.runChatTools(ctx, runs, session.messages, events)
		}
		if len(holds) > 0 {
			session.pending = holds
			views := make([]chatActionView, 0, len(holds))
			for _, call := range holds {
				args := chatToolArgs(call)
				action, _ := args["action"].(string)
				agentRef, _ := args["agent"].(string)
				views = append(views, chatActionView{
					Tool:    chatToolLabel(call),
					Summary: chatToolSummary(call),
					Args:    args,
					Reason:  chatToolReason(call),
					Warning: s.containerActionWarning(action, agentRef),
					Write:   true,
				})
			}
			return assistantChatResponse{
				Status:  "pending_approval",
				Reply:   reply,
				Actions: views,
				Steps:   step + 1,
				Usage:   usage,
				Trace:   trace,
			}, nil
		}
		if drifted {
			break
		}
	}
	// Budget exhausted while the model still wanted tools. One tool-less call
	// turns the accumulated results into a partial answer plus a next-step list.
	// The synthetic instruction is kept out of the session: persisting it would
	// make the next turn look like the operator asked for a summary.
	wrapPrompt := chatStepLimitPrompt
	if drifted {
		wrapPrompt = chatDriftPrompt
	}
	wrapup := append(append([]llmclient.Message(nil), session.messages...),
		llmclient.Message{Role: "user", Content: wrapPrompt})
	wrapCtx, wrapCancel := context.WithTimeout(ctx, chatStepTimeout)
	var (
		partial   string
		wrapUsage llmclient.Usage
		wrapErr   error
	)
	if events != nil {
		var onDelta func(string)
		if events.OnDelta != nil {
			onDelta = events.OnDelta
		}
		partial, _, wrapUsage, wrapErr = client.StreamWithTools(wrapCtx, s.expandAttachments(wrapup), nil, onDelta)
	} else {
		partial, _, wrapUsage, wrapErr = client.CompleteWithTools(wrapCtx, s.expandAttachments(wrapup), nil)
	}
	wrapCancel()
	usage.PromptTokens += wrapUsage.PromptTokens
	usage.CompletionTokens += wrapUsage.CompletionTokens
	if wrapErr != nil {
		// A failed wrap-up must not lose the tool log: report the limit plainly
		// and let the operator ask again.
		partial = ""
	} else if strings.TrimSpace(partial) != "" {
		session.messages = append(session.messages, llmclient.Message{Role: "assistant", Content: partial})
	}
	reply := strings.TrimSpace(partial)
	if reply == "" {
		reply = "已达到本轮工具调用上限（" + strconv.Itoa(maxSteps) + " 步），先停在这里。"
	}
	if drifted {
		reply += "\n\n---\n本轮检测到重复调用同一工具，已提前停止（目标没有推进）。" +
			"换个目标或补充数据后可以继续。"
	} else {
		reply += "\n\n---\n本轮已用满 " + strconv.Itoa(maxSteps) + " 步工具调用上限" +
			"（" + modeLabel(session.autonomous) + "）。需要接着做，点「继续执行」，" +
			"或在输入框里说明下一步；也可以切到逐步确认模式，一步一步看。"
	}
	status := "step_limit"
	// Limit 0 on drift keeps the GUI from claiming the whole budget was spent:
	// the run ended early, and the reply says why.
	limit := maxSteps
	steps := maxSteps
	if drifted {
		status = "drift"
		limit = 0
		steps = stepsUsed
	}
	return assistantChatResponse{
		Status: status,
		Reply:  reply,
		// Steps is what the GUI shows as "used N steps", so it must be the
		// budget that was actually consumed, not the wrap-up call.
		Steps: steps,
		Limit: limit,
		Usage: usage,
		Trace: trace,
	}, nil
}

// modeLabel names the execution mode in operator language, for messages that
// explain why the run stopped.
func modeLabel(autonomous bool) string {
	if autonomous {
		return "自主执行"
	}
	return "逐步确认"
}

// runChatTools executes calls through the local MCP endpoint so the built-in
// agent and an external agent go down one code path, not two.
func (s *Server) runChatTools(ctx context.Context, calls []llmclient.ToolCall, messages []llmclient.Message, events *chatEvents) ([]llmclient.Message, []string) {
	var trace []string
	for _, call := range calls {
		label := chatToolLabel(call)
		summary := chatToolSummary(call)
		if events != nil && events.OnToolStart != nil {
			events.OnToolStart(call.ID, label, summary)
		}
		text, err := s.callMCPTool(ctx, call.Function.Name, chatToolArgs(call))
		ok := err == nil
		if err != nil {
			text = text + "工具调用失败：" + err.Error()
		}
		trace = append(trace, label)
		messages = append(messages, llmclient.Message{
			Role:       "tool",
			ToolCallID: call.ID,
			Name:       call.Function.Name,
			Content:    clipRunes(text, chatResultMaxRune),
		})
		if events != nil && events.OnTool != nil {
			detail := strings.TrimSpace(text)
			if detail == "" {
				detail = summary
			}
			events.OnTool(call.ID, label, summary, ok, clipRunes(detail, 220))
		}
	}
	return messages, trace
}

func chatNeedsApproval(call llmclient.ToolCall) bool {
	name := strings.ReplaceAll(strings.TrimSpace(call.Function.Name), ".", "_")
	if name == "diag_action" {
		args := chatToolArgs(call)
		action, _ := args["action"].(string)
		return diagaction.IsWrite(action)
	}
	return !readTools[name]
}

func chatToolLabel(call llmclient.ToolCall) string {
	name := strings.TrimSpace(call.Function.Name)
	if name == "diag_action" {
		if action, ok := chatToolArgs(call)["action"].(string); ok && action != "" {
			return name + ":" + action
		}
	}
	return name
}

func chatToolSummary(call llmclient.ToolCall) string {
	name := strings.ReplaceAll(strings.TrimSpace(call.Function.Name), ".", "_")
	switch name {
	case "diag_action":
		action, _ := chatToolArgs(call)["action"].(string)
		if diagaction.IsWrite(action) {
			return "在 Agent 上执行会改变主机状态的白名单动作"
		}
		if strings.TrimSpace(action) != "" {
			return "在 Agent 上执行只读诊断：" + action
		}
		return "在 Agent 上执行只读诊断"
	case "env_list":
		return "读取测量契约与当前终端摘要"
	case "env_validate":
		return "校验测量环境编号与档位"
	case "agent_list":
		return "读取终端管理中的 Agent 清单"
	case "run_status", "run_watch":
		return "读取压测任务状态"
	case "evidence_get":
		return "读取测试证据"
	case "diag_collect":
		return "收集诊断上下文"
	case "matrix_status":
		return "读取矩阵任务状态"
	case "run_apply":
		return "创建并启动一次压测任务"
	case "run_stop":
		return "停止正在运行的压测任务"
	case "run_finalize":
		return "结束并归档压测任务"
	case "matrix_create", "matrix_apply":
		return "创建/启动矩阵对比任务"
	case "matrix_stop":
		return "停止矩阵对比任务"
	case "evidence_upsert":
		return "写入测试证据"
	case "report_build":
		return "生成测试报告"
	}
	return "改变环境状态的操作"
}

func chatToolArgs(call llmclient.ToolCall) map[string]any {
	args := map[string]any{}
	raw := strings.TrimSpace(call.Function.Arguments)
	if raw == "" {
		return args
	}
	// A model can emit "null" or a non-object, both of which leave args nil
	// and would make every later args[key] lookup a nil-map panic.
	var parsed map[string]any
	if err := json.Unmarshal([]byte(raw), &parsed); err == nil && parsed != nil {
		return parsed
	}
	return args
}

func chatToolReason(call llmclient.ToolCall) string {
	args := chatToolArgs(call)
	if reason, ok := args["reason"].(string); ok {
		return clipRunes(reason, 400)
	}
	return ""
}

func clipRunes(text string, limit int) string {
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit]) + "\n...[truncated]"
}

// mcpToolDefs reads tools/list from the local MCP child. The manager starts it
// on loopback if needed: the built-in agent must work whether or not the
// operator flipped the "expose to other agents" switch.
func (s *Server) mcpToolDefs(ctx context.Context) ([]llmclient.Tool, error) {
	svc := s.mcp()
	if processMCPTestSource() == nil {
		if _, healthy := svc.probe(); !healthy {
			if err := svc.start(false); err != nil {
				return nil, err
			}
		}
	}
	var out struct {
		Tools []struct {
			Name        string         `json:"name"`
			Description string         `json:"description"`
			InputSchema map[string]any `json:"inputSchema"`
		} `json:"tools"`
	}
	if err := s.mcpRPC(ctx, "tools/list", map[string]any{}, &out); err != nil {
		return nil, err
	}
	tools := make([]llmclient.Tool, 0, len(out.Tools))
	for _, item := range out.Tools {
		schema := item.InputSchema
		if schema == nil {
			schema = map[string]any{"type": "object", "properties": map[string]any{}}
		}
		tools = append(tools, llmclient.Tool{
			Type: "function",
			Function: llmclient.ToolSpec{
				Name:        item.Name,
				Description: clipRunes(item.Description, 900),
				Parameters:  schema,
			},
		})
	}
	if len(tools) == 0 {
		return nil, fmt.Errorf("MCP 未返回任何工具")
	}
	return tools, nil
}

type mcpToolResult struct {
	Content []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"content"`
	IsError bool `json:"isError"`
}

func (s *Server) callMCPTool(ctx context.Context, name string, args map[string]any) (string, error) {
	var out mcpToolResult
	err := s.mcpRPC(ctx, "tools/call", map[string]any{"name": name, "arguments": args}, &out)
	if err != nil {
		return "", err
	}
	parts := make([]string, 0, len(out.Content))
	for _, item := range out.Content {
		parts = append(parts, item.Text)
	}
	text := strings.Join(parts, "\n")
	if out.IsError {
		return text, fmt.Errorf("工具返回错误")
	}
	return text, nil
}

func (s *Server) mcpRPC(ctx context.Context, method string, params map[string]any, out any) error {
	if processMCPTestSource() != nil {
		raw, err := json.Marshal(map[string]any{
			"jsonrpc": "2.0",
			"id":      1,
			"method":  method,
			"params":  params,
		})
		if err != nil {
			return err
		}
		var response json.RawMessage
		if err := processMCPTestSource().RoundTrip(ctx, raw, &response); err != nil {
			return err
		}
		result, err := decodeMCPEnvelope(response)
		if err != nil {
			return err
		}
		return json.Unmarshal(result, out)
	}
	body, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  method,
		"params":  params,
	})
	if err != nil {
		return err
	}
	url := fmt.Sprintf("http://127.0.0.1:%d/mcp", mcpDefaultPort)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if token, _ := s.resolveMCPHTTPToken(); token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	client := &http.Client{Timeout: chatStepTimeout}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("MCP 不可达：%w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return err
	}
	result, envelopeErr := decodeMCPEnvelope(raw)
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		if envelopeErr != nil {
			return fmt.Errorf("MCP HTTP %d：%w", resp.StatusCode, envelopeErr)
		}
		return fmt.Errorf("MCP HTTP %d：%s", resp.StatusCode, clipRunes(strings.TrimSpace(string(raw)), 800))
	}
	if envelopeErr != nil {
		return envelopeErr
	}
	return json.Unmarshal(result, out)
}

// decodeMCPEnvelope accepts both JSON-RPC errors and the plain HTTP error
// shape returned by the auth middleware. The latter uses a string `error`
// field, so decoding it into a struct previously failed before the actionable
// message (for example, an invalid service token) could be shown.
func decodeMCPEnvelope(raw []byte) (json.RawMessage, error) {
	var envelope struct {
		Result  json.RawMessage `json:"result"`
		Error   json.RawMessage `json:"error"`
		Message string          `json:"message"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return nil, fmt.Errorf("MCP 响应无法解析：%w；响应：%s", err, clipRunes(strings.TrimSpace(string(raw)), 800))
	}
	if len(envelope.Error) > 0 && string(envelope.Error) != "null" {
		message := decodeMCPErrorMessage(envelope.Error)
		if strings.TrimSpace(envelope.Message) != "" && !strings.Contains(message, envelope.Message) {
			if message == "" {
				message = envelope.Message
			} else {
				message += "：" + envelope.Message
			}
		}
		if strings.TrimSpace(message) == "" {
			message = "MCP 返回未知错误"
		}
		return nil, fmt.Errorf("%s", message)
	}
	if len(envelope.Result) == 0 {
		return nil, fmt.Errorf("MCP 返回空结果")
	}
	return envelope.Result, nil
}

func decodeMCPErrorMessage(raw json.RawMessage) string {
	var text string
	if err := json.Unmarshal(raw, &text); err == nil {
		return strings.TrimSpace(text)
	}
	var payload struct {
		Code    any    `json:"code"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal(raw, &payload); err == nil {
		message := strings.TrimSpace(payload.Message)
		if message != "" {
			return message
		}
		if payload.Code != nil {
			return fmt.Sprintf("MCP error %v", payload.Code)
		}
	}
	return strings.TrimSpace(string(raw))
}

// appendUserTurn adds only the messages the browser has not sent before.
//
// The client sends the whole visible transcript for statelessness, but the
// server already holds tool results, image refs and a compaction note that the
// browser never sees. Comparing against what is stored and appending the tail
// keeps both views consistent without the browser having to model the server's
// internal messages.
func (s *Server) appendUserTurn(session *chatSession, incoming []assistantMessage) error {
	if len(incoming) == 0 {
		return nil
	}
	last := incoming[len(incoming)-1]
	if strings.TrimSpace(last.Role) != "user" {
		return nil
	}
	// Refuse an exact duplicate: a double-click on Send must not produce two
	// identical user turns that the model then answers twice.
	if n := len(session.messages); n > 0 {
		prev := session.messages[n-1]
		if prev.Role == "user" && strings.TrimSpace(prev.Content) == strings.TrimSpace(last.Content) && len(last.Attachments) == 0 {
			return nil
		}
	}
	message, err := s.buildUserMessage(last.Content, last.Attachments)
	if err != nil {
		return err
	}
	if strings.TrimSpace(message.Content) == "" && len(message.Parts) == 0 {
		return nil
	}
	session.messages = append(session.messages, message)
	return nil
}
