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
  # Versioned bundle dirs (dist\sdp-agent-v*) support wildcards.
  if ($relative.Contains("*")) {
    if (-not (Get-Item -LiteralPath (Split-Path -Parent $path) -ErrorAction SilentlyContinue | Get-ChildItem -Filter (Split-Path -Leaf (Split-Path -Parent $path)) -ErrorAction SilentlyContinue)) {
      $resolved = Get-ChildItem -LiteralPath (Join-Path $PackageDir "dist") -Directory -Filter "sdp-agent-v*" -ErrorAction SilentlyContinue | Select-Object -First 1
      if (-not $resolved) {
        throw "missing package item: $relative ($path)"
      }
      $path = Join-Path $resolved.FullName (Split-Path -Leaf $path | ForEach-Object { $_ })
      $leaf = $relative -replace '^dist\\sdp-agent-v\*\\?', ''
      if ($leaf) {
        $path = Join-Path $resolved.FullName $leaf
      } else {
        $path = $resolved.FullName
      }
    }
  }
  if (-not (Test-Path $path)) {
    throw "missing package item: $relative ($path)"
  }
  Write-Host "[OK] $relative"
}

function Find-VersionedBundleDir($baseDir) {
  $dist = Join-Path $baseDir "dist"
  $found = Get-ChildItem -LiteralPath $dist -Directory -Filter "sdp-agent-v*" -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
  if ($found) { return $found.FullName }
  $legacy = Join-Path $dist "quic-remote-bundle-linux-amd64"
  if (Test-Path $legacy) { return $legacy }
  return $null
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
  "tools\seed-loader.exe",
  "tools\wg-loader.exe",
  "result",
  "scripts",
  "scripts\start.bat",
  "scripts\stop-local-runtime.bat",
  "scripts\verify-desktop-portable.ps1",
  "scripts\acceptance-smoke.ps1",
  "scripts\verify-login-debug.ps1",
  "config",
  "logs",
  "samples",
  "docs",
  "install-linux.sh",
  "uninstall-linux.sh",
  "dist\sdp-agent-v*",
  "dist\sdp-agent-v*\install-manager.sh",
  "dist\sdp-agent-v*\uninstall.sh",
  "dist\sdp-agent-v*\quic-remote-agent",
  "dist\sdp-agent-v*\quic-loader",
  "dist\sdp-agent-v*\business-loader",
  "dist\sdp-agent-v*\seed-loader",
  "dist\sdp-agent-v*\wg-loader",
  "dist\sdp-agent-v*\wireguard-go",
  "dist\sdp-agent-v*\assets\categraf-v0.5.17-linux-amd64.tar.gz",
  "dist\sdp-agent-v*\assets\categraf-v0.5.17-linux-arm64.tar.gz",
  "dist\sdp-agent-v*\manifest.json",
  "README.txt",
  "release-manifest.json"
)) {
  Assert-Path $item
}

$readme = Join-Path $PackageDir "README.txt"
foreach ($marker in @(
  "acceptance-smoke.ps1",
  "verify-desktop-portable.ps1 -StartRuntime",
  "set a baseline",
  "HTML/Markdown/JSON/CSV"
)) {
  if (-not (Select-String -LiteralPath $readme -SimpleMatch $marker -Quiet)) {
    throw "README.txt missing handoff marker: $marker"
  }
}
Write-Host "[OK] README.txt handoff markers"

$manifestPath = Join-Path $PackageDir "release-manifest.json"
$manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
if ($manifest.package -ne "sdp_perfload") {
  throw "release-manifest.json package is not sdp_perfload"
}
foreach ($prop in $manifest.files.PSObject.Properties) {
  $relative = [string]$prop.Name
  $entry = $prop.Value
  $path = Join-Path $PackageDir $relative
  if (-not (Test-Path $path)) {
    throw "release manifest file missing: $relative"
  }
  $actualHash = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
  if ($actualHash -ne [string]$entry.sha256) {
    throw "release manifest hash mismatch: $relative"
  }
  $actualSize = (Get-Item -LiteralPath $path).Length
  if ($actualSize -ne [int64]$entry.size_bytes) {
    throw "release manifest size mismatch: $relative"
  }
}
Write-Host "[OK] release-manifest.json hashes"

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
  $seedLoader = Join-Path $PackageDir "tools\seed-loader.exe"
  $workDir = Join-Path $PackageDir "result\remote-jobs"
  New-Item -ItemType Directory -Path $workDir -Force | Out-Null

  try {
    Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:60443/api/health" -TimeoutSec 2 | Out-Null
    Write-Host "[OK] manager already running"
  } catch {
    $args = @(
      "-port", "60443",
      "-local-agent-bin", $agent,
      "-local-loader-bin", $loader,
      "-local-business-loader-bin", $businessLoader,
      "-local-seed-loader-bin", $seedLoader,
      "-local-work-dir", $workDir,
      "-bundle-dir", (Find-VersionedBundleDir $PackageDir)
    )
    $startedManager = Start-Process -FilePath $manager -ArgumentList $args -WorkingDirectory $PackageDir -WindowStyle Hidden -PassThru
    Start-Sleep -Seconds 2
  }

  try {
    Step "Manager and local Agent health"
    $health = Invoke-Json "http://127.0.0.1:60443/api/health"
    if ($health.status -ne "ok") {
      throw "manager health failed: $($health | ConvertTo-Json -Compress)"
    }
    Write-Host "[OK] manager health"

    $local = Invoke-Json "http://127.0.0.1:60443/api/local-agent/ensure" "POST"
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
