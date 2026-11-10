package main

// AI, history, local-runtime and health routes.
//
// The AI surface (assessment, LLM config, built-in assistant, MCP), the run
// history store, local runtime control and the health probe. They share the
// loopback-only guard (rejectRemoteAnalysis), so they are registered together.
//
// Registration only: these functions exist so that adding an endpoint does not
// mean editing main.go, which also carries process wiring and shared helpers.

import "net/http"

func (s *Server) registerAnalysisRoutes() {
	http.HandleFunc("/api/health", s.handleHealth)
	http.HandleFunc("/api/assessment/evaluate", s.handleAssessmentEvaluate)
	http.HandleFunc("/api/analysis/llm", s.handleAnalysisLLM)
	http.HandleFunc("/api/analysis/config", s.handleAnalysisConfig)
	http.HandleFunc("/api/analysis/test", s.handleAnalysisTest)
	http.HandleFunc("/api/analysis/report/section", s.handleAnalysisReportSection)
	http.HandleFunc("/api/analysis/report/export", s.handleAnalysisReportExport)
	http.HandleFunc("/api/analysis/diag/start", s.handleAnalysisDiagStart)
	http.HandleFunc("/api/analysis/diag/authorize", s.handleAnalysisDiagAuthorize)
	http.HandleFunc("/api/analysis/mcp", s.handleMCPStatus)
	http.HandleFunc("/api/analysis/mcp/token", s.handleMCPToken)
	http.HandleFunc("/api/analysis/chat", s.handleAssistantChat)
	http.HandleFunc("/api/analysis/agent/settings", s.handleAssistantSettings)
	http.HandleFunc("/api/analysis/agent/settings/history", s.handleAssistantSettingsHistory)
	http.HandleFunc("/api/analysis/agent/settings/rollback", s.handleAssistantSettingsRollback)
	http.HandleFunc("/api/analysis/agent/skills", s.handleAgentSkills)
	http.HandleFunc("/api/analysis/agent/skills/generate", s.handleAgentSkillGenerate)
	http.HandleFunc("/api/analysis/agent/skills/delete", s.handleAgentSkillDelete)
	http.HandleFunc("/api/analysis/agent/sessions", s.handleAgentSessions)
	http.HandleFunc("/api/analysis/agent/facts", s.handleAgentFacts)
	http.HandleFunc("/api/analysis/agent/attachments/stats", s.handleAgentAttachmentAdmin)
	http.HandleFunc("/api/analysis/agent/attachments/sweep", s.handleAgentAttachmentAdmin)
	http.HandleFunc("/api/analysis/agent/attachments/", s.handleAgentAttachment)
	http.HandleFunc("/api/local-agent/ensure", s.handleEnsureLocalAgent)
	http.HandleFunc("/api/local-agent/stop", s.handleStopLocalAgent)
	http.HandleFunc("/api/local-runtime/stop", s.handleStopLocalRuntime)
	http.HandleFunc("/api/local-agent/version", s.handleLocalAgentVersion)
	http.HandleFunc("/api/history/list", s.handleHistoryList)
	http.HandleFunc("/api/history/upsert", s.handleHistoryUpsert)
	http.HandleFunc("/api/history/delete", s.handleHistoryDelete)
}
