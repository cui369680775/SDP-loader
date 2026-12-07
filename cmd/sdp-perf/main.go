package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"quic-loader/internal/testspec"
	"quic-loader/internal/workload"
)

const cliUsage = `sdp-perf - non-GUI SDP pressure-test scheduler

Usage:
  sdp-perf <command> [options]

Commands:
  validate -t <plan> [--strict-contract]
                                      Validate a versioned TestSpec
  run -t <plan> [options]             Execute locally, on one Agent or a cluster
  status <run-id>                     Poll a saved run and print concise status
  stop <run-id>                       Controlled stop for all jobs in a run
  report -l <result> -o <dir>         Build JSON and HTML result summaries
  agents list [--selector <labels>]  List online Agents and capabilities
  doctor [-m <manager-url>]           Check Manager and Agent connectivity

Run options:
  -t, --test-plan <path>              YAML/JSON TestSpec (required)
  -m, --manager <url>                 Manager URL; defaults to SDP_MANAGER_URL or localhost
  -R, --agents <ids|selector>          Agent IDs, comma list, or key=value selector
  -l, --result <dir>                  Result directory (default results/<name>-<time>)
  -e, --report                        Generate report after run
  -o, --report-dir <dir>              Report output directory
  --set key=value, -Jkey=value        Override a small automation field
  --detach                            Submit and return run ID without waiting
  --strict-contract                   Reject off-contract ports/ladders (CI/acceptance)
  --timeout <duration>                CLI wait timeout; does not change request timeout
  -n                                  Compatibility alias for non-GUI mode
  -v, --verbose                       Include request details and polling diagnostics

Exit codes:
  0 passed/successful execution   2 valid run but target not met
  3 inconclusive evidence         4 invalid plan or arguments
  5 Manager/Agent infrastructure failure   130 interrupted

Credentials belong in protected config or environment provisioning. They are
never put in generated commands or normal result files.`

type cliRun struct {
	RunID      string            `json:"run_id"`
	Plan       testspec.Document `json:"plan"`
	StartedAt  time.Time         `json:"started_at"`
	FinishedAt time.Time         `json:"finished_at,omitempty"`
	Jobs       []cliJob          `json:"jobs"`
	Status     string            `json:"status"`
	Error      string            `json:"error,omitempty"`
}

type cliJob struct {
	AgentID string `json:"agent_id"`
	BaseURL string `json:"base_url"`
	JobID   string `json:"job_id"`
	Status  string `json:"status,omitempty"`
	Error   string `json:"error,omitempty"`
}

type cliClient struct {
	manager string
	client  *http.Client
	verbose bool
}

func main() {
	code, err := execute(os.Args[1:], os.Stdout, os.Stderr)
	if err != nil {
		_, _ = fmt.Fprintln(os.Stderr, "sdp-perf:", err)
		if code == 0 {
			code = 5
		}
	}
	os.Exit(code)
}

func execute(args []string, stdout, stderr io.Writer) (int, error) {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		_, _ = fmt.Fprintln(stdout, cliUsage)
		return 0, nil
	}
	command := args[0]
	if command == "-n" {
		args = args[1:]
		if len(args) == 0 {
			_, _ = fmt.Fprintln(stdout, cliUsage)
			return 0, nil
		}
		command = args[0]
	}
	switch command {
	case "validate":
		return runValidate(args[1:], stdout, stderr)
	case "run":
		return runTest(args[1:], stdout, stderr)
	case "status":
		return runStatus(args[1:], stdout, stderr)
	case "stop":
		return runStop(args[1:], stdout, stderr)
	case "report":
		return runReport(args[1:], stdout, stderr)
	case "agents":
		return runAgents(args[1:], stdout, stderr)
	case "doctor":
		return runDoctor(args[1:], stdout, stderr)
	default:
		return 4, fmt.Errorf("unknown command %q; run sdp-perf -h", command)
	}
}

func runValidate(args []string, stdout, stderr io.Writer) (int, error) {
	fs := newFlagSet("sdp-perf validate", stdout, stderr)
	planPath := fs.String("test-plan", "", "TestSpec path")
	fs.StringVar(planPath, "t", "", "TestSpec path")
	strictContract := fs.Bool("strict-contract", false, "reject ports/ladders that deviate from the measurement contract")
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			_, _ = fmt.Fprintln(stdout, cliUsage)
			return 0, nil
		}
		return 4, err
	}
	if strings.TrimSpace(*planPath) == "" {
		return 4, errors.New("-t/--test-plan is required")
	}
	document, plan, err := loadPlan(*planPath)
	if err != nil {
		return 4, err
	}
	if *strictContract {
		document.Spec.Execution.StrictContract = true
		if err := document.Validate(); err != nil {
			return 4, fmt.Errorf("strict contract: %w", err)
		}
	}
	runtimePlan, err := workload.Compile(plan)
	if err != nil {
		return 4, err
	}
	_, _ = fmt.Fprintf(stdout, "valid: %s (%s)\n", document.Metadata.Name, runtimePlan.Summary)
	return 0, nil
}

func runTest(args []string, stdout, stderr io.Writer) (int, error) {
	fs := newFlagSet("sdp-perf run", stdout, stderr)
	planPath := fs.String("test-plan", "", "TestSpec path")
	fs.StringVar(planPath, "t", "", "TestSpec path")
	manager := fs.String("manager", envOr("SDP_MANAGER_URL", "http://127.0.0.1:60443"), "Manager URL")
	agentsArg := fs.String("agents", "", "Agent IDs or key=value selector")
	fs.StringVar(agentsArg, "R", "", "Agent IDs or key=value selector")
	resultDir := fs.String("result", "", "result directory")
	fs.StringVar(resultDir, "l", "", "result directory")
	report := fs.Bool("report", false, "generate report")
	fs.BoolVar(report, "e", false, "generate report")
	reportDir := fs.String("report-dir", "", "report output directory")
	setValues := multiValue{}
	fs.Var(&setValues, "set", "override key=value")
	fs.Bool("n", false, "compatibility alias for non-GUI execution")
	detach := fs.Bool("detach", false, "return after submission")
	timeout := fs.Duration("timeout", 24*time.Hour, "CLI wait timeout")
	verbose := fs.Bool("verbose", false, "verbose polling output")
	fs.BoolVar(verbose, "v", false, "verbose polling output")
	// CI and acceptance runs must refuse off-contract ports/ladders instead of
	// silently producing a number that cannot be compared with the other
	// environments. Interactive use leaves this off.
	strictContract := fs.Bool("strict-contract", false, "reject ports/ladders that deviate from the measurement contract")
	if err := fs.Parse(normalizeJMeterArgs(args)); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			_, _ = fmt.Fprintln(stdout, cliUsage)
			return 0, nil
		}
		return 4, err
	}
	if strings.TrimSpace(*planPath) == "" {
		return 4, errors.New("-t/--test-plan is required")
	}
	document, plan, err := loadPlan(*planPath)
	if err != nil {
		return 4, err
	}
	if *strictContract {
		document.Spec.Execution.StrictContract = true
		if err := document.Validate(); err != nil {
			return 4, fmt.Errorf("strict contract: %w", err)
		}
	}
	if err := applyCLIOverrides(&plan, setValues); err != nil {
		return 4, err
	}
	if document.Spec.CSVContent == "" && strings.TrimSpace(document.Spec.CSVPath) != "" {
		data, readErr := os.ReadFile(document.Spec.CSVPath)
		if readErr != nil {
			return 4, fmt.Errorf("read csvPath: %w", readErr)
		}
		document.Spec.CSVContent = string(data)
	}
	if document.Spec.CSVContent == "" && strings.TrimSpace(plan.Inputs.UserDataRef) != "" && filepath.IsAbs(plan.Inputs.UserDataRef) {
		if data, readErr := os.ReadFile(plan.Inputs.UserDataRef); readErr == nil {
			document.Spec.CSVContent = string(data)
		}
	}
	if *resultDir == "" {
		*resultDir = filepath.Join("results", fmt.Sprintf("%s-%s", safeName(document.Metadata.Name), time.Now().Format("20060102-150405")))
	}
	if err := os.MkdirAll(*resultDir, 0o755); err != nil {
		return 5, err
	}
	if *reportDir == "" {
		*reportDir = filepath.Join(*resultDir, "report")
	}
	client := newCLIClient(*manager, *verbose)
	agentList, err := client.listAgents()
	if err != nil {
		return 5, err
	}
	agents := selectAgents(agentList, *agentsArg, plan.AgentPolicy.SelectedAgentIDs)
	if len(agents) == 0 {
		if strings.TrimSpace(*agentsArg) == "" && len(plan.AgentPolicy.SelectedAgentIDs) == 0 {
			local, ensureErr := client.ensureLocalAgent()
			if ensureErr != nil {
				return 5, fmt.Errorf("no online Agent matches and local Agent startup failed: %w", ensureErr)
			}
			agents = []agentRecord{local}
		} else {
			return 5, errors.New("no online Agent matches -R/agent policy")
		}
	}
	plan.AgentPolicy = workload.AgentPolicy{Allocation: workload.AllocationManual, SelectedAgentIDs: agentIDs(agents)}
	if err := os.WriteFile(filepath.Join(*resultDir, "testspec.json"), mustJSON(document), 0o644); err != nil {
		return 5, err
	}
	run := cliRun{RunID: fmt.Sprintf("run-%d", time.Now().UnixNano()), Plan: document, StartedAt: time.Now(), Status: "running"}
	for index, agent := range agents {
		shard := shardPlan(plan, index, len(agents))
		request := buildMixedRequest(document, shard, index, len(agents))
		if *verbose {
			_, _ = fmt.Fprintf(stdout, "submit agent=%s target=%s users=%d\n", agent.ID, agent.BaseURL, shard.Population.TargetOnlineUsers)
		}
		started, err := client.proxy(agent, "/api/mixed/start", http.MethodPost, request)
		job := cliJob{AgentID: agent.ID, BaseURL: agent.BaseURL}
		if err != nil {
			job.Error = err.Error()
			run.Jobs = append(run.Jobs, job)
			_ = saveRun(*resultDir, run)
			return 5, err
		}
		job.JobID = stringValue(started["job_id"])
		run.Jobs = append(run.Jobs, job)
	}
	if err := saveRun(*resultDir, run); err != nil {
		return 5, err
	}
	_, _ = fmt.Fprintf(stdout, "run_id=%s agents=%d result=%s\n", run.RunID, len(run.Jobs), *resultDir)
	if *detach {
		return 0, nil
	}
	code, err := waitRun(client, &run, *resultDir, *timeout, stdout)
	if err != nil {
		return code, err
	}
	if *report {
		if err := writeReport(*resultDir, *reportDir, run); err != nil {
			return 5, err
		}
		_, _ = fmt.Fprintf(stdout, "report=%s\n", *reportDir)
	}
	return code, nil
}

func runStatus(args []string, stdout, stderr io.Writer) (int, error) {
	fs := newFlagSet("sdp-perf status", stdout, stderr)
	manager := fs.String("manager", envOr("SDP_MANAGER_URL", "http://127.0.0.1:60443"), "Manager URL")
	resultDir := fs.String("result", "", "result directory containing run.json")
	if err := fs.Parse(args); err != nil {
		return 4, err
	}
	if fs.NArg() == 0 && *resultDir == "" {
		return 4, errors.New("status requires <run-id> or --result <dir>")
	}
	if *resultDir == "" {
		*resultDir = resolveRunDir(fs.Arg(0))
	}
	run, err := loadRun(*resultDir)
	if err != nil {
		return 4, err
	}
	client := newCLIClient(*manager, false)
	code, err := pollRunOnce(client, &run, stdout)
	_ = saveRun(*resultDir, run)
	return code, err
}

func runStop(args []string, stdout, stderr io.Writer) (int, error) {
	fs := newFlagSet("sdp-perf stop", stdout, stderr)
	manager := fs.String("manager", envOr("SDP_MANAGER_URL", "http://127.0.0.1:60443"), "Manager URL")
	resultDir := fs.String("result", "", "result directory containing run.json")
	if err := fs.Parse(args); err != nil {
		return 4, err
	}
	if fs.NArg() == 0 && *resultDir == "" {
		return 4, errors.New("stop requires <run-id> or --result <dir>")
	}
	if *resultDir == "" {
		*resultDir = resolveRunDir(fs.Arg(0))
	}
	run, err := loadRun(*resultDir)
	if err != nil {
		return 4, err
	}
	client := newCLIClient(*manager, false)
	for index := range run.Jobs {
		job := &run.Jobs[index]
		if job.JobID == "" {
			continue
		}
		_, stopErr := client.proxyAgent(*job, "/api/mixed/"+job.JobID+"/stop", http.MethodPost, nil)
		if stopErr != nil {
			job.Error = stopErr.Error()
		}
		job.Status = "stopping"
	}
	run.Status = "stopping"
	if err := saveRun(*resultDir, run); err != nil {
		return 5, err
	}
	_, _ = fmt.Fprintf(stdout, "stop requested: %s\n", run.RunID)
	return 0, nil
}

func runReport(args []string, stdout, stderr io.Writer) (int, error) {
	fs := newFlagSet("sdp-perf report", stdout, stderr)
	resultDir := fs.String("result", "", "result directory")
	fs.StringVar(resultDir, "l", "", "result directory")
	reportDir := fs.String("report-dir", "", "report directory")
	fs.StringVar(reportDir, "o", "", "report directory")
	if err := fs.Parse(args); err != nil {
		return 4, err
	}
	if *resultDir == "" {
		return 4, errors.New("-l/--result is required")
	}
	if *reportDir == "" {
		*reportDir = filepath.Join(*resultDir, "report")
	}
	run, err := loadRun(*resultDir)
	if err != nil {
		return 4, err
	}
	if err := writeReport(*resultDir, *reportDir, run); err != nil {
		return 5, err
	}
	_, _ = fmt.Fprintf(stdout, "report=%s\n", *reportDir)
	return 0, nil
}

func runAgents(args []string, stdout, stderr io.Writer) (int, error) {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" {
		_, _ = fmt.Fprintln(stdout, "Usage: sdp-perf agents list [-m <manager-url>] [--selector key=value]")
		return 0, nil
	}
	if args[0] != "list" {
		return 4, errors.New("usage: sdp-perf agents list")
	}
	fs := newFlagSet("sdp-perf agents list", stdout, stderr)
	manager := fs.String("manager", envOr("SDP_MANAGER_URL", "http://127.0.0.1:60443"), "Manager URL")
	fs.StringVar(manager, "m", *manager, "Manager URL")
	selector := fs.String("selector", "", "label selector key=value")
	if err := fs.Parse(args[1:]); err != nil {
		return 4, err
	}
	client := newCLIClient(*manager, false)
	agents, err := client.listAgents()
	if err != nil {
		return 5, err
	}
	for _, agent := range selectAgents(agents, *selector, nil) {
		_, _ = fmt.Fprintf(stdout, "%s\t%s\t%s\t%s\t%s\n", agent.ID, agent.Status, agent.Transport, agent.Version, strings.Join(agent.Capabilities, ","))
	}
	return 0, nil
}

func runDoctor(args []string, stdout, stderr io.Writer) (int, error) {
	fs := newFlagSet("sdp-perf doctor", stdout, stderr)
	manager := fs.String("manager", envOr("SDP_MANAGER_URL", "http://127.0.0.1:60443"), "Manager URL")
	fs.StringVar(manager, "m", *manager, "Manager URL")
	if err := fs.Parse(args); err != nil {
		return 4, err
	}
	client := newCLIClient(*manager, false)
	if _, err := client.health(); err != nil {
		return 5, err
	}
	agents, err := client.listAgents()
	if err != nil {
		return 5, err
	}
	_, _ = fmt.Fprintf(stdout, "manager=ok agents=%d online=%d\n", len(agents), countOnline(agents))
	return 0, nil
}

func newFlagSet(name string, stdout, stderr io.Writer) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() { _, _ = fmt.Fprintln(stdout, cliUsage) }
	return fs
}

type multiValue []string

func (m *multiValue) String() string         { return strings.Join(*m, ",") }
func (m *multiValue) Set(value string) error { *m = append(*m, value); return nil }

func normalizeJMeterArgs(args []string) []string {
	result := make([]string, 0, len(args))
	for _, arg := range args {
		if strings.HasPrefix(arg, "-J") && len(arg) > 2 {
			result = append(result, "--set", arg[2:])
		} else {
			result = append(result, arg)
		}
	}
	return result
}

func loadPlan(path string) (testspec.Document, workload.Plan, error) {
	document, err := testspec.LoadFile(path)
	if err != nil {
		return testspec.Document{}, workload.Plan{}, err
	}
	plan, err := document.WorkloadPlan()
	if err != nil {
		return testspec.Document{}, workload.Plan{}, err
	}
	return document, plan, nil
}

func buildMixedRequest(document testspec.Document, plan workload.Plan, index, total int) map[string]any {
	durationSec := plan.Population.RampUpSec + plan.Population.HoldSec
	request := map[string]any{
		"duration":      fmt.Sprintf("%ds", maxInt(durationSec, 1)),
		"concurrency":   plan.Population.TargetOnlineUsers,
		"ramp_up":       fmt.Sprintf("%ds", plan.Population.RampUpSec),
		"workload_plan": plan,
		"timeout":       "10s",
		"journey":       map[string]any{"type": "sdp-perf", "name": document.Metadata.Name},
		"control":       document.Spec.Control,
		"business":      document.Spec.Business,
		"real_business": map[string]any{"enabled": plan.Kind != workload.KindOnline, "observation_mode": "formal"},
		"agent_shard":   map[string]any{"agent_id": plan.AgentPolicy.SelectedAgentIDs[index], "shard_index": index, "shard_total": total},
	}
	if document.Spec.CSVContent != "" {
		request["csv_content"] = document.Spec.CSVContent
		request["csv_name"] = "users.csv"
	}
	return request
}

func shardPlan(plan workload.Plan, index, total int) workload.Plan {
	if total <= 1 {
		return plan
	}
	result := plan
	result.Population.Stages = append([]workload.PopulationStage(nil), plan.Population.Stages...)
	result.Behaviors = append([]workload.BehaviorPlan(nil), plan.Behaviors...)
	target := plan.Population.TargetOnlineUsers / total
	if index < plan.Population.TargetOnlineUsers%total {
		target++
	}
	if target < 1 {
		target = 1
	}
	result.Population.TargetOnlineUsers = target
	for stageIndex := range result.Population.Stages {
		stage := &result.Population.Stages[stageIndex]
		stageTarget := stage.TargetOnlineUsers / total
		if index < stage.TargetOnlineUsers%total {
			stageTarget++
		}
		stage.TargetOnlineUsers = stageTarget
	}
	result.AgentPolicy = workload.AgentPolicy{Allocation: workload.AllocationManual, SelectedAgentIDs: []string{plan.AgentPolicy.SelectedAgentIDs[index]}}
	for item := range result.Behaviors {
		behavior := &result.Behaviors[item]
		if behavior.ActiveUsers != nil {
			value := *behavior.ActiveUsers / total
			if item < *behavior.ActiveUsers%total {
				value++
			}
			behavior.ActiveUsers = &value
		}
		if behavior.ActiveRatio != nil {
			ratio := *behavior.ActiveRatio
			behavior.ActiveRatio = &ratio
		}
	}
	return result
}

func selectAgents(agents []agentRecord, selector string, pinned []string) []agentRecord {
	selector = strings.TrimSpace(selector)
	if selector == "" && len(pinned) > 0 {
		selector = strings.Join(pinned, ",")
	}
	if selector == "" {
		result := make([]agentRecord, 0)
		for _, agent := range agents {
			if agent.Status == "online" && agentCanLoad(agent) {
				result = append(result, agent)
			}
		}
		return result
	}
	parts := strings.Split(selector, ",")
	ids := map[string]struct{}{}
	labels := map[string]string{}
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if strings.Contains(part, "=") {
			pair := strings.SplitN(part, "=", 2)
			labels[strings.TrimSpace(pair[0])] = strings.TrimSpace(pair[1])
		} else {
			ids[part] = struct{}{}
		}
	}
	result := make([]agentRecord, 0)
	for _, agent := range agents {
		if agent.Status != "online" || !agentCanLoad(agent) {
			continue
		}
		if len(ids) > 0 {
			if _, ok := ids[agent.ID]; !ok {
				continue
			}
		}
		match := true
		for key, value := range labels {
			if agent.Labels[key] != value {
				match = false
			}
		}
		if match {
			result = append(result, agent)
		}
	}
	sort.Slice(result, func(i, j int) bool { return result[i].ID < result[j].ID })
	return result
}

func agentCanLoad(agent agentRecord) bool {
	if len(agent.AllowedRoles) == 0 {
		return true
	}
	for _, role := range agent.AllowedRoles {
		if strings.EqualFold(strings.TrimSpace(role), "load_generator") {
			return true
		}
	}
	return false
}

func applyCLIOverrides(plan *workload.Plan, values multiValue) error {
	for _, raw := range values {
		key, value, ok := strings.Cut(raw, "=")
		if !ok || strings.TrimSpace(key) == "" {
			return fmt.Errorf("--set requires key=value, got %q", raw)
		}
		key = strings.ToLower(strings.TrimSpace(key))
		value = strings.TrimSpace(value)
		var target *int
		switch key {
		case "targetonlineusers", "target_online_users", "population.targetonlineusers", "population.target_online_users":
			target = &plan.Population.TargetOnlineUsers
		case "rampupsec", "ramp_up_sec", "population.rampupsec", "population.ramp_up_sec":
			target = &plan.Population.RampUpSec
		case "holdsec", "hold_sec", "population.holdsec", "population.hold_sec", "duration", "durationsec":
			target = &plan.Population.HoldSec
		default:
			return fmt.Errorf("unsupported --set field %q", key)
		}
		parsed, err := parseCLISeconds(value)
		if err != nil || parsed < 0 {
			return fmt.Errorf("invalid integer for --set %s: %q", key, value)
		}
		*target = parsed
	}
	if len(values) == 0 {
		return nil
	}
	if _, err := plan.Validated(); err != nil {
		return fmt.Errorf("overridden plan is invalid: %w", err)
	}
	return nil
}

func parseCLISeconds(value string) (int, error) {
	if parsed, err := strconv.Atoi(value); err == nil {
		return parsed, nil
	}
	duration, err := time.ParseDuration(value)
	if err != nil {
		return 0, err
	}
	if duration <= 0 || duration%time.Second != 0 {
		return 0, fmt.Errorf("duration must be a positive whole number of seconds")
	}
	return int(duration / time.Second), nil
}

type agentRecord struct {
	ID           string            `json:"id"`
	BaseURL      string            `json:"base_url"`
	Status       string            `json:"status"`
	Transport    string            `json:"transport"`
	Version      string            `json:"version"`
	Capabilities []string          `json:"capabilities"`
	AllowedRoles []string          `json:"allowed_roles"`
	Labels       map[string]string `json:"labels"`
}

func agentIDs(agents []agentRecord) []string {
	result := make([]string, len(agents))
	for index, agent := range agents {
		result[index] = agent.ID
	}
	return result
}
func countOnline(agents []agentRecord) int {
	count := 0
	for _, agent := range agents {
		if agent.Status == "online" {
			count++
		}
	}
	return count
}
func envOr(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}
func safeName(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return "run"
	}
	result := strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_' {
			return r
		}
		return '-'
	}, value)
	return strings.Trim(result, "-")
}
func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
func stringValue(value any) string { return strings.TrimSpace(fmt.Sprint(value)) }
func mustJSON(value any) []byte    { data, _ := json.MarshalIndent(value, "", "  "); return data }
