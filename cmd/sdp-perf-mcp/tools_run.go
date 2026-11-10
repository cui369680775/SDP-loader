package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
)

func (s *Server) registerRunTools() {
	s.register(ToolDef{
		Name:        "plan.create",
		Description: "Freeze a TestSpec and compute the weighted Agent split. Returns the plan without starting load. Re-submitting the same spec+environment+specialty returns the same run (duplicate=true) instead of starting a second load.",
		InputSchema: objectSchema(map[string]any{
			"spec":            map[string]any{"type": "object", "description": "TestSpec document (apiVersion sdp-perf/v1)"},
			"environment":     map[string]any{"type": "string", "description": "Environment id or host returned by env_list; overrides spec.environmentRef"},
			"specialty":       map[string]any{"type": "string"},
			"actor":           map[string]any{"type": "string"},
			"idempotency_key": map[string]any{"type": "string", "description": "Optional explicit run id"},
			"agents": map[string]any{
				"type":        "array",
				"description": "Optional explicit Agent list; omit to use every online load Agent",
				"items": map[string]any{"type": "object", "properties": map[string]any{
					"id":     map[string]any{"type": "string"},
					"host":   map[string]any{"type": "string"},
					"weight": map[string]any{"type": "number"},
				}},
			},
		}, []string{"spec"}),
	}, s.planCreate)

	s.register(ToolDef{
		Name:        "run.apply",
		Description: "Start a planned run: acquires the environment lease, dispatches one shard per Agent, then moves to running. Refuses if the environment is already leased.",
		InputSchema: objectSchema(map[string]any{
			"run_id": map[string]any{"type": "string"},
			"actor":  map[string]any{"type": "string"},
		}, []string{"run_id"}),
	}, s.runApply)

	s.register(ToolDef{
		Name:        "run.status",
		Description: "Read one run (with dirty flag) or list recent runs. dirty=true means the run ended without finalize and must not be reported.",
		InputSchema: objectSchema(map[string]any{
			"run_id":      map[string]any{"type": "string"},
			"environment": map[string]any{"type": "string"},
			"limit":       map[string]any{"type": "integer"},
		}, nil),
	}, s.runStatus)

	s.register(ToolDef{
		Name:        "run.watch",
		Description: "Cursor long-poll over a run's event stream. Returns new events, or an empty batch when the wait budget expires. Stop watching when settled=true, then finalize.",
		InputSchema: objectSchema(map[string]any{
			"run_id":     map[string]any{"type": "string"},
			"cursor":     map[string]any{"type": "integer", "description": "Last seq already seen; start at 0"},
			"timeout_ms": map[string]any{"type": "integer", "description": "Wait budget, capped at 60000"},
		}, []string{"run_id"}),
	}, s.runWatch)

	s.register(ToolDef{
		Name:        "run.stop",
		Description: "Stop a run. A reason is mandatory because it becomes the recorded stop cause (e.g. \"CPU above 90% for 3 samples\"). Stopping does not clean up; call run.finalize next.",
		InputSchema: objectSchema(map[string]any{
			"run_id": map[string]any{"type": "string"},
			"reason": map[string]any{"type": "string"},
			"actor":  map[string]any{"type": "string"},
		}, []string{"run_id", "reason"}),
	}, s.runStop)

	s.register(ToolDef{
		Name:        "run.finalize",
		Description: "Clean up a settled run: release every WireGuard pool on every Agent, stop the Mock listener, release the environment lease. Safe to call twice. A run is not reportable until this succeeds.",
		InputSchema: objectSchema(map[string]any{
			"run_id": map[string]any{"type": "string"},
			"actor":  map[string]any{"type": "string"},
		}, []string{"run_id"}),
	}, s.runFinalize)
}

func (s *Server) planCreate(ctx context.Context, args map[string]any) ToolResult {
	spec, ok := args["spec"].(map[string]any)
	if !ok {
		return errorResult("INVALID_SPEC", "spec must be an object")
	}
	payload := map[string]any{
		"spec":        spec,
		"environment": stringArg(args, "environment"),
		"specialty":   stringArg(args, "specialty"),
		"actor":       defaultActor(args, "agent"),
	}
	if key := stringArg(args, "idempotency_key"); key != "" {
		payload["idempotency_key"] = key
	}
	if agents, ok := args["agents"].([]any); ok && len(agents) > 0 {
		payload["agents"] = agents
	}
	var response map[string]any
	if err := s.client.Post(ctx, "/api/runs", payload, &response); err != nil {
		return apiErrorResult(err)
	}
	return textResult(response)
}

func (s *Server) runApply(ctx context.Context, args map[string]any) ToolResult {
	var response map[string]any
	err := s.client.Post(ctx, "/api/runs/apply", map[string]any{
		"run_id": stringArg(args, "run_id"),
		"actor":  defaultActor(args, "agent"),
	}, &response)
	if err != nil {
		return apiErrorResult(err)
	}
	return textResult(response)
}

func (s *Server) runStatus(ctx context.Context, args map[string]any) ToolResult {
	values := query(map[string]string{
		"run_id":      stringArg(args, "run_id"),
		"environment": stringArg(args, "environment"),
	})
	if limit := intArg(args, "limit", 0); limit > 0 {
		values.Set("limit", fmt.Sprint(limit))
	}
	var response map[string]any
	if err := s.client.Get(ctx, "/api/runs/status", values, &response); err != nil {
		return apiErrorResult(err)
	}
	return textResult(response)
}

func (s *Server) runWatch(ctx context.Context, args map[string]any) ToolResult {
	values := query(map[string]string{
		"run_id": stringArg(args, "run_id"),
		"cursor": fmt.Sprint(intArg(args, "cursor", 0)),
	})
	if timeout := intArg(args, "timeout_ms", 0); timeout > 0 {
		values.Set("timeout_ms", fmt.Sprint(timeout))
	}
	response, err := s.client.Watch(ctx, values)
	if err != nil {
		return apiErrorResult(err)
	}
	return textResult(response)
}

func (s *Server) runStop(ctx context.Context, args map[string]any) ToolResult {
	var response map[string]any
	err := s.client.Post(ctx, "/api/runs/stop", map[string]any{
		"run_id": stringArg(args, "run_id"),
		"reason": stringArg(args, "reason"),
		"actor":  defaultActor(args, "agent"),
	}, &response)
	if err != nil {
		return apiErrorResult(err)
	}
	return textResult(response)
}

func (s *Server) runFinalize(ctx context.Context, args map[string]any) ToolResult {
	var response map[string]any
	err := s.client.Post(ctx, "/api/runs/finalize", map[string]any{
		"run_id": stringArg(args, "run_id"),
		"actor":  defaultActor(args, "agent"),
	}, &response)
	if err != nil {
		return apiErrorResult(err)
	}
	// A finalize that "succeeded" while pools failed is not clean. Say so
	// instead of returning a green result.
	if finalize, ok := response["finalize"].(map[string]any); ok {
		if failed, _ := finalize["pools_failed"].(float64); failed > 0 {
			return errorResult("CLEANUP_INCOMPLETE", fmt.Sprintf("pools_failed=%v; the next environment would inherit clients", failed))
		}
	}
	return textResult(response)
}

func defaultActor(args map[string]any, fallback string) string {
	if actor := stringArg(args, "actor"); actor != "" {
		return actor
	}
	return fallback
}

// apiErrorResult maps the Manager's HTTP error onto the same closed codes the
// playbook uses, so a caller never has to parse English prose.
func apiErrorResult(err error) ToolResult {
	var apiErr *APIError
	if errors.As(err, &apiErr) {
		code := apiErr.Code
		if code == "" {
			switch apiErr.Status {
			case 404:
				code = "NOT_FOUND"
			case 409:
				code = "LEASE_HELD"
			case 503:
				code = "AGENT_UNAVAILABLE"
			default:
				code = "INVALID_REQUEST"
			}
		}
		return errorResult(code, apiErr.Message)
	}
	return errorResult("INTERNAL", err.Error())
}

// rawJSON is a helper for tests that need to inspect the exact spec the
// Manager would receive.
func rawJSON(value any) json.RawMessage {
	data, _ := json.Marshal(value)
	return data
}
