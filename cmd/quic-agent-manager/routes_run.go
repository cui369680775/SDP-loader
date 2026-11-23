package main

// Run, matrix, lease and report routes.
//
// The acceptance-test state machine: one load run per environment, the evidence
// bundle a report may read, the serial comparison matrix, and report building.
// These must stay together — a lease is only meaningful next to the run that
// takes it.
//
// Registration only: these functions exist so that adding an endpoint does not
// mean editing main.go, which also carries process wiring and shared helpers.

import "net/http"

func (s *Server) registerRunRoutes() {
	// Run coordination: one load run per environment, and the evidence bundle
	// a report is allowed to read. See lease.go / evidence.go.
	http.HandleFunc("/api/runs/lease", s.handleLeaseAcquire)
	http.HandleFunc("/api/runs/lease/renew", s.handleLeaseRenew)
	http.HandleFunc("/api/runs/lease/release", s.handleLeaseRelease)
	http.HandleFunc("/api/runs/lease/list", s.handleLeaseList)
	http.HandleFunc("/api/runs/evidence", s.handleEvidenceGet)
	http.HandleFunc("/api/runs/evidence/upsert", s.handleEvidenceUpsert)
	http.HandleFunc("/api/contract", s.handleContract)
	http.HandleFunc("/api/contract/environments", s.handleContractEnvironments)
	// Run state machine: create+plan, apply, observe, stop, finalize.
	http.HandleFunc("/api/runs", s.handleRunCreate)
	http.HandleFunc("/api/runs/status", s.handleRunStatus)
	http.HandleFunc("/api/runs/watch", s.handleRunWatch)
	http.HandleFunc("/api/runs/apply", s.handleRunApply)
	http.HandleFunc("/api/runs/stop", s.handleRunStop)
	http.HandleFunc("/api/runs/finalize", s.handleRunFinalize)
	http.HandleFunc("/api/reports/build", s.handleReportBuild)
	http.HandleFunc("/api/matrices", s.handleMatrixCreate)
	http.HandleFunc("/api/matrices/apply", s.handleMatrixApply)
	http.HandleFunc("/api/matrices/status", s.handleMatrixStatus)
	http.HandleFunc("/api/matrices/stop", s.handleMatrixStop)
}
