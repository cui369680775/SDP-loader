# QUIC Stage Three Reporting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make result inspection and report export match the test team's expected “overall -> scenario -> interface” workflow.

**Architecture:** Keep backend summary format unchanged. Build a frontend result projection from existing summary rows plus current scenario configuration, and use the same projection for on-screen tables and exported reports.

**Tech Stack:** React 18, Ant Design 5, TypeScript.

---

### Task 1: Layered Result Projection

**Files:**
- Create: `gui-modern/src/resultGrouper.ts`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
- Modify: `gui-modern/tsconfig.json`

- [x] Add `LayeredResultRow`.
- [x] Build rows for overall, scenario, and interface levels.
- [x] Aggregate scenario rows from matched interface rows.
- [x] Put unmatched interface rows into an “未匹配场景” group.
- [x] Run `tsc -b`.

### Task 2: Result Page Table

**Files:**
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [x] Add layered result columns.
- [x] Show the layered table as the primary result table.
- [x] Keep the raw interface detail table below it for troubleshooting.
- [x] Keep location actions from interface rows to template and scenario step.
- [x] Run `tsc -b`.

### Task 3: Unified Report Export

**Files:**
- Create: `gui-modern/src/reportExport.ts`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
- Modify: `gui-modern/tsconfig.json`

- [x] Add CSV report builder.
- [x] Add JSON report builder.
- [x] Add HTML report builder.
- [x] Make all export buttons use the same layered rows shown on the result page.
- [x] Keep empty-result guards.
- [x] Run `tsc -b`.

### Task 4: Acceptance Documentation

**Files:**
- Create: `docs/QUIC_STAGE_THREE_ACCEPTANCE.md`

- [x] Document layered result acceptance.
- [x] Document failure-location acceptance.
- [x] Document CSV, JSON, and HTML report acceptance.

