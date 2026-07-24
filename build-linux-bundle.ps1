param(
  [string]$GoExe = "D:\Program Files\Go\bin\go.exe",
  [string]$GoOS = "linux",
  [string]$GoArch = "amd64",
  [string]$OutDir = ".\dist"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $GoExe)) {
  throw "go not found: $GoExe"
}

$root = $PSScriptRoot
$bundle = Join-Path $OutDir ("quic-remote-bundle-" + $GoOS + "-" + $GoArch)
$bundle = Join-Path $root $bundle

[void](New-Item -ItemType Directory -Path $bundle -Force)
[void](New-Item -ItemType Directory -Path (Join-Path $root ".gocache") -Force)

$env:CGO_ENABLED = "0"
$env:GOOS = $GoOS
$env:GOARCH = $GoArch
$env:GOCACHE = Join-Path $root ".gocache"

Push-Location $root
try {
  & $GoExe build -buildvcs=false -o (Join-Path $bundle "quic-loader") .\cmd\quic-loader
  if ($LASTEXITCODE -ne 0) { throw "go build quic-loader failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -o (Join-Path $bundle "business-loader") .\cmd\business-loader
  if ($LASTEXITCODE -ne 0) { throw "go build business-loader failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -o (Join-Path $bundle "seed-loader") .\cmd\seed-loader
  if ($LASTEXITCODE -ne 0) { throw "go build seed-loader failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -o (Join-Path $bundle "wg-loader") .\cmd\wg-loader
  if ($LASTEXITCODE -ne 0) { throw "go build wg-loader failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -o (Join-Path $bundle "quic-remote-agent") .\cmd\quic-remote-agent
  if ($LASTEXITCODE -ne 0) { throw "go build quic-remote-agent failed with exit code $LASTEXITCODE" }
  & $GoExe build -buildvcs=false -o (Join-Path $bundle "quic-agent-manager") .\cmd\quic-agent-manager
  if ($LASTEXITCODE -ne 0) { throw "go build quic-agent-manager failed with exit code $LASTEXITCODE" }

  $iperfSource = Join-Path $root ("tools\iperf3\" + $GoOS + "-" + $GoArch + "\iperf3")
  $iperfBundled = $false
  if (Test-Path $iperfSource) {
    Copy-Item -LiteralPath $iperfSource -Destination (Join-Path $bundle "iperf3") -Force
    $iperfBundled = $true
  } else {
    Remove-Item -LiteralPath (Join-Path $bundle "iperf3") -Force -ErrorAction SilentlyContinue
  }

  $rpmSourceDirs = @(
    (Join-Path $root "tools\linux-rpms"),
    (Join-Path $root "tools")
  )
  $rpmBundleDir = Join-Path $bundle "linux-rpms"
  $rpmBundled = @()
  foreach ($rpmSourceDir in $rpmSourceDirs) {
    if (Test-Path $rpmSourceDir) {
      [void](New-Item -ItemType Directory -Path $rpmBundleDir -Force)
      Get-ChildItem -LiteralPath $rpmSourceDir -Filter *.rpm -File | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $rpmBundleDir $_.Name) -Force
        if ($rpmBundled -notcontains $_.Name) {
          $rpmBundled += $_.Name
        }
      }
    }
  }
  if (-not $rpmBundled.Count) {
    Remove-Item -LiteralPath $rpmBundleDir -Recurse -Force -ErrorAction SilentlyContinue
  }

  $builtAt = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss zzz")
  $manifest = [ordered]@{
    bundle_revision = [guid]::NewGuid().ToString("N")
    built_at = $builtAt
    goos = $GoOS
    goarch = $GoArch
    files = @{}
  }
  $manifest.iperf3_bundled = $iperfBundled
  $manifest.linux_rpms = $rpmBundled
  $fileNames = @("quic-loader", "business-loader", "seed-loader", "wg-loader", "quic-remote-agent", "quic-agent-manager")
  if ($iperfBundled) {
    $fileNames += "iperf3"
  }
  foreach ($rpmName in $rpmBundled) {
    $fileNames += ("linux-rpms\" + $rpmName)
  }
  foreach ($name in $fileNames) {
    $file = Join-Path $bundle $name
    $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
    $item = Get-Item -LiteralPath $file
    $manifest.files[$name] = [ordered]@{
      size = $item.Length
      sha256 = $hash
    }
  }
  $manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $bundle "manifest.json") -Encoding UTF8
  Set-Content -LiteralPath (Join-Path $bundle "VERSION.txt") -Value "built_at=$builtAt`ngoos=$GoOS`ngoarch=$GoArch" -Encoding UTF8
  Set-Content -LiteralPath (Join-Path $bundle "README-AGENT.txt") -Value @"
QUIC Remote Agent Bundle

Required for QUIC control-layer pressure testing:
- quic-loader
- business-loader
- seed-loader
- wg-loader
- quic-remote-agent

Required for WireGuard tunnel traffic testing:
- iperf3 is used by quic-remote-agent.
- If this bundle contains ./iperf3, it will be used automatically.
- Otherwise iperf3 must be installed and available in PATH on the Linux Agent.

Install iperf3 examples:
- CentOS/RHEL: yum install -y iperf3
- Ubuntu/Debian: apt-get update && apt-get install -y iperf3

Optional bundled iperf3 source path on Windows before packaging:
tools\iperf3\$GoOS-$GoArch\iperf3

Optional bundled offline RPMs before packaging:
tools\linux-rpms\*.rpm
tools\*.rpm
If wireguard-tools cannot be installed from yum/dnf, install.sh will try:
tools\linux-rpms\wireguard-tools-1.0.20210914-1.el8.x86_64.rpm

Start an iperf3 server on the tunnel peer:
iperf3 -s -p 5201

Manual UDP smoke:
iperf3 -J -u -b 100M -c <iperf3-server-ip> -p 5201 -t 30
"@ -Encoding UTF8

  $runSh = @'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$ROOT/remote-jobs"
chmod +x "$ROOT/quic-loader" "$ROOT/business-loader" "$ROOT/seed-loader" "$ROOT/wg-loader" "$ROOT/quic-remote-agent"
if [ -f "$ROOT/iperf3" ]; then
  chmod +x "$ROOT/iperf3"
fi
exec "$ROOT/quic-remote-agent" -listen ":18080" -loader-bin "$ROOT/quic-loader" -business-loader-bin "$ROOT/business-loader" -seed-loader-bin "$ROOT/seed-loader" -work-dir "$ROOT/remote-jobs"
'@
  Set-Content -LiteralPath (Join-Path $bundle "run-agent.sh") -Value $runSh -Encoding UTF8

  $runMgr = @'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$ROOT/manager-data"
chmod +x "$ROOT/quic-agent-manager" "$ROOT/quic-loader" "$ROOT/business-loader" "$ROOT/seed-loader" "$ROOT/wg-loader" "$ROOT/quic-remote-agent"
exec "$ROOT/quic-agent-manager" -listen ":18081" -bundle-dir "$ROOT" -data-dir "$ROOT/manager-data"
'@
  Set-Content -LiteralPath (Join-Path $bundle "run-manager.sh") -Value $runMgr -Encoding UTF8
}
finally {
  Pop-Location
  Remove-Item Env:\GOOS -ErrorAction SilentlyContinue
  Remove-Item Env:\GOARCH -ErrorAction SilentlyContinue
  Remove-Item Env:\CGO_ENABLED -ErrorAction SilentlyContinue
  Remove-Item Env:\GOCACHE -ErrorAction SilentlyContinue
}

Write-Host "bundle ready: $bundle"
