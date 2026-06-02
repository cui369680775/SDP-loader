param(
  [string]$PackageDir = "",
  [switch]$StartRuntime
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($PackageDir)) {
  if (Test-Path (Join-Path $root "sdp_perfload.exe")) {
    $PackageDir = $root
  } else {
    $PackageDir = Join-Path $root "dist\desktop-windows-amd64"
  }
}
$PackageDir = (Resolve-Path -LiteralPath $PackageDir).Path

function Step($name) {
  Write-Host ""
  Write-Host "== $name =="
}

function Assert-Path($relative) {
  $path = Join-Path $PackageDir $relative
  if (-not (Test-Path $path)) {
    throw "missing package item: $relative ($path)"
  }
  Write-Host "[OK] $relative"
}

function Invoke-Json($url, $method = "GET") {
  $resp = Invoke-WebRequest -UseBasicParsing -Method $method -Uri $url -TimeoutSec 5
  if (-not $resp.Content) {
    return $null
  }
  return $resp.Content | ConvertFrom-Json
}

Step "Package layout"
foreach ($item in @(
  "sdp_perfload.exe",
  "tools\quic-agent-manager.exe",
  "tools\quic-remote-agent.exe",
  "tools\quic-loader.exe",
  "tools\business-loader.exe",
  "tools\wg-loader.exe",
  "result",
  "scripts",
  "scripts\start.bat",
  "scripts\stop-local-runtime.bat",
  "scripts\verify-desktop-portable.ps1",
  "scripts\acceptance-smoke.ps1",
  "config",
  "logs",
  "samples",
  "docs",
  "README.txt"
)) {
  Assert-Path $item
}

$iperf3 = Join-Path $PackageDir "tools\iperf3.exe"
if (Test-Path $iperf3) {
  Write-Host "[OK] tools\iperf3.exe"
  try {
    $iperfVersion = (& $iperf3 --version 2>&1 | Select-Object -First 1)
    Write-Host "[OK] iperf3 version: $iperfVersion"
  } catch {
    throw "tools\iperf3.exe exists but cannot run: $($_.Exception.Message)"
  }
} else {
  Write-Host "[WARN] tools\iperf3.exe missing. Local tunnel test requires system iperf3 in PATH."
}

if ($StartRuntime) {
  $startedManager = $null
  Step "Start local runtime"
  $manager = Join-Path $PackageDir "tools\quic-agent-manager.exe"
  $agent = Join-Path $PackageDir "tools\quic-remote-agent.exe"
  $loader = Join-Path $PackageDir "tools\quic-loader.exe"
  $businessLoader = Join-Path $PackageDir "tools\business-loader.exe"
  $workDir = Join-Path $PackageDir "result\remote-jobs"
  New-Item -ItemType Directory -Path $workDir -Force | Out-Null

  try {
    Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:18081/api/health" -TimeoutSec 2 | Out-Null
    Write-Host "[OK] manager already running"
  } catch {
    $args = @(
      "-port", "18081",
      "-local-agent-bin", $agent,
      "-local-loader-bin", $loader,
      "-local-business-loader-bin", $businessLoader,
      "-local-work-dir", $workDir
    )
    $startedManager = Start-Process -FilePath $manager -ArgumentList $args -WorkingDirectory $PackageDir -WindowStyle Hidden -PassThru
    Start-Sleep -Seconds 2
  }

  try {
    Step "Manager and local Agent health"
    $health = Invoke-Json "http://127.0.0.1:18081/api/health"
    if ($health.status -ne "ok") {
      throw "manager health failed: $($health | ConvertTo-Json -Compress)"
    }
    Write-Host "[OK] manager health"

    $local = Invoke-Json "http://127.0.0.1:18081/api/local-agent/ensure" "POST"
    if (-not $local.base_url) {
      throw "local-agent ensure did not return base_url"
    }
    Write-Host "[OK] local agent: $($local.base_url)"
  } finally {
    if ($startedManager -and -not $startedManager.HasExited) {
      Stop-Process -Id $startedManager.Id -Force
      Write-Host "[OK] stopped verification manager process: $($startedManager.Id)"
    }
  }
}

Write-Host ""
Write-Host "[OK] Portable desktop package verification passed: $PackageDir"
