# End-to-end scripts for the built-in assistant.
#
# Everything here runs against an ISOLATED Manager (its own port, its own
# work-dir under D:\gotmp) and never touches the production instance on 18081.
#
# Usage (from the repo root):
#   powershell -NoProfile -File scripts/e2e/run-all.ps1
#
# Optional:
#   -ManagerBin <path>   Manager binary to exercise (default: repo bin exe)
#   -Keep                keep the temporary work-dirs for inspection
#
# Every script exits non-zero on failure, so this file's exit code is CI-ready.

param(
  [string]$ManagerBin = "",
  [string]$TmpRoot = "D:\gotmp",
  [switch]$Keep
)

$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
if ([string]::IsNullOrWhiteSpace($ManagerBin)) {
  $ManagerBin = Join-Path $repo "bin\quic-agent-manager.exe"
}
if (-not (Test-Path -LiteralPath $ManagerBin)) {
  throw "Manager binary not found: $ManagerBin (build it with: go build ./cmd/quic-agent-manager)"
}

$env:E2E_MANAGER_BIN = $ManagerBin
$env:E2E_TMP = $TmpRoot
$env:E2E_MCP_BIN = Join-Path $repo "bin\sdp-perf-mcp.exe"
$env:E2E_LICENSE = Join-Path $repo "dist\license.dat"

$scripts = @(
  "e2e-settings.js",
  "e2e-skill-delete.js",
  "e2e-attachments.js",
  "e2e-step-limit.js",
  "e2e-stream.js"
)

$results = @()
$failed = 0
$started = Get-Date

foreach ($name in $scripts) {
  $path = Join-Path $PSScriptRoot $name
  Write-Host ""
  Write-Host ("---- " + $name + " ----")
  $code = 0
  & node $path
  if ($LASTEXITCODE -ne $null) { $code = $LASTEXITCODE }
  $ok = ($code -eq 0)
  if (-not $ok) { $failed += 1 }
  $results += [pscustomobject]@{ Script = $name; Passed = $ok; ExitCode = $code }
}

$elapsed = [int]((Get-Date) - $started).TotalSeconds
Write-Host ""
Write-Host "==== summary ===="
$results | ForEach-Object {
  $state = if ($_.Passed) { "PASS" } else { "FAIL" }
  Write-Host ("{0,-24} {1} (exit {2})" -f $_.Script, $state, $_.ExitCode)
}
Write-Host ("elapsed: " + $elapsed + "s")

if (-not $Keep) {
  Get-ChildItem -LiteralPath $TmpRoot -Directory -Filter "e2e-*" -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -gt $started.AddHours(-1) } |
    ForEach-Object {
      try { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction Stop } catch { }
    }
}

if ($failed -gt 0) {
  Write-Host ("FAILED: " + $failed + " script(s)")
  exit 1
}
Write-Host "ALL PASSED"
exit 0
