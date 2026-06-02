# QUIC Stage Five History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add local task history, result recovery, and trend snapshots so long-running pressure tests are easier to inspect after page refreshes.

**Architecture:** Store task history in browser `localStorage` as a stage-five baseline. Persist job metadata, summary rows, raw summary, and trend snapshots during polling, then allow restoring the result page from history.

**Tech Stack:** React 18, Ant Design 5, TypeScript, browser localStorage.

---

### Task 1: History Storage Module

**Files:**
- Create: `gui-modern/src/runHistory.ts`
- Modify: `gui-modern/tsconfig.json`

- [x] Add `RunHistoryRecord`.
- [x] Add `TrendPoint`.
- [x] Add list/save/update/delete helpers.
- [x] Add trend-point generation from overall rows.
- [x] Cap history and trend size to avoid unlimited localStorage growth.

### Task 2: Persist Running Jobs

**Files:**
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [x] Create a history record after jobs start and task IDs are known.
- [x] Update history status on every polling pass.
- [x] Save summary, parsed rows, jobs, and trend snapshots when live/final summary exists.
- [x] Mark terminal jobs with finished time.

### Task 3: Restore Results

**Files:**
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [x] Add history task view.
- [x] Restore rows, summary, jobs, status, source label, and trend snapshots from a history record.
- [x] Support deleting a history record.

### Task 4: Trend Snapshot View

**Files:**
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [x] Add trend snapshot table to result page.
- [x] Show time, samples, success, fail, TPS, P95, P99.

### Task 5: Acceptance Documentation

**Files:**
- Create: `docs/QUIC_STAGE_FIVE_ACCEPTANCE.md`

- [x] Document history generation.
- [x] Document result recovery.
- [x] Document trend snapshots.
- [x] Document localStorage limitation.

