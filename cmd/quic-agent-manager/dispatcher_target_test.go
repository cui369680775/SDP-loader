package main

import "testing"

func TestFindAgentByTargetRejectsUnknownReverseAgent(t *testing.T) {
	server := &Server{agents: map[string]Agent{
		"agt-known": {ID: "agt-known", BaseURL: "reverse://agt-known", Transport: "reverse"},
	}}

	// A reinstalled Agent keeps serving under a new id; the retired base URL must
	// not resolve to a fabricated ID-less Agent that then fails as "not connected".
	if _, _, found := server.findAgentByTarget("reverse://agt-retired/api/monitor/categraf/status"); found {
		t.Fatal("expected an unknown reverse target to be rejected")
	}

	agent, path, found := server.findAgentByTarget("reverse://agt-known/api/monitor/categraf/status?id=x")
	if !found || agent.ID != "agt-known" {
		t.Fatalf("known reverse target should resolve, got found=%v agent=%q", found, agent.ID)
	}
	if path != "/api/monitor/categraf/status?id=x" {
		t.Fatalf("unexpected request path %q", path)
	}
}

func TestFindAgentByTargetKeepsDirectFallback(t *testing.T) {
	server := &Server{agents: map[string]Agent{}}

	agent, path, found := server.findAgentByTarget("http://192.168.91.201:8080/health")
	if !found || agent.BaseURL != "http://192.168.91.201:8080" || path != "/health" {
		t.Fatalf("direct targets must keep the address fallback, got found=%v agent=%q path=%q", found, agent.BaseURL, path)
	}
}
