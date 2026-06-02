# QUIC Stage Seven WireGuard Traffic Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add WireGuard tunnel traffic testing to the existing performance tool by running iperf3 through remote Agents and showing tunnel throughput/loss/stability metrics in the GUI.

**Architecture:** Keep QUIC control-layer testing unchanged. Extend `quic-remote-agent` with an iperf3 task path and expose the result through the same Manager proxy used by QUIC jobs. Extend the GUI with tunnel test configuration, tunnel job polling, and tunnel result/report rendering.

**Tech Stack:** Go `quic-remote-agent`, iperf3 JSON output, React/TypeScript, existing Manager proxy APIs.

---

### Task 1: Tunnel Result Parser

**Files:**
- Create: `gui-modern/src/tunnelResult.ts`
- Modify: `gui-modern/tsconfig.json`

- [x] Add `TunnelSummary` type.
- [x] Add `normalizeTunnelSummary`.
- [x] Include the file in TypeScript compilation.
- [x] Run `npm run typecheck`.

### Task 2: Remote Agent iperf3 API

**Files:**
- Modify: `cmd/quic-remote-agent/main.go`
- Create: `cmd/quic-remote-agent/iperf3_test.go`

- [x] Add `TunnelStartRequest`.
- [x] Add `/api/tunnel/iperf3/start`.
- [x] Add `/api/tunnel/iperf3/{jobID}/status`.
- [x] Add `/api/tunnel/iperf3/{jobID}/stop`.
- [x] Run iperf3 with `-J`.
- [x] Support TCP and UDP.
- [x] Support bandwidth, parallel streams, reverse mode.
- [x] Keep stdout JSON file open until the iperf3 process exits.
- [x] Run Go unit tests.

### Task 3: Agent iperf3 JSON Summary

**Files:**
- Modify: `cmd/quic-remote-agent/main.go`
- Test: `cmd/quic-remote-agent/iperf3_test.go`

- [x] Parse TCP `sum_sent`, `sum_received`, and retransmits.
- [x] Parse UDP Mbps, jitter, lost packets, total packets, and loss percent.
- [x] Normalize bps to Mbps.
- [x] Return `kind=tunnel_iperf3`.
- [x] Attach summary to tunnel status response.

### Task 4: GUI Tunnel Configuration

**Files:**
- Modify: `gui-modern/src/types.ts`
- Modify: `gui-modern/src/storage.ts`
- Modify: `gui-modern/src/defaults_jmx.ts`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [x] Add `AppModel.tunnel`.
- [x] Add execution-plan section “隧道链路测试”.
- [x] Validate remote mode, server, and port before starting.
- [x] Default UDP bandwidth to `100M`.

### Task 5: GUI Tunnel Job Execution

**Files:**
- Modify: `gui-modern/src/runJob.ts`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`

- [x] Add `TunnelExecutionJob`.
- [x] Start one tunnel job per selected Agent when tunnel testing is enabled.
- [x] Poll tunnel jobs with the configured pull frequency.
- [x] Stop tunnel jobs when the user clicks “停止压测”.
- [x] Write tunnel job IDs and status into execution logs.
- [x] Keep QUIC result parsing independent from tunnel task failures.

### Task 6: GUI Tunnel Result Display and Export

**Files:**
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
- Modify: `gui-modern/src/reportExport.ts`
- Modify: `gui-modern/src/runHistory.ts`

- [x] Store tunnel jobs and summaries in history.
- [x] Restore tunnel data from history.
- [x] Add result page card “隧道链路总览”.
- [x] Export tunnel summaries in JSON.
- [x] Export tunnel rows in CSV.
- [x] Export tunnel table in HTML.

### Task 7: Release Bundle and Help Text

**Files:**
- Modify: `build-linux-bundle.ps1`
- Modify: `gui-modern/src/AppShellJmxV5.tsx`
- Create: `docs/QUIC_STAGE_SEVEN_ACCEPTANCE.md`

- [x] Add Agent manual iperf3 dependency instructions.
- [x] Add bundle `README-AGENT.txt`.
- [x] Add stage seven acceptance checklist.

### Task 8: Verification

- [x] `npm run typecheck`
- [x] `go test ./cmd/quic-remote-agent`
- [x] `go build -buildvcs=false -o quic-remote-agent.exe ./cmd/quic-remote-agent`
- [x] `powershell -ExecutionPolicy Bypass -File .\scripts\verify-release.ps1 -SkipLinuxBundle`

## Manual E2E Smoke

Manual WireGuard tunnel E2E still requires a reachable iperf3 server behind the tunnel:

```bash
iperf3 -s -p 5201
```

Then enable “隧道链路测试” in the GUI and run UDP or TCP validation from selected Linux Agents.
