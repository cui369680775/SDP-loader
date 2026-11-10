package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"quic-loader/internal/llmclient"
)

// ---- custom skills ----

// A custom skill is written to <work-dir>/skills/<name>.md, the same format an
// operator would hand-edit. Generating a file rather than keeping the skill in
// memory means a generated skill can be reviewed, corrected and versioned like
// any other artefact — and an operator who distrusts it can just open it.

const skillGenerateSystemPrompt = `你在为一个性能测试平台的内置 AI 助手创建技能。

技能由四部分组成，必须一起给出：
1. 适用场景（description）：什么问法应该用这个技能，一句话。
2. 方法（system hint）：拿到这类问题应该按什么顺序取数据、必须核对哪些口径、常见误判是什么。
3. 工具集（tools）：从给定工具列表里挑真正需要的最小集合。
4. 输出契约（output contract）：答案必须包含哪些部分，才能当作测试证据使用。

硬性要求：
- 只使用给定的工具名，不要发明工具。
- 不要在方法里写死具体数值阈值以外的环境数据；阈值可以写，实测值不能写。
- 方法要可执行：先做什么、再做什么，而不是"注意准确性"这类空话。
- 输出只包含一个 JSON 对象，不要 markdown 代码块，不要解释。`

// skillDraft is the model-authored form. Keeping it separate from Skill means
// a malformed draft is rejected before anything touches disk.
type skillDraft struct {
	Name           string   `json:"name"`
	Title          string   `json:"title"`
	Description    string   `json:"description"`
	SystemHint     string   `json:"system_hint"`
	Tools          []string `json:"tools"`
	OutputContract string   `json:"output_contract"`
}

// buildSkillDraftPrompt gives the model the current tool surface and the
// operator's description of what they want. Without the tool list it invents
// names; without the description it produces a generic "analyst" skill.
func buildSkillDraftPrompt(request string, tools []string, existing []Skill) []llmclient.Message {
	var known strings.Builder
	for _, skill := range existing {
		known.WriteString("- ")
		known.WriteString(skill.Name)
		known.WriteString("（")
		known.WriteString(skill.Title)
		known.WriteString("）\n")
	}
	user := "操作者想要的技能：\n" + strings.TrimSpace(request) +
		"\n\n可用工具（只能从这里选）：\n" + strings.Join(tools, "\n") +
		"\n\n已有技能（避免重名，也不要重复已有能力）：\n" + known.String() +
		"\n\n请输出 JSON：{\"name\":\"英文小写下划线\",\"title\":\"中文短标题\",\"description\":\"...\"," +
		"\"system_hint\":\"...\",\"tools\":[\"...\"],\"output_contract\":\"...\"}"
	return []llmclient.Message{
		{Role: "system", Content: skillGenerateSystemPrompt},
		{Role: "user", Content: user},
	}
}

// parseSkillDraft accepts the JSON body and tolerates a fenced code block,
// because "output only JSON" is a request, not a guarantee.
func parseSkillDraft(raw string) (skillDraft, error) {
	text := strings.TrimSpace(raw)
	if strings.HasPrefix(text, "```") {
		if idx := strings.Index(text, "\n"); idx >= 0 {
			text = text[idx+1:]
		}
		text = strings.TrimSuffix(strings.TrimSpace(text), "```")
	}
	start := strings.Index(text, "{")
	end := strings.LastIndex(text, "}")
	if start < 0 || end <= start {
		return skillDraft{}, fmt.Errorf("模型没有返回 JSON")
	}
	var draft skillDraft
	if err := json.Unmarshal([]byte(text[start:end+1]), &draft); err != nil {
		return skillDraft{}, fmt.Errorf("技能 JSON 解析失败：%w", err)
	}
	return draft, nil
}

// normalizeSkillName keeps names filesystem-safe: the name becomes a filename,
// so anything exotic is a path-traversal risk, not a style issue.
func normalizeSkillName(raw string) (string, error) {
	name := strings.ToLower(strings.TrimSpace(raw))
	name = strings.ReplaceAll(name, "-", "_")
	var builder strings.Builder
	for _, r := range name {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '_':
			builder.WriteRune(r)
		}
	}
	out := strings.Trim(builder.String(), "_")
	if out == "" {
		return "", fmt.Errorf("技能名不能为空（只允许小写字母、数字、下划线）")
	}
	if len(out) > 48 {
		return "", fmt.Errorf("技能名过长")
	}
	return out, nil
}

// validateDraft enforces the parts a usable skill needs. An empty tool list is
// rejected rather than defaulted: a skill that silently gets every tool defeats
// the point of having skills.
func validateDraft(draft skillDraft, available map[string]bool) (Skill, error) {
	name, err := normalizeSkillName(draft.Name)
	if err != nil {
		return Skill{}, err
	}
	title := strings.TrimSpace(draft.Title)
	if title == "" {
		return Skill{}, fmt.Errorf("缺少 title")
	}
	hint := strings.TrimSpace(draft.SystemHint)
	if hint == "" {
		return Skill{}, fmt.Errorf("缺少 system_hint")
	}
	contract := strings.TrimSpace(draft.OutputContract)
	if contract == "" {
		return Skill{}, fmt.Errorf("缺少 output_contract")
	}
	seen := map[string]bool{}
	tools := make([]string, 0, len(draft.Tools))
	for _, item := range draft.Tools {
		tool := strings.TrimSpace(item)
		if tool == "" {
			continue
		}
		if !available[tool] {
			return Skill{}, fmt.Errorf("模型给出了不存在的工具：%s", tool)
		}
		if seen[tool] {
			continue
		}
		seen[tool] = true
		tools = append(tools, tool)
	}
	if len(tools) == 0 {
		return Skill{}, fmt.Errorf("工具集不能为空")
	}
	skill := Skill{
		Name:           name,
		Title:          title,
		Description:    strings.TrimSpace(draft.Description),
		SystemHint:     hint,
		Tools:          tools,
		OutputContract: contract,
		// "file", not "custom": once written, this skill is indistinguishable
		// from one an engineer dropped into skills/ by hand, and List() will
		// report it that way. Returning a third state here made the save
		// response disagree with the very next list, which is how the UI ended
		// up with a skill it did not consider deletable.
		Source: "file",
	}
	skill, _ = sanitizeSkillDeploymentRefs(skill)
	return skill, nil
}

// RenderSkillFile writes the canonical markdown form. Round-tripping through
// this format is what makes a generated skill editable by hand: the operator
// changes the threshold in the file and the next request picks it up.
func RenderSkillFile(skill Skill) string {
	skill, _ = sanitizeSkillDeploymentRefs(skill)
	var builder strings.Builder
	builder.WriteString("---\n")
	builder.WriteString("name: " + skill.Name + "\n")
	builder.WriteString("title: " + skill.Title + "\n")
	if skill.Description != "" {
		builder.WriteString("description: " + skill.Description + "\n")
	}
	builder.WriteString("tools: " + strings.Join(skill.Tools, ",") + "\n")
	builder.WriteString("---\n\n")
	builder.WriteString(skill.SystemHint)
	builder.WriteString("\n\n## 输出\n")
	builder.WriteString(skill.OutputContract)
	builder.WriteString("\n")
	return builder.String()
}

// SaveSkill persists one skill, refusing to overwrite a built-in. A built-in
// that could be replaced would make the shipped defaults unpredictable across
// machines; the operator can still create a differently-named custom skill.
func (l *SkillLibrary) SaveSkill(skill Skill) error {
	if err := os.MkdirAll(l.dir, 0o755); err != nil {
		return err
	}
	for _, builtin := range builtinSkills() {
		if builtin.Name == skill.Name {
			return fmt.Errorf("%s 是内置技能，请换一个名字（内置技能可被同名文件覆盖，但不会被接口改写）", skill.Name)
		}
	}
	path := filepath.Join(l.dir, skill.Name+".md")
	return writeFileAtomic(path, []byte(RenderSkillFile(skill)), 0o644)
}

// DeleteSkill removes a custom skill. Built-ins are refused for the same reason
// SaveSkill refuses them.
func (l *SkillLibrary) DeleteSkill(name string) error {
	normalized, err := normalizeSkillName(name)
	if err != nil {
		return err
	}
	path := filepath.Join(l.dir, normalized+".md")
	// A file may shadow a built-in of the same name (the operator can drop one
	// into skills/ by hand). Deleting that file restores the built-in, so it is
	// a legitimate delete: only a built-in with no file behind it is refused.
	if _, statErr := os.Stat(path); statErr == nil {
		if err := os.Remove(path); err != nil {
			return err
		}
		return nil
	}
	for _, builtin := range builtinSkills() {
		if builtin.Name == normalized {
			return fmt.Errorf("%s 是内置技能，不能删除", normalized)
		}
	}
	return fmt.Errorf("技能不存在：%s", normalized)
}

// handleAgentSkillGenerate drafts a skill with the model and optionally saves
// it. Two phases on purpose: the operator sees the generated hint and tool list
// BEFORE it becomes selectable. Auto-saving would let one bad prompt quietly
// change how every later question is answered.
//
// POST {request, save:false} → draft only
// POST {draft:{...}, save:true} → validate + write <work-dir>/skills/<name>.md
func (s *Server) handleAgentSkillGenerate(w http.ResponseWriter, r *http.Request) {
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
		Request string      `json:"request"`
		Save    bool        `json:"save"`
		Draft   *skillDraft `json:"draft"`
		Replace bool        `json:"replace"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": err.Error()})
		return
	}

	available, err := s.availableToolNames(r.Context())
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		writeJSON(w, map[string]string{"error": "无法读取工具列表：" + err.Error()})
		return
	}
	allowed := make(map[string]bool, len(available))
	for _, name := range available {
		allowed[name] = true
	}

	if req.Save {
		if req.Draft == nil {
			w.WriteHeader(http.StatusBadRequest)
			writeJSON(w, map[string]string{"error": "缺少 draft"})
			return
		}
		skill, err := validateDraft(*req.Draft, allowed)
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			writeJSON(w, map[string]string{"error": err.Error()})
			return
		}
		if !req.Replace {
			for _, existing := range s.skills.List() {
				if existing.Name == skill.Name {
					w.WriteHeader(http.StatusConflict)
					writeJSON(w, map[string]string{"error": "同名技能已存在：" + skill.Name})
					return
				}
			}
		}
		if err := s.skills.SaveSkill(skill); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			writeJSON(w, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, map[string]any{"ok": true, "skill": skill, "path": filepath.Join(s.skills.dir, skill.Name+".md")})
		return
	}

	cfg := s.loadLLMConfig()
	if !cfg.Usable() {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "LLM 未配置：请先在「AI智能评估」里填写 base_url 与 model"})
		return
	}
	if strings.TrimSpace(req.Request) == "" {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "请描述你想要的技能"})
		return
	}
	client := llmclient.New(cfg)
	stepCtx, cancel := context.WithTimeout(r.Context(), chatStepTimeout)
	defer cancel()
	reply, _, usage, err := client.CompleteWithTools(stepCtx, buildSkillDraftPrompt(req.Request, available, s.skills.List()), nil)
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		writeJSON(w, map[string]string{"error": err.Error()})
		return
	}
	draft, err := parseSkillDraft(reply)
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		writeJSON(w, map[string]any{"error": err.Error(), "raw": clipRunes(reply, 1500)})
		return
	}
	// Validate the draft immediately so the operator sees "this tool does not
	// exist" next to the draft, not after they click save.
	skill, err := validateDraft(draft, allowed)
	warnings := []string{}
	if err != nil {
		warnings = append(warnings, err.Error())
	}
	writeJSON(w, map[string]any{
		"draft":    draft,
		"preview":  skill,
		"valid":    err == nil,
		"warnings": warnings,
		"usage":    usage,
	})
}

// availableToolNames returns the MCP tool names in a stable order, which the
// model needs before it can pick a subset.
func (s *Server) availableToolNames(ctx context.Context) ([]string, error) {
	tools, err := s.mcpToolDefs(ctx)
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(tools))
	for _, tool := range tools {
		names = append(names, normalizeToolName(tool.Function.Name))
	}
	sort.Strings(names)
	return names, nil
}

// handleAgentSkillDelete removes a custom skill. Method is DELETE so a
// mis-clicked link in a browser cannot delete it via GET.
func (s *Server) handleAgentSkillDelete(w http.ResponseWriter, r *http.Request) {
	applyCORS(w)
	if r.Method == http.MethodOptions {
		return
	}
	if r.Method != http.MethodDelete {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.rejectRemoteAnalysis(w, r) {
		return
	}
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	if name == "" {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": "缺少 name"})
		return
	}
	if err := s.skills.DeleteSkill(name); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		writeJSON(w, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, map[string]any{"ok": true, "deleted": name})
}
