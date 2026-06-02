# P3 Tunnel Topology Notes

## Goal

Tunnel link testing now supports a managed iperf3 topology:

- Start one selected Agent as the iperf3 server.
- Start one or more selected Agents as iperf3 clients.
- Poll client results at the configured log pull interval.
- Stop the managed server automatically when client jobs finish or when the user clicks stop.

## Behavior

In Execution Plan -> Tunnel Link Test:

- Manual mode keeps the existing behavior. The user provides the iperf3 server address.
- Auto Server mode starts `/api/tunnel/iperf3/server/start` on the selected Server Agent.
- In remote mode, the Server Agent must be one of the selected remote Agents.
- In local mode, the local managed Agent can be used as both server and client for smoke testing.

## Agent API

This feature requires Agent version `0.4.0` or later. Older Agents do not expose the managed server endpoint and business debug endpoints and must be reinstalled from the current manager bundle.

New remote-agent endpoint:

```text
POST /api/tunnel/iperf3/server/start
Body: { "port": 5201 }
```

The returned `job_id` is tracked as a tunnel server job. The existing tunnel status and stop endpoints accept both client and server tunnel jobs:

```text
GET  /api/tunnel/iperf3/{job_id}/status
POST /api/tunnel/iperf3/{job_id}/stop
```

Only client jobs produce iperf3 JSON summaries. Server jobs are lifecycle jobs and are stopped automatically by the GUI.

## Verification

`scripts/verify-release.ps1` checks source markers for:

- `/api/tunnel/iperf3/server/start`
- `autoServerEnabled`
- `tunnelServerJobsRef`
