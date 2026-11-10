package main

// Skills for the built-in assistant.
//
// A skill is not a prompt snippet. It bundles three things that must change
// together or the model misbehaves:
//
//	systemHint     — how to approach this class of question
//	tools          — the subset worth exposing (18 tools invite wandering)
//	outputContract — what the answer must contain to be usable as evidence
//
// The built-ins cover the four things this platform is actually used for.
// Operators can override any of them by dropping a markdown file into
// <work-dir>/skills/; the file wins, because the person running the test knows
// the current acceptance thresholds better than a compiled constant.

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"quic-loader/internal/llmclient"
)

// Skill is one selectable behaviour for the assistant.
type Skill struct {
	Name           string   `json:"name"`
	Title          string   `json:"title"`
	Description    string   `json:"description"`
	SystemHint     string   `json:"system_hint"`
	Tools          []string `json:"tools"`
	OutputContract string   `json:"output_contract"`
	Source         string   `json:"source"` // "builtin" or "file"
}

// skillToolGroups keeps the tool lists readable and keeps them consistent when
// a new read-only tool is added to the MCP surface.
var (
	skillReadTools = []string{
		"env_list", "env_validate", "agent_list", "run_status",
		"run_watch", "evidence_get", "diag_collect", "matrix_status",
	}
	skillGeneralTools = append(append([]string{}, skillReadTools...), "diag_action")
	skillRunTools     = []string{
		"plan_create", "run_apply", "run_stop", "run_finalize", "evidence_upsert",
	}
)

const skillAddressPlaceholder = "运行时地址（请通过 agent_list 查询）"

var (
	skillIPv4Pattern = regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}\b`)
	skillAliasSeq    = regexp.MustCompile(`\b(?:27|28|29|30|103|104)(?:\s*[/、,，]\s*(?:27|28|29|30|103|104))+\b`)
	skillAliasLabel  = regexp.MustCompile(`(?i)(环境|节点|Agent|地址)\s*(?:编号|ID|标识)?\s*(?:27|28|29|30|103|104)\b|\b(?:27|28|29|30|103|104)\s*(?:号)?(?:环境|节点|Agent|地址)`)
	skillEnvID       = regexp.MustCompile(`\b(?:103|104)\b`)
	skillShortAlias  = regexp.MustCompile(`\b(?:27|28|29|30)\b\s*(?:环境|节点|Agent|地址|的)`)
)

func builtinSkills() []Skill {
	return []Skill{
		{
			Name:        "acceptance_probe",
			Title:       "验收摸底",
			Description: "查某项指标在某个环境上实测到多少，与验收目标差多少。",
			SystemHint: "先确认环境与指标口径，再取实测值。口径必须写明：在线用户取 ready 数、" +
				"吞吐取接收侧 Mbps、CPS 取稳态一秒桶。给结论时同时给红线状态（CPU/延迟/错误率）与停止原因。" +
				"如果只有历史结论而没有 run 证据，明确说是历史值而不是本次实测。",
			Tools: append(append([]string{}, skillReadTools...), "evidence_upsert"),
			OutputContract: "结论（一句话，含数值与单位）→ 证据（run_id / 日期 / 数据来源）→ " +
				"红线状态 → 与目标的差距 → 需要补测的话说明补哪一项。",
		},
		{
			Name:        "anomaly_triage",
			Title:       "异常定位",
			Description: "压测报错、容量上不去、数据不可信，或需要排查 Agent 容器、服务与端口时使用。",
			SystemHint: "先取 diag_collect 和 run_status，判断问题属于 Agent 执行端、WireGuard 网关还是认证控制层。" +
				"不要在没有证据时把失败归因为被测产品容量不足：Agent 的 CPU/内存/fd 耗尽同样会造成创建失败。" +
				"每次只读动作可以直接执行；重启类动作必须先说明理由再请求批准。",
			Tools:          append(append([]string{}, skillReadTools...), "diag_action"),
			OutputContract: "现象（可观测事实）→ 归因域与依据 → 已排除的可能 → 下一步动作（只读优先）。",
		},
		{
			Name:        "report_build",
			Title:       "报告生成",
			Description: "把已有 run 的证据整理成可交付的 docx 报告。",
			SystemHint: "报告只能引用 evidence.json 里的数字，缺数据就写「无法判断」，不要估算。" +
				"三个环境的对比必须同口径：协议一致、单位一致、判定阈值一致，否则先指出口径不一致再给数。" +
				"生成前确认 run 已 finalize，dirty 的 run 不得进入报告。",
			Tools:          []string{"run_status", "evidence_get", "matrix_status", "report_build"},
			OutputContract: "报告路径 → 覆盖的 run 列表 → 缺失或存疑的数据项 → 口径说明。",
		},
		{
			Name:        "env_compare",
			Title:       "三环境对比",
			Description: "对比多个测试环境在同一指标上的差异，并解释差异来自配置还是瓶颈。",
			SystemHint: "先确认三份数据口径一致（协议、单位、阶梯、判定阈值）。口径不一致时先说明，不要直接比大小。" +
				"差异要落到配置（核数/内存）或瓶颈（客户端 fd、Mock backlog、accessPolicy 串行）上，" +
				"不能用环境编号代替具体证据。",
			Tools:          append([]string{}, skillReadTools...),
			OutputContract: "对比表（三列同单位）→ 倍率 → 差异归因 → 口径风险提示。",
		},
	}
}

// defaultSkill is used when the operator does not pick one. It is the general
// assistant: every read tool, no write tools, so a first question cannot
// accidentally start a run.
func defaultSkill() Skill {
	return Skill{
		Name:           "general",
		Title:          "通用问答",
		Description:    "不限定场景，只读排查与数据查询。",
		SystemHint:     "按问题自行选择工具。涉及 Agent 地址或容器诊断时先查 agent_list，再调用 diag_action；写操作必须先说明理由并等待批准。",
		Tools:          append([]string{}, skillGeneralTools...),
		OutputContract: "先结论后依据，数值必须带单位和来源。",
		Source:         "builtin",
	}
}

// SkillLibrary resolves skills from the built-in set plus an optional override
// directory. Files are re-read on every request: an operator editing a
// threshold should not have to restart the Manager mid-test.
type SkillLibrary struct {
	dir string
}

func NewSkillLibrary(workDir string) *SkillLibrary {
	return &SkillLibrary{dir: filepath.Join(workDir, "skills")}
}

// List returns built-ins first, then file overrides, with overrides replacing
// a built-in of the same name rather than duplicating it.
func (l *SkillLibrary) List() []Skill {
	byName := map[string]Skill{}
	order := []string{}
	for _, skill := range builtinSkills() {
		skill.Source = "builtin"
		byName[skill.Name] = skill
		order = append(order, skill.Name)
	}
	for _, skill := range l.loadFiles() {
		skill, _ = sanitizeSkillDeploymentRefs(skill)
		if _, exists := byName[skill.Name]; !exists {
			order = append(order, skill.Name)
		}
		byName[skill.Name] = skill
	}
	out := make([]Skill, 0, len(order))
	for _, name := range order {
		out = append(out, byName[name])
	}
	return out
}

// Get resolves one skill by name; an unknown name falls back to the default so
// a stale frontend selection cannot break the chat.
func (l *SkillLibrary) Get(name string) Skill {
	name = strings.TrimSpace(name)
	if name == "" {
		return defaultSkill()
	}
	for _, skill := range l.List() {
		if skill.Name == name {
			return skill
		}
	}
	return defaultSkill()
}

// loadFiles parses <work-dir>/skills/*.md. The format is deliberately plain:
//
//	---
//	name: acceptance_probe
//	title: 验收摸底
//	tools: run_status,evidence_get
//	---
//	<system hint>
//
//	## 输出
//	<output contract>
//
// A malformed file is skipped, not fatal: one bad override must not take the
// assistant offline.
func (l *SkillLibrary) loadFiles() []Skill {
	entries, err := os.ReadDir(l.dir)
	if err != nil {
		return nil
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".md") {
			names = append(names, entry.Name())
		}
	}
	sort.Strings(names)
	out := make([]Skill, 0, len(names))
	for _, name := range names {
		raw, err := os.ReadFile(filepath.Join(l.dir, name))
		if err != nil {
			continue
		}
		if skill, ok := parseSkillFile(name, string(raw)); ok {
			out = append(out, skill)
		}
	}
	return out
}

func parseSkillFile(fileName, raw string) (Skill, bool) {
	// Source defaults to "file": a hand-written override is an operator's own
	// document. The API-written ones carry `origin: custom` in frontmatter so
	// the UI can label them and, more importantly, so a file that came from
	// the generator is distinguishable from one an engineer dropped in by hand.
	skill := Skill{Source: "file"}
	body := strings.TrimSpace(raw)
	if strings.HasPrefix(body, "---") {
		rest := strings.TrimPrefix(body, "---")
		end := strings.Index(rest, "\n---")
		if end < 0 {
			return Skill{}, false
		}
		header := rest[:end]
		body = strings.TrimSpace(rest[end+4:])
		for _, line := range strings.Split(header, "\n") {
			key, value, found := strings.Cut(strings.TrimSpace(line), ":")
			if !found {
				continue
			}
			value = strings.TrimSpace(value)
			switch strings.TrimSpace(key) {
			case "name":
				skill.Name = value
			case "title":
				skill.Title = value
			case "description":
				skill.Description = value
			case "tools":
				for _, item := range strings.Split(value, ",") {
					if item = strings.TrimSpace(item); item != "" {
						skill.Tools = append(skill.Tools, item)
					}
				}
			}
		}
	}
	if skill.Name == "" {
		skill.Name = strings.TrimSuffix(fileName, ".md")
	}
	if skill.Title == "" {
		skill.Title = skill.Name
	}
	if hint, contract, ok := strings.Cut(body, "## 输出"); ok {
		skill.SystemHint = strings.TrimSpace(hint)
		skill.OutputContract = strings.TrimSpace(contract)
	} else {
		skill.SystemHint = body
	}
	if skill.SystemHint == "" {
		return Skill{}, false
	}
	if len(skill.Tools) == 0 {
		skill.Tools = append([]string{}, skillGeneralTools...)
	}
	skill, _ = sanitizeSkillDeploymentRefs(skill)
	return skill, true
}

// Skills are reusable method prompts, not deployment inventory. Strip concrete
// IPs and known testbed aliases before they reach the model or are written back
// to disk; the live identifier must come from agent_list at call time.
func sanitizeSkillDeploymentRefs(skill Skill) (Skill, bool) {
	originalTitle := skill.Title
	originalDescription := skill.Description
	originalHint := skill.SystemHint
	originalContract := skill.OutputContract
	skill.Title = sanitizeSkillText(skill.Title)
	skill.Description = sanitizeSkillText(skill.Description)
	skill.SystemHint = sanitizeSkillText(skill.SystemHint)
	skill.OutputContract = sanitizeSkillText(skill.OutputContract)
	changed := skill.Title != originalTitle ||
		skill.Description != originalDescription ||
		skill.SystemHint != originalHint ||
		skill.OutputContract != originalContract
	return skill, changed
}

func sanitizeSkillText(value string) string {
	value = skillIPv4Pattern.ReplaceAllStringFunc(value, func(candidate string) string {
		if net.ParseIP(candidate) == nil {
			return candidate
		}
		return skillAddressPlaceholder
	})
	value = skillAliasSeq.ReplaceAllString(value, "多个运行时目标")
	value = skillAliasLabel.ReplaceAllString(value, "运行时目标")
	value = skillShortAlias.ReplaceAllString(value, "运行时目标")
	return skillEnvID.ReplaceAllString(value, "运行时环境")
}

// SanitizeStoredSkills upgrades legacy files once at startup. Runtime filtering
// alone would hide the address from the model but leave it persisted on disk.
func (l *SkillLibrary) SanitizeStoredSkills() (int, error) {
	entries, err := os.ReadDir(l.dir)
	if err != nil {
		if os.IsNotExist(err) {
			return 0, nil
		}
		return 0, err
	}
	changed := 0
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".md") {
			continue
		}
		path := filepath.Join(l.dir, entry.Name())
		raw, err := os.ReadFile(path)
		if err != nil {
			return changed, err
		}
		clean := sanitizeSkillText(string(raw))
		if clean == string(raw) {
			continue
		}
		if err := writeFileAtomic(path, []byte(clean), 0o644); err != nil {
			return changed, err
		}
		changed++
	}
	return changed, nil
}

// prompt renders the skill as a system-prompt section.
func (s Skill) prompt() string {
	var builder strings.Builder
	builder.WriteString("当前技能：")
	builder.WriteString(s.Title)
	builder.WriteString("（")
	builder.WriteString(s.Name)
	builder.WriteString("）")
	if s.Description != "" {
		builder.WriteString("\n适用：")
		builder.WriteString(s.Description)
	}
	if s.SystemHint != "" {
		builder.WriteString("\n方法：")
		builder.WriteString(s.SystemHint)
	}
	if s.OutputContract != "" {
		builder.WriteString("\n回答必须包含：")
		builder.WriteString(s.OutputContract)
	}
	if len(s.Tools) > 0 {
		builder.WriteString("\n本技能只应使用这些工具：")
		builder.WriteString(strings.Join(s.Tools, ", "))
	}
	return builder.String()
}

// filterTools narrows the MCP tool list to the skill's subset. A skill that
// names a tool the MCP server no longer exposes keeps working: unknown names
// are simply not offered, and the model sees a smaller list rather than an
// error.
func filterTools(all []llmclient.Tool, allowed []string) []llmclient.Tool {
	if len(allowed) == 0 {
		return all
	}
	want := make(map[string]bool, len(allowed))
	for _, name := range allowed {
		want[normalizeToolName(name)] = true
	}
	out := make([]llmclient.Tool, 0, len(allowed))
	for _, tool := range all {
		if want[normalizeToolName(tool.Function.Name)] {
			out = append(out, tool)
		}
	}
	if len(out) == 0 {
		return all
	}
	return out
}

// normalizeToolName bridges the dotted MCP names and the underscore names the
// Manager advertises. Comparing raw strings would silently drop every tool.
func normalizeToolName(name string) string {
	return strings.ReplaceAll(strings.TrimSpace(name), ".", "_")
}

// ValidateSkills is a startup check: a broken override file should be visible
// in the log, not discovered when a question gets a worse answer.
func (l *SkillLibrary) ValidateSkills() []string {
	var problems []string
	seen := map[string]string{}
	for _, skill := range l.List() {
		if other, ok := seen[skill.Name]; ok {
			problems = append(problems, fmt.Sprintf("技能重名：%s（%s 覆盖了 %s）", skill.Name, skill.Source, other))
		}
		seen[skill.Name] = skill.Source
	}
	return problems
}
