# QUIC Stage Two Variable Debugging Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make interface debugging and scenario variable orchestration usable for real SDP login-chain pressure testing.

**Architecture:** Keep `AppShellJmxV5` as the active desktop/web UI. Move variable analysis into `variablePlanner.ts`, preserve the existing scenario JSON model, and extend `quic-loader` so GUI variable bindings are applied during execution instead of staying as comments.

**Tech Stack:** React 18, Ant Design 5, TypeScript, Go `quic-loader`.

---

### Task 1: Variable Planner

**Files:**
- Create: `gui-modern/src/variablePlanner.ts`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
- Modify: `gui-modern/tsconfig.json`

- [x] Extract builtin variable rules, upstream variable collection, binding inference, and step analysis into `variablePlanner.ts`.
- [x] Use the planner in scenario step analysis and auto inference.
- [x] Show missing variables as errors and unbound upstream variables as warnings.
- [x] Run `tsc -b`.

### Task 2: Interface Editing

**Files:**
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [x] Add JSON formatting for interface Body templates.
- [x] Add editable response extractors in the interface edit modal.
- [x] Support adding, editing, and deleting extractor variables without editing JSON manually.
- [x] Run `tsc -b`.

### Task 3: Scenario JSON Carries Step Metadata

**Files:**
- Modify: `gui-modern/src/scenarioBuilder.ts`

- [x] Include `alias`, `dependsOn`, and `variableBindings` in generated scenario steps.
- [x] Apply the same structure to debug scenario content and execution scenario content.
- [x] Run `tsc -b`.

### Task 4: Backend Applies Variable Bindings

**Files:**
- Modify: `cmd/quic-loader/main.go`

- [x] Parse step-level `alias` and `variableBindings` from named scenario steps.
- [x] Store step-level bindings in `scenarioStep`.
- [x] Apply bindings before rendering the request body.
- [x] Print debug binding lines during debug runs.
- [x] Store custom extractor results as both `key` and `stepAlias.key`.
- [x] Run `gofmt`.
- [x] Run `go build -buildvcs=false ./cmd/quic-loader`.

### Task 5: Acceptance Documentation

**Files:**
- Create: `docs/QUIC_STAGE_TWO_ACCEPTANCE.md`

- [x] Document interface editing acceptance.
- [x] Document scenario variable orchestration acceptance.
- [x] Document debug-chain behavior.
- [x] Document backend variable binding behavior.

