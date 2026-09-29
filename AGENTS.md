# Project Instructions

- Prefix workspace shell commands with `rtk`. See `C:\Users\Administrator\.codex\RTK.md`.
- Preserve unrelated worktree changes. Do not use destructive Git reset or checkout commands.
- Use `apply_patch` for source and documentation edits.
- Before handing off cross-layer changes, run `rtk go test ./...`, `rtk npm test`, `rtk npm run build`, and `rtk git diff --check`.
- After every `git commit`, append that commit's full message (date `::` short hash `::` subject, then its body bullets, then `---`) to the end of the root `CHANGELOG.md`, keeping chronological order. Never rewrite existing entries; that file is the single place where release/commit notes are reviewed.

## SDP Capacity Acceptance

- The GUI "目标验收" page runs one of four independent metrics: tunnel throughput, ready WireGuard clients, held TCP/TLS connection peak, or successful new TCP/TLS connections per second.
- Never derive an acceptance value from planned client counts, HTTP request TPS, averages, or non-overlapping local peaks.
- Concurrent connections require `connection_mode=hold_open` and `connection_peak_basis=overlapping_hold_open_windows`.
- New connection rate requires `connection_mode=request` and `connection_rate_basis=successful_dials_one_second_bucket`.
- Missing required evidence is `inconclusive`; a completed task with valid evidence below target is `fail`, including an observed connection peak of zero.
- UDP tunnel throughput must offer 1.25× the target line (`udpOfferMbps` in `gui-modern/src/acceptanceTask.ts`); judgment still compares receiver-side delivered Mbps against the target with no tolerance.
