package main

import "testing"

func TestFindAgentByTargetRejectsUnknownReverseAgent(t *testing.T) {
	server := &Server{agents: map[string]Agent{
		"agt-known": {ID: "agt-known", BaseURL: "reverse://agt-known", Transport: "reverse"},
	}}

	// A reinstalled Agent keeps serving under a new id; the retired base URL must
	// not resolve to a fabricated ID-less Agent that then fails as "not connected".
	if _, _, found := server.findAgentByTarget("reverse://agt-retired/api/monitor/categraf/status", true); found {
		t.Fatal("expected an unknown reverse target to be rejected")
	}

	agent, path, found := server.findAgentByTarget("reverse://agt-known/api/monitor/categraf/status?id=x", true)
	if !found || agent.ID != "agt-known" {
		t.Fatalf("known reverse target should resolve, got found=%v agent=%q", found, agent.ID)
	}
	if path != "/api/monitor/categraf/status?id=x" {
		t.Fatalf("unexpected request path %q", path)
	}
}

func TestFindAgentByTargetKeepsDirectFallback(t *testing.T) {
	server := &Server{agents: map[string]Agent{}}

	agent, path, found := server.findAgentByTarget("http://192.168.91.201:8080/health", true)
	if !found || agent.BaseURL != "http://192.168.91.201:8080" || path != "/health" {
		t.Fatalf("direct targets must keep the address fallback, got found=%v agent=%q path=%q", found, agent.BaseURL, path)
	}

	// Remote web callers must not be able to drive the Manager into fetching an
	// arbitrary intranet address.
	if _, _, found := server.findAgentByTarget("http://192.168.91.201:8080/health", false); found {
		t.Fatal("unregistered direct targets must be rejected for remote callers")
	}
}

func TestFindAgentByTargetAllowsLocalAgent(t *testing.T) {
	server := &Server{agents: map[string]Agent{}, localAgentURL: "http://127.0.0.1:18080", localAgentToken: "local-token"}
	agent, path, found := server.findAgentByTarget("http://127.0.0.1:18080/api/run/x/status", false)
	if !found || agent.ID != LocalAgentID || path != "/api/run/x/status" {
		t.Fatalf("local Agent target must resolve, got found=%v agent=%q path=%q", found, agent.ID, path)
	}
	if agent.AuthToken != "local-token" {
		t.Fatalf("local Agent target must carry the Manager-managed token, got %q", agent.AuthToken)
	}
}
