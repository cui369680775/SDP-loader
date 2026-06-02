# QUIC Stage One Stabilization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stabilize the QUIC control-plane performance tool so the test team can reliably configure interfaces/scenarios, run local or remote load jobs, inspect results, and export reports.

**Architecture:** Keep `AppShellJmxV5` as the active UI entry, but move pure logic and API access out of the page component into focused modules. This reduces regression risk while preserving current behavior and allowing later UI/page splitting.

**Tech Stack:** React 18, Ant Design 5, TypeScript, Vite, Tauri, Go `quic-loader`, Go `quic-remote-agent`, Go `quic-agent-manager`.

---

### Task 1: Extract Pure Frontend Logic

**Files:**
- Create: `gui-modern/src/resultParser.ts`
- Create: `gui-modern/src/scenarioBuilder.ts`
- Create: `gui-modern/src/debugLogParser.ts`
- Create: `gui-modern/src/download.ts`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [x] Move summary parsing and summary merging into `resultParser.ts`.
- [x] Move scenario JSON builders into `scenarioBuilder.ts`.
- [x] Move debug log parsing and pretty stringify into `debugLogParser.ts`.
- [x] Move browser/Tauri text download into `download.ts`.
- [x] Update `AppShellJmxV5.tsx` imports and remove duplicated local functions.
- [ ] Run `tsc -b`; Vite build is blocked in the current sandbox by esbuild `spawn EPERM`.

### Task 2: Stabilize Run Job State

**Files:**
- Create: `gui-modern/src/runJob.ts`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [x] Define `ExecutionJob`, terminal state helpers, and status merge helpers in `runJob.ts`.
- [x] Ensure polling always uses latest jobs from a ref, not the first start snapshot.
- [x] Ensure terminal states trigger exactly one completion message.
- [ ] Run `npm run build`; expected result: build pass.

### Task 3: Agent Management Hardening

**Files:**
- Create: `gui-modern/src/managerClient.ts`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
- Modify: `cmd/quic-agent-manager/main.go` only if frontend cannot express needed behavior through existing APIs.

- [x] Move manager calls into `managerClient.ts`: list, register, delete, proxy, local-agent ensure, bundle info.
- [x] Keep Agent Management UI behavior: add, save/probe, refresh, diagnose, delete, show manual.
- [x] Normalize user-facing errors in Chinese with node name and URL.
- [ ] Run frontend type check; Go manager was not changed in this task.

### Task 4: Result Experience Baseline

**Files:**
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
- Create if needed: `gui-modern/src/reportExport.ts`

- [x] Keep current total result table.
- [x] Add stable failure details with error type, error message, and link-to-interface actions.
- [x] Keep CSV/JSON/HTML export aligned with current result rows.
- [x] Add empty-result guards for every export path.
- [ ] Run frontend type check.

### Task 5: Documentation and Acceptance Checklist

**Files:**
- Modify: `README.md` if present, otherwise create `docs/QUIC_STAGE_ONE_ACCEPTANCE.md`
- Modify: `REMOTE_MODE.md`
- Modify: `SCENARIO_MODEL_GUIDE.md`

- [x] Document local mode startup.
- [x] Document remote Agent install, register, diagnose, stop, uninstall.
- [x] Document interface -> scenario -> run -> result -> report workflow.
- [x] Document known limitation: WireGuard business-layer testing is not in stage one.
- [ ] Run frontend build and Go builds:
  - `npm run build`
  - `go build -buildvcs=false ./cmd/quic-loader`
  - `go build ./cmd/quic-remote-agent`
  - `go build ./cmd/quic-agent-manager`

### Self-Review

- Scope is limited to QUIC control-layer stability.
- WireGuard integration is explicitly deferred.
- The first implementation task is behavior-preserving extraction to reduce regression risk.
- Every task has a build verification step.
