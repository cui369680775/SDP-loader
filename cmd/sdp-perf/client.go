package main

import (
	"bytes"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func newCLIClient(manager string, verbose bool) *cliClient {
	manager = strings.TrimRight(strings.TrimSpace(manager), "/")
	return &cliClient{manager: manager, client: &http.Client{Timeout: 40 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: strings.HasPrefix(manager, "https://")}}}, verbose: verbose} //nolint:gosec // CLI supports test Managers with self-signed TLS.
}

func (c *cliClient) request(method, path string, body any) (map[string]any, error) {
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(data)
	}
	request, err := http.NewRequest(method, c.manager+path, reader)
	if err != nil {
		return nil, err
	}
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := c.client.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(response.Body, 64*1024*1024))
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("Manager HTTP %d: %s", response.StatusCode, strings.TrimSpace(string(data)))
	}
	var result map[string]any
	if len(bytes.TrimSpace(data)) == 0 {
		return map[string]any{}, nil
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return nil, err
	}
	return result, nil
}

func (c *cliClient) health() (map[string]any, error) {
	return c.request(http.MethodGet, "/api/health", nil)
}

func (c *cliClient) listAgents() ([]agentRecord, error) {
	data, err := c.request(http.MethodGet, "/api/agent/list", nil)
	if err != nil {
		return nil, err
	}
	raw, _ := json.Marshal(data["agents"])
	var agents []agentRecord
	if err := json.Unmarshal(raw, &agents); err != nil {
		return nil, err
	}
	return agents, nil
}

func (c *cliClient) ensureLocalAgent() (agentRecord, error) {
	data, err := c.request(http.MethodPost, "/api/local-agent/ensure", map[string]any{})
	if err != nil {
		return agentRecord{}, err
	}
	base := stringValue(data["base_url"])
	if base == "" {
		return agentRecord{}, errors.New("Manager did not return local Agent URL")
	}
	return agentRecord{ID: "local", BaseURL: base, Status: "online", Transport: "direct"}, nil
}

func (c *cliClient) proxy(agent agentRecord, path, method string, body any) (map[string]any, error) {
	data := []byte{}
	if body != nil {
		data = mustJSON(body)
	}
	proxyBody := map[string]any{"target_url": strings.TrimRight(agent.BaseURL, "/") + path, "method": method, "headers": map[string]string{"Content-Type": "application/json"}, "body": string(data)}
	return c.request(http.MethodPost, "/api/agent/proxy", proxyBody)
}

func (c *cliClient) proxyAgent(job cliJob, path, method string, body any) (map[string]any, error) {
	return c.proxy(agentRecord{ID: job.AgentID, BaseURL: job.BaseURL, Status: "online"}, path, method, body)
}

func waitRun(client *cliClient, run *cliRun, resultDir string, timeout time.Duration, output io.Writer) (int, error) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		code, err := pollRunOnce(client, run, output)
		if err != nil {
			return code, err
		}
		if run.Status == "done" || run.Status == "failed" || run.Status == "stopped" {
			_ = saveRun(resultDir, *run)
			return code, nil
		}
		_ = saveRun(resultDir, *run)
		time.Sleep(time.Second)
	}
	run.Status = "inconclusive"
	_ = saveRun(resultDir, *run)
	return 3, fmt.Errorf("run %s did not reach a terminal state before timeout", run.RunID)
}

func pollRunOnce(client *cliClient, run *cliRun, output io.Writer) (int, error) {
	allDone, anyFailed, infraFailed := true, false, false
	for index := range run.Jobs {
		job := &run.Jobs[index]
		if job.JobID == "" {
			anyFailed = true
			infraFailed = true
			continue
		}
		data, err := client.proxyAgent(*job, "/api/mixed/"+job.JobID+"/status?log_tail=0", http.MethodGet, nil)
		if err != nil {
			job.Error = err.Error()
			anyFailed = true
			infraFailed = true
			continue
		}
		job.Status = stringValue(data["status"])
		if job.Status == "" {
			job.Status = "unknown"
		}
		if job.Status != "done" && job.Status != "failed" && job.Status != "stopped" {
			allDone = false
		}
		if job.Status == "failed" {
			anyFailed = true
		}
	}
	if allDone {
		run.FinishedAt = time.Now()
		if infraFailed {
			run.Status = "inconclusive"
			return 3, nil
		}
		if anyFailed {
			run.Status = "failed"
			return 2, nil
		}
		run.Status = "done"
		return 0, nil
	}
	_, _ = fmt.Fprintf(output, "status=%s jobs=%d running\n", run.Status, len(run.Jobs))
	return 0, nil
}

func saveRun(resultDir string, run cliRun) error {
	return os.WriteFile(filepath.Join(resultDir, "run.json"), mustJSON(run), 0o644)
}

func loadRun(resultDir string) (cliRun, error) {
	data, err := os.ReadFile(filepath.Join(resultDir, "run.json"))
	if err != nil {
		return cliRun{}, err
	}
	var run cliRun
	if err := json.Unmarshal(data, &run); err != nil {
		return cliRun{}, err
	}
	return run, nil
}

func resolveRunDir(value string) string {
	if _, err := os.Stat(filepath.Join(value, "run.json")); err == nil {
		return value
	}
	return filepath.Join("results", value)
}

func writeReport(resultDir, reportDir string, run cliRun) error {
	if err := os.MkdirAll(reportDir, 0o755); err != nil {
		return err
	}
	data := map[string]any{"run": run, "generated_at": time.Now().Format(time.RFC3339), "result_dir": resultDir}
	if err := os.WriteFile(filepath.Join(reportDir, "report.json"), mustJSON(data), 0o644); err != nil {
		return err
	}
	const reportTemplate = `<!doctype html><meta charset="utf-8"><title>SDP pressure report</title><h1>{{.Run.Plan.Metadata.Name}}</h1><p>状态：{{.Run.Status}}</p><p>运行 ID：{{.Run.RunID}}</p><table border="1" cellspacing="0" cellpadding="6"><tr><th>Agent</th><th>Job</th><th>状态</th><th>错误</th></tr>{{range .Run.Jobs}}<tr><td>{{.AgentID}}</td><td>{{.JobID}}</td><td>{{.Status}}</td><td>{{.Error}}</td></tr>{{end}}</table>`
	file, err := os.Create(filepath.Join(reportDir, "report.html"))
	if err != nil {
		return err
	}
	defer file.Close()
	return template.Must(template.New("report").Parse(reportTemplate)).Execute(file, data)
}
