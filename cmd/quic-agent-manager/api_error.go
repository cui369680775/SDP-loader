package main

import (
	"net/http"
	"strings"

	"quic-loader/internal/apierr"
)

func writeManagerAPIError(w http.ResponseWriter, r *http.Request, err *apierr.Error) {
	normalized := err.Normalize(r, "quic-agent-manager", "")
	writeJSONStatus(w, normalized.HTTPStatus, normalized)
}

func writeManagerMethodNotAllowed(w http.ResponseWriter, r *http.Request, allowed ...string) {
	allowedText := strings.Join(allowed, "/")
	writeManagerAPIError(w, r, apierr.New(http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "validation", "该接口不支持当前 HTTP 方法").
		WithCause("收到了 "+r.Method+" 请求，但接口仅支持 "+allowedText).
		WithHint("改用 "+allowedText+" 请求，并确认请求路径正确").
		WithDetails(map[string]any{"method": r.Method, "allowed": allowed}))
}

func writeManagerValidationError(w http.ResponseWriter, r *http.Request, code, field, message, cause string, hints ...string) {
	writeManagerAPIError(w, r, apierr.New(http.StatusBadRequest, code, "validation", message).
		WithWhere(apierr.Where{Field: field}).
		WithCause(cause).
		WithHint(hints...).
		WithDetails(map[string]any{"field": field}))
}

func agentDispatchError(r *http.Request, agent Agent, targetURL string, err error) *apierr.Error {
	lower := strings.ToLower(err.Error())
	status := http.StatusBadGateway
	code := "AGENT_PROXY_FAILED"
	message := "Manager 转发请求到 Agent 失败"
	hints := []string{
		"确认目标 Agent 在线且 Manager 可访问其地址（防火墙/端口/反向通道）",
		"如为本机节点，检查 60442 端口进程是否由当前 Manager 拉起，并确认 Agent Token 一致",
		"查看 Manager 与 Agent 日志中的同一 request_id 以定位网络或协议错误",
	}
	switch {
	case strings.Contains(lower, "not connected"):
		status = http.StatusServiceUnavailable
		code = "REVERSE_AGENT_NOT_CONNECTED"
		message = "反向 Agent 当前未连接"
		hints = []string{
			"在终端管理确认该 Agent 状态为在线；如为离线，检查 Agent 到 Manager 的 Outbound 网络与反向通道凭据",
			"重装或迁移过的节点需要重新 enrollment，旧 Agent ID/凭据会失效",
			"如节点已恢复但仍显示离线，可在终端管理执行“恢复连接/刷新”后重试",
		}
	case strings.Contains(lower, "timed out") || strings.Contains(lower, "timeout") || strings.Contains(lower, "deadline exceeded"):
		status = http.StatusGatewayTimeout
		code = "AGENT_REQUEST_TIMEOUT"
		message = "等待 Agent 响应超时"
		hints = []string{
			"确认 Agent 进程和节点资源正常，且命令未在队列中积压",
			"检查 Manager 到 Agent 的网络延迟/中断情况；超时任务可能已在 Agent 侧执行，请先确认任务状态再决定是否重试",
		}
	case strings.Contains(lower, "connection refused") || strings.Contains(lower, "no route to host") || strings.Contains(lower, "dial tcp"):
		status = http.StatusBadGateway
		code = "AGENT_UNREACHABLE"
		message = "Manager 无法连接到 Agent"
		hints = []string{
			"确认 Agent 服务正在监听配置的端口，且 Manager 所在主机可访问该地址",
			"检查防火墙/安全组和 Agent 监听地址（-listen）是否正确",
			"如为本机节点，确认 60442 端口未被旧进程占用或被其他软件占用",
		}
	}
	where := apierr.Where{Component: "agent.proxy", Target: targetURL}
	if r != nil {
		where.Endpoint = strings.TrimSpace(r.Method + " " + r.URL.Path)
	}
	return apierr.New(status, code, "upstream", message).
		WithWhere(where).
		WithCause(err.Error()).
		WithHint(hints...).
		WithRetryable(true).
		WithDetails(map[string]any{
			"agent_id":   agent.ID,
			"agent_name": agent.Name,
			"transport":  agent.Transport,
			"base_url":   agent.BaseURL,
		})
}
