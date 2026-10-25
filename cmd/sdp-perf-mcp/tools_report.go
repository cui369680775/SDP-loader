package main

import (
	"context"
)

func (s *Server) registerReportTools() {
	s.register(ToolDef{
		Name:        "report.build",
		Description: "Build a .docx comparison report from finalized runs' evidence bundles. Refuses dirty or unfinalized runs and runs without evidence, so the report cannot contain unknown-state numbers.",
		InputSchema: objectSchema(map[string]any{
			"run_ids":   map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Finalized run ids, one per environment"},
			"title":     map[string]any{"type": "string"},
			"file_name": map[string]any{"type": "string"},
			"actor":     map[string]any{"type": "string"},
		}, []string{"run_ids"}),
	}, s.reportBuild)

	s.register(ToolDef{
		Name:        "matrix.create",
		Description: "Register a serial comparison walk over environments (default 103 -> 104 -> 27, always normalised to contract order). Does not start load.",
		InputSchema: objectSchema(map[string]any{
			"spec":         map[string]any{"type": "object", "description": "TestSpec; environmentRef is overridden per step"},
			"environments": map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
			"cooldown_sec": map[string]any{"type": "integer", "description": "Gap between environments; minimum 30, default 120"},
			"title":        map[string]any{"type": "string"},
			"matrix_id":    map[string]any{"type": "string"},
			"actor":        map[string]any{"type": "string"},
		}, []string{"spec"}),
	}, s.matrixCreate)

	s.register(ToolDef{
		Name:        "matrix.apply",
		Description: "Start the serial walk. Each step is plan -> apply -> wait for settle -> finalize, with a cooldown between environments; the docx report is built at the end.",
		InputSchema: objectSchema(map[string]any{
			"matrix_id": map[string]any{"type": "string"},
			"actor":     map[string]any{"type": "string"},
		}, []string{"matrix_id"}),
	}, s.matrixApply)

	s.register(ToolDef{
		Name:        "matrix.status",
		Description: "Read one matrix (current environment, completed run ids, report path) or list recent matrices.",
		InputSchema: objectSchema(map[string]any{
			"matrix_id": map[string]any{"type": "string"},
		}, nil),
	}, s.matrixStatus)

	s.register(ToolDef{
		Name:        "matrix.stop",
		Description: "Stop a running matrix. The in-flight run is stopped and finalized before returning, so no client pool leaks into the next environment.",
		InputSchema: objectSchema(map[string]any{
			"matrix_id": map[string]any{"type": "string"},
			"reason":    map[string]any{"type": "string"},
			"actor":     map[string]any{"type": "string"},
		}, []string{"matrix_id", "reason"}),
	}, s.matrixStop)
}

func (s *Server) reportBuild(ctx context.Context, args map[string]any) ToolResult {
	runIDs, ok := args["run_ids"].([]any)
	if !ok || len(runIDs) == 0 {
		return errorResult("INVALID_REQUEST", "run_ids must be a non-empty array")
	}
	payload := map[string]any{
		"run_ids": runIDs,
		"title":   stringArg(args, "title"),
		"actor":   defaultActor(args, "agent"),
	}
	if name := stringArg(args, "file_name"); name != "" {
		payload["file_name"] = name
	}
	var response map[string]any
	if err := s.client.Post(ctx, "/api/reports/build", payload, &response); err != nil {
		return apiErrorResult(err)
	}
	return textResult(response)
}

func (s *Server) matrixCreate(ctx context.Context, args map[string]any) ToolResult {
	spec, ok := args["spec"].(map[string]any)
	if !ok {
		return errorResult("INVALID_SPEC", "spec must be an object")
	}
	payload := map[string]any{
		"spec":  spec,
		"actor": defaultActor(args, "agent"),
	}
	if environments, ok := args["environments"].([]any); ok && len(environments) > 0 {
		payload["environments"] = environments
	}
	if cooldown := intArg(args, "cooldown_sec", 0); cooldown > 0 {
		payload["cooldown_sec"] = cooldown
	}
	if title := stringArg(args, "title"); title != "" {
		payload["title"] = title
	}
	if id := stringArg(args, "matrix_id"); id != "" {
		payload["matrix_id"] = id
	}
	var response map[string]any
	if err := s.client.Post(ctx, "/api/matrices", payload, &response); err != nil {
		return apiErrorResult(err)
	}
	return textResult(response)
}

func (s *Server) matrixApply(ctx context.Context, args map[string]any) ToolResult {
	var response map[string]any
	if err := s.client.Post(ctx, "/api/matrices/apply", map[string]any{
		"matrix_id": stringArg(args, "matrix_id"),
		"actor":     defaultActor(args, "agent"),
	}, &response); err != nil {
		return apiErrorResult(err)
	}
	return textResult(response)
}

func (s *Server) matrixStatus(ctx context.Context, args map[string]any) ToolResult {
	values := query(map[string]string{"matrix_id": stringArg(args, "matrix_id")})
	var response map[string]any
	if err := s.client.Get(ctx, "/api/matrices/status", values, &response); err != nil {
		return apiErrorResult(err)
	}
	return textResult(response)
}

func (s *Server) matrixStop(ctx context.Context, args map[string]any) ToolResult {
	var response map[string]any
	if err := s.client.Post(ctx, "/api/matrices/stop", map[string]any{
		"matrix_id": stringArg(args, "matrix_id"),
		"reason":    stringArg(args, "reason"),
		"actor":     defaultActor(args, "agent"),
	}, &response); err != nil {
		return apiErrorResult(err)
	}
	return textResult(response)
}
