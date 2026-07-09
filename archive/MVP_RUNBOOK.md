# QUIC + WireGuard MVP Runbook

## 1) QUIC control layer (must pass first)

Run:

```powershell
cd D:\性能脚本优化\quic-loader
.\run_quic_mvp.ps1
```

Outputs:

- `results\quic-mvp-*\01-auth-chain\summary.json`
- `results\quic-mvp-*\02-full-ap-rps10\summary.json`

Pass criteria (MVP):

1. `01-auth-chain`: `success_rate >= 0.99`
2. `02-full-ap-rps10`: auth chain still stable, `accessPolicy` failure reason is mainly connection-limit business code

## 2) WireGuard business access layer (MVP)

Edit `run_wg_mvp.ps1`:

1. Replace `-url` with a real business URL reachable only through WireGuard.
2. If needed, add auth header in `-headers`.

Run:

```powershell
cd D:\性能脚本优化\quic-loader
.\run_wg_mvp.ps1
```

Outputs:

- `results\wg-mvp-*\summary.json`
- `results\wg-mvp-*\timeline.csv`

Pass criteria (MVP):

1. `success_rate >= 0.99`
2. Error types are not dominated by `route_unreachable` / `connection_refused`
3. RPS and P95 are stable for the full duration

## 3) Recommended next-step pressure ladder

1. Fix duration at `60s`.
2. Increase concurrency by `+20` each round (`20 -> 40 -> 60 -> ...`).
3. Record the first round where `success_rate < 0.99` or `P95` grows sharply.
4. Use previous round as current safe baseline.
