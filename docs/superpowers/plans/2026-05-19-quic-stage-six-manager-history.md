# QUIC Stage Six Manager History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persist GUI run history through the Manager so history can be shared across browser sessions and machines.

**Architecture:** Keep the GUI-generated run history record shape from stage five. Add Manager JSON persistence APIs for list/upsert/delete, and make the GUI write to both localStorage and Manager with local fallback.

**Tech Stack:** Go `quic-agent-manager`, React/TypeScript, browser localStorage.

---

### Task 1: Manager History Store

**Files:**
- Modify: `cmd/quic-agent-manager/main.go`

- [x] Add `-history-store` flag.
- [x] Store absolute history path in `Server`.
- [x] Add JSON file read/write helpers.
- [x] Cap Manager history to 200 records.

### Task 2: Manager History API

**Files:**
- Modify: `cmd/quic-agent-manager/main.go`

- [x] Add `GET /api/history/list`.
- [x] Add `POST /api/history/upsert`.
- [x] Add `POST /api/history/delete`.
- [x] Add CORS/options handling.
- [x] Run `gofmt`.
- [x] Run `go build -buildvcs=false -o quic-agent-manager.exe ./cmd/quic-agent-manager`.

### Task 3: Frontend Manager Client

**Files:**
- Modify: `gui-modern/src/managerClient.ts`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [x] Add manager history list/upsert/delete client helpers.
- [x] Write new history records to localStorage and Manager.
- [x] Update Manager history on polling snapshots.
- [x] Delete Manager history when deleting from the GUI.
- [x] Fallback to localStorage when Manager is unavailable.
- [x] Run `npm run typecheck`.

### Task 4: Acceptance Documentation

**Files:**
- Create: `docs/QUIC_STAGE_SIX_ACCEPTANCE.md`

- [x] Document Manager API checks.
- [x] Document history write/recover behavior.
- [x] Document local fallback behavior.
- [x] Document current boundary.

