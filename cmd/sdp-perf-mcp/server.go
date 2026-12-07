package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"
)

// JSON-RPC 2.0 over MCP. This is intentionally a small, dependency-free
// implementation: the adapter must be trivially auditable, and pulling an MCP
// SDK in would add a moving part whose version could drift from the Manager.
const jsonrpcVersion = "2.0"

const (
	CodeParseError     = -32700
	CodeInvalidRequest = -32600
	CodeMethodNotFound = -32601
	CodeInvalidParams  = -32602
	CodeInternalError  = -32603
)

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}

// ToolDef is the subset of the MCP tool schema this adapter implements.
type ToolDef struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

// ToolResult mirrors MCP's CallToolResult. isError is used for recoverable
// domain failures (contract violation, lease conflict) so the model can read
// the reason instead of seeing a transport error.
type ToolResult struct {
	Content []ToolContent `json:"content"`
	IsError bool          `json:"isError,omitempty"`
}

type ToolContent struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

func textResult(payload any) ToolResult {
	data, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return errorResult("INTERNAL", err.Error())
	}
	return ToolResult{Content: []ToolContent{{Type: "text", Text: string(data)}}}
}

// errorResult carries a machine-readable code, because "it failed" is not
// actionable: a caller must be able to branch on retryable vs blocked.
func errorResult(code, message string) ToolResult {
	return errorResultWith(code, message, nil)
}

// errorResultWith lets a tool override the generic playbook when it knows more
// than the error code does. A diag.action validation failure has nothing to do
// with env.validate, so pointing the caller there would send it down a wrong path.
func errorResultWith(code, message string, actions []string) ToolResult {
	if len(actions) == 0 {
		actions = nextActions(code)
	}
	payload := map[string]any{
		"error":        code,
		"message":      message,
		"retryable":    retryable(code),
		"next_actions": actions,
	}
	data, _ := json.MarshalIndent(payload, "", "  ")
	return ToolResult{Content: []ToolContent{{Type: "text", Text: string(data)}}, IsError: true}
}

// retryable encodes the failure playbook: a busy environment or a dead Manager
// may succeed later, while a contract violation never will.
func retryable(code string) bool {
	switch code {
	case "LEASE_HELD", "MANAGER_UNREACHABLE", "RATE_LIMITED", "AGENT_UNAVAILABLE", "TRANSIENT_NET", "DATA_INVALID":
		return true
	}
	return false
}

// nextActions is the machine-readable half of the failure playbook (design doc
// §8). A bare "it failed" leaves the caller guessing; every code names the
// exact tool calls that resolve or correctly classify the situation, so an
// agent cannot invent a shortcut such as waiting forever on a dead lease.
func nextActions(code string) []string {
	switch code {
	case "LEASE_HELD":
		return []string{
			"run.status --environment <env>: identify the run holding the lease",
			"wait for that run to reach a terminal state and run.finalize it",
			"do NOT start a second run against the same environment",
		}
	case "MANAGER_UNREACHABLE", "TRANSIENT_NET":
		return []string{
			"verify the Manager process and port 60443",
			"retry with backoff (3 attempts); if it still fails, report blocked rather than switching environment",
		}
	case "AGENT_UNAVAILABLE", "AGENT_OFFLINE":
		return []string{
			"agent.list: check agents_missing and last_seen",
			"wait 30s and re-check; if still offline, either reduce the shard set explicitly or report blocked",
			"diag.collect gives Agent reachability without touching the host",
		}
	case "INVALID_SPEC", "INVALID_EVIDENCE":
		return []string{
			"env.validate: locate the exact contract mismatch (ports 10021/10022, ladder, specialty)",
			"fix the spec, then plan.create again — retrying the same input will fail identically",
		}
	case "CONFIG_INVALID", "INVALID_REQUEST":
		return []string{
			"read message: it names the offending field or value",
			"tools/list: compare the arguments against that tool's inputSchema",
			"retrying the identical input will fail identically",
		}
	case "NOT_FOUND":
		return []string{
			"env.list / run.status: confirm the run_id or environment still exists",
			"plan.create if the run was never persisted",
		}
	case "CLEANUP_INCOMPLETE":
		return []string{
			"run.finalize again (it is idempotent)",
			"if pools_failed>0 persists, diag.collect on each Agent and inspect /api/wireguard/pools",
			"do not move to the next environment until pools=0",
		}
	case "RATE_LIMITED":
		return []string{"back off, then retry the same call"}
	}
	return []string{"read message and the run/evidence payload; do not retry blindly"}
}

type ToolFunc func(ctx context.Context, args map[string]any) ToolResult

type Server struct {
	client          *ManagerClient
	tools           map[string]ToolDef
	order           []string
	funcs           map[string]ToolFunc
	containerWrites bool
	mu              sync.Mutex
}

func NewServer(client *ManagerClient) *Server {
	server := &Server{client: client, tools: map[string]ToolDef{}, funcs: map[string]ToolFunc{}}
	server.registerEnvTools()
	server.registerRunTools()
	server.registerEvidenceTools()
	server.registerReportTools()
	server.registerDiagActionTool()
	return server
}

// SetContainerWrites is the global capability gate for state-changing
// container actions. It is deliberately one switch, not an RBAC matrix.
func (s *Server) SetContainerWrites(enabled bool) {
	s.containerWrites = enabled
}

func (s *Server) healthPayload() map[string]any {
	return map[string]any{
		"ok":               true,
		"version":          Version,
		"tools":            len(s.order),
		"container_writes": s.containerWrites,
		"time":             time.Now().UTC().Format(time.RFC3339),
	}
}

// applyToolNameStyle rewrites dotted tool names to underscore form.
//
// Some hosts sanitise dots anyway, and a lossy sanitiser appends a hash suffix
// (DSH renders diag.action as mcp__sdp_perf__diag_action_1c768755b6ed). Doing
// the substitution here keeps the advertised name stable and memorable. Only
// the advertised name changes: nothing else in the codebase keys off it, and
// the alias map keeps dotted names callable so existing callers keep working.
func (s *Server) applyToolNameStyle(style string) error {
	if style == "" || style == "dotted" {
		return nil
	}
	if style != "underscore" {
		return fmt.Errorf("unknown tool name style %q (want dotted or underscore)", style)
	}
	renamed := make(map[string]ToolDef, len(s.tools))
	rewritten := make(map[string]ToolFunc, len(s.funcs))
	order := make([]string, 0, len(s.order))
	for _, name := range s.order {
		alias := strings.ReplaceAll(name, ".", "_")
		if alias != name {
			def := s.tools[name]
			def.Name = alias
			renamed[alias] = def
			rewritten[alias] = s.funcs[name]
			// Keep the original callable so a caller that still holds the
			// dotted name is not silently broken by a config change.
			renamed[name] = s.tools[name]
			rewritten[name] = s.funcs[name]
			order = append(order, alias)
			continue
		}
		renamed[name] = s.tools[name]
		rewritten[name] = s.funcs[name]
		order = append(order, name)
	}
	s.tools, s.funcs, s.order = renamed, rewritten, order
	return nil
}

func (s *Server) register(def ToolDef, fn ToolFunc) {
	s.tools[def.Name] = def
	s.funcs[def.Name] = fn
	s.order = append(s.order, def.Name)
}

func (s *Server) toolList() []ToolDef {
	list := make([]ToolDef, 0, len(s.order))
	for _, name := range s.order {
		list = append(list, s.tools[name])
	}
	return list
}

// ServeStdio reads newline-delimited JSON-RPC from in and writes responses to
// out. Requests are handled sequentially: a performance run is stateful, and
// concurrent tool calls would race on the same run.
func (s *Server) ServeStdio(ctx context.Context, in io.Reader, out io.Writer) error {
	reader := bufio.NewReaderSize(in, 1<<20)
	writer := bufio.NewWriter(out)
	defer writer.Flush()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		default:
		}
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 {
			response := s.HandleMessage(ctx, line)
			if response != nil {
				encoded, marshalErr := json.Marshal(response)
				if marshalErr != nil {
					return marshalErr
				}
				if _, writeErr := writer.Write(append(encoded, '\n')); writeErr != nil {
					return writeErr
				}
				if flushErr := writer.Flush(); flushErr != nil {
					return flushErr
				}
			}
		}
		if err != nil {
			if err == io.EOF {
				return nil
			}
			return err
		}
	}
}

// HandleMessage handles one JSON-RPC message. A notification (no id) yields a
// nil response, as required by the spec.
func (s *Server) HandleMessage(ctx context.Context, raw []byte) *rpcResponse {
	var request rpcRequest
	if err := json.Unmarshal(raw, &request); err != nil {
		return errorResponse(nil, CodeParseError, "invalid JSON: "+err.Error(), nil)
	}
	if request.JSONRPC != jsonrpcVersion {
		return errorResponse(request.ID, CodeInvalidRequest, "jsonrpc must be \"2.0\"", nil)
	}
	if request.Method == "" {
		return errorResponse(request.ID, CodeInvalidRequest, "method is required", nil)
	}

	switch request.Method {
	case "initialize":
		return successResponse(request.ID, map[string]any{
			"protocolVersion": "2024-11-05",
			"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
			"serverInfo":      map[string]any{"name": "sdp-perf-mcp", "version": Version},
		})
	case "notifications/initialized", "initialized":
		return nil
	case "ping":
		return successResponse(request.ID, map[string]any{})
	case "tools/list":
		return successResponse(request.ID, map[string]any{"tools": s.toolList()})
	case "tools/call":
		return s.handleToolCall(ctx, request)
	default:
		return errorResponse(request.ID, CodeMethodNotFound, "unknown method "+request.Method, nil)
	}
}

type callToolParams struct {
	Name      string         `json:"name"`
	Arguments map[string]any `json:"arguments"`
}

func (s *Server) handleToolCall(ctx context.Context, request rpcRequest) *rpcResponse {
	var params callToolParams
	if err := json.Unmarshal(request.Params, &params); err != nil {
		return errorResponse(request.ID, CodeInvalidParams, "invalid params: "+err.Error(), nil)
	}
	fn, ok := s.funcs[params.Name]
	if !ok {
		return errorResponse(request.ID, CodeInvalidParams, "unknown tool "+params.Name, map[string]any{"available": s.order})
	}
	// Unknown arguments are rejected rather than ignored: a misspelt
	// "environment" would otherwise silently run against the default.
	if err := validateArguments(s.tools[params.Name], params.Arguments); err != nil {
		return errorResponse(request.ID, CodeInvalidParams, err.Error(), nil)
	}
	return successResponse(request.ID, fn(ctx, params.Arguments))
}

func validateArguments(def ToolDef, args map[string]any) error {
	properties, _ := def.InputSchema["properties"].(map[string]any)
	required, _ := def.InputSchema["required"].([]string)
	for key := range args {
		if _, known := properties[key]; !known {
			return fmt.Errorf("unknown argument %q for %s", key, def.Name)
		}
	}
	for _, key := range required {
		if value, ok := args[key]; !ok || strings.TrimSpace(fmt.Sprint(value)) == "" {
			return fmt.Errorf("%s requires %q", def.Name, key)
		}
	}
	return nil
}

func successResponse(id json.RawMessage, result any) *rpcResponse {
	return &rpcResponse{JSONRPC: jsonrpcVersion, ID: id, Result: result}
}

func errorResponse(id json.RawMessage, code int, message string, data any) *rpcResponse {
	return &rpcResponse{JSONRPC: jsonrpcVersion, ID: id, Error: &rpcError{Code: code, Message: message, Data: data}}
}
