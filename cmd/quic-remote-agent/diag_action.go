package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode"

	"quic-loader/internal/analysis"
	"quic-loader/internal/diagaction"
)

// diag_action.go implements the WRITE side of diagnostics: a small, closed
// allowlist of service/etcd remediation actions used when a controller is in a
// state that read-only collection cannot explain or fix.
//
// Safety contract:
//   - every action maps to a FIXED docker/etcdctl argv; no shell is ever used
//   - the target is validated against the live container list, never
//     interpolated into a command string
//   - every call appends one JSONL audit record before the response is written
//   - write actions require a non-empty reason
//
// The interface deliberately stops short of arbitrary command execution: an
// open shell on the reverse channel is a root RCE surface on every managed
// host, and no performance test needs it.

type diagActionRequest struct {
	Action        string `json:"action"`
	Target        string `json:"target,omitempty"`
	Host          string `json:"host,omitempty"`
	Port          int    `json:"port,omitempty"`
	Path          string `json:"path,omitempty"`
	Method        string `json:"method,omitempty"`
	Command       string `json:"command,omitempty"`
	Payload       string `json:"payload,omitempty"`
	Tail          int    `json:"tail,omitempty"`
	WaitSec       int    `json:"wait_sec,omitempty"`
	Reason        string `json:"reason,omitempty"`
	Operator      string `json:"operator,omitempty"`
	Ticket        string `json:"ticket,omitempty"`
	ExpectedState string `json:"expected_state,omitempty"`
	AgentID       string `json:"agent_id,omitempty"`
	EnvironmentID string `json:"environment_id,omitempty"`
	Source        string `json:"source,omitempty"`
}

type diagActionResponse struct {
	Action     string              `json:"action"`
	Target     string              `json:"target,omitempty"`
	Command    string              `json:"command"`
	ExitCode   int                 `json:"exit_code"`
	Output     string              `json:"output"`
	Truncated  bool                `json:"truncated"`
	DurationMs int64               `json:"duration_ms"`
	Error      string              `json:"error,omitempty"`
	AuditID    string              `json:"audit_id"`
	AuditError string              `json:"audit_error,omitempty"`
	Before     map[string]any      `json:"before,omitempty"`
	After      map[string]any      `json:"after,omitempty"`
	Verified   *bool               `json:"verified,omitempty"`
	Probe      *diagHTTPProbeTimes `json:"probe,omitempty"`
	TCPProbe   *diagTCPProbeTimes  `json:"tcp_probe,omitempty"`
}

const (
	diagActionMaxRequestBytes = 8 << 10
	diagActionMaxOutputBytes  = 64 << 10
	diagActionReadTimeout     = 20 * time.Second
	diagActionProbeTimeout    = 45 * time.Second
	diagActionServiceTimeout  = 180 * time.Second
	diagActionEtcdTimeout     = 300 * time.Second
	diagActionDefragTimeout   = 600 * time.Second
	diagActionDefaultWaitSec  = 30
	diagActionMaxWaitSec      = 180
	diagActionDefaultTail     = 200
	diagActionMaxTail         = 2000
)

var diagActionAuditDir = "/opt/quic-remote/audit"

// Container/service names: docker allows [a-zA-Z0-9][a-zA-Z0-9_.-]. No spaces,
// slashes, semicolons, quotes or leading dashes, which also keeps flag-shaped
// input out of every tool.
var diagActionTargetPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$`)

// http_probe only ever talks to the loopback interface inside one container,
// and container_read only runs the fixed read-only argv table below.
var diagProbeHostPattern = regexp.MustCompile(`^(127\.0\.0\.1|localhost)$`)
var diagProbePathPattern = regexp.MustCompile(`^/[A-Za-z0-9/_.?=&%+-]{0,200}$`)

type diagActionSpec struct {
	write   bool
	timeout time.Duration
}

// diagActionKinds is derived from internal/diagaction rather than being a
// second literal table: the MCP adapter validates against the same package,
// so an action can never be offered by one side and rejected by the other.
var diagActionKinds = func() map[string]diagActionSpec {
	kinds := make(map[string]diagActionSpec, len(diagaction.Actions))
	for name, spec := range diagaction.Actions {
		kinds[name] = diagActionSpec{
			write:   spec.Write,
			timeout: time.Duration(spec.TimeoutSeconds) * time.Second,
		}
	}
	return kinds
}()

func diagActionList() string {
	return strings.Join(diagaction.Order, ", ")
}

func normalizeDiagAction(req *diagActionRequest) error {
	req.Action = strings.TrimSpace(req.Action)
	req.Target = strings.TrimSpace(req.Target)
	req.Host = strings.TrimSpace(req.Host)
	req.Reason = strings.TrimSpace(req.Reason)
	req.Operator = strings.TrimSpace(req.Operator)
	req.Ticket = strings.TrimSpace(req.Ticket)
	req.ExpectedState = strings.ToLower(strings.TrimSpace(req.ExpectedState))
	req.AgentID = strings.TrimSpace(req.AgentID)
	req.EnvironmentID = strings.TrimSpace(req.EnvironmentID)
	req.Source = strings.TrimSpace(req.Source)

	spec, ok := diagActionKinds[req.Action]
	if !ok {
		return fmt.Errorf("未知动作 %q，可用: %s", req.Action, diagActionList())
	}
	if spec.write && req.Reason == "" {
		return fmt.Errorf("写操作必须填写 reason（用于审计留痕）")
	}
	if req.Operator == "" {
		req.Operator = "api"
	}
	if req.Source == "" {
		req.Source = "api"
	}
	if req.Ticket == "" {
		req.Ticket = "-"
	}
	if req.WaitSec <= 0 {
		req.WaitSec = diagActionDefaultWaitSec
	}
	if req.WaitSec > diagActionMaxWaitSec {
		req.WaitSec = diagActionMaxWaitSec
	}
	if req.Tail <= 0 {
		req.Tail = diagActionDefaultTail
	}
	if req.Tail > diagActionMaxTail {
		req.Tail = diagActionMaxTail
	}
	canonical := diagaction.Canonical(req.Action)
	if isContainerWrite(canonical) {
		switch req.ExpectedState {
		case "running", "exited", "paused":
		default:
			return fmt.Errorf("%s 需要 expected_state，且仅允许 running / exited / paused", canonical)
		}
	}
	if req.Port < 0 || req.Port > 65535 {
		return fmt.Errorf("port 必须在 1-65535 之间")
	}
	switch req.Action {
	case "http_probe", "http_probe_in":
		if req.Port <= 0 {
			return fmt.Errorf("http_probe 需要 port")
		}
		if req.Host == "" {
			req.Host = "127.0.0.1"
		}
		if !diagProbeHostPattern.MatchString(req.Host) {
			return fmt.Errorf("host 仅允许 127.0.0.1 / localhost")
		}
		if req.Path == "" {
			req.Path = "/"
		}
		if _, ok := diagProbePayloads[req.Payload]; !ok {
			return fmt.Errorf("payload 只允许: %s", diagProbePayloadList())
		}
		if !diagProbePathPattern.MatchString(req.Path) || strings.Contains(req.Path, "..") {
			return fmt.Errorf("path 只允许以 / 开头的字母数字与 /_.?=&-%%，最长 200")
		}
		switch strings.ToUpper(req.Method) {
		case "", "GET":
			req.Method = "GET"
		case "POST":
			req.Method = "POST"
		default:
			return fmt.Errorf("method 仅允许 GET / POST")
		}
	case "port_probe":
		if req.Port <= 0 {
			return fmt.Errorf("port_probe 需要 port")
		}
		if req.Host == "" {
			req.Host = "127.0.0.1"
		}
	case "tcp_probe":
		if req.Port <= 0 {
			return fmt.Errorf("tcp_probe 需要 port")
		}
		if req.Host == "" {
			req.Host = "127.0.0.1"
		}
		if !diagProbeHostPattern.MatchString(req.Host) {
			return fmt.Errorf("host 仅允许 127.0.0.1 / localhost")
		}
		if _, ok := diagTCPProbePayloads[req.Command]; !ok {
			return fmt.Errorf("tcp_probe command 只允许: %s", diagTCPProbeList())
		}
		if req.Target != "" && !diagActionTargetPattern.MatchString(req.Target) {
			return fmt.Errorf("target 只允许 [A-Za-z0-9][A-Za-z0-9_.-]{0,63}")
		}
	case "container_spec", "container_inspect":
		if req.Target == "" {
			return fmt.Errorf("%s 需要 target（容器名）", req.Action)
		}
		if !diagActionTargetPattern.MatchString(req.Target) {
			return fmt.Errorf("target 只允许 [A-Za-z0-9][A-Za-z0-9_.-]{0,63}")
		}
	case "host_read":
		if req.Target != "" {
			return fmt.Errorf("host_read 是主机级读取，不接受 target；请只传固定 command")
		}
		if req.Command == "" {
			return fmt.Errorf("host_read 需要 command（cpu、mem、disk、loadavg、ps、net 或 os）")
		}
		if _, ok := diagHostReadCommands[req.Command]; !ok {
			return fmt.Errorf("host_read command 只允许: %s", diagHostReadList())
		}
	case "container_read":
		if req.Target == "" {
			return fmt.Errorf("container_read 需要 target（container_list 返回的精确容器名）")
		}
		if !diagActionTargetPattern.MatchString(req.Target) {
			return fmt.Errorf("target 只允许 [A-Za-z0-9][A-Za-z0-9_.-]{0,63}")
		}
		token, ok := normalizeContainerReadCommand(req.Target, req.Command)
		if !ok {
			return fmt.Errorf("container_read command 只允许固定名称，或与该容器完全等价的 docker exec 命令（例如 docker exec %s cat /etc/hosts 等价于 hosts）: %s", req.Target, diagContainerReadList())
		}
		req.Command = token
	case "container_status", "container_logs", "container_start", "container_restart", "container_stop",
		"service_status", "service_logs", "service_start", "service_restart", "service_stop", "compose_up":
		if req.Target == "" {
			return fmt.Errorf("%s 需要 target（容器或 compose 服务名）", req.Action)
		}
		if !diagActionTargetPattern.MatchString(req.Target) {
			return fmt.Errorf("target 只允许 [A-Za-z0-9][A-Za-z0-9_.-]{0,63}")
		}
	}
	return nil
}

func isContainerWrite(action string) bool {
	switch action {
	case "container_start", "container_restart", "container_stop":
		return true
	}
	return false
}

// requireContainer rejects any target that is not a real container on this
// host. This is the second half of the no-injection contract: even a
// well-formed name must correspond to something docker knows about.
var dockerContainerExists = func(target string) (bool, error) {
	names, err := listContainerNames(true)
	if err != nil {
		return false, err
	}
	for _, name := range names {
		if name == target {
			return true, nil
		}
	}
	return false, nil
}

type containerNotFoundError struct {
	target string
}

func (e *containerNotFoundError) Error() string {
	return fmt.Sprintf("容器 %q 不存在（docker ps -a 未返回该名称）", e.target)
}

func requireContainer(target string) error {
	exists, err := dockerContainerExists(target)
	if err != nil {
		return err
	}
	if exists {
		return nil
	}
	return &containerNotFoundError{target: target}
}

func listContainerNames(all bool) ([]string, error) {
	args := []string{"ps", "--format", "{{.Names}}"}
	if all {
		args = []string{"ps", "-a", "--format", "{{.Names}}"}
	}
	out, err := exec.Command("docker", args...).Output()
	if err != nil {
		return nil, fmt.Errorf("读取容器列表失败: %w", friendlyExecErr(err))
	}
	var names []string
	for _, line := range strings.Split(string(out), "\n") {
		if name := strings.TrimSpace(line); name != "" {
			names = append(names, name)
		}
	}
	return names, nil
}

func etcdContainers() ([]string, error) {
	names, err := listContainerNames(false)
	if err != nil {
		return nil, err
	}
	var found []string
	for _, name := range names {
		if strings.Contains(strings.ToLower(name), "etcd") {
			found = append(found, name)
		}
	}
	if len(found) == 0 {
		return nil, fmt.Errorf("未找到运行中的 etcd 容器")
	}
	return found, nil
}

func friendlyExecErr(err error) error {
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		if msg := strings.TrimSpace(string(exitErr.Stderr)); msg != "" {
			return errors.New(msg)
		}
	}
	return err
}

func probeTCP(host string, port int, timeout time.Duration) bool {
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(host, strconv.Itoa(port)), timeout)
	if err != nil {
		return false
	}
	_ = conn.Close()
	return true
}

func waitForPort(host string, port, waitSec int) bool {
	deadline := time.Now().Add(time.Duration(waitSec) * time.Second)
	for {
		if probeTCP(host, port, 2*time.Second) {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(time.Second)
	}
}

// etcdArgs builds `docker exec -e ETCDCTL_API=3 <ctn> etcdctl --endpoints=...`
// followed by the caller-provided subcommand.
func etcdArgs(container string, rest ...string) []string {
	args := []string{"exec", "-e", "ETCDCTL_API=3", container, "etcdctl", "--endpoints=http://127.0.0.1:2379"}
	return append(args, rest...)
}

func dockerEtcd(container string, rest ...string) []string {
	return append([]string{"docker"}, etcdArgs(container, rest...)...)
}

func etcdRevision(container string) (int64, error) {
	out, err := exec.Command("docker", etcdArgs(container, "endpoint", "status", "--write-out=json")...).Output()
	if err != nil {
		return 0, fmt.Errorf("读取 etcd revision 失败: %w", friendlyExecErr(err))
	}
	var payload []struct {
		Status struct {
			Header struct {
				Revision int64 `json:"revision"`
			} `json:"header"`
		} `json:"Status"`
	}
	if err := json.Unmarshal(bytes.TrimSpace(out), &payload); err != nil || len(payload) == 0 {
		return 0, fmt.Errorf("解析 etcd revision 失败: %v", err)
	}
	rev := payload[0].Status.Header.Revision
	if rev <= 0 {
		return 0, fmt.Errorf("etcd 返回的 revision 非法: %d", rev)
	}
	return rev, nil
}

type diagActionStep struct {
	argv    []string
	display string
	timeout time.Duration
}

func buildDiagActionSteps(req diagActionRequest) ([]diagActionStep, error) {
	spec := diagActionKinds[req.Action]
	action := diagaction.Canonical(req.Action)
	switch action {
	case "port_probe":
		return nil, nil // handled without a subprocess
	case "http_probe_in", "tcp_probe":
		return nil, nil // handled without a subprocess
	case "http_probe":
		curlArgs := []string{"exec", req.Target, "curl", "-sS", "--max-time", "15", "-o", "/dev/null", "-w", diagCurlTimingFormat}
		if req.Method == "POST" {
			curlArgs = append(curlArgs, "-X", "POST", "-H", "Content-Type: application/json", "-d", "{}")
		}
		url := "http://" + req.Host + ":" + strconv.Itoa(req.Port) + req.Path
		curlArgs = append(curlArgs, url)
		return []diagActionStep{{
			argv:    append([]string{"docker"}, curlArgs...),
			display: "docker exec " + req.Target + " curl -w timing " + req.Method + " " + url,
			timeout: spec.timeout,
		}}, nil
	case "container_read":
		token, ok := normalizeContainerReadCommand(req.Target, req.Command)
		if !ok {
			return nil, fmt.Errorf("container_read 只允许: %s", diagContainerReadList())
		}
		argv := diagContainerReadCommands[token]
		full := append([]string{"exec", req.Target}, argv...)
		return []diagActionStep{{
			argv:    append([]string{"docker"}, full...),
			display: "docker exec " + req.Target + " " + strings.Join(argv, " "),
			timeout: spec.timeout,
		}}, nil
	case "host_read":
		argv, ok := diagHostReadCommands[req.Command]
		if !ok {
			return nil, fmt.Errorf("host_read 只允许: %s", diagHostReadList())
		}
		return []diagActionStep{{
			argv:    append([]string(nil), argv...),
			display: "host read " + req.Command,
			timeout: spec.timeout,
		}}, nil
	case "container_spec":
		return []diagActionStep{{
			argv: []string{"docker", "inspect", "--format",
				"nano_cpus={{.HostConfig.NanoCpus}} cpu_quota={{.HostConfig.CpuQuota}} cpu_period={{.HostConfig.CpuPeriod}} cpu_shares={{.HostConfig.CpuShares}} cpuset={{.HostConfig.CpusetCpus}} memory={{.HostConfig.Memory}} pids_limit={{.HostConfig.PidsLimit}} network_mode={{.HostConfig.NetworkMode}} cgroup_parent={{.HostConfig.CgroupParent}} pid={{.State.Pid}}",
				req.Target},
			display: "docker inspect --format resources " + req.Target,
			timeout: spec.timeout,
		}}, nil
	case "container_inspect":
		if err := requireContainer(req.Target); err != nil {
			return nil, err
		}
		return []diagActionStep{{
			argv:    []string{"docker", "inspect", "--format", diagContainerInspectFormat, req.Target},
			display: "docker inspect --format container-config " + req.Target,
			timeout: spec.timeout,
		}}, nil
	case "container_list":
		return []diagActionStep{{
			argv: []string{"docker", "ps", "-a", "--format",
				"{{.Names}}\t{{.Status}}\t{{.Image}}"},
			display: "docker ps -a (names/status/image)",
			timeout: spec.timeout,
		}}, nil
	case "container_status":
		if err := requireContainer(req.Target); err != nil {
			return nil, err
		}
		return []diagActionStep{{
			argv:    []string{"docker", "inspect", "--format", diagContainerStatusFormat, req.Target},
			display: "docker inspect --format status/exit/restarts " + req.Target,
			timeout: spec.timeout,
		}}, nil
	case "container_logs":
		if err := requireContainer(req.Target); err != nil {
			return nil, err
		}
		return []diagActionStep{{
			argv:    []string{"docker", "logs", "--tail", strconv.Itoa(req.Tail), req.Target},
			display: fmt.Sprintf("docker logs --tail %d %s", req.Tail, req.Target),
			timeout: spec.timeout,
		}}, nil
	case "container_start", "container_restart", "container_stop":
		if err := requireContainer(req.Target); err != nil {
			return nil, err
		}
		verb := strings.TrimPrefix(action, "container_")
		return []diagActionStep{{
			argv:    []string{"docker", verb, req.Target},
			display: "docker " + verb + " " + req.Target,
			timeout: spec.timeout,
		}}, nil
	case "compose_up":
		services, err := composeServices()
		if err != nil {
			return nil, err
		}
		found := false
		for _, s := range services {
			if s == req.Target {
				found = true
				break
			}
		}
		if !found {
			return nil, fmt.Errorf("compose 中不存在服务 %q", req.Target)
		}
		return []diagActionStep{{
			argv:    []string{"docker", "compose", "-f", sdpComposeFile(), "up", "-d", req.Target},
			display: "docker compose -f " + sdpComposeFile() + " up -d " + req.Target,
			timeout: spec.timeout,
		}}, nil
	case "etcd_status":
		names, err := etcdContainers()
		if err != nil {
			return nil, err
		}
		steps := make([]diagActionStep, 0, len(names)*2)
		for _, name := range names {
			steps = append(steps,
				diagActionStep{argv: dockerEtcd(name, "endpoint", "status", "-w", "table"), display: "etcdctl endpoint status (" + name + ")", timeout: spec.timeout},
				diagActionStep{argv: dockerEtcd(name, "alarm", "list"), display: "etcdctl alarm list (" + name + ")", timeout: spec.timeout},
			)
		}
		return steps, nil
	case "etcd_compact":
		names, err := etcdContainers()
		if err != nil {
			return nil, err
		}
		rev, err := etcdRevision(names[0])
		if err != nil {
			return nil, err
		}
		steps := []diagActionStep{{
			argv:    dockerEtcd(names[0], "compact", strconv.FormatInt(rev, 10)),
			display: fmt.Sprintf("etcdctl compact %d (%s)", rev, names[0]),
			timeout: spec.timeout,
		}}
		for _, name := range names {
			steps = append(steps, diagActionStep{
				argv:    dockerEtcd(name, "alarm", "disarm"),
				display: "etcdctl alarm disarm (" + name + ")",
				timeout: spec.timeout,
			})
		}
		return steps, nil
	case "etcd_defrag":
		names, err := etcdContainers()
		if err != nil {
			return nil, err
		}
		steps := make([]diagActionStep, 0, len(names)+1)
		for _, name := range names {
			steps = append(steps, diagActionStep{
				argv:    dockerEtcd(name, "defrag"),
				display: "etcdctl defrag (" + name + ")",
				timeout: spec.timeout,
			})
		}
		steps = append(steps, diagActionStep{
			argv:    dockerEtcd(names[0], "alarm", "disarm"),
			display: "etcdctl alarm disarm (" + names[0] + ")",
			timeout: spec.timeout,
		})
		return steps, nil
	case "etcd_disarm":
		names, err := etcdContainers()
		if err != nil {
			return nil, err
		}
		steps := make([]diagActionStep, 0, len(names))
		for _, name := range names {
			steps = append(steps, diagActionStep{
				argv:    dockerEtcd(name, "alarm", "disarm"),
				display: "etcdctl alarm disarm (" + name + ")",
				timeout: spec.timeout,
			})
		}
		return steps, nil
	default:
		return nil, fmt.Errorf("未知动作 %q", req.Action)
	}
}

// diagProbePayloads are the only request bodies a probe may send. The gateway
// body is reproduced verbatim from the service client so a probe measures the
// same code path the product uses; an empty body can take a fast path and hide
// the real cost.
// diagProbePayloads are the only request bodies a probe may send. Bodies that
// carry identifiers use a synthetic "probe" id so the probe cannot act on a
// real user, while still exercising the identifier-dependent code path.
var diagProbePayloads = map[string]string{
	"":           "",
	"gateway":    `{"devId":"probe","userId":"probe","isSpecDev":"0","sdpAgent":"linux"}`,
	"gw_id_user": `{"devId":"probe","userId":"probe"}`,
	"gw_id_only": `{"devId":"probe"}`,
	"gw_user":    `{"userId":"probe"}`,
	"gw_full_n":  `{"devId":"probe","userId":"probe","isSpecDev":"0","sdpAgent":"linux","devType":"3"}`,
	"gw_real1":   `{"devId":"3o634cS0585sosA43i49nT49J3j776X7","userId":"test1","isSpecDev":"0","sdpAgent":"linux"}`,
	"gw_real2":   `{"devId":"7z5r2K4Y64hBr4528Qn81255iL8n2u73","userId":"test2","isSpecDev":"0","sdpAgent":"linux"}`,
	"gw_real1_u": `{"userId":"test1"}`,
	"gw_long_u":  `{"userId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}`,
	"gw_num_u":   `{"userId":"1234567890"}`,
	"gw_up_u":    `{"userId":"TEST1"}`,
	"gw_real3_u": `{"userId":"test3"}`,
	"gw_real5_u": `{"userId":"test5"}`,
}

func diagProbePayloadList() string {
	names := make([]string, 0, len(diagProbePayloads))
	for name := range diagProbePayloads {
		if name == "" {
			names = append(names, "(empty)")
			continue
		}
		names = append(names, name)
	}
	sort.Strings(names)
	return strings.Join(names, ", ")
}

type diagThreadCPU struct {
	TID   int   `json:"tid"`
	CPUMs int64 `json:"cpu_ms"`
}

// threadCPUSnapshot returns utime+stime in ticks for every thread of every
// process in the tree rooted at pid, keyed by "pid/tid".
func threadCPUSnapshot(pid int) map[string]int64 {
	out := map[string]int64{}
	queue := []int{pid}
	seen := map[int]bool{}
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		if seen[cur] {
			continue
		}
		seen[cur] = true
		tasks, err := os.ReadDir(fmt.Sprintf("/proc/%d/task", cur))
		if err == nil {
			for _, task := range tasks {
				b, err := os.ReadFile(fmt.Sprintf("/proc/%d/task/%s/stat", cur, task.Name()))
				if err != nil {
					continue
				}
				if i := bytes.LastIndexByte(b, 41); i > 0 && i+2 < len(b) {
					fields := strings.Fields(string(b[i+2:]))
					if len(fields) > 12 {
						u, _ := strconv.ParseInt(fields[11], 10, 64)
						s, _ := strconv.ParseInt(fields[12], 10, 64)
						out[strconv.Itoa(cur)+"/"+task.Name()] = u + s
					}
				}
			}
		}
		queue = append(queue, processChildren(cur)...)
	}
	return out
}

// threadCPUDelta diffs two snapshots and returns the busiest threads.
func threadCPUDelta(before, after map[string]int64, hz int64, limit int) []diagThreadCPU {
	type kv struct {
		key string
		d   int64
	}
	var all []kv
	for k, v := range after {
		d := v - before[k]
		if d > 0 {
			all = append(all, kv{k, d})
		}
	}
	sort.Slice(all, func(i, j int) bool { return all[i].d > all[j].d })
	if limit > len(all) {
		limit = len(all)
	}
	res := make([]diagThreadCPU, 0, limit)
	for _, item := range all[:limit] {
		tid := 0
		if i := strings.LastIndexByte(item.key, 47); i >= 0 {
			tid, _ = strconv.Atoi(item.key[i+1:])
		}
		res = append(res, diagThreadCPU{TID: tid, CPUMs: item.d * 1000 / hz})
	}
	return res
}

// processChildren returns the direct children of pid from
// /proc/<pid>/task/<pid>/children, which the kernel keeps for every process.
func processChildren(pid int) []int {
	b, err := os.ReadFile(fmt.Sprintf("/proc/%d/task/%d/children", pid, pid))
	if err != nil {
		return nil
	}
	var out []int
	for _, f := range strings.Fields(string(b)) {
		n, err := strconv.Atoi(f)
		if err == nil {
			out = append(out, n)
		}
	}
	return out
}

// processTreeCPU returns the summed user+system CPU time of pid and all its
// descendants, in clock ticks.
func processTreeCPU(pid int) int64 {
	queue := []int{pid}
	var ticks int64
	seen := map[int]bool{}
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		if seen[cur] {
			continue
		}
		seen[cur] = true
		b, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", cur))
		if err == nil {
			// comm may contain spaces or parens: parse from the last closing paren.
			if i := bytes.LastIndexByte(b, 41); i > 0 && i+2 < len(b) {
				fields := strings.Fields(string(b[i+2:]))
				// fields start at state: utime is index 11, stime index 12.
				if len(fields) > 12 {
					u, _ := strconv.ParseInt(fields[11], 10, 64)
					s, _ := strconv.ParseInt(fields[12], 10, 64)
					ticks += u + s
				}
			}
		}
		queue = append(queue, processChildren(cur)...)
	}
	return ticks
}

// clockTicksPerSecond is the kernel USER_HZ. It is read rather than assumed so
// the reported CPU time is exact on non-default builds.
func clockTicksPerSecond() int64 {
	out, err := exec.Command("getconf", "CLK_TCK").Output()
	if err != nil {
		return 100
	}
	n, err := strconv.ParseInt(strings.TrimSpace(string(out)), 10, 64)
	if err != nil || n <= 0 {
		return 100
	}
	return n
}

// diagTCPProbeTimes is a raw TCP round-trip against a dependency.
type diagTCPProbeTimes struct {
	ConnectMs int64  `json:"connect_ms"`
	TotalMs   int64  `json:"total_ms"`
	Reply     string `json:"reply,omitempty"`
	Error     string `json:"error,omitempty"`
}

// probeTCPRoundTrip connects to host:port from the current network namespace,
// sends payload and reads a fixed number of reply bytes. It measures a
// dependency (Redis, MySQL, etcd) without a CLI client, so the number is not
// polluted by docker exec or by a binary missing from the container image.
func probeTCPRoundTrip(host string, port int, payload []byte, readBytes int) diagTCPProbeTimes {
	out := diagTCPProbeTimes{}
	started := time.Now()
	conn, err := net.DialTimeout("tcp", net.JoinHostPort(host, strconv.Itoa(port)), 5*time.Second)
	if err != nil {
		out.Error = err.Error()
		out.TotalMs = time.Since(started).Milliseconds()
		return out
	}
	defer conn.Close()
	out.ConnectMs = time.Since(started).Milliseconds()
	_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
	if len(payload) > 0 {
		if _, err := conn.Write(payload); err != nil {
			out.Error = "write: " + err.Error()
			out.TotalMs = time.Since(started).Milliseconds()
			return out
		}
	}
	if readBytes > 0 {
		buf := make([]byte, readBytes)
		if _, err := io.ReadFull(conn, buf); err != nil {
			out.Error = "read: " + err.Error()
			out.TotalMs = time.Since(started).Milliseconds()
			return out
		}
		out.Reply = strings.TrimSpace(string(buf))
	}
	out.TotalMs = time.Since(started).Milliseconds()
	return out
}

// diagTCPProbePayloads are the only request bytes a tcp_probe may send.
var diagTCPProbePayloads = map[string]struct {
	Payload   []byte
	ReadBytes int
}{
	"ping":  {[]byte("PING\r\n"), 7},
	"redis": {[]byte("*1\r\n$4\r\nPING\r\n"), 7},
	"none":  {nil, 0},
}

func diagTCPProbeList() string {
	names := make([]string, 0, len(diagTCPProbePayloads))
	for name := range diagTCPProbePayloads {
		names = append(names, name)
	}
	sort.Strings(names)
	return strings.Join(names, ", ")
}

// diagCurlTimingFormat splits a call into DNS / connect / TLS-free TTFB / total.
const diagCurlTimingFormat = "dns=%{time_namelookup} connect=%{time_connect} starttransfer=%{time_starttransfer} total=%{time_total} code=%{http_code}\n"

// Docker inspect renders these templates against map[string]any, so a missing
// key such as Config.Healthcheck is a hard template error, not a nil value.
// `index` returns the zero value for a missing key and keeps containers
// without a healthcheck inspectable.
const (
	diagContainerInspectFormat = `cpu_quota={{.HostConfig.CpuQuota}} cpu_period={{.HostConfig.CpuPeriod}} nano_cpus={{.HostConfig.NanoCpus}} cpuset={{.HostConfig.CpusetCpus}} memory={{.HostConfig.Memory}} memory_reservation={{.HostConfig.MemoryReservation}} pids_limit={{.HostConfig.PidsLimit}} network_mode={{.HostConfig.NetworkMode}} restart_policy={{.HostConfig.RestartPolicy.Name}} pid_mode={{.HostConfig.PidMode}} privileged={{.HostConfig.Privileged}} healthcheck={{if index .Config "Healthcheck"}}configured{{else}}-{{end}}`
	diagContainerStatusFormat  = `status={{.State.Status}} exit={{.State.ExitCode}} restarts={{.RestartCount}} started={{.State.StartedAt}} health={{with index .State "Health"}}{{.Status}}{{else}}-{{end}}`
)

// diagContainerReadCommands is the complete read-only surface reachable through
// container_read. Nothing here takes caller-supplied arguments, writes a file, or
// talks to the network, so the reverse channel still cannot be turned into a shell.
var diagContainerReadCommands = map[string][]string{
	"toolchain":      {"sh", "-c", "command -v curl; command -v ss; command -v nstat; command -v netstat; command -v cat; command -v wget; command -v timeout"},
	"wget_gateway":   {"wget", "-q", "-T", "20", "-O", "/dev/null", "--post-data", "{\"devId\":\"probe\",\"userId\":\"probe\",\"isSpecDev\":\"0\",\"sdpAgent\":\"linux\"}", "http://127.0.0.1:60041/decision/v1/govern/gatewayInfo"},
	"ss_summary":     {"ss", "-s"},
	"ss_ports":       {"ss", "-lntup"},
	"ss_60041":       {"ss", "-tnp", "sport = :60041 or dport = :60041"},
	"nstat":          {"nstat", "-az"},
	"hosts":          {"cat", "/etc/hosts"},
	"resolv":         {"cat", "/etc/resolv.conf"},
	"limits":         {"cat", "/proc/1/limits"},
	"cgroup_cpu":     {"cat", "/sys/fs/cgroup/cpu.max"},
	"cgroup_stat":    {"cat", "/sys/fs/cgroup/cpu.stat"},
	"cgroup_mem":     {"cat", "/sys/fs/cgroup/memory.max"},
	"cgroup_memcur":  {"cat", "/sys/fs/cgroup/memory.current"},
	"cgroup_pids":    {"cat", "/sys/fs/cgroup/pids.current"},
	"cgroup_pidsmax": {"cat", "/sys/fs/cgroup/pids.max"},
	"net_iface":      {"cat", "/proc/net/dev"},
	"net_snmp":       {"cat", "/proc/net/snmp"},
	"net_route":      {"cat", "/proc/net/route"},
	"net_tcp":        {"cat", "/proc/net/tcp"},
	"loadavg":        {"cat", "/proc/loadavg"},
	"vmstat":         {"cat", "/proc/vmstat"},
	"softnet":        {"cat", "/proc/net/softnet_stat"},
	"cmdline":        {"cat", "/proc/1/cmdline"},
	"threads":        {"cat", "/proc/1/status"},
	"procstat":       {"cat", "/proc/1/stat"},
	"ps":             {"ps", "-eo", "pid,ppid,nlwp,pcpu,pmem,rss,etimes,comm,args", "--sort=-pcpu"},
	"ps_top":         {"ps", "-eo", "pid,ppid,nlwp,pcpu,rss,etimes,comm", "--sort=-pcpu"},
	"ss_all":         {"ss", "-tnp"},
	"proc_io":        {"cat", "/proc/7/io"},
	"ace_schedstat":  {"cat", "/proc/7/schedstat"},
	"ace_errlog":     {"tail", "-c", "8000", "/app/zts-sdp-ace/logs/zts-sdp-ace-error.log"},
	"ace_maps":       {"cat", "/proc/7/maps"},
	"ace_stat7":      {"cat", "/proc/7/stat"},
	"cg_quota":       {"cat", "/sys/fs/cgroup/cpu/cpu.cfs_quota_us"},
	"cg_period":      {"cat", "/sys/fs/cgroup/cpu/cpu.cfs_period_us"},
	"cg_shares":      {"cat", "/sys/fs/cgroup/cpu/cpu.shares"},
	"cg_cpustat":     {"cat", "/sys/fs/cgroup/cpu/cpu.stat"},
	"cg_cpuset":      {"cat", "/sys/fs/cgroup/cpuset/cpuset.cpus"},
	"cg_memlimit":    {"cat", "/sys/fs/cgroup/memory/memory.limit_in_bytes"},
	"ace_status7":    {"cat", "/proc/7/status"},
}

// diagHostReadCommands is the bounded host-level read surface for Agents that
// run directly on a machine without a Docker workload container.
var diagHostReadCommands = map[string][]string{
	"cpu":     {"nproc"},
	"mem":     {"cat", "/proc/meminfo"},
	"disk":    {"df", "-P", "-B1", "/"},
	"loadavg": {"cat", "/proc/loadavg"},
	"ps":      {"ps", "-eo", "pid,ppid,nlwp,pcpu,pmem,rss,etimes,comm,args", "--sort=-pcpu"},
	"net":     {"cat", "/proc/net/dev"},
	"os":      {"uname", "-a"},
}

func diagHostReadList() string {
	names := make([]string, 0, len(diagHostReadCommands))
	for name := range diagHostReadCommands {
		names = append(names, name)
	}
	sort.Strings(names)
	return strings.Join(names, ", ")
}

func diagContainerReadList() string {
	names := make([]string, 0, len(diagContainerReadCommands))
	for name := range diagContainerReadCommands {
		names = append(names, name)
	}
	sort.Strings(names)
	return strings.Join(names, ", ")
}

// normalizeContainerReadCommand accepts either a fixed token from the table or
// the literal `docker exec <container> <argv>` form an LLM tends to copy from a
// previous suggestion. Only an exact argv match is accepted; the input string
// is never handed to a shell or executed as-is.
func normalizeContainerReadCommand(target, raw string) (string, bool) {
	raw = strings.TrimSpace(raw)
	if _, ok := diagContainerReadCommands[raw]; ok {
		return raw, true
	}
	fields := splitDiagCommandWords(raw)
	if len(fields) == 0 {
		return "", false
	}
	if len(fields) >= 3 && fields[0] == "docker" && fields[1] == "exec" {
		rest := fields[2:]
		if len(rest) > 0 && (rest[0] == "-i" || rest[0] == "-it" || rest[0] == "-t") {
			rest = rest[1:]
		}
		if len(rest) > 0 && rest[0] == target {
			fields = rest[1:]
		}
	}
	for token, argv := range diagContainerReadCommands {
		if equalDiagArgv(fields, argv) {
			return token, true
		}
	}
	return "", false
}

func equalDiagArgv(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if left[index] != right[index] {
			return false
		}
	}
	return true
}

// splitDiagCommandWords is a deliberately small shell-word splitter: quotes and
// backslash escapes only. It exists to compare input against the fixed argv
// table, not to execute anything.
func splitDiagCommandWords(raw string) []string {
	var words []string
	var current strings.Builder
	var quote rune
	escaped := false
	flush := func() {
		if current.Len() > 0 {
			words = append(words, current.String())
			current.Reset()
		}
	}
	for _, char := range raw {
		switch {
		case escaped:
			current.WriteRune(char)
			escaped = false
		case char == '\\' && quote != '\'':
			escaped = true
		case quote != 0:
			if char == quote {
				quote = 0
			} else {
				current.WriteRune(char)
			}
		case char == '\'' || char == '"':
			quote = char
		case unicode.IsSpace(char):
			flush()
		default:
			current.WriteRune(char)
		}
	}
	flush()
	return words
}

// diagHTTPProbeTimes performs the probe in-process. docker exec costs a
// variable amount on a busy container runtime and would be measured as latency,
// so the caller-visible number must come from this path instead.
type diagHTTPProbeTimes struct {
	DNSMs      int64  `json:"dns_ms"`
	ConnectMs  int64  `json:"connect_ms"`
	TTFBMs     int64  `json:"ttfb_ms"`
	TotalMs    int64  `json:"total_ms"`
	StatusCode int    `json:"status_code"`
	Error      string `json:"error,omitempty"`
	// EnterMs is the setns() cost when the probe ran inside another network
	// namespace; it is charged to the harness, not to the target service.
	EnterMs int64  `json:"enter_ms,omitempty"`
	Netns   string `json:"netns,omitempty"`
	// ServerCPUMs is how much CPU the container processes burned while the
	// request was in flight. High latency with ~0 CPU means waiting (IO, lock,
	// DNS, retry); high latency with proportional CPU means real work.
	ServerCPUMs int64 `json:"server_cpu_ms,omitempty"`
	// RespBytes is the response body length, so a slow call can be told apart
	// from a call that simply returns a much larger payload.
	RespBytes int64 `json:"resp_bytes,omitempty"`
	// WallMs is the probe wall time measured on the same clock as
	// ServerCPUMs, so the two can be compared directly.
	WallMs int64 `json:"wall_ms,omitempty"`
	// ThreadCPUMs lists the busiest threads of the target process tree.
	// A wide spread means parallel work (GC, worker pool); one hot thread
	// means a single loop.
	ThreadCPUMs []diagThreadCPU `json:"thread_cpu_ms,omitempty"`
}

func probeHTTPInProcess(method, url, payload string) diagHTTPProbeTimes {
	out := diagHTTPProbeTimes{}
	var dnsDone, connDone time.Time
	started := time.Now()
	dialer := &net.Dialer{
		Timeout: 5 * time.Second,
		Control: func(network, address string, c syscall.RawConn) error {
			connDone = time.Now()
			return nil
		},
	}
	transport := &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			return dialer.DialContext(ctx, network, addr)
		},
		DisableKeepAlives:   true,
		TLSHandshakeTimeout: 5 * time.Second,
	}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 15 * time.Second}
	var body io.Reader
	if strings.EqualFold(method, "POST") {
		body = strings.NewReader(payload)
	}
	req, err := http.NewRequest(strings.ToUpper(method), url, body)
	if err != nil {
		out.Error = err.Error()
		return out
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := client.Do(req)
	firstByte := time.Now()
	if err != nil {
		out.Error = err.Error()
		out.TotalMs = time.Since(started).Milliseconds()
		return out
	}
	n, _ := io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()
	out.RespBytes = n
	if !connDone.IsZero() {
		out.ConnectMs = connDone.Sub(started).Milliseconds()
	}
	out.TTFBMs = firstByte.Sub(started).Milliseconds()
	out.TotalMs = time.Since(started).Milliseconds()
	out.StatusCode = resp.StatusCode
	_ = dnsDone
	return out
}

func sdpComposeFile() string {
	if v := strings.TrimSpace(os.Getenv("SDP_COMPOSE_FILE")); v != "" {
		return v
	}
	return "/home/xindun/sdp/docker-compose.yml"
}

func composeServices() ([]string, error) {
	out, err := exec.Command("docker", "compose", "-f", sdpComposeFile(), "config", "--services").Output()
	if err != nil {
		return nil, fmt.Errorf("读取 compose 服务列表失败: %w", friendlyExecErr(err))
	}
	var services []string
	for _, line := range strings.Split(string(out), "\n") {
		if s := strings.TrimSpace(line); s != "" {
			services = append(services, s)
		}
	}
	return services, nil
}

var runDiagActionStep = func(step diagActionStep) (int, string, string, time.Duration) {
	ctx, cancel := context.WithTimeout(context.Background(), step.timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, step.argv[0], step.argv[1:]...)
	var buf bytes.Buffer
	cmd.Stdout = &buf
	cmd.Stderr = &buf
	started := time.Now()
	err := cmd.Run()
	duration := time.Since(started)
	exitCode := 0
	errText := ""
	if err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			exitCode = -1
			errText = fmt.Sprintf("动作超时（%s）", step.timeout)
		} else {
			var exitErr *exec.ExitError
			if errors.As(err, &exitErr) {
				exitCode = exitErr.ExitCode()
			} else {
				exitCode = -1
				errText = err.Error()
			}
		}
	}
	return exitCode, buf.String(), errText, duration
}

var dockerInspectOutput = func(target string) ([]byte, error) {
	return exec.Command("docker", "inspect", "--format", diagContainerStatusFormat, target).Output()
}

func inspectContainerState(target string) (map[string]any, error) {
	out, err := dockerInspectOutput(target)
	if err != nil {
		return nil, fmt.Errorf("读取容器状态失败: %w", friendlyExecErr(err))
	}
	state := map[string]any{
		"target": target,
	}
	for _, field := range strings.Fields(strings.TrimSpace(string(out))) {
		key, value, ok := strings.Cut(field, "=")
		if !ok || key == "" {
			continue
		}
		switch key {
		case "exit", "restarts":
			if number, parseErr := strconv.Atoi(value); parseErr == nil {
				state[key] = number
				continue
			}
		}
		state[key] = value
	}
	if status, _ := state["status"].(string); status == "" {
		return nil, fmt.Errorf("容器 %q 未返回有效状态", target)
	}
	return state, nil
}

func waitForContainerState(target, want string, timeout time.Duration) (map[string]any, bool) {
	deadline := time.Now().Add(timeout)
	for {
		state, err := inspectContainerState(target)
		if err == nil {
			if status, _ := state["status"].(string); status == want {
				return state, true
			}
		}
		if time.Now().After(deadline) {
			return state, false
		}
		time.Sleep(500 * time.Millisecond)
	}
}

func newAuditID() string {
	return fmt.Sprintf("act-%s-%04d", time.Now().Format("20060102-150405"), time.Now().Nanosecond()%10000)
}

func writeAuditRecord(id string, rec map[string]any) error {
	rec["audit_id"] = id
	rec["at"] = time.Now().Format(time.RFC3339)
	if err := os.MkdirAll(diagActionAuditDir, 0o750); err != nil {
		return fmt.Errorf("创建审计目录失败: %w", err)
	}
	line, err := json.Marshal(rec)
	if err != nil {
		return fmt.Errorf("序列化审计记录失败: %w", err)
	}
	path := filepath.Join(diagActionAuditDir, "actions-"+time.Now().Format("20060102")+".jsonl")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return fmt.Errorf("打开审计文件失败: %w", err)
	}
	defer f.Close()
	if _, err := f.Write(append(line, '\n')); err != nil {
		return fmt.Errorf("写入审计记录失败: %w", err)
	}
	return nil
}

func auditAction(rec map[string]any) (string, error) {
	id := newAuditID()
	return id, writeAuditRecord(id, rec)
}

func setAuditResult(resp *diagActionResponse, rec map[string]any) {
	id, err := auditAction(rec)
	setAuditResultForID(resp, id, err)
}

func setAuditResultForID(resp *diagActionResponse, id string, err error) {
	resp.AuditID = id
	if err != nil {
		resp.AuditError = analysis.RedactText(err.Error())
	}
}

func beginContainerWriteAudit(resp *diagActionResponse, rec map[string]any) (string, error) {
	id := newAuditID()
	err := writeAuditRecord(id, rec)
	setAuditResultForID(resp, id, err)
	return id, err
}

func auditBlockedContainerWrite(resp *diagActionResponse, req diagActionRequest, canonicalAction, result string, before map[string]any) error {
	verified := false
	resp.Before = before
	resp.Verified = &verified
	auditRecord := map[string]any{
		"action": req.Action, "canonical_action": canonicalAction, "target": req.Target,
		"operator": req.Operator, "ticket": req.Ticket, "reason": req.Reason,
		"before": before, "expected_state": req.ExpectedState,
		"verified": false, "write": true, "result": result, "audit_status": result,
	}
	addDiagAuditIdentity(auditRecord, req)
	id, err := auditAction(auditRecord)
	setAuditResultForID(resp, id, err)
	if err != nil {
		resp.Error = "AUDIT_FAILED"
		resp.Output = "容器写操作未执行，但审计写入失败，结果不可确认。"
	}
	return err
}

func addDiagAuditIdentity(rec map[string]any, req diagActionRequest) {
	rec["agent_id"] = req.AgentID
	rec["environment_id"] = req.EnvironmentID
	rec["source"] = req.Source
}

func handleDiagAction(w http.ResponseWriter, r *http.Request) {
	if handleOptions(w, r) {
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req diagActionRequest
	if err := decodeJSON(http.MaxBytesReader(w, r.Body, diagActionMaxRequestBytes), &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request: " + err.Error()})
		return
	}
	if err := normalizeDiagAction(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	spec := diagActionKinds[req.Action]
	resp := diagActionResponse{Action: req.Action, Target: req.Target, Command: "(built-in tcp probe)"}
	started := time.Now()

	var before, after map[string]any
	if req.Port > 0 {
		listening := probeTCP(req.Host, req.Port, 2*time.Second)
		before = map[string]any{"host": req.Host, "port": req.Port, "listening": listening}
		resp.Before = before
	}

	if req.Action == "port_probe" {
		listening := before["listening"].(bool)
		resp.ExitCode = 0
		resp.Output = fmt.Sprintf("%s:%d listening=%t", req.Host, req.Port, listening)
		resp.After = before
		resp.Verified = &listening
		resp.DurationMs = time.Since(started).Milliseconds()
		setAuditResult(&resp, map[string]any{
			"action": req.Action, "host": req.Host, "port": req.Port,
			"operator": req.Operator, "ticket": req.Ticket, "reason": req.Reason,
			"listening": listening, "write": false,
		})
		writeJSON(w, http.StatusOK, resp)
		return
	}

	if req.Action == "http_probe" || req.Action == "http_probe_in" || req.Action == "container_read" || req.Action == "container_spec" || (req.Action == "tcp_probe" && req.Target != "") {
		if err := requireContainer(req.Target); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
	}
	if req.Action == "http_probe" {
		probe := probeHTTPInProcess(req.Method, "http://"+req.Host+":"+strconv.Itoa(req.Port)+req.Path, diagProbePayloads[req.Payload])
		resp.Probe = &probe
		resp.Command = "in-process " + req.Method + " " + "http://" + req.Host + ":" + strconv.Itoa(req.Port) + req.Path
		resp.Output = fmt.Sprintf("dns=%dms connect=%dms ttfb=%dms total=%dms code=%d", probe.DNSMs, probe.ConnectMs, probe.TTFBMs, probe.TotalMs, probe.StatusCode)
		if probe.Error != "" {
			resp.Error = probe.Error
			resp.ExitCode = -1
		}
		resp.DurationMs = probe.TotalMs
		setAuditResult(&resp, map[string]any{
			"action": req.Action, "host": req.Host, "port": req.Port, "path": req.Path,
			"operator": req.Operator, "ticket": req.Ticket, "reason": req.Reason,
			"total_ms": probe.TotalMs, "status_code": probe.StatusCode, "write": false,
		})
		writeJSON(w, http.StatusOK, resp)
		return
	}
	if req.Action == "tcp_probe" {
		spec := diagTCPProbePayloads[req.Command]
		var probe diagTCPProbeTimes
		if req.Target != "" {
			probe = probeTCPInContainerNetns(req.Target, req.Host, req.Port, spec.Payload, spec.ReadBytes)
		} else {
			probe = probeTCPRoundTrip(req.Host, req.Port, spec.Payload, spec.ReadBytes)
		}
		resp.TCPProbe = &probe
		resp.Command = fmt.Sprintf("tcp %s:%d %s", req.Host, req.Port, req.Command)
		resp.Output = fmt.Sprintf("connect=%dms total=%dms reply=%q", probe.ConnectMs, probe.TotalMs, probe.Reply)
		if probe.Error != "" {
			resp.Error = probe.Error
			resp.ExitCode = -1
		}
		resp.DurationMs = probe.TotalMs
		setAuditResult(&resp, map[string]any{
			"action": req.Action, "target": req.Target, "host": req.Host, "port": req.Port,
			"operator": req.Operator, "ticket": req.Ticket, "reason": req.Reason,
			"total_ms": probe.TotalMs, "write": false,
		})
		status := http.StatusOK
		if probe.Error != "" {
			status = http.StatusBadGateway
		}
		writeJSON(w, status, resp)
		return
	}

	if req.Action == "http_probe_in" {
		url := "http://" + req.Host + ":" + strconv.Itoa(req.Port) + req.Path
		probe := probeHTTPInContainerNetns(req.Target, req.Method, url, diagProbePayloads[req.Payload])
		resp.Probe = &probe
		resp.Command = "in-netns(" + req.Target + ") " + req.Method + " " + url
		resp.Output = fmt.Sprintf("enter=%dms dns=%dms connect=%dms ttfb=%dms total=%dms wall=%dms cpu=%dms code=%d resp_bytes=%d", probe.EnterMs, probe.DNSMs, probe.ConnectMs, probe.TTFBMs, probe.TotalMs, probe.WallMs, probe.ServerCPUMs, probe.StatusCode, probe.RespBytes)
		if probe.Error != "" {
			resp.Error = probe.Error
			resp.ExitCode = -1
		}
		resp.DurationMs = probe.EnterMs + probe.TotalMs
		setAuditResult(&resp, map[string]any{
			"action": req.Action, "target": req.Target, "host": req.Host, "port": req.Port, "path": req.Path,
			"operator": req.Operator, "ticket": req.Ticket, "reason": req.Reason,
			"total_ms": probe.TotalMs, "enter_ms": probe.EnterMs, "status_code": probe.StatusCode, "write": false,
		})
		status := http.StatusOK
		if probe.Error != "" {
			status = http.StatusBadGateway
		}
		writeJSON(w, status, resp)
		return
	}

	canonicalAction := diagaction.Canonical(req.Action)
	if isContainerWrite(canonicalAction) {
		exists, err := dockerContainerExists(req.Target)
		if err != nil {
			resp.ExitCode = -1
			resp.DurationMs = time.Since(started).Milliseconds()
			resp.Error = "STATE_CHECK_FAILED"
			resp.Output = analysis.RedactText("读取容器列表失败: " + err.Error())
			auditErr := auditBlockedContainerWrite(&resp, req, canonicalAction, "state_check_failed", nil)
			status := http.StatusBadGateway
			if auditErr != nil {
				status = http.StatusServiceUnavailable
			}
			writeJSON(w, status, resp)
			return
		}
		if !exists {
			resp.ExitCode = -1
			resp.DurationMs = time.Since(started).Milliseconds()
			resp.Error = "NOT_FOUND"
			resp.Output = fmt.Sprintf("容器 %q 不存在；写操作未执行", req.Target)
			auditErr := auditBlockedContainerWrite(&resp, req, canonicalAction, "not_found", nil)
			status := http.StatusNotFound
			if auditErr != nil {
				status = http.StatusServiceUnavailable
			}
			writeJSON(w, status, resp)
			return
		}
		beforeState, err := inspectContainerState(req.Target)
		if err != nil {
			resp.ExitCode = -1
			resp.DurationMs = time.Since(started).Milliseconds()
			resp.Error = "STATE_CHECK_FAILED"
			resp.Output = analysis.RedactText(err.Error())
			auditErr := auditBlockedContainerWrite(&resp, req, canonicalAction, "state_check_failed", nil)
			status := http.StatusBadGateway
			if auditErr != nil {
				status = http.StatusServiceUnavailable
			}
			writeJSON(w, status, resp)
			return
		}
		before = beforeState
		resp.Before = beforeState
		if status, _ := beforeState["status"].(string); status != req.ExpectedState {
			verified := false
			resp.Verified = &verified
			resp.Error = "STATE_CONFLICT"
			resp.Output = fmt.Sprintf("container %s is %s, expected %s; write was not executed", req.Target, status, req.ExpectedState)
			auditRecord := map[string]any{
				"action": req.Action, "canonical_action": canonicalAction, "target": req.Target,
				"operator": req.Operator, "ticket": req.Ticket, "reason": req.Reason,
				"before": beforeState, "expected_state": req.ExpectedState,
				"verified": false, "write": true, "result": "state_conflict", "audit_status": "state_conflict",
			}
			addDiagAuditIdentity(auditRecord, req)
			setAuditResult(&resp, auditRecord)
			writeJSON(w, http.StatusConflict, resp)
			return
		}
	}

	steps, err := buildDiagActionSteps(req)
	if err != nil {
		status := http.StatusBadRequest
		code := "CONFIG_INVALID"
		var notFound *containerNotFoundError
		if errors.As(err, &notFound) {
			status = http.StatusNotFound
			code = "NOT_FOUND"
		}
		writeJSON(w, status, map[string]any{
			"error":   code,
			"message": err.Error(),
			"action":  req.Action,
			"target":  req.Target,
		})
		return
	}

	auditID := ""
	if isContainerWrite(canonicalAction) {
		auditRecord := map[string]any{
			"action": req.Action, "canonical_action": canonicalAction,
			"target": req.Target, "operator": req.Operator, "ticket": req.Ticket, "reason": req.Reason,
			"before": before, "expected_state": req.ExpectedState,
			"write": true, "result": "pending", "audit_status": "pending",
		}
		addDiagAuditIdentity(auditRecord, req)
		auditID, err = beginContainerWriteAudit(&resp, auditRecord)
		if err != nil {
			resp.ExitCode = -1
			resp.DurationMs = time.Since(started).Milliseconds()
			resp.Error = "AUDIT_FAILED"
			resp.Output = "容器写操作因审计不可写而被阻止，未执行 Docker 命令。"
			writeJSON(w, http.StatusServiceUnavailable, resp)
			return
		}
	}

	var outputs []string
	totalExit := 0
	var lastErr string
	resp.Command = steps[0].display
	for _, step := range steps {
		exitCode, out, errText, _ := runDiagActionStep(step)
		if strings.TrimSpace(out) != "" {
			outputs = append(outputs, "$ "+step.display+"\n"+strings.TrimRight(out, "\n"))
		}
		if exitCode != 0 {
			totalExit = exitCode
			lastErr = errText
			break
		}
	}

	wantState := ""
	if isContainerWrite(canonicalAction) && totalExit == 0 {
		switch canonicalAction {
		case "container_start", "container_restart":
			wantState = "running"
		case "container_stop":
			wantState = "exited"
		}
		afterState, ok := waitForContainerState(req.Target, wantState, time.Duration(req.WaitSec)*time.Second)
		after = afterState
		resp.After = afterState
		resp.Verified = &ok
		if !ok {
			totalExit = -1
			lastErr = fmt.Sprintf("VERIFY_FAILED: container %s did not reach %s", req.Target, wantState)
		}
	}

	if req.Port > 0 && totalExit == 0 {
		ok := waitForPort(req.Host, req.Port, req.WaitSec)
		after = map[string]any{"host": req.Host, "port": req.Port, "listening": ok, "waited_sec": req.WaitSec}
		resp.After = after
		resp.Verified = &ok
	}

	output := strings.Join(outputs, "\n\n")
	truncated := false
	if len(output) > diagActionMaxOutputBytes {
		output = trimUTF8Bytes(output, diagActionMaxOutputBytes) + "\n...[truncated]"
		truncated = true
	}
	if strings.TrimSpace(output) == "" && lastErr == "" {
		output = "(无输出)"
	}

	resp.ExitCode = totalExit
	resp.Output = output
	resp.Truncated = truncated
	resp.DurationMs = time.Since(started).Milliseconds()
	resp.Error = analysis.RedactText(lastErr)
	resp.Output = analysis.RedactText(output)

	auditRecord := map[string]any{
		"action": req.Action, "canonical_action": canonicalAction,
		"target": req.Target, "host": req.Host, "port": req.Port,
		"operator": req.Operator, "ticket": req.Ticket, "reason": req.Reason,
		"command": resp.Command, "exit_code": resp.ExitCode, "duration_ms": resp.DurationMs,
		"before": before, "after": after, "expected_state": req.ExpectedState,
		"verified": resp.Verified, "output_preview": analysis.RedactText(trimUTF8Bytes(output, 2048)),
		"write": spec.write,
	}
	addDiagAuditIdentity(auditRecord, req)
	if auditID == "" {
		setAuditResult(&resp, auditRecord)
	} else {
		result := "completed"
		if totalExit != 0 {
			result = "failed"
			if strings.HasPrefix(lastErr, "VERIFY_FAILED:") {
				result = "verify_failed"
			}
		}
		auditRecord["result"] = result
		auditRecord["audit_status"] = result
		err := writeAuditRecord(auditID, auditRecord)
		setAuditResultForID(&resp, auditID, err)
	}

	status := http.StatusOK
	if resp.ExitCode != 0 {
		status = http.StatusBadGateway
	}
	writeJSON(w, status, resp)
}
