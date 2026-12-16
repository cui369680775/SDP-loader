package main

import (
	"crypto/subtle"
	"net/http"
	"strings"

	"quic-loader/internal/apierr"
)

func writeAgentAPIError(w http.ResponseWriter, r *http.Request, err *apierr.Error) {
	normalized := err.Normalize(r, "quic-remote-agent", "")
	writeJSON(w, normalized.HTTPStatus, normalized)
}

func writeAgentMethodNotAllowed(w http.ResponseWriter, r *http.Request, allowed ...string) {
	allowedText := strings.Join(allowed, "/")
	writeAgentAPIError(w, r, apierr.New(http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "validation", "该接口不支持当前 HTTP 方法").
		WithCause("收到了 "+r.Method+" 请求，但接口仅支持 "+allowedText).
		WithHint("改用 "+allowedText+" 请求，并确认请求路径正确").
		WithDetails(map[string]any{"method": r.Method, "allowed": allowed}))
}

func writeAgentAuthError(w http.ResponseWriter, r *http.Request, code, cause string) {
	writeAgentAPIError(w, r, apierr.New(http.StatusUnauthorized, code, "auth", "Agent 身份校验失败").
		WithWhere(apierr.Where{Component: "agent.token_guard", Target: r.Host}).
		WithCause(cause).
		WithHint(
			"确认请求头使用 X-Agent-Token（不要使用 Authorization: Bearer、query 参数或请求体字段）",
			"检查 Agent 配置文件（agent.yaml）中的 manager.auth_token / manager.enrollment_token 与调用方是否一致",
			"通过 Manager 调用时确认 Manager 保存的 Token 与 Agent 当前 Token 一致；本机节点请检查 60442 端口进程是否由当前 Manager 拉起",
		).
		WithDetails(map[string]any{"header": "X-Agent-Token"}))
}

func writeSeedConfigInputError(w http.ResponseWriter, r *http.Request, req SeedStartRequest, err error) {
	cause := err.Error()
	switch {
	case strings.Contains(cause, "empty input"):
		writeAgentAPIError(w, r, apierr.New(http.StatusBadRequest, "VALIDATION_REQUIRED", "validation", "缺少铺底任务配置输入").
			WithWhere(apierr.Where{Component: "seed.start", Field: "config_content/config_path"}).
			WithCause("config_content 和 config_path 同时为空，无法生成 seed-config.json").
			WithHint("在请求体提供 config_content（JSON 字符串），或提供 Agent 可访问的 config_path 文件路径").
			WithDetails(map[string]any{"fields": []string{"config_content", "config_path"}}))
	case strings.Contains(cause, "input file is empty"):
		writeAgentAPIError(w, r, apierr.New(http.StatusBadRequest, "VALIDATION_EMPTY_FILE", "validation", "铺底配置文件内容为空").
			WithWhere(apierr.Where{Component: "seed.start", Field: "config_path"}).
			WithCause("config_path 指向的文件为空："+strings.TrimSpace(req.ConfigPath)).
			WithHint("检查 config_path 是否指向正确的铺底配置 JSON 文件，或改为直接传递 config_content").
			WithDetails(map[string]any{"field": "config_path", "config_path": strings.TrimSpace(req.ConfigPath)}))
	default:
		writeAgentAPIError(w, r, apierr.New(http.StatusBadRequest, "SEED_CONFIG_UNREADABLE", "validation", "读取铺底配置失败").
			WithWhere(apierr.Where{Component: "seed.start", Field: "config_path"}).
			WithCause(cause).
			WithHint("确认 config_path 指向的文件在 Agent 所在主机可读，或改用 config_content 直接传入配置内容").
			WithDetails(map[string]any{"field": "config_path", "config_path": strings.TrimSpace(req.ConfigPath), "config_name": strings.TrimSpace(req.ConfigName)}))
	}
}

func writeAgentJSONSyntaxError(w http.ResponseWriter, r *http.Request, component string, err error) {
	writeAgentAPIError(w, r, apierr.New(http.StatusBadRequest, "VALIDATION_JSON_SYNTAX", "validation", "请求体不是合法 JSON").
		WithWhere(apierr.Where{Component: component, Field: "body"}).
		WithCause(err.Error()).
		WithHint("检查请求体是否为合法 JSON，并对照接口字段名与类型").
		WithDetails(map[string]any{"field": "body"}))
}

func writeAgentInputValidationError(w http.ResponseWriter, r *http.Request, component string, err error) {
	cause := strings.TrimSpace(err.Error())
	field, code, hint := classifyAgentValidationError(cause)
	writeAgentAPIError(w, r, apierr.New(http.StatusBadRequest, code, "validation", "请求参数校验失败").
		WithWhere(apierr.Where{Component: component, Field: field}).
		WithCause(cause).
		WithHint(hint).
		WithDetails(map[string]any{"field": field}))
}

func classifyAgentValidationError(cause string) (field, code, hint string) {
	lower := strings.ToLower(cause)
	switch {
	case strings.Contains(lower, "host is required"):
		return "host", "VALIDATION_REQUIRED", "在请求体提供 host（被测业务地址）"
	case strings.Contains(lower, "server is required"):
		return "server", "VALIDATION_REQUIRED", "在请求体提供 server（iperf3 服务端地址）"
	case strings.Contains(lower, "port must be > 0"):
		return "port", "VALIDATION_RANGE", "将 port 设为 1-65535 范围内的整数"
	case strings.Contains(lower, "csv_content or csv_path is required"):
		return "csv_content/csv_path", "VALIDATION_REQUIRED", "提供 csv_content（CSV 内容）或 csv_path（Agent 可访问的 CSV 文件路径）"
	case strings.Contains(lower, "scenario_content or scenario_path is required"):
		return "scenario_content/scenario_path", "VALIDATION_REQUIRED", "提供 scenario_content（场景 JSON 字符串）或 scenario_path（Agent 可访问的场景文件路径）"
	case strings.Contains(lower, "concurrency must be > 0"):
		return "concurrency", "VALIDATION_RANGE", "将 concurrency 设为大于 0 的整数"
	case strings.Contains(lower, "iterations must be >= 0"):
		return "iterations", "VALIDATION_RANGE", "将 iterations 设为大于等于 0 的整数"
	case strings.Contains(lower, "rps must be >= 0"):
		return "rps", "VALIDATION_RANGE", "将 rps 设为大于等于 0 的数值"
	case strings.Contains(lower, "duration invalid"):
		return "duration", "VALIDATION_FORMAT", "duration 使用 Go 时长格式，例如 60s、5m、1h"
	case strings.Contains(lower, "timeout invalid"):
		return "timeout", "VALIDATION_FORMAT", "timeout 使用 Go 时长格式，例如 10s、500ms"
	case strings.Contains(lower, "wireguard_key_strategy must"):
		return "wireguard_key_strategy", "VALIDATION_RANGE", "wireguard_key_strategy 只能是 static、per_user 或 per_worker"
	case strings.Contains(lower, "run_mode must"):
		return "run_mode", "VALIDATION_RANGE", "run_mode 只能是 validation 或 load"
	case strings.Contains(lower, "connection_mode must"):
		return "connection_mode", "VALIDATION_RANGE", "connection_mode 只能是 request 或 hold_open"
	case strings.Contains(lower, "protocol must"):
		return "protocol", "VALIDATION_RANGE", "protocol 只能是 tcp 或 udp"
	case strings.Contains(lower, "url is required"):
		return "url", "VALIDATION_REQUIRED", "在请求体提供目标 URL"
	case strings.Contains(lower, "url invalid"):
		return "url", "VALIDATION_FORMAT", "提供合法的 http/https URL"
	case strings.Contains(lower, "method must"):
		return "method", "VALIDATION_RANGE", "method 只能是 GET、POST、PUT 或 DELETE"
	default:
		return "", "VALIDATION_INVALID", "对照接口请求字段与取值范围检查本次提交的配置"
	}
}

// agentTokenRejected validates the request against the Agent's current token.
// It writes a structured 401 and returns true when the caller should stop.
func agentTokenRejected(w http.ResponseWriter, r *http.Request, server *Server) bool {
	token := strings.TrimSpace(server.currentAuthToken())
	if token == "" || r.Method == http.MethodOptions {
		return false
	}
	presented := strings.TrimSpace(r.Header.Get("X-Agent-Token"))
	if presented == "" {
		writeAgentAuthError(w, r, "AUTH_TOKEN_MISSING", "Agent 已启用 Token 校验，但请求头 X-Agent-Token 缺失或为空")
		return true
	}
	if subtle.ConstantTimeCompare([]byte(presented), []byte(token)) != 1 {
		writeAgentAuthError(w, r, "AUTH_TOKEN_INVALID", "X-Agent-Token 与当前 Agent 进程加载的 Token 不一致")
		return true
	}
	return false
}
