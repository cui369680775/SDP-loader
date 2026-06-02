# QUIC Stage Four Release Ops Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the QUIC pressure test tool easier to start, package, deploy, and verify without accidentally using stale binaries.

**Architecture:** Keep the current app architecture unchanged. Harden release scripts, add bundle manifest metadata, and make the manager serve binaries from an explicit bundle directory.

**Tech Stack:** PowerShell, Windows batch, Go, React/TypeScript.

---

### Task 1: Desktop Startup Reliability

**Files:**
- Modify: `start_desktop.bat`
- Modify: `gui-modern/package.json`
- Modify: `gui-modern/src-tauri/tauri.conf.json`

- [x] Add `npm run typecheck`.
- [x] Use `typecheck` instead of production `vite build` before Tauri dev startup.
- [x] Set batch output to UTF-8.
- [x] Fix Tauri product/window title mojibake.
- [x] Run `npm run typecheck`.

### Task 2: Bundle Manifest

**Files:**
- Modify: `build-linux-bundle.ps1`

- [x] Generate `manifest.json`.
- [x] Generate `VERSION.txt`.
- [x] Include build time, GOOS, GOARCH, file size, and SHA256 for bundle binaries.
- [x] Run `build-linux-bundle.ps1`.

### Task 3: Manager Bundle Directory

**Files:**
- Modify: `cmd/quic-agent-manager/main.go`
- Modify: `run-agent-manager.ps1`

- [x] Add `-bundle-dir` flag to manager.
- [x] Store absolute bundle directory in server state.
- [x] Serve bundle binaries from the configured bundle directory first.
- [x] Return `bundle_dir` and `bundle_manifest` from `/api/bundle/info`.
- [x] Pass `-bundle-dir` from `run-agent-manager.ps1`.
- [x] Run `gofmt`.
- [x] Run `go build -buildvcs=false -o quic-agent-manager.exe ./cmd/quic-agent-manager`.

### Task 4: Release Verification Script

**Files:**
- Create: `scripts/verify-release.ps1`
- Create: `docs/QUIC_STAGE_FOUR_ACCEPTANCE.md`

- [x] Add one-command release verification.
- [x] Verify frontend typecheck.
- [x] Verify Windows Go binaries.
- [x] Verify Linux remote bundle and manifest.
- [x] Document acceptance checks.

