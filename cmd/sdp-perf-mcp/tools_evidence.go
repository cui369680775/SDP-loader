package main

import (
	"context"
)

func (s *Server) registerEvidenceTools() {
	s.register(ToolDef{
		Name:        "evidence.get",
		Description: "Read a run's evidence bundle. The verdict is already downgraded to undetermined when data_quality.valid=false, so a green result cannot be claimed from bad data.",
		InputSchema: objectSchema(map[string]any{
			"run_id": map[string]any{"type": "string"},
		}, []string{"run_id"}),
	}, s.evidenceGet)

	s.register(ToolDef{
		Name:        "evidence.upsert",
		Description: "Store a run's evidence bundle. Invalid bundles (wrong ports, invalid verdict, invalid data claiming pass) are rejected rather than written.",
		InputSchema: objectSchema(map[string]any{
			"evidence": map[string]any{"type": "object"},
		}, []string{"evidence"}),
	}, s.evidenceUpsert)

	s.register(ToolDef{
		Name:        "diag.collect",
		Description: "Collect the current diagnosis context: contract, leases, recent runs and Agent reachability. Use it when a run looks stuck before changing anything.",
		InputSchema: objectSchema(map[string]any{}, nil),
	}, s.diagCollect)
}

func (s *Server) evidenceGet(ctx context.Context, args map[string]any) ToolResult {
	var response map[string]any
	if err := s.client.Get(ctx, "/api/runs/evidence", query(map[string]string{"run_id": stringArg(args, "run_id")}), &response); err != nil {
		return apiErrorResult(err)
	}
	return textResult(response)
}

func (s *Server) evidenceUpsert(ctx context.Context, args map[string]any) ToolResult {
	evidence, ok := args["evidence"].(map[string]any)
	if !ok {
		return errorResult("INVALID_EVIDENCE", "evidence must be an object")
	}
	var response map[string]any
	if err := s.client.Post(ctx, "/api/runs/evidence/upsert", evidence, &response); err != nil {
		return apiErrorResult(err)
	}
	return textResult(response)
}

func (s *Server) diagCollect(ctx context.Context, args map[string]any) ToolResult {
	result := map[string]any{}
	var contractPayload map[string]any
	if err := s.client.Get(ctx, "/api/contract", nil, &contractPayload); err != nil {
		result["contract_error"] = err.Error()
	} else {
		result["contract"] = contractPayload
	}
	var leases map[string]any
	if err := s.client.Get(ctx, "/api/runs/lease/list", nil, &leases); err != nil {
		result["lease_error"] = err.Error()
	} else {
		result["leases"] = leases["leases"]
	}
	var runs map[string]any
	if err := s.client.Get(ctx, "/api/runs/status", query(map[string]string{"limit": "10"}), &runs); err != nil {
		result["run_error"] = err.Error()
	} else {
		result["recent_runs"] = runs["runs"]
	}
	var agents map[string]any
	if err := s.client.Get(ctx, "/api/agent/list", nil, &agents); err != nil {
		result["agent_error"] = err.Error()
	} else {
		if raw, ok := agents["agents"].([]any); ok {
			compactRaw := make([]map[string]any, 0, len(raw))
			for _, item := range raw {
				if agent, ok := item.(map[string]any); ok {
					compactRaw = append(compactRaw, agent)
				}
			}
			result["agents"] = compactAgentInventory(compactRaw)
		}
	}
	return textResult(result)
}
