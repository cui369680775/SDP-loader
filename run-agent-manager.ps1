$ErrorActionPreference = "Stop"

$root = $PSScriptRoot
$goExe = "D:\Program Files\Go\bin\go.exe"
$binDir = Join-Path $root "bin"
if (-not (Test-Path $binDir)) {
  [void](New-Item -ItemType Directory -Path $binDir -Force)
}
$bin = Join-Path $binDir "quic-agent-manager.exe"
$localAgent = Join-Path $binDir "quic-remote-agent.exe"
$localLoader = Join-Path $binDir "quic-loader.exe"
$localBusinessLoader = Join-Path $binDir "business-loader.exe"
$localSeedLoader = Join-Path $binDir "seed-loader.exe"

if (-not (Test-Path $bin)) {
  if (-not (Test-Path $goExe)) {
    throw "Go not found: $goExe"
  }
  Push-Location $root
  try {
    & $goExe build -o $bin .\cmd\quic-agent-manager
  } finally {
    Pop-Location
  }
}

if (-not (Test-Path $localAgent)) {
  if (-not (Test-Path $goExe)) {
    throw "Go not found: $goExe"
  }
  Push-Location $root
  try {
    & $goExe build -o $localAgent .\cmd\quic-remote-agent
  } finally {
    Pop-Location
  }
}

if (-not (Test-Path $localLoader)) {
  if (-not (Test-Path $goExe)) {
    throw "Go not found: $goExe"
  }
  Push-Location $root
  try {
    & $goExe build -o $localLoader .\cmd\quic-loader
  } finally {
    Pop-Location
  }
}

if (-not (Test-Path $localBusinessLoader)) {
  if (-not (Test-Path $goExe)) {
    throw "Go not found: $goExe"
  }
  Push-Location $root
  try {
    & $goExe build -o $localBusinessLoader .\cmd\business-loader
  } finally {
    Pop-Location
  }
}

if (-not (Test-Path $localSeedLoader)) {
  if (-not (Test-Path $goExe)) {
    throw "Go not found: $goExe"
  }
  Push-Location $root
  try {
    & $goExe build -o $localSeedLoader .\cmd\seed-loader
  } finally {
    Pop-Location
  }
}

$dataDir = Join-Path $root "manager-data"
if (-not (Test-Path $dataDir)) {
  [void](New-Item -ItemType Directory -Path $dataDir -Force)
}

$bundleCandidates = @(
  (Join-Path $root "dist-20260426\quic-remote-bundle-linux-amd64")
  (Join-Path $root "dist\quic-remote-bundle-linux-amd64")
  (Join-Path $root "dist-new\quic-remote-bundle-linux-amd64")
)
$bundleDir = $null
foreach ($cand in $bundleCandidates) {
  if (Test-Path $cand) {
    $bundleDir = $cand
    break
  }
}
if (-not $bundleDir) {
  $bundleDir = Join-Path $root "dist\quic-remote-bundle-linux-amd64"
  Write-Host "[WARN] bundle directory not found: $bundleDir"
  Write-Host "[WARN] run scripts\build-linux-bundle.ps1 first"
}

& $bin -port 60443 -work-dir $dataDir -store (Join-Path $dataDir "agents.json") -bundle-dir $bundleDir -local-agent-bin $localAgent -local-loader-bin $localLoader -local-business-loader-bin $localBusinessLoader -local-seed-loader-bin $localSeedLoader -local-work-dir (Join-Path $root "remote-jobs") -local-agent-url "http://127.0.0.1:60442" -local-agent-listen ":60442"
